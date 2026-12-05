import { describe, it, expect } from 'vitest';
import { computeMenuPlacement } from './anchoredPlacement';
import { filterOptions, nextMenuIndex, pillText, shouldSearch, toggleValue } from './menuNav';

const VP = { width: 1000, height: 720 };
const trig = (left: number, top: number, w = 120, h = 34) => ({ left, right: left + w, top, bottom: top + h });

describe('computeMenuPlacement (SPEC 2.2)', () => {
    it('opens below, 6px gap, left-aligned to the trigger', () => {
        const p = computeMenuPlacement(trig(100, 100), 200, VP);
        expect(p).toMatchObject({ openUp: false, top: 140, left: 100, maxHeight: 200 });
    });

    it('end-aligns: the menu right edge meets the trigger right edge', () => {
        const t = trig(800, 100, 120);
        const p = computeMenuPlacement(t, 200, VP, { align: 'end', contentWidth: 260 });
        expect(p.left + p.width).toBe(t.right);
        expect(p.width).toBe(260);
    });

    it('is at least as wide as the trigger and at most 340px', () => {
        expect(computeMenuPlacement(trig(100, 100, 400), 100, VP).width).toBe(340);
        expect(computeMenuPlacement(trig(100, 100, 150), 100, VP, { contentWidth: 100 }).width).toBe(150);
        expect(computeMenuPlacement(trig(100, 100, 100), 100, VP, { contentWidth: 999 }).width).toBe(340);
    });

    it('flips above when it does not fit below and above has more room', () => {
        const p = computeMenuPlacement(trig(100, 600), 300, VP);
        expect(p.openUp).toBe(true);
        expect(p.bottom).toBe(720 - 600 + 6);
        expect(p.maxHeight).toBe(300);
    });

    it('stays below when it does not fit anywhere but below has more room, and scrolls internally', () => {
        const p = computeMenuPlacement(trig(100, 40), 900, VP);
        expect(p.openUp).toBe(false);
        expect(p.maxHeight).toBeLessThanOrEqual(520);
        expect(p.top + p.maxHeight).toBeLessThanOrEqual(VP.height - 8);
    });

    it('caps the height at min(520, viewport - 16)', () => {
        expect(computeMenuPlacement(trig(100, 10), 2000, { width: 1000, height: 400 }).maxHeight).toBeLessThanOrEqual(384);
        expect(computeMenuPlacement(trig(100, 10), 2000, { width: 1000, height: 2000 }).maxHeight).toBe(520);
    });

    it('clamps 8px inside the window horizontally', () => {
        expect(computeMenuPlacement(trig(-50, 100), 100, VP).left).toBe(8);
        const p = computeMenuPlacement(trig(950, 100, 120), 100, VP, { contentWidth: 260 });
        expect(p.left + p.width).toBeLessThanOrEqual(VP.width - 8);
    });

    it('a window narrower than the menu shrinks the menu, never clips it', () => {
        const p = computeMenuPlacement(trig(10, 100), 100, { width: 300, height: 700 }, { contentWidth: 340 });
        expect(p.left).toBeGreaterThanOrEqual(8);
        expect(p.left + p.width).toBeLessThanOrEqual(292);
    });
});

describe('menu keyboard + filtering logic', () => {
    it('arrows wrap, Home/End jump, an empty list has no index', () => {
        expect(nextMenuIndex(-1, 'ArrowDown', 3)).toBe(0);
        expect(nextMenuIndex(-1, 'ArrowUp', 3)).toBe(2);
        expect(nextMenuIndex(2, 'ArrowDown', 3)).toBe(0);
        expect(nextMenuIndex(0, 'ArrowUp', 3)).toBe(2);
        expect(nextMenuIndex(1, 'Home', 3)).toBe(0);
        expect(nextMenuIndex(1, 'End', 3)).toBe(2);
        expect(nextMenuIndex(0, 'ArrowDown', 0)).toBe(-1);
    });

    it('searches at 8 or more options', () => {
        expect(shouldSearch(7)).toBe(false);
        expect(shouldSearch(8)).toBe(true);
    });

    const OPTS = [
        { value: 'a', label: 'Members', description: 'Joins, bans and kicks' },
        { value: 'b', label: 'Messages', keywords: 'purge pins' },
        { value: 'c', label: 'Roles' },
    ];
    it('filters on label, description and keywords, all words, case-insensitive', () => {
        expect(filterOptions(OPTS, '').map(o => o.value)).toEqual(['a', 'b', 'c']);
        expect(filterOptions(OPTS, 'MEM').map(o => o.value)).toEqual(['a']);
        expect(filterOptions(OPTS, 'bans kicks').map(o => o.value)).toEqual(['a']);
        expect(filterOptions(OPTS, 'purge').map(o => o.value)).toEqual(['b']);
        expect(filterOptions(OPTS, 'zzz')).toEqual([]);
    });

    it('toggles values and words the pill', () => {
        expect(toggleValue(['a'], 'b')).toEqual(['a', 'b']);
        expect(toggleValue(['a', 'b'], 'a')).toEqual(['b']);
        expect(pillText('Category', OPTS, [], 'categories')).toBe('Category');
        expect(pillText('Category', OPTS, ['c'], 'categories')).toBe('Roles');
        expect(pillText('Category', OPTS, ['a', 'c'], 'categories')).toBe('2 categories');
    });
});
