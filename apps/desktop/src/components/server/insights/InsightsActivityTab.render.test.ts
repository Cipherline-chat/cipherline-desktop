// @vitest-environment jsdom
/** Server Settings → "Insights & activity" (owner 2026-12-06: Insights and the leaderboard settings are one page). The switch
 *  shows only when the viewer can use both halves; a viewer with one half gets that half alone, whatever view was asked for. */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
window.matchMedia = ((q: string) => ({
    matches: false, media: q, onchange: null, addEventListener: () => {}, removeEventListener: () => {}, addListener: () => {}, removeListener: () => {}, dispatchEvent: () => false,
})) as unknown as typeof window.matchMedia;

vi.mock('./ActivityHeatmapTab', () => ({ ActivityHeatmapTab: () => React.createElement('div', { 'data-testid': 'stub-heatmap' }) }));
vi.mock('../community/LeaderboardSettingsTab', () => ({
    LeaderboardSettingsTab: (p: { embedded?: boolean }) => React.createElement('div', { 'data-testid': 'stub-leaderboard', 'data-embedded': String(!!p.embedded) }),
}));

const { InsightsActivityTab } = await import('./InsightsActivityTab');
type View = 'activity' | 'leaderboard';

let root: Root;
let host: HTMLDivElement;
beforeEach(() => { host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host); });
afterEach(() => { act(() => root.unmount()); host.remove(); });

const q = (sel: string) => document.querySelector<HTMLElement>(sel);
function mount(sections: { activity: boolean; leaderboard: boolean }, view: View, onViewChange = vi.fn()) {
    act(() => {
        root.render(React.createElement(InsightsActivityTab, {
            server: { server_id: 's1', name: 'G' }, token: 't', myPermissions: 0n, sections, view, onViewChange,
        }));
    });
    return onViewChange;
}

describe('Insights & activity page', () => {
    it('with both halves: a switch, the chosen view, and the leaderboard drawn without its own header', () => {
        mount({ activity: true, leaderboard: true }, 'activity');
        expect(q('[data-testid=insights-switch]')).not.toBeNull();
        expect(q('[data-testid=stub-heatmap]')).not.toBeNull();
        expect(q('[data-testid=stub-leaderboard]')).toBeNull();
        mount({ activity: true, leaderboard: true }, 'leaderboard');
        expect(q('[data-testid=stub-leaderboard]')?.dataset.embedded).toBe('true');
        expect(q('[data-testid=stub-heatmap]')).toBeNull();
    });

    it('clicking the other side of the switch asks for that view', () => {
        const onChange = mount({ activity: true, leaderboard: true }, 'activity');
        const btn = Array.from(document.querySelectorAll('button')).find(b => b.textContent === 'Leaderboard & levels')!;
        act(() => { btn.click(); });
        expect(onChange).toHaveBeenCalledWith('leaderboard');
    });

    it('a manager without View audit log gets only the leaderboard, with no switch', () => {
        mount({ activity: false, leaderboard: true }, 'activity');
        expect(q('[data-testid=insights-switch]')).toBeNull();
        expect(q('[data-testid=stub-leaderboard]')).not.toBeNull();
        expect(q('[data-testid=stub-heatmap]')).toBeNull();
    });

    it('an auditor without Manage server gets only the activity chart, even when the leaderboard was asked for', () => {
        mount({ activity: true, leaderboard: false }, 'leaderboard');
        expect(q('[data-testid=insights-switch]')).toBeNull();
        expect(q('[data-testid=stub-heatmap]')).not.toBeNull();
        expect(q('[data-testid=stub-leaderboard]')).toBeNull();
    });
});
