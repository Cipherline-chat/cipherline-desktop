/**
 * unreadJumpTarget: which message a Home row (or any "take me to what needs me"
 * entry point) should land on. Pure: ids, times and a mention flag the client
 * already holds. Nothing is sent anywhere.
 *
 * Rule (owner, 2026-12-19): if you were mentioned, land on the OLDEST unread
 * message that mentions you; otherwise on the FIRST unread message; otherwise
 * nothing (the caller just opens the conversation at the bottom as before).
 */
export interface JumpRow {
    id: string;
    /** Your own message, a system line or anything the badge never counts. */
    skip?: boolean;
    /** Server time in epoch ms, or NaN/undefined when unknown. */
    ms?: number;
    /** This row pings you (direct mention, role, @everyone, keyword). */
    mention?: boolean;
}

export function pickUnreadJumpTarget(
    /** Oldest first. */
    rows: ReadonlyArray<JumpRow>,
    opts: { unread: number; mentions: number; cursorMs?: number | null },
): string | null {
    const candidates = rows.filter(r => !r.skip);
    if (candidates.length === 0) return null;
    const wantAny = opts.unread > 0 || opts.mentions > 0;
    if (!wantAny) return null;

    let unreadSet: JumpRow[];
    const cursor = opts.cursorMs;
    if (typeof cursor === 'number' && Number.isFinite(cursor)) {
        // A row with no usable time counts (fail toward showing it), same as the badge.
        unreadSet = candidates.filter(r => !Number.isFinite(r.ms ?? NaN) || (r.ms as number) > cursor);
    } else {
        // No read cursor: the newest `unread` rows (at least as many as the pings).
        const n = Math.max(opts.unread, opts.mentions);
        unreadSet = candidates.slice(Math.max(0, candidates.length - n));
    }
    if (unreadSet.length === 0) return null;
    if (opts.mentions > 0) {
        const hit = unreadSet.find(r => r.mention);
        if (hit) return hit.id;
    }
    return unreadSet[0].id;
}
