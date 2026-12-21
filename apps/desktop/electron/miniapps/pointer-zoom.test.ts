import { describe, expect, it } from 'vitest';
import { pressZoom } from './pointer-zoom';

describe('pressZoom: DIP to CSS px for the app-frame click signal', () => {
    it('is the page zoom', () => { expect(pressZoom({ getZoomFactor: () => 1.25 })).toBe(1.25); });
    it('is 1 at 100 %', () => { expect(pressZoom({ getZoomFactor: () => 1 })).toBe(1); });
    it.each([0, -1, NaN, Infinity])('falls back to 1 for %s', (z) => { expect(pressZoom({ getZoomFactor: () => z })).toBe(1); });
    it('falls back to 1 when the window is gone', () => { expect(pressZoom({ getZoomFactor: () => { throw new Error('destroyed'); } })).toBe(1); });
    it('a press at DIP 500 on a 125 % page is CSS 400', () => { expect(500 / pressZoom({ getZoomFactor: () => 1.25 })).toBe(400); });
});
