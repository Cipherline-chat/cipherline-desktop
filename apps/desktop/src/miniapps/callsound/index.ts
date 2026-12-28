/**
 * Call sound, host side (contract §9.3). Two halves:
 *
 *   - Inside the call (SidebarConference, one line): `useMiniappCallSound({...})` publishes my sounds on their own
 *     track, plays everyone else's at my soundboard volume, and registers the live call here.
 *   - The bridge router (P5) answers `call.state` / `call.playSound` with `callSoundHost` below, after it has checked
 *     the app holds `call.sound` and the member holds the app's play action (`sounds.play` for the Soundboard).
 *     It fetches the shelf file's opened bytes itself (cache / on demand) and passes them in; nothing here sees keys.
 *
 * One call at a time per member, so one registered call.
 */
import { useEffect, useRef } from 'react';
import { useMaybeRoomContext } from '@livekit/components-react';
import { ConnectionState, RoomEvent, type Room } from 'livekit-client';
import { MiniappSoundPublisher } from './publisher';
import { MiniappSoundReceiver } from './receive';
import { bridgeCallState, refusal, SOUND_PREPARE_MAX_PEOPLE, type CallSoundState, type PlayRefusal } from './policy';
import type { SoundSource } from './soundCache';
import {
    APP_PLAYING_ATTR, appDisconnects, appGain, CALL_APPS_ATTR, encodeCallApps, serverMutedApps, subscribeAppMix, type CallApp,
} from './callApps';

export { MINIAPP_SOUND_TRACK_NAME } from './policy';
export type { SoundSource } from './soundCache';

/**
 * `serverId`: the server whose call this is; null for a private call (and a server call that names none).
 * `announce` tells the others about my apps; `mutedApps` are the ones a moderator muted in this call.
 */
interface LiveCall {
    state: CallSoundState; publisher: MiniappSoundPublisher; people?: () => number; serverId?: string | null;
    announce?: (attributes: Record<string, string>) => void; mutedApps?: () => ReadonlySet<string>;
    /** Apps a moderator disconnected from this call, until opened again here; `kicks` are the counts seen so far. */
    out?: Set<string>; kicks?: Readonly<Record<string, number>>;
}

let live: LiveCall | null = null;

/** The app asking. `own`: Cipherline's own, verified (`isOwnRelease`): its track may be made ready before a press. */
export interface SoundViewer { installId: string; appId: string; appName: string; serverId: string; own: boolean }

/** Every app, ours too, hears only of a call in its own server; every other call reads as "not in a call". */
const sees = (v: SoundViewer, call: LiveCall | null): call is LiveCall =>
    !!call && !!call.serverId && call.serverId === v.serverId && !call.out?.has(v.appId);
const stateFor = (v: SoundViewer) => bridgeCallState(sees(v, live) ? live.state : null);

interface Listener { viewer: SoundViewer; fn: (s: { in_call: boolean; can_speak: boolean }) => void; last: string }
const changeListeners = new Set<Listener>();

function emit(): void {
    for (const l of changeListeners) {
        const s = stateFor(l.viewer);
        const key = JSON.stringify(s);
        if (key === l.last) continue;
        l.last = key;
        l.fn(s);
    }
}

/** Whose sound is playing into the call: the member sees the name and can stop it. */
let playingBy: { installId: string; appId: string; appName: string } | null = null;
let audible = false;
const playingListeners = new Set<() => void>();
const nowPlaying = (on: boolean) => {
    audible = on;
    announcePlaying();
    for (const fn of playingListeners) fn();
};

/**
 * The open apps that may play sounds, by install: how many frames hold each and the sounds on its board.
 */
interface Board { holds: number; sounds: readonly SoundSource[]; viewer: SoundViewer; pressed: boolean }
const boards = new Map<string, Board>();
/** Apps that are open but not really on screen (hidden, small, window minimised): no track is kept for them. */
const offScreen = new Set<string>();

/**
 * An app's own video or music player (`media.youtube`). Its sound never goes over the call (each member's player plays
 * it), so the app is in the call by being announced, and the member's controls act on their own player.
 */
export interface AppMedia {
    subscribe(fn: () => void): () => void;
    snapshot(): { video: unknown; state: string; consent: string | null };
    /** 0 silences it (my mute, a moderator's, deafened); 1 leaves it as the app set it. */
    setCallMix(scale: number): void;
    /** A moderator disconnected the app. */
    stop(): void;
}
const players = new Set<{ viewer: SoundViewer; media: AppMedia }>();
const loaded = (m: AppMedia) => { const s = m.snapshot(); return !!s.video && s.consent === 'granted'; };

/** The app whose sound is playing for me now: a board sound on my track, else a player of this server. */
function announcePlaying(): void {
    const player = [...players].find(p => sees(p.viewer, live) && loaded(p.media) && p.media.snapshot().state === 'playing');
    live?.announce?.({ [APP_PLAYING_ATTR]: audible && playingBy ? playingBy.appId : player?.viewer.appId ?? '' });
}

/** Call once per open app with a player. The returned function takes it out of the call again. */
export function attachAppMedia(viewer: SoundViewer, media: AppMedia): () => void {
    const entry = { viewer, media };
    players.add(entry);
    // Opened again: it may come back after a disconnect.
    if (live?.out?.delete(viewer.appId)) emit();
    let key = '';
    const sync = () => {
        const next = `${loaded(media)}|${media.snapshot().state === 'playing'}`;
        if (next === key) return;
        key = next;
        announceApps();
        announcePlaying();
        applyMix();
    };
    const off = media.subscribe(sync);
    sync();
    return () => {
        off();
        players.delete(entry);
        announceApps();
        announcePlaying();
    };
}

/** My open apps of this call's server, for the others to show as being in the call. */
function announceApps(): void {
    const apps = new Map<string, CallApp>();
    const viewers = [...boards.values(), ...[...players].filter(p => loaded(p.media))].map(e => e.viewer);
    for (const v of viewers) if (sees(v, live)) apps.set(v.appId, { id: v.appId, name: v.appName, install: v.installId });
    live?.announce?.({ [CALL_APPS_ATTR]: encodeCallApps([...apps.values()]) });
}

/** How loud my own app's sound is for me; a moderator's mute also cuts it off for everyone. */
function applyMix(): void {
    const call = live;
    const muted = call?.mutedApps?.() ?? new Set<string>();
    for (const { viewer, media } of players) {
        const here = !!call?.serverId && call.serverId === viewer.serverId;
        media.setCallMix(!here ? 1 : call.state.deafened || call.out?.has(viewer.appId) ? 0 : appGain(viewer.appId, muted));
    }
    if (!call || !playingBy) return;
    if (muted.has(playingBy.appId)) call.publisher.stop();
    else call.publisher.setMonitorScale?.(appGain(playingBy.appId, muted));
}
subscribeAppMix(applyMix);

/** A moderator disconnected an app: its sound stops and it leaves the call, here too. */
export function obeyDisconnects(metadata: string | undefined): void {
    const call = live;
    if (!call) return;
    const now = appDisconnects(metadata);
    const gone = Object.keys(now).filter(id => now[id] > (call.kicks?.[id] ?? 0));
    call.kicks = now;
    if (!gone.length) return;
    call.out = new Set([...(call.out ?? []), ...gone]);
    if (playingBy && gone.includes(playingBy.appId)) call.publisher.stop();
    for (const p of players) if (gone.includes(p.viewer.appId) && p.viewer.serverId === call.serverId) p.media.stop();
    applyMix();
    announcePlaying();
    announceApps();
    emit();
    getReady();
}

/** Publish ahead and decode ahead while a soundboard is on screen, I may play, and the call is not a big one. */
function getReady(): void {
    const call = live;
    if (!call) return;
    // Nothing is made ready for an app that is not ours before its first press, or for a call it does not hear of.
    const awake = [...boards.values()].filter(b => !offScreen.has(b.viewer.installId) && (b.viewer.own || b.pressed) && sees(b.viewer, call));
    const ready = awake.length > 0 && !refusal(call.state) && (call.people?.() ?? 1) <= SOUND_PREPARE_MAX_PEOPLE;
    call.publisher.setReady?.(ready);
    if (ready) for (const b of awake) void call.publisher.prepare?.(b.sounds);
}

/** Bridge error codes P5 returns for each refusal. */
export const PLAY_REFUSAL_CODE: Record<PlayRefusal, 'MINIAPP_NOT_ALLOWED' | 'MINIAPP_RATE_LIMITED'> = {
    not_in_call: 'MINIAPP_NOT_ALLOWED',
    cannot_speak: 'MINIAPP_NOT_ALLOWED',
    deafened: 'MINIAPP_NOT_ALLOWED',
    rate_limited: 'MINIAPP_RATE_LIMITED',
};

export const callSoundHost = {
    /** `call.state` */
    state(viewer: SoundViewer): { in_call: boolean; can_speak: boolean } { return stateFor(viewer); },
    /** Subscribe for the `call.changed` event (only sent to apps with `call.sound`). */
    onChange(viewer: SoundViewer, fn: (s: { in_call: boolean; can_speak: boolean }) => void): () => void {
        const l: Listener = { viewer, fn, last: JSON.stringify(stateFor(viewer)) };
        changeListeners.add(l);
        return () => { changeListeners.delete(l); };
    },
    /**
     * `call.playSound`: `sound.load` gives the opened shelf file (Opus/WebM from the encoder). Resolves `null` once the
     * sound started (or a newer press replaced it), or the refusal reason (map with PLAY_REFUSAL_CODE).
     */
    async play(viewer: SoundViewer, sound: SoundSource, volume = 1): Promise<PlayRefusal | null> {
        const why = refusal(sees(viewer, live) ? live.state : null);
        if (why) return why;
        const muted = live!.mutedApps?.() ?? new Set<string>();
        if (muted.has(viewer.appId)) return 'cannot_speak';
        const board = boards.get(viewer.installId);
        if (board && !board.pressed) { board.pressed = true; getReady(); }
        playingBy = { installId: viewer.installId, appId: viewer.appId, appName: viewer.appName };
        live!.publisher.setMonitorScale?.(appGain(viewer.appId, muted));
        const started = await live!.publisher.play(sound, volume);
        return started ? null : 'not_in_call';
    },
    /** An app that may play sounds is open. Call the returned function when it closes. */
    hold(viewer: SoundViewer): () => void {
        const { installId } = viewer;
        const b = boards.get(installId) ?? { holds: 0, sounds: [], viewer, pressed: false };
        b.holds++;
        b.viewer = viewer;
        boards.set(installId, b);
        // Opened again: it may come back after a disconnect.
        if (live?.out?.delete(viewer.appId)) emit();
        announceApps();
        getReady();
        let released = false;
        return () => {
            if (released) return;
            released = true;
            if (--b.holds > 0) return;
            boards.delete(installId);
            announceApps();
            getReady();
        };
    },
    /** The app is on screen: the track is kept ready, however long nobody touches it. */
    use(installId: string): void {
        if (offScreen.delete(installId)) getReady();
    },
    /** The app is hidden, only in the small window, or the window is minimised: let the track go. */
    rest(installId: string): void {
        if (offScreen.has(installId)) return;
        offScreen.add(installId);
        getReady();
    },
    /** The sounds on an open app's board, to be decoded before anybody presses one. Ignored for an app nothing holds. */
    board(installId: string, sounds: readonly SoundSource[]): void {
        const b = boards.get(installId);
        if (!b) return;
        b.sounds = sounds;
        getReady();
    },
    /** `call.stopSound`: the sound this member started from this app. */
    stop(installId: string): void { if (playingBy?.installId === installId) live?.publisher.stop(); },
    /** The Stop beside the call controls: whatever app it came from. */
    stopByMember(): void { live?.publisher.stop(); },
    /** The app whose sound is playing right now, else null. */
    playingApp(): string | null { return audible ? playingBy?.appName ?? null : null; },
    onPlaying(fn: () => void): () => void {
        playingListeners.add(fn);
        return () => { playingListeners.delete(fn); };
    },
};

export interface MiniappCallSoundProps {
    canSpeak: boolean;
    serverMuted: boolean;
    listeningOnly: boolean;
    deafened: boolean;
    /** The server whose call this is; null for a private call. */
    serverId: string | null;
}

const stateOf = (p: MiniappCallSoundProps): CallSoundState =>
    ({ inCall: true, canSpeak: p.canSpeak, serverMuted: p.serverMuted, listeningOnly: p.listeningOnly, deafened: p.deafened });

/**
 * Mount once inside <LiveKitRoom> (SidebarConference). Renders nothing. Leaving the call unpublishes the track,
 * stops every received sound and tells open apps `call.changed { in_call: false }`.
 */
export function useMiniappCallSound(props: MiniappCallSoundProps): void {
    const room = useMaybeRoomContext() as Room | undefined;
    const receiverRef = useRef<MiniappSoundReceiver | null>(null);
    const callRef = useRef<LiveCall | null>(null);
    const propsRef = useRef(props);
    propsRef.current = props;

    useEffect(() => {
        if (!room) return;
        const publisher = new MiniappSoundPublisher(room);
        const attributes: Record<string, string> = {};
        const send = () => {
            if (room.state !== ConnectionState.Connected) return;
            room.localParticipant.setAttributes(attributes).catch(() => { /* cosmetic: the card is missing until the next change */ });
        };
        const call: LiveCall = {
            publisher, people: () => room.remoteParticipants.size + 1, state: stateOf(propsRef.current), serverId: propsRef.current.serverId,
            announce: next => {
                if (Object.entries(next).every(([k, v]) => (attributes[k] ?? '') === v)) return;
                Object.assign(attributes, next);
                send();
            },
            mutedApps: () => serverMutedApps(room.metadata),
            kicks: appDisconnects(room.metadata),
        };
        publisher.onPlaying = nowPlaying;
        callRef.current = call;
        live = call;
        receiverRef.current = new MiniappSoundReceiver(room);
        emit();
        announceApps();
        announcePlaying();
        applyMix();
        const sized = () => getReady();
        room.on(RoomEvent.Connected, send);
        room.on(RoomEvent.Reconnected, send);
        room.on(RoomEvent.RoomMetadataChanged, applyMix);
        // Disconnects from before I joined are not mine to obey.
        const before = () => { call.kicks = appDisconnects(room.metadata); };
        const kicked = (metadata: string) => obeyDisconnects(metadata);
        room.on(RoomEvent.Connected, before);
        room.on(RoomEvent.RoomMetadataChanged, kicked);
        room.on(RoomEvent.ParticipantConnected, sized);
        room.on(RoomEvent.ParticipantDisconnected, sized);
        room.on(RoomEvent.Connected, sized);
        room.on(RoomEvent.Reconnected, sized);
        // Just after joining the server may not allow the sound track yet (calls/publish-proof): it says so here when it does.
        room.on(RoomEvent.ParticipantPermissionsChanged, sized);
        if (room.state === ConnectionState.Connected) sized();
        return () => {
            room.off(RoomEvent.Connected, send);
            room.off(RoomEvent.Reconnected, send);
            room.off(RoomEvent.RoomMetadataChanged, applyMix);
            room.off(RoomEvent.Connected, before);
            room.off(RoomEvent.RoomMetadataChanged, kicked);
            room.off(RoomEvent.ParticipantConnected, sized);
            room.off(RoomEvent.ParticipantDisconnected, sized);
            room.off(RoomEvent.Connected, sized);
            room.off(RoomEvent.Reconnected, sized);
            room.off(RoomEvent.ParticipantPermissionsChanged, sized);
            receiverRef.current?.dispose();
            receiverRef.current = null;
            void publisher.dispose();
            if (live === call) { live = null; nowPlaying(false); applyMix(); }
            callRef.current = null;
            emit();
        };
    }, [room]);

    useEffect(() => {
        const call = callRef.current;
        if (!call) return;
        call.state = stateOf(propsRef.current);
        call.serverId = propsRef.current.serverId;
        // Losing the right to speak (or deafening) cuts my sound off at once.
        // So does the call turning out to belong to another server.
        if (refusal(call.state) || (playingBy && boards.get(playingBy.installId)?.viewer.serverId !== call.serverId)) call.publisher.stop();
        receiverRef.current?.setDeafened(props.deafened);
        emit();
        announceApps();
        announcePlaying();
        applyMix();
        if (room?.state === ConnectionState.Connected) getReady();
    }, [props.canSpeak, props.serverMuted, props.listeningOnly, props.deafened, props.serverId, room]);
}

/** Tests only. */
export function _setLiveCallForTest(c: LiveCall | null): void {
    live = c;
    if (c?.publisher) c.publisher.onPlaying = nowPlaying;
    else nowPlaying(false);
    if (!c) { boards.clear(); offScreen.clear(); players.clear(); }
    emit();
}
