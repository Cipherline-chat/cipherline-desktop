/**
 * Which mounted rows of the chat feed can be un-mounted because they are far from the reader. Pure: geometry in,
 * ids out, so the rule is testable without a browser (ChatPane measures the rows and applies the result).
 *
 * Geometry is each row's top/bottom in px relative to the feed viewport's top edge (negative = above the viewport).
 * A row is dropped only once it is more than TRIGGER viewport heights away, and the rows kept reach KEEP viewport
 * heights past the edge: so a trim leaves a margin the reader needs several screens of scrolling to use up, and a
 * reader scrolling back toward a trimmed edge meets the page-by-page extension long before the edge itself.
 */
export interface RowBox { id: string; top: number; bottom: number }

export const FEED_KEEP_VIEWPORTS = 2;
export const FEED_TRIGGER_VIEWPORTS = 3;
/** Not worth trimming a window this small. */
export const FEED_MIN_MOUNTED_ROWS = 60;

export function feedTrims(rows: ReadonlyArray<RowBox>, viewportHeight: number): { aboveId: string | null; belowId: string | null } {
    const none = { aboveId: null, belowId: null };
    if (rows.length < FEED_MIN_MOUNTED_ROWS || viewportHeight <= 0) return none;
    const keep = FEED_KEEP_VIEWPORTS * viewportHeight;
    const trigger = FEED_TRIGGER_VIEWPORTS * viewportHeight;
    let aboveId: string | null = null;
    let belowId: string | null = null;
    // Above: something is gone far enough (bottom edge more than `trigger` above); the window then starts at the
    // first row whose bottom is within `keep` of the viewport top.
    if (rows[0].bottom < -trigger) {
        const first = rows.find(r => r.bottom >= -keep);
        if (first && first.id !== rows[0].id) aboveId = first.id;
    }
    // Below: the last row sits more than `trigger` under the viewport; the window ends at the last row whose top is
    // within `keep` of the viewport bottom.
    if (rows[rows.length - 1].top > viewportHeight + trigger) {
        let last: RowBox | null = null;
        for (const r of rows) { if (r.top <= viewportHeight + keep) last = r; else break; }
        if (last && last.id !== rows[rows.length - 1].id) belowId = last.id;
    }
    return { aboveId, belowId };
}

/**
 * The reader is close to the end of a bounded window: time to mount another page below. `distanceBelow` is the
 * mounted content under the viewport. One screen, less than the two a trim keeps, so a trim never asks for more
 * rows straight away (no extend / trim ping-pong).
 */
export function needsMoreBelow(distanceBelow: number, viewportHeight: number): boolean {
    return distanceBelow < viewportHeight;
}

/**
 * Idle warm-up (speed, 2026-12-18): a history page takes one 120-420 ms block to mount on a slow PC (4x CPU), and
 * mounting it only when the reader reaches the edge put that block right in the middle of their scroll. Once the
 * reader has paused within this many screens of the window's edge, the next page is mounted in idle time instead,
 * so it is already there when they scroll on. Below FEED_KEEP_VIEWPORTS on purpose: a trim always leaves more than
 * KEEP screens past the reader, so the page a warm-up adds is never trimmed and asked for again (no idle loop).
 */
export const FEED_WARM_VIEWPORTS = 1.5;
/** How long the feed must be still before a warm-up may run: a reader mid-flick keeps the page for the edge. */
export const FEED_WARM_QUIET_MS = 160;

export function shouldWarm(distanceToEdge: number, viewportHeight: number): boolean {
    return viewportHeight > 0 && distanceToEdge < FEED_WARM_VIEWPORTS * viewportHeight;
}

/**
 * Releasing far rows is a long block on a slow PC too (a commit that deletes a page of rich rows, plus the re-render),
 * so it waits for the reader's next pause like the warm-up does. A reader who never pauses still gets them released
 * once the window holds this many rows (7 pages), so the window stays bounded.
 */
export const FEED_TRIM_DEFER_MAX_ROWS = 140;

export function deferTrim(msSinceReaderScroll: number, mountedRows: number): boolean {
    return msSinceReaderScroll < FEED_WARM_QUIET_MS && mountedRows < FEED_TRIM_DEFER_MAX_ROWS;
}
