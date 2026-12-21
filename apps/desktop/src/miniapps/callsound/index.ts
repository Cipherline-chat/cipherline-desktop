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
import type { Room } from 'livekit-client';
import { MiniappSoundPublisher } from './publisher';
import { MiniappSoundReceiver } from './receive';
import { bridgeCallState, refusal, type CallSoundState, type PlayRefusal } from './policy';

export { getSoundboardVolume, setSoundboardVolume, subscribeSoundboardVolume, formatSoundboardVolume } from './soundboardVolume';
export { MINIAPP_SOUND_TRACK_NAME } from './policy';

interface LiveCall { state: CallSoundState; publisher: MiniappSoundPublisher }

let live: LiveCall | null = null;
const changeListeners = new Set<(s: { in_call: boolean; can_speak: boolean }) => void>();
let lastSent = JSON.stringify(bridgeCallState(null));

function emit(): void {
    const s = bridgeCallState(live?.state ?? null);
    const key = JSON.stringify(s);
    if (key === lastSent) return;
    lastSent = key;
    for (const fn of changeListeners) fn(s);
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
    state(): { in_call: boolean; can_speak: boolean } { return bridgeCallState(live?.state ?? null); },
    /** Subscribe for the `call.changed` event (only sent to apps with `call.sound`). */
    onChange(fn: (s: { in_call: boolean; can_speak: boolean }) => void): () => void {
        changeListeners.add(fn);
        return () => { changeListeners.delete(fn); };
    },
    /**
     * `call.playSound`: `bytes` is the opened shelf file (Opus/WebM from the encoder). Resolves `null` once the sound
     * started, or the refusal reason (map with PLAY_REFUSAL_CODE).
     */
    async play(bytes: ArrayBuffer, volume = 1): Promise<PlayRefusal | null> {
        const why = refusal(live?.state ?? null);
        if (why) return why;
        const started = await live!.publisher.play(bytes, volume);
        return started ? null : 'rate_limited';
    },
    /** Stop my playing sound (the Soundboard's stop button, or the app closing). */
    stop(): void { live?.publisher.stop(); },
};

export interface MiniappCallSoundProps {
    canSpeak: boolean;
    serverMuted: boolean;
    listeningOnly: boolean;
    deafened: boolean;
}

/**
 * Mount once inside <LiveKitRoom> (SidebarConference). Renders nothing. Leaving the call unpublishes the track,
 * stops every received sound and tells open apps `call.changed { in_call: false }`.
 */
export function useMiniappCallSound(props: MiniappCallSoundProps): void {
    const room = useMaybeRoomContext() as Room | undefined;
    const receiverRef = useRef<MiniappSoundReceiver | null>(null);
    const callRef = useRef<LiveCall | null>(null);

    useEffect(() => {
        if (!room) return;
        const publisher = new MiniappSoundPublisher(room);
        const call: LiveCall = { publisher, state: { inCall: true, canSpeak: true, serverMuted: false, listeningOnly: false, deafened: false } };
        callRef.current = call;
        live = call;
        receiverRef.current = new MiniappSoundReceiver(room);
        emit();
        return () => {
            receiverRef.current?.dispose();
            receiverRef.current = null;
            void publisher.dispose();
            if (live === call) live = null;
            callRef.current = null;
            emit();
        };
    }, [room]);

    useEffect(() => {
        const call = callRef.current;
        if (!call) return;
        call.state = { inCall: true, canSpeak: props.canSpeak, serverMuted: props.serverMuted, listeningOnly: props.listeningOnly, deafened: props.deafened };
        // Losing the right to speak (or deafening) cuts my sound off at once.
        if (refusal(call.state)) call.publisher.stop();
        receiverRef.current?.setDeafened(props.deafened);
        emit();
    }, [props.canSpeak, props.serverMuted, props.listeningOnly, props.deafened, room]);
}

/** Tests only. */
export function _setLiveCallForTest(c: LiveCall | null): void { live = c; emit(); }
