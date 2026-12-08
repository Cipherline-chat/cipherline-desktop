/**
 * Voice notes: who is playing, what has been heard, and how fast.
 *
 *  - ONE note plays at a time: a player claims playback, the previous one is
 *    paused.
 *  - Auto-advance: when a note ends, the next voice note right below it in the
 *    same chat starts (the caller names that note's key; see ChatPane's
 *    `nextVoiceKey`). If that player has no audio yet (still decrypting), the
 *    request waits and it starts the moment it is ready.
 *  - Played marks (the coral "not played yet" dot on RECEIVED notes) and the
 *    playback speed are kept on THIS device only, in secureLocalStore
 *    (encrypted at rest, per account). Nothing here is ever sent anywhere: no
 *    "listened" receipt exists. Classified in services/backupRegistry.ts.
 */
import secureLocalStore from '../secureLocalStore';

// ── One at a time + auto-advance ────────────────────────────────────────────

export interface VoicePlayerHandle {
    /** Start from where it is. Returns false when it cannot play yet (no audio). */
    play(): boolean;
    pause(): void;
}

const players = new Map<string, VoicePlayerHandle>();
let current: string | null = null;
let pendingAutoplay: { key: string; at: number } | null = null;
/** A queued auto-advance older than this is dropped (the user has moved on). */
export const AUTOPLAY_WAIT_MS = 15_000;

export function registerVoicePlayer(key: string, handle: VoicePlayerHandle): () => void {
    players.set(key, handle);
    return () => {
        if (players.get(key) === handle) players.delete(key);
        if (current === key) current = null;
    };
}

/** `key` started playing: pause whoever else was. */
export function claimVoicePlayback(key: string): void {
    if (current && current !== key) players.get(current)?.pause();
    current = key;
    if (pendingAutoplay?.key !== key) pendingAutoplay = null;
}

/** `key` paused or ended. */
export function releaseVoicePlayback(key: string): void {
    if (current === key) current = null;
}

export function currentVoicePlayback(): string | null { return current; }

/**
 * Start `nextKey` (auto-advance). When it is not mounted or has no audio yet
 * it is remembered for AUTOPLAY_WAIT_MS and started by `takeAutoplay` the
 * moment its player is ready.
 */
export function advanceVoicePlayback(nextKey: string | null | undefined, now: number = Date.now()): boolean {
    if (!nextKey) return false;
    const h = players.get(nextKey);
    if (h && h.play()) return true;
    pendingAutoplay = { key: nextKey, at: now };
    return false;
}

/** A player that just became ready asks whether it was queued to start. Consumes the request. */
export function takeAutoplay(key: string, now: number = Date.now()): boolean {
    if (!pendingAutoplay || pendingAutoplay.key !== key) return false;
    const fresh = now - pendingAutoplay.at <= AUTOPLAY_WAIT_MS;
    pendingAutoplay = null;
    return fresh;
}

/** Tests only. */
export function __resetVoicePlaybackForTests(): void {
    players.clear();
    current = null;
    pendingAutoplay = null;
    playedCache = null;
    speedListeners.clear();
}

// ── Played marks (local only) ───────────────────────────────────────────────

/** Newest marks kept; older ones fall off (an old note showing its dot again is harmless). */
export const PLAYED_CAP = 2000;

function uid(): string | null {
    try { return secureLocalStore.getItem('cipherline_user_id') || null; } catch { return null; }
}

let playedCache: { uid: string; ids: string[]; set: Set<string> } | null = null;
const playedListeners = new Set<() => void>();

function loadPlayed(): { uid: string; ids: string[]; set: Set<string> } | null {
    const u = uid();
    if (!u) return null;
    if (playedCache?.uid === u) return playedCache;
    let ids: string[] = [];
    try {
        const raw = secureLocalStore.getItem(`cipherline_voice_note_played_${u}`);
        const parsed = raw ? JSON.parse(raw) : [];
        if (Array.isArray(parsed)) ids = parsed.filter((x): x is string => typeof x === 'string').slice(-PLAYED_CAP);
    } catch { /* unreadable: nothing played */ }
    playedCache = { uid: u, ids, set: new Set(ids) };
    return playedCache;
}

export function isVoiceNotePlayed(msgId: string): boolean {
    return loadPlayed()?.set.has(msgId) ?? false;
}

export function markVoiceNotePlayed(msgId: string): void {
    const p = loadPlayed();
    if (!p || !msgId || p.set.has(msgId)) return;
    p.ids.push(msgId);
    p.set.add(msgId);
    if (p.ids.length > PLAYED_CAP) for (const old of p.ids.splice(0, p.ids.length - PLAYED_CAP)) p.set.delete(old);
    try { secureLocalStore.setItem(`cipherline_voice_note_played_${p.uid}`, JSON.stringify(p.ids)); } catch { /* best effort */ }
    for (const l of playedListeners) l();
}

export function onVoicePlayedChange(l: () => void): () => void {
    playedListeners.add(l);
    return () => { playedListeners.delete(l); };
}

// ── Speed ───────────────────────────────────────────────────────────────────

export const VOICE_SPEEDS = [1, 1.5, 2] as const;
export type VoiceSpeed = typeof VOICE_SPEEDS[number];
const speedListeners = new Set<(s: VoiceSpeed) => void>();

export function getVoiceSpeed(): VoiceSpeed {
    const u = uid();
    if (!u) return 1;
    try {
        const v = Number(secureLocalStore.getItem(`cipherline_voice_note_speed_${u}`));
        return (VOICE_SPEEDS as readonly number[]).includes(v) ? (v as VoiceSpeed) : 1;
    } catch { return 1; }
}

/** 1 → 1.5 → 2 → 1. */
export function nextVoiceSpeed(s: VoiceSpeed): VoiceSpeed {
    const i = VOICE_SPEEDS.indexOf(s);
    return VOICE_SPEEDS[(i + 1) % VOICE_SPEEDS.length];
}

export function setVoiceSpeed(s: VoiceSpeed): void {
    const u = uid();
    if (u) { try { secureLocalStore.setItem(`cipherline_voice_note_speed_${u}`, String(s)); } catch { /* best effort */ } }
    for (const l of speedListeners) l(s);
}

export function onVoiceSpeedChange(l: (s: VoiceSpeed) => void): () => void {
    speedListeners.add(l);
    return () => { speedListeners.delete(l); };
}

/** "1x" / "1.5x" / "2x". */
export function speedLabel(s: number): string {
    return `${s}x`;
}
