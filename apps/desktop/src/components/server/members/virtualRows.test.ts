import { describe, expect, it } from 'vitest';
import { scrollTopFor, visibleRange } from './virtualRows';

const H = 56;

describe('visibleRange', () => {
    it('an empty list (or a zero row height) mounts nothing', () => {
        expect(visibleRange(0, 600, H, 0)).toEqual({ start: 0, end: 0, padTop: 0, padBottom: 0 });
        expect(visibleRange(0, 600, 0, 10)).toEqual({ start: 0, end: 0, padTop: 0, padBottom: 0 });
    });
    it('at the top: the rows in view plus overscan below, no space above', () => {
        const r = visibleRange(0, 560, H, 2431, 6);
        expect(r.start).toBe(0);
        expect(r.end).toBe(0 + 11 + 6); // ceil(560/56)+1 in view, plus 6
        expect(r.padTop).toBe(0);
    });
    it('in the middle: overscan both sides, and the spacers keep the full scroll height', () => {
        const count = 2431;
        const r = visibleRange(56 * 1200 + 20, 560, H, count, 6);
        expect(r.start).toBe(1200 - 6);
        expect(r.end).toBe(1200 + 11 + 6);
        expect(r.padTop + (r.end - r.start) * H + r.padBottom).toBe(count * H);
        expect(r.end - r.start).toBeLessThan(40);
    });
    it('at the bottom: clamped to the list; a short list mounts every row', () => {
        const count = 100;
        const r = visibleRange(count * H - 560, 560, H, count, 6);
        expect(r.end).toBe(count);
        expect(r.padBottom).toBe(0);
        expect(visibleRange(0, 900, H, 5)).toEqual({ start: 0, end: 5, padTop: 0, padBottom: 0 });
    });
    it('a scrollTop past the end (list just shrank) still mounts the last rows, never an empty window', () => {
        const r = visibleRange(56 * 5000, 560, H, 50, 6);
        expect(r.start).toBe(49);
        expect(r.end).toBe(50);
        expect(r.padTop + (r.end - r.start) * H + r.padBottom).toBe(50 * H);
    });
    it('a negative scrollTop (elastic overscroll) reads as the top', () => {
        expect(visibleRange(-80, 560, H, 100).start).toBe(0);
    });
});

describe('scrollTopFor (keyboard focus keeps the row in view)', () => {
    it('leaves the scroll alone when the row is already fully visible', () => {
        expect(scrollTopFor(3, H, 0, 560)).toBe(0);
        expect(scrollTopFor(12, H, 200, 560)).toBe(200);
    });
    it('scrolls up so a row above sits at the top', () => {
        expect(scrollTopFor(2, H, 500, 560)).toBe(2 * H);
    });
    it('scrolls down so a row below sits at the bottom', () => {
        expect(scrollTopFor(20, H, 0, 560)).toBe(21 * H - 560);
    });
    it('accounts for a sticky header above the rows', () => {
        // Row 0 sits under a 40px header: scrolled to 100, it is hidden, so go back to 0.
        expect(scrollTopFor(0, H, 100, 560, 40)).toBe(0);
        // Row 5's top is 40 + 280 = 320; at scroll 300 it is hidden behind the header (300 + 40 > 320), so scroll to 280.
        expect(scrollTopFor(5, H, 300, 560, 40)).toBe(280);
    });
});
