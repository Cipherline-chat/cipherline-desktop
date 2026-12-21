import { describe, it, expect } from 'vitest';
import { feedTrims, needsMoreBelow, shouldWarm, deferTrim, FEED_MIN_MOUNTED_ROWS, FEED_KEEP_VIEWPORTS, FEED_WARM_VIEWPORTS, FEED_WARM_QUIET_MS, FEED_TRIM_DEFER_MAX_ROWS } from './feedWindow';

const H = 800;
/** n rows of `h` px, the first one's top at `y0` (viewport-relative). */
const col = (n: number, h: number, y0: number) => Array.from({ length: n }, (_, i) => ({ id: `r${i}`, top: y0 + i * h, bottom: y0 + (i + 1) * h }));

describe('feedTrims', () => {
    it('a small window is left alone', () => {
        expect(feedTrims(col(FEED_MIN_MOUNTED_ROWS - 1, 100, -20000), H)).toEqual({ aboveId: null, belowId: null });
    });
    it('reader in the middle of a long window: both far ends go, two screens are kept each side', () => {
        const rows = col(400, 100, -20000);                    // rows span -20000 .. 20000
        const { aboveId, belowId } = feedTrims(rows, H);
        const above = rows.find(r => r.id === aboveId)!; const below = rows.find(r => r.id === belowId)!;
        expect(above.bottom).toBeGreaterThanOrEqual(-2 * H);   // kept rows reach 2 screens above...
        expect(rows[rows.indexOf(above) - 1].bottom).toBeLessThan(-2 * H); // ...and not a row more
        expect(below.top).toBeLessThanOrEqual(H + 2 * H);
        expect(rows[rows.indexOf(below) + 1].top).toBeGreaterThan(H + 2 * H);
    });
    it('hysteresis: nothing drops until the far end is 3 screens away', () => {
        // first row's bottom is exactly 2.9 screens above, last row's top 2.9 screens below
        const rows = col(100, 100, -2.9 * H - 100);
        expect(feedTrims(rows, H).aboveId).toBeNull();
        const near = col(100, 100, -(100 * 100) + H + 2.9 * H - 100 + 100 - 100);
        expect(feedTrims(near, H).belowId).toBeNull();
    });
    it('reader at the top of the window: only the bottom trims', () => {
        const r = feedTrims(col(300, 100, 0), H);
        expect(r.aboveId).toBeNull(); expect(r.belowId).not.toBeNull();
    });
    it('never names the first/last row itself (nothing to drop)', () => {
        const rows = col(80, 100, -4000);
        const r = feedTrims(rows, H);
        expect(r.aboveId).not.toBe('r0'); expect(r.belowId).not.toBe('r79');
    });
});

describe('needsMoreBelow', () => {
    it('extends within one screen of the window end, never inside what a trim keeps', () => {
        expect(needsMoreBelow(H - 1, H)).toBe(true);
        expect(needsMoreBelow(H + 1, H)).toBe(false);
        expect(needsMoreBelow(2 * H, H)).toBe(false);
    });
});

describe('shouldWarm (idle warm-up of the next page)', () => {
    it('warms within 1.5 screens of the edge, not beyond', () => {
        expect(shouldWarm(1.5 * H - 1, H)).toBe(true);
        expect(shouldWarm(1.5 * H, H)).toBe(false);
        expect(shouldWarm(0, 0)).toBe(false);
    });
    it('a trim right after a warm-up never re-arms it (no idle mount / trim loop)', () => {
        expect(FEED_WARM_VIEWPORTS).toBeLessThan(FEED_KEEP_VIEWPORTS);
        // Reader with a long window above: the trim keeps rows reaching 2 screens up; the kept window's first row
        // starts where a dropped row ended, so it is MORE than 2 screens above the viewport.
        const rows = col(400, 100, -30000);
        const { aboveId } = feedTrims(rows, H);
        const kept = rows.slice(rows.findIndex(r => r.id === aboveId));
        expect(shouldWarm(-kept[0].top, H)).toBe(false);
    });
});

describe('deferTrim', () => {
    it('waits for a pause while the reader is scrolling', () => {
        expect(deferTrim(0, 80)).toBe(true);
        expect(deferTrim(FEED_WARM_QUIET_MS - 1, 80)).toBe(true);
        expect(deferTrim(FEED_WARM_QUIET_MS, 80)).toBe(false);
    });
    it('a reader who never pauses still gets far rows released once the window is big', () => {
        expect(deferTrim(0, FEED_TRIM_DEFER_MAX_ROWS - 1)).toBe(true);
        expect(deferTrim(0, FEED_TRIM_DEFER_MAX_ROWS)).toBe(false);
        expect(FEED_TRIM_DEFER_MAX_ROWS).toBeGreaterThan(FEED_MIN_MOUNTED_ROWS);
    });
});
