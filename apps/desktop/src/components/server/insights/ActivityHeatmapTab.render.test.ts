// @vitest-environment jsdom
/** The Insights page over the real contract: loading, the grid, words, keyboard, filters, the cache, and every error staying an error. */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
Element.prototype.scrollIntoView = function scrollIntoView() {};
window.matchMedia = ((q: string) => ({
    matches: false, media: q, onchange: null, addEventListener: () => {}, removeEventListener: () => {}, addListener: () => {}, removeListener: () => {}, dispatchEvent: () => false,
})) as unknown as typeof window.matchMedia;

const get = vi.fn();
vi.mock('axios', () => ({ default: { get: (...a: unknown[]) => get(...a), isCancel: () => false } }));

const { ActivityHeatmapTab } = await import('./ActivityHeatmapTab');
const { _clearHeatmapCache } = await import('./useActivityHeatmap');

const SID = '3d4e5f6a-7b8c-4d9e-8f0a-1b2c3d4e5f6a';
const GENERAL = '11111111-1111-4111-8111-111111111111';
const empty = () => Array.from({ length: 7 }, () => Array.from({ length: 24 }, () => null as number | null));
const busy = () => {
    const g = empty();
    g[4][20] = 140; g[4][21] = 100; g[1][9] = 12; g[2][14] = 30; g[5][15] = 45;
    for (let d = 0; d < 7; d++) for (const h of [12, 13, 18, 19]) g[d][h] = 20 + d;
    return g;
};
const body = (over: Record<string, unknown> = {}) => ({
    days: 28, tz: 'America/Chicago', channel_id: null, from: '2026-10-31T12:00:00.000Z', to: '2026-11-28T12:00:00.000Z', min_cell: 10,
    messages: busy(), joins: (() => { const j = empty(); j[5][15] = 12; return j; })(), channels_counted: 3, ...over,
});
const apiErr = (status: number, data: Record<string, unknown> = {}) => ({ response: { status, data } });

let heat: (params: Record<string, unknown>) => unknown;
let root: Root;
let host: HTMLDivElement;
const flush = async () => { for (let i = 0; i < 6; i++) await act(async () => { await Promise.resolve(); }); };
const heatCalls = () => get.mock.calls.filter(c => /insights\/activity-heatmap$/.test(String(c[0])));
const $ = (sel: string) => host.querySelector(sel) as HTMLElement | null;
const $$ = (sel: string) => Array.from(host.querySelectorAll(sel)) as HTMLElement[];

beforeEach(() => {
    _clearHeatmapCache();
    get.mockReset();
    heat = () => body();
    get.mockImplementation(async (url: string, cfg: { params?: Record<string, unknown> }) => {
        if (/insights\/activity-heatmap$/.test(url)) {
            const v = heat(cfg?.params ?? {});
            if (v && typeof v === 'object' && 'response' in (v as object)) throw v;
            return { data: v };
        }
        if (/\/channels$/.test(url)) return { data: [{ channel_id: GENERAL, name: 'general', kind: 'text' }, { channel_id: 'h1', name: 'Lounge', kind: 'huddle' }] };
        throw new Error('unexpected ' + url);
    });
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
});
afterEach(() => { act(() => root.unmount()); host.remove(); });

const mount = async (props: Record<string, unknown> = {}) => {
    await act(async () => { root.render(React.createElement(ActivityHeatmapTab, { server: { server_id: SID }, token: 't', timeZone: 'America/Chicago', hour12: true, ...props })); });
    await flush();
};

describe('ActivityHeatmapTab', () => {
    it('asks for 28 days in the viewer zone, then draws 7 x 24 cells with day and hour labels and the busiest stretch', async () => {
        await mount();
        expect(heatCalls()[0][1].params).toEqual({ days: 28, tz: 'America/Chicago' });
        expect(heatCalls()[0][1].headers).toEqual({ Authorization: 'Bearer t' });
        expect($$('[role=gridcell]')).toHaveLength(168);
        expect($$('[role=rowheader]').map(e => e.textContent)).toEqual(['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']);
        expect($$('.ihm-axis .ihm-hour').filter(e => e.textContent).map(e => e.textContent)).toEqual(['12a', '3a', '6a', '9a', '12p', '3p', '6p', '9p']);
        expect($('[data-testid=ihm-summary]')!.textContent).toContain('Fri 8–10 PM');
    });

    it('labels every cell for screen readers, never a number under 10, and shades the busiest cell at the top level', async () => {
        await mount();
        expect($('[data-testid=ihm-cell-4-20]')!.getAttribute('aria-label')).toBe('Friday 8–9 PM: 140 messages, busiest');
        expect($('[data-testid=ihm-cell-4-20]')!.dataset.level).toBe('4');
        expect($('[data-testid=ihm-cell-0-3]')!.getAttribute('aria-label')).toBe('Monday 3–4 AM: fewer than 10 messages, quiet');
        expect($('[data-testid=ihm-cell-0-3]')!.dataset.level).toBe('0');
    });

    it('a focused cell shows the tooltip; arrows move focus (roving tabindex, one tab stop)', async () => {
        await mount();
        expect($$('[role=gridcell][tabindex="0"]')).toHaveLength(1);
        const first = $('[data-testid=ihm-cell-0-0]')!;
        await act(async () => { first.focus(); });
        expect($('[data-testid=ihm-tip]')!.textContent).toContain('Monday 12–1 AM');
        await act(async () => { first.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true })); });
        expect(document.activeElement).toBe($('[data-testid=ihm-cell-0-1]'));
        expect($('[data-testid=ihm-tip]')!.textContent).toContain('Monday 1–2 AM');
        await act(async () => { (document.activeElement as HTMLElement).dispatchEvent(new KeyboardEvent('keydown', { key: 'PageDown', bubbles: true })); });
        expect(document.activeElement).toBe($('[data-testid=ihm-cell-6-1]'));
        expect($$('[role=gridcell][tabindex="0"]')).toHaveLength(1);
    });

    it('suggests the quiet stretch as coverage copy (no automation)', async () => {
        await mount();
        const q = $('[data-testid=ihm-quiet]')!;
        expect(q.textContent).toMatch(/Quietest: .+ most days/);
        expect(q.textContent).toMatch(/slowmode or a lockdown plan/);
        expect(q.querySelector('button')).toBeNull();
    });

    it('a range change refetches; going back to a range already seen is served from the session cache', async () => {
        await mount();
        await act(async () => { $$('.seg button').find(b => b.textContent === '7 days')!.click(); });
        await flush();
        expect(heatCalls().at(-1)![1].params).toMatchObject({ days: 7 });
        const n = heatCalls().length;
        await act(async () => { $$('.seg button').find(b => b.textContent === '28 days')!.click(); });
        await flush();
        expect(heatCalls()).toHaveLength(n);
        expect($$('[role=gridcell]')).toHaveLength(168);
    });

    it('New members shows the joins grid', async () => {
        await mount();
        await act(async () => { $$('.seg button').find(b => b.textContent === 'New members')!.click(); });
        // One exact cell: every exact value shades alike (level 3, "busy"); the rest are the low bucket.
        expect($('[data-testid=ihm-cell-5-15]')!.getAttribute('aria-label')).toBe('Saturday 3–4 PM: 12 new members, busy');
        expect($('[data-testid=ihm-quiet]')).toBeNull();
        expect($('[data-testid=ihm-foot]')!.textContent).toMatch(/when members joined/);
    });

    it('a channel filter sends channel_id, hides New members (joins are server-wide) and lists text channels only', async () => {
        await mount();
        await act(async () => { ($('button[aria-label="Channel"]') as HTMLButtonElement).click(); });
        await flush();
        const opts = Array.from(document.querySelectorAll('[role=option]')).map(o => o.textContent);
        expect(opts).toContain('# general');
        expect(opts.some(o => o?.includes('Lounge'))).toBe(false);
        heat = (p) => body({ channel_id: p.channel_id, joins: null, channels_counted: 1 });
        await act(async () => { (Array.from(document.querySelectorAll('[role=option]')).find(o => o.textContent === '# general') as HTMLElement).click(); });
        // ClSelect commits the pick when its menu closes (~170 ms later).
        await act(async () => { await new Promise(r => setTimeout(r, 260)); });
        await flush();
        expect(heatCalls().at(-1)![1].params).toEqual({ days: 28, tz: 'America/Chicago', channel_id: GENERAL });
        expect($$('.seg button').some(b => b.textContent === 'New members')).toBe(false);
        expect($('[data-testid=ihm-foot]')!.textContent).toContain('(1 channel)');
    });

    it('an error is an error: an alert with Retry and NO grid (never a chart of zeros); Retry recovers', async () => {
        heat = () => apiErr(500);
        await mount();
        expect($('[data-testid=ihm-error]')!.textContent).toContain('Insights did not load.');
        expect($('[role=alert]')).not.toBeNull();
        expect($$('[role=gridcell]')).toHaveLength(0);
        expect($('[data-testid=ihm-summary]')).toBeNull();
        expect($('[data-testid=ihm-empty]')).toBeNull();
        heat = () => body();
        await act(async () => { $$('button').find(b => b.textContent?.includes('Retry'))!.click(); });
        await flush();
        expect($$('[role=gridcell]')).toHaveLength(168);
    });

    it('a malformed answer is shown as an error, not as an empty chart', async () => {
        heat = () => body({ messages: [[1, 2, 3]] });
        await mount();
        expect($('[data-testid=ihm-error]')).not.toBeNull();
        expect($$('[role=gridcell]')).toHaveLength(0);
    });

    it.each([
        [403, {}, /View audit log/],
        [429, {}, /Too many requests/],
        [503, { code: 'INSIGHTS_TIMEOUT' }, /shorter range/],
    ])('a %s says why', async (status, data, re) => {
        heat = () => apiErr(status, data);
        await mount();
        expect($('[data-testid=ihm-error]')!.textContent).toMatch(re);
    });

    it('all-low is the empty state: says so, draws quiet cells, offers no busiest or quiet copy', async () => {
        heat = () => body({ messages: empty() });
        await mount();
        expect($('[data-testid=ihm-empty]')!.textContent).toMatch(/Not enough messages/);
        expect($$('[role=gridcell]').every(c => c.dataset.level === '0')).toBe(true);
        expect($('[data-testid=ihm-summary]')).toBeNull();
        expect($('[data-testid=ihm-quiet]')).toBeNull();
    });

    it('a zone the server does not know retries ONCE in UTC and says so', async () => {
        heat = (p) => (p.tz === 'UTC' ? body({ tz: 'UTC' }) : apiErr(400, { code: 'UNKNOWN_TIME_ZONE' }));
        await mount({ timeZone: 'Antarctica/Troll' });
        expect(heatCalls().map(c => c[1].params.tz)).toEqual(['Antarctica/Troll', 'UTC']);
        expect($('[data-testid=ihm-tz-fallback]')!.textContent).toContain('UTC');
        expect($$('[role=gridcell]')).toHaveLength(168);
    });

    it('shows a loading grid (no numbers) until the first answer arrives', async () => {
        let release!: (v: unknown) => void;
        heat = () => new Promise(r => { release = r; });
        get.mockImplementation(async (url: string) => {
            if (/insights/.test(url)) return { data: await (heat({}) as Promise<unknown>) };
            return { data: [] };
        });
        await mount();
        expect($('[data-testid=ihm-loading]')).not.toBeNull();
        expect($$('[role=gridcell]')).toHaveLength(0);
        await act(async () => { release(body()); });
        await flush();
        expect($('[data-testid=ihm-loading]')).toBeNull();
        expect($$('[role=gridcell]')).toHaveLength(168);
    });
});
