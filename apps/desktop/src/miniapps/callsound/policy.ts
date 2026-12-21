/**
 * The rules for playing a sound into a call (contract §9.3, security-review T19), kept pure so they are unit-tested:
 *   - only while in a call and allowed to speak there (SPEAK, not server-muted, not "listening only"),
 *   - not while I am deafened (I could not hear what I am playing),
 *   - at most one start per 500 ms per member, one sound at a time (a new start replaces the playing one).
 * The app's `sounds.play` action is checked by the bridge router before this is reached (contract §5.2).
 */

export const SOUND_MIN_INTERVAL_MS = 500;
/** Leave the track published this long after the last sound, so a burst does not republish each time. */
export const SOUND_TRACK_IDLE_MS = 30_000;
/** The LiveKit track name every client recognises as soundboard audio. Never Microphone or ScreenShareAudio. */
export const MINIAPP_SOUND_TRACK_NAME = 'miniapp_sound';

export interface CallSoundState {
    inCall: boolean;
    /** SPEAK in the call's channel (or a DM/group call). */
    canSpeak: boolean;
    /** A moderator muted my audio in this call. */
    serverMuted: boolean;
    /** "Listening only" pause is on. */
    listeningOnly: boolean;
    deafened: boolean;
}

export type PlayRefusal = 'not_in_call' | 'cannot_speak' | 'deafened' | 'rate_limited';

/** What the bridge's `call.state` answers. */
export function bridgeCallState(s: CallSoundState | null): { in_call: boolean; can_speak: boolean } {
    if (!s || !s.inCall) return { in_call: false, can_speak: false };
    return { in_call: true, can_speak: s.canSpeak && !s.serverMuted && !s.listeningOnly && !s.deafened };
}

export function refusal(s: CallSoundState | null): PlayRefusal | null {
    if (!s || !s.inCall) return 'not_in_call';
    if (!s.canSpeak || s.serverMuted || s.listeningOnly) return 'cannot_speak';
    if (s.deafened) return 'deafened';
    return null;
}

/** One start per SOUND_MIN_INTERVAL_MS. */
export class StartLimiter {
    private last = -Infinity;
    private readonly intervalMs: number;
    private readonly now: () => number;
    constructor(intervalMs = SOUND_MIN_INTERVAL_MS, now: () => number = () => Date.now()) { this.intervalMs = intervalMs; this.now = now; }
    tryStart(): boolean {
        const t = this.now();
        if (t - this.last < this.intervalMs) return false;
        this.last = t;
        return true;
    }
}

export function isMiniappSoundPublication(pub: { trackName?: unknown; kind?: unknown } | null | undefined): boolean {
    return !!pub && pub.trackName === MINIAPP_SOUND_TRACK_NAME && (pub.kind === undefined || pub.kind === 'audio');
}

/** Gain a listener applies to one person's soundboard track. 0 means do not receive it at all. */
export function listenerGain(opts: { soundboardVolume: number; personVolume: number; deafened: boolean }): number {
    if (opts.deafened) return 0;
    // Muting a person (their volume at 0) also mutes their soundboard.
    if (opts.personVolume <= 0) return 0;
    return Math.max(0, Math.min(1, opts.soundboardVolume / 100));
}
