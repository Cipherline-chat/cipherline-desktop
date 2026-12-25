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
import { bridgeCallState, refusal, SOUND_PREPARE_MAX_PEOPLE, SOUND_READY_IDLE_MS, type CallSoundState, type PlayRefusal } from './policy';
import type { SoundSource } from './soundCache';

export { getSoundboardVolume, setSoundboardVolume, subscribeSoundboardVolume, formatSoundboardVolume } from './soundboardVolume';
export { MINIAPP_SOUND_TRACK_NAME } from './policy';
export type { SoundSource } from './soundCache';

/** `serverId`: the server whose call this is; null for a private call (and a server call that names none). */
interface LiveCall { state: CallSoundState; publisher: MiniappSoundPublisher; people?: () => number; serverId?: string | null }

let live: LiveCall | null = null;

/** The app asking. `own`: Cipherline's own, verified (`isOwnRelease`): those work in every call. */
export interface SoundViewer { installId: string; appName: string; serverId: string; own: boolean }

/** Any other app hears only of a call in its own server; every other call reads as "not in a call". */
const sees = (v: SoundViewer, call: LiveCall | null): call is LiveCall => !!call && (v.own || (!!call.serverId && call.serverId === v.serverId));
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
let playingBy: { installId: string; appName: string } | null = null;
let audible = false;
const playingListeners = new Set<() => void>();
const nowPlaying = (on: boolean) => {
    audible = on;
    for (const fn of playingListeners) fn();
};

/**
 * The open apps that may play sounds, by install: how many frames hold each, the sounds on its board, and whether the
 * board is in use. `idle` runs while it is: a forgotten board must not keep a silent track in the call for hours.
 */
interface Board { holds: number; sounds: readonly SoundSource[]; idle: ReturnType<typeof setTimeout> | null; viewer: SoundViewer; pressed: boolean }
const boards = new Map<string, Board>();
let idleMs = SOUND_READY_IDLE_MS;

/** Publish ahead and decode ahead while a soundboard is in use, I may play, and the call is not a big one. */
function getReady(): void {
    const call = live;
    if (!call) return;
    // Nothing is made ready for an app that is not ours before its first press, or for a call it does not hear of.
    const awake = [...boards.values()].filter(b => b.idle !== null && (b.viewer.own || b.pressed) && sees(b.viewer, call));
    const ready = awake.length > 0 && !refusal(call.state) && (call.people?.() ?? 1) <= SOUND_PREPARE_MAX_PEOPLE;
    call.publisher.setReady?.(ready);
    if (ready) for (const b of awake) void call.publisher.prepare?.(b.sounds);
}

function sleep(b: Board): void {
    if (b.idle !== null) clearTimeout(b.idle);
    b.idle = null;
}

/** The board is in use: awake, and the time until it is let go starts again. */
function keepAwake(b: Board): void {
    const was = b.idle !== null;
    sleep(b);
    b.idle = setTimeout(() => { b.idle = null; getReady(); }, idleMs);
    if (!was) getReady();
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
        const board = boards.get(viewer.installId);
        if (board && !board.pressed) { board.pressed = true; getReady(); }
        playingBy = { installId: viewer.installId, appName: viewer.appName };
        const started = await live!.publisher.play(sound, volume);
        return started ? null : 'not_in_call';
    },
    /** An app that may play sounds is open. Call the returned function when it closes. */
    hold(viewer: SoundViewer): () => void {
        const { installId } = viewer;
        const b = boards.get(installId) ?? { holds: 0, sounds: [], idle: null, viewer, pressed: false };
        b.holds++;
        b.viewer = viewer;
        boards.set(installId, b);
        keepAwake(b);
        let released = false;
        return () => {
            if (released) return;
            released = true;
            if (--b.holds > 0) return;
            sleep(b);
            boards.delete(installId);
            getReady();
        };
    },
    /** The member is using the app: a press, the pointer or a key on it, or it came back into view. */
    use(installId: string): void {
        const b = boards.get(installId);
        if (b) keepAwake(b);
    },
    /** The app is hidden or only in the small window: let the track go now. */
    rest(installId: string): void {
        const b = boards.get(installId);
        if (!b || b.idle === null) return;
        sleep(b);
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
        const call: LiveCall = { publisher, people: () => room.remoteParticipants.size + 1, state: stateOf(propsRef.current), serverId: propsRef.current.serverId };
        publisher.onPlaying = nowPlaying;
        callRef.current = call;
        live = call;
        receiverRef.current = new MiniappSoundReceiver(room);
        emit();
        const sized = () => getReady();
        room.on(RoomEvent.ParticipantConnected, sized);
        room.on(RoomEvent.ParticipantDisconnected, sized);
        room.on(RoomEvent.Connected, sized);
        room.on(RoomEvent.Reconnected, sized);
        // Just after joining the server may not allow the sound track yet (calls/publish-proof): it says so here when it does.
        room.on(RoomEvent.ParticipantPermissionsChanged, sized);
        if (room.state === ConnectionState.Connected) sized();
        return () => {
            room.off(RoomEvent.ParticipantConnected, sized);
            room.off(RoomEvent.ParticipantDisconnected, sized);
            room.off(RoomEvent.Connected, sized);
            room.off(RoomEvent.Reconnected, sized);
            room.off(RoomEvent.ParticipantPermissionsChanged, sized);
            receiverRef.current?.dispose();
            receiverRef.current = null;
            void publisher.dispose();
            if (live === call) { live = null; nowPlaying(false); }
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
        if (refusal(call.state)) call.publisher.stop();
        receiverRef.current?.setDeafened(props.deafened);
        emit();
        if (room?.state === ConnectionState.Connected) getReady();
    }, [props.canSpeak, props.serverMuted, props.listeningOnly, props.deafened, props.serverId, room]);
}

/** Tests only. */
export function _setLiveCallForTest(c: LiveCall | null): void {
    live = c;
    if (c?.publisher) c.publisher.onPlaying = nowPlaying;
    else nowPlaying(false);
    if (!c) { boards.forEach(sleep); boards.clear(); idleMs = SOUND_READY_IDLE_MS; }
    emit();
}

/** Tests and the lab only: a shorter time before an unused board is let go. */
export function _setReadyIdleForTest(ms: number): void { idleMs = ms; }
