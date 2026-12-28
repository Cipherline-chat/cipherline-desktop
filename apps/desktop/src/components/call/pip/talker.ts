/**
 * Whose video floats over a full-screen app (docs/plans/call-popout-2026-12-26.md). Pure.
 *
 * Whoever is talking and has video on, without flicker: a new face needs somebody who has really been talking (the call's
 * own speaker promotion decides that, utils/overflowPriority.ts), a picture that has stood for a moment, and a pause of
 * the person in it. While nobody talks, the picture stays.
 */

/** A face stays at least this long, unless that person's video ends. */
export const HOLD_MS = 4_000;
/** The person in the picture has been quiet this long before somebody else takes it. */
export const QUIET_MS = 1_200;

export interface Talker { identity: string; speaking: boolean }
export interface TalkState { shown: string | null; since: number; /** last moment the person in the picture spoke */ heard: number }
export const NOBODY: TalkState = { shown: null, since: 0, heard: 0 };

/** Who may be shown: the others with video on, except those whose video the member hid. Your own only when it is the only one. */
export function withVideo<T extends { identity: string; isCameraEnabled: boolean }>(people: readonly T[], me: string | undefined, hidden: ReadonlySet<string>): T[] {
    const on = people.filter((p) => p.isCameraEnabled && !hidden.has(p.identity));
    const others = on.filter((p) => p.identity !== me);
    return others.length ? others : on;
}

/**
 * @param promoted who has been talking for a moment and not long stopped, latest first (useSpeakerPromotion)
 * @param order    everybody who has talked in this call, latest first
 */
export function nextTalker(s: TalkState, i: { pool: readonly Talker[]; promoted: readonly string[]; order: readonly string[]; now: number }): TalkState {
    const inPool = (id: string) => i.pool.some((p) => p.identity === id);
    const speaks = (id: string) => i.pool.some((p) => p.identity === id && p.speaking);
    if (!s.shown || !inPool(s.shown)) {
        const next = i.promoted.find(inPool) ?? i.order.find(inPool) ?? i.pool[0]?.identity ?? null;
        return next || s.shown ? { shown: next, since: i.now, heard: i.now } : s;
    }
    if (speaks(s.shown)) return { ...s, heard: i.now };
    if (i.now - s.since < HOLD_MS || i.now - s.heard < QUIET_MS) return s;
    const next = i.promoted.find((id) => id !== s.shown && speaks(id));
    return next ? { shown: next, since: i.now, heard: i.now } : s;
}
