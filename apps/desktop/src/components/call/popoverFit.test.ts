import { describe, expect, it } from 'vitest';
import { popoverFitTop } from './popoverFit';

describe('popoverFitTop', () => {
    it('leaves a menu that fits where it is', () => { expect(popoverFitTop(100, 300, 720)).toBe(100); });
    it('moves a menu taller than the 320 px guess up so its last row is on screen (report 53fc93f1)', () => {
        // avatar near the bottom of a 720 px window: top 520, real menu 460 px tall
        expect(popoverFitTop(520, 460, 720)).toBe(244);
        expect(244 + 460).toBeLessThanOrEqual(720 - 16);
    });
    it('a menu taller than the window starts at the margin (and scrolls)', () => { expect(popoverFitTop(300, 900, 720)).toBe(16); });
    it('a not-yet-measured menu (height 0) is untouched', () => { expect(popoverFitTop(520, 0, 720)).toBe(520); });
});
