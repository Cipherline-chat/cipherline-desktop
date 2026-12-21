import { useCallback, useMemo, useState } from 'react';

const PAGE_SIZE = 20;

interface PagedRow {
    id?: string;
    timestamp?: string | number;
}

const tsOf = (m: PagedRow | undefined): number => {
    const v = m?.timestamp;
    return typeof v === 'number' ? v : Date.parse(v ?? '');
};

/**
 * Paginated view over a conversation's in-memory message array: the rows from
 * an ANCHOR row to the end. `loadMore()` moves the anchor PAGE_SIZE rows
 * earlier; switching conversations (`resetKey`) clears it.
 *
 * Anchored by row identity, not by a count from the end. A count-based tail
 * window broke as soon as rows could arrive in the MIDDLE of the array (server
 * history pages, the page around a jumped-to message, server-saved messages
 * loaded by id): inserting N rows inside the window silently pushed N rows off
 * its top, under the reader. Anchored, rows inserted after the anchor simply
 * appear; rows inserted before it stay out of the DOM until scrolled to, so a
 * background prefetch above the window cannot move the viewport either.
 *
 * Until the first `loadMore()` (anchor null) the window is the newest
 * PAGE_SIZE rows and follows new messages, exactly as before.
 *
 * Generic over the row shape; rows are matched by `id` and `timestamp`.
 */
export function useMessagePagination<T>(allMessages: T[], resetKey: string | null | undefined) {
    // The anchor is stored WITH the conversation it belongs to, so switching
    // conversations resets the window by derivation — no reset effect (and no
    // extra render through a stale window) needed.
    const [anchorState, setAnchorState] = useState<{ key: string | null | undefined; anchor: { id: string; ts: number } } | null>(null);
    const anchor = anchorState && anchorState.key === resetKey ? anchorState.anchor : null;
    const setAnchor = useCallback(
        (a: { id: string; ts: number }) => setAnchorState({ key: resetKey, anchor: a }),
        [resetKey],
    );

    // The window's END, same idea: null = the newest row (follows new messages);
    // otherwise the last mounted row, by identity. Set only while the reader is
    // far above the newest message, so rows nobody can see are not kept mounted
    // (after a jump to an old message, or a long read up the history).
    const [endState, setEndState] = useState<{ key: string | null | undefined; anchor: { id: string; ts: number } } | null>(null);
    const endAnchor = endState && endState.key === resetKey ? endState.anchor : null;

    const rows = allMessages as unknown as PagedRow[];
    const total = rows.length;

    const startIdx = useMemo(() => windowStart(rows, anchor), [rows, anchor]);
    const endIdx = useMemo(() => windowEnd(rows, endAnchor, startIdx), [rows, endAnchor, startIdx]);

    const hasMore = startIdx > 0;
    const hasNewer = endIdx < total;

    const setEndAt = useCallback((idx: number) => {
        // The last row (or past it) is simply "follow the tail" again.
        if (idx >= rows.length - 1) { setEndState(prev => (prev ? null : prev)); return; }
        const r = rows[idx];
        if (r && typeof r.id === 'string') setEndState({ key: resetKey, anchor: { id: r.id, ts: tsOf(r) } });
    }, [rows, resetKey]);

    /** Mount one more page below the window (the reader is nearing its end). */
    const loadNewer = useCallback(() => {
        setEndAt(endIdx - 1 + PAGE_SIZE);
    }, [setEndAt, endIdx]);

    /** Stop mounting rows below `msgId` (they are far under the reader). */
    const trimBelow = useCallback((msgId: string) => {
        const i = rows.findIndex(m => m?.id === msgId);
        if (i !== -1 && i < endIdx - 1) setEndAt(i);
    }, [rows, endIdx, setEndAt]);

    /** Drop only the end bound (the reader is following the newest rows again). */
    const releaseEnd = useCallback(() => {
        setEndState(prev => (prev ? null : prev));
    }, []);

    const anchorAt = useCallback((idx: number) => {
        const r = rows[idx];
        if (r && typeof r.id === 'string') setAnchor({ id: r.id, ts: tsOf(r) });
    }, [rows, setAnchor]);

    /** Stop mounting rows above `msgId` (they are far above the reader). The caller re-holds the reader's row. */
    const trimAbove = useCallback((msgId: string) => {
        const i = rows.findIndex(m => m?.id === msgId);
        if (i > startIdx) anchorAt(i);
    }, [rows, startIdx, anchorAt]);

    const loadMore = useCallback(() => {
        anchorAt(Math.max(0, startIdx - PAGE_SIZE));
    }, [anchorAt, startIdx]);

    /**
     * Widens the window just enough to include the message with the given id.
     * Returns true if the id was found in allMessages, false otherwise.
     * Used by jump-to-reply so we don't have to call loadMore() in a loop.
     */
    const ensureVisible = useCallback((msgId: string) => {
        const idx = rows.findIndex(m => m?.id === msgId);
        if (idx === -1) return false;
        // A page of headroom ABOVE the target. Anchoring on the target itself
        // made it the first row, so centring it scrolled to the very top, the
        // feed's scroll-to-top "load earlier" fired mid-jump, and the prepend
        // left the reader ~a page above the message (owner, 2026-11-16: a far
        // pinned-message jump "doesn't take you to the message first try").
        if (idx < startIdx) anchorAt(Math.max(0, idx - PAGE_SIZE));
        // A target outside the window: two pages of room below it, not every row to the newest (a far jump used
        // to mount the whole history between the target and now).
        if (idx < startIdx || idx >= endIdx) setEndAt(idx + 2 * PAGE_SIZE);
        return true;
    }, [rows, startIdx, endIdx, anchorAt, setEndAt]);

    /**
     * Stop the default window from following new messages: anchor it on its
     * current first row. The reader scrolled up to read, so a new message at
     * the end must not push the oldest row off the top of the window under
     * them (each one used to drop a row above the reader and shift the feed).
     * A no-op once the window is anchored (after a loadMore / ensureVisible).
     */
    const freeze = useCallback(() => {
        if (!anchor) anchorAt(startIdx);
    }, [anchor, anchorAt, startIdx]);

    /**
     * Drop the anchor: the window goes back to the newest PAGE_SIZE rows and
     * follows new messages again. Called once the reader has been back at the
     * bottom for a moment, so a channel scrolled through a long history does
     * not keep every row it ever loaded mounted (the DOM only used to grow).
     * A no-op while no anchor is set.
     */
    const release = useCallback(() => {
        setAnchorState(prev => (prev ? null : prev));
        setEndState(prev => (prev ? null : prev));
    }, []);

    const displayed = useMemo(
        () => (startIdx === 0 && endIdx === total ? allMessages : allMessages.slice(startIdx, endIdx)),
        [allMessages, startIdx, endIdx, total],
    );

    /** How many rows are in the window — `total - hiddenAbove`. */
    const visibleCount = total - startIdx;

    return { displayed, hasMore, hasNewer, loadMore, loadNewer, trimAbove, trimBelow, releaseEnd, ensureVisible, freeze, release, visibleCount, hiddenAbove: startIdx, hiddenBelow: total - endIdx, startIdx, endIdx };
}

/**
 * Index of the first displayed row. Pure (the hook's whole windowing rule).
 * No anchor → the newest PAGE_SIZE rows. A vanished anchor row → the first
 * row at/after its timestamp, never fewer than PAGE_SIZE rows shown.
 */
export function windowStart(rows: ReadonlyArray<PagedRow>, anchor: { id: string; ts: number } | null): number {
    const tail = Math.max(0, rows.length - PAGE_SIZE);
    if (!anchor) return tail;
    const exact = rows.findIndex(m => m?.id === anchor.id);
    if (exact !== -1) return exact;
    const byTime = rows.findIndex(m => tsOf(m) >= anchor.ts);
    return byTime === -1 ? tail : Math.min(byTime, tail);
}

/**
 * One past the index of the last displayed row. Pure. No end anchor → every row to
 * the newest. A vanished anchor row → the last row at/before its timestamp. Never
 * fewer than PAGE_SIZE rows from `startIdx` (or to the end, if fewer exist).
 */
export function windowEnd(rows: ReadonlyArray<PagedRow>, endAnchor: { id: string; ts: number } | null, startIdx: number): number {
    const total = rows.length;
    if (!endAnchor) return total;
    let end = rows.findIndex(m => m?.id === endAnchor.id) + 1;
    if (end === 0) {
        end = 0;
        for (let i = 0; i < total; i++) { if (tsOf(rows[i]) <= endAnchor.ts) end = i + 1; else break; }
        if (end === 0) end = total;
    }
    return Math.min(total, Math.max(end, startIdx + PAGE_SIZE));
}

export const MESSAGE_PAGE_SIZE = PAGE_SIZE;

/** Mounted rows past which a reader who is back at the bottom gets the window trimmed (see `release`). */
export const TRIM_ABOVE_ROWS = 3 * PAGE_SIZE;
