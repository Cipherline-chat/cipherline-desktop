import { describe, it, expect } from 'vitest';
import { planWindowStarve, WINDOW_STARVE_SHARER_TEXT, windowStarveEventDetails } from './windowShareStarve';
import type { WindowGeometry } from './windowShareFallback';

const screen = { sourceId: 'screen:0:0', rect: { x: 0, y: 0, width: 1920, height: 1080 } };
const win = (o: Partial<NonNullable<WindowGeometry['window']>>): WindowGeometry => ({
    screens: [screen],
    window: { exists: true, visible: true, minimized: false, cloaked: false, frame: { x: 0, y: 0, width: 1920, height: 1080 }, ...o },
});

describe('planWindowStarve', () => {
    it('minimized game: no screen offer (its monitor shows other things)', () => {
        expect(planWindowStarve(win({ minimized: true }))).toEqual({ kind: 'minimized', offerScreenId: null });
    });
    it('cloaked window: no offer', () => {
        expect(planWindowStarve(win({ cloaked: true })).offerScreenId).toBeNull();
    });
    it('visible but starved: offers the window\'s monitor', () => {
        expect(planWindowStarve(win({}))).toEqual({ kind: 'bypassed', offerScreenId: 'screen:0:0' });
    });
    it('unknown geometry: unknown, no crash', () => {
        expect(planWindowStarve(null).kind).toBe('unknown');
    });
    it('has copy for every kind and logs no titles', () => {
        for (const k of ['minimized', 'cloaked', 'bypassed', 'unknown'] as const) expect(WINDOW_STARVE_SHARER_TEXT[k].length).toBeGreaterThan(20);
        expect(Object.keys(windowStarveEventDetails('shown', planWindowStarve(null), true)).sort()).toEqual(['fg_full', 'kind', 'offer', 'phase']);
    });
});
