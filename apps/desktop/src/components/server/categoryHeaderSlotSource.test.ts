/**
 * Source guard (owner, 2026-11-18): a divider category's rules must fill the
 * header row at once after a click. Nothing on the heading, its rules or the
 * "+" / "..." slot may animate a layout property, and no header slot may be
 * revealed by plain `focus-within` (a mouse click leaves the role=button row
 * focused, which kept the slot - and the short rule - until focus moved).
 */
import { describe, expect, it } from 'vitest';
import { CATEGORY_HEADER_ACTIONS_CLASS } from './categoryHeadingStyle';
import { readEn } from '../../test-support/enSource';

const read = (f: string) => readEn(new URL(`./${f}`, import.meta.url));
const LAYOUT_TRANSITION = /transition-(all|width|size|spacing|\[)|transition:\s*(all|width|flex)|transition-property:[^;]*(width|flex|max)/;

describe('category header action slot and divider rules', () => {
    it('the heading, divider visual and slot class define no layout transition', () => {
        for (const f of ['CategoryHeading.tsx', 'categoryHeadingStyle.ts']) expect(read(f), f).not.toMatch(LAYOUT_TRANSITION);
        // ChannelDividerVisual (above DividerHitArea) draws the rules.
        const divider = read('ChannelDividerRow.tsx').split('export const DIVIDER_HIT_MIN_PX')[0];
        expect(divider).not.toMatch(LAYOUT_TRANSITION);
    });

    it('the slot is revealed by hover or :focus-visible only, never focus-within', () => {
        const cls = CATEGORY_HEADER_ACTIONS_CLASS;
        // The row itself is the focus target (group-focus-visible); has() only sees descendants.
        expect(cls.split(/\s+/)).toEqual(expect.arrayContaining(['hidden', 'group-hover:flex', 'group-focus-visible:flex', 'group-has-[:focus-visible]:flex', 'group-focus-visible:opacity-100']));
        expect(cls).not.toMatch(/focus-within/);
    });

    it('the list uses the shared slot class (an older copy kept the space, with transition-all)', () => {
        const src = read('ServerChannelList.tsx');
        expect(src).toContain('CATEGORY_HEADER_ACTIONS_CLASS');
        expect(src).not.toMatch(/opacity-0 group-hover:opacity-100 flex items-center gap-0\.5 transition-all/);
    });
});
