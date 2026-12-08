// @vitest-environment jsdom
/** Server Settings → "Leaderboard & levels" (2026-12-06): the page reads automation-settings and shows the three cards in order; the
 *  leaderboard card previews the top three from the member route; states for limited, pending and a failed read. */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { Permissions } from '@cipherline/shared';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
Element.prototype.scrollIntoView = function scrollIntoView() {};
window.matchMedia = ((q: string) => ({
    matches: true, media: q, onchange: null, addEventListener: () => {}, removeEventListener: () => {}, addListener: () => {}, removeListener: () => {}, dispatchEvent: () => false,
})) as unknown as typeof window.matchMedia;

const get = vi.fn();
const put = vi.fn();
vi.mock('axios', () => ({ default: { get: (...a: unknown[]) => get(...a), put: (...a: unknown[]) => put(...a), post: vi.fn(), delete: vi.fn(), isCancel: () => false } }));
vi.mock('../../../contexts/ToastContext', () => ({ useToast: () => ({ push: vi.fn() }) }));

const { LeaderboardSettingsTab } = await import('./LeaderboardSettingsTab');

const SID = '3d4e5f6a-7b8c-4d9e-8f0a-1b2c3d4e5f6a';
const apiErr = (status: number) => ({ response: { status, data: {} } });
let settings: unknown;
let board: unknown;
let root: Root;
let host: HTMLDivElement;
beforeEach(() => {
    get.mockReset(); put.mockReset();
    settings = { pending_migration: false, activity: { enabled: true, leaderboard: true, excluded_channel_ids: [], tz: 'UTC' }, welcome: {}, sticky_roles: {}, onboarding: { enabled: false, questions: [] } };
    board = { entries: [
        { user_id: 'u3', counted_messages: 5, voice_seconds: 0, active_days: 1 },
        { user_id: 'u1', counted_messages: 50, voice_seconds: 0, active_days: 3 },
        { user_id: 'u2', counted_messages: 20, voice_seconds: 0, active_days: 2 },
        { user_id: 'u4', counted_messages: 1, voice_seconds: 0, active_days: 1 },
    ] };
    get.mockImplementation(async (url: string) => {
        const pick = (v: unknown) => { if (v && typeof v === 'object' && 'response' in (v as object)) throw v; return { data: v }; };
        if (/\/automation-settings$/.test(url)) return pick(settings);
        if (/\/leaderboard$/.test(url)) return pick(board);
        if (/\/members$/.test(url)) return { data: [{ user_id: 'u1', username: 'ada' }, { user_id: 'u2', username: 'bo', nickname: 'Bo B' }, { user_id: 'u3', username: 'cy' }] };
        if (/\/automations$/.test(url)) return { data: { pending_migration: false, automations: [] } };
        if (/\/roles$/.test(url)) return { data: [] };
        if (/\/channels$/.test(url)) return { data: [] };
        throw new Error('unexpected GET ' + url);
    });
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
});
afterEach(() => { act(() => root.unmount()); host.remove(); document.body.innerHTML = ''; });

const settle = async (n = 14) => { for (let i = 0; i < n; i++) await act(async () => { await Promise.resolve(); }); };
const q = <T extends Element = HTMLElement>(sel: string) => document.querySelector<T>(sel);
const qa = (sel: string) => Array.from(document.querySelectorAll<HTMLElement>(sel));
async function mount(perms: bigint = Permissions.MANAGE_SERVER, embedded = false) {
    await act(async () => { root.render(React.createElement(LeaderboardSettingsTab, { server: { server_id: SID, name: 'G' }, token: 'tok', myPermissions: perms, embedded })); });
    await settle();
}

describe('Leaderboard & levels settings page', () => {
    it('shows Count activity, Leaderboard and Level roles, in that order, under its own title', async () => {
        await mount();
        expect(q('h2, h1')?.textContent).toContain('Leaderboard & levels');
        const cards = qa('.lbs-card').map(c => c.getAttribute('data-testid'));
        expect(cards).toEqual(['mca-settings', 'mca-board-card', 'mca-levels-card']);
        expect(q('button[aria-label="Show the leaderboard to members"]')?.getAttribute('aria-checked') ?? q('button[aria-label="Show the leaderboard to members"]')?.getAttribute('aria-pressed')).toBe('true');
    });

    it('inside Insights & activity (embedded) it draws no header of its own; the cards are the same', async () => {
        await mount(Permissions.MANAGE_SERVER, true);
        expect(q('h2, h1')).toBeNull();
        expect(qa('.lbs-card').length).toBe(3);
    });

    it('previews the top three members see, ranked by messages, with names from the member list', async () => {
        await mount();
        const rows = qa('[data-testid=mca-board-preview] li');
        expect(rows.map(r => ['.lbs-p-rank', '.lbs-p-name', '.lbs-p-num'].map(c => r.querySelector(c)?.textContent).join('|'))).toEqual(['1|ada|50 messages', '2|Bo B|20 messages', '3|cy|5 messages']);
    });

    it('with the leaderboard hidden: no preview and no read of the board', async () => {
        settings = { ...(settings as object), activity: { enabled: true, leaderboard: false, excluded_channel_ids: [], tz: 'UTC' } };
        await mount();
        expect(q('[data-testid=mca-board-preview]')).toBeNull();
        expect(get.mock.calls.some(c => /\/leaderboard$/.test(String(c[0])))).toBe(false);
        expect(q('[data-testid=mca-board-sum]')?.textContent).toMatch(/^Hidden/);
    });

    it('with counting off the leaderboard switch is off and cannot be turned on', async () => {
        settings = { ...(settings as object), activity: { enabled: false, leaderboard: false, excluded_channel_ids: [], tz: 'UTC' } };
        await mount();
        expect(q<HTMLButtonElement>('button[aria-label="Show the leaderboard to members"]')?.disabled).toBe(true);
        expect(q('[data-testid=mca-board-sum]')?.textContent).toMatch(/Turn on counting first/);
        expect(q('[data-testid=mca-levels-card]')).toBeNull();
    });

    it('a failed preview says so quietly; the page still works', async () => {
        board = apiErr(500);
        await mount();
        expect(q('[data-testid=mca-board-preview]')?.textContent).toMatch(/preview did not load/);
        expect(q('[data-testid=mca-settings]')).not.toBeNull();
    });

    it('limited, pending and failed reads each say so', async () => {
        await mount(Permissions.SEND_MESSAGES);
        expect(q('[data-testid=lbs-limited]')).not.toBeNull();
        expect(get.mock.calls.some(c => /\/automation-settings$/.test(String(c[0])))).toBe(false);
        act(() => root.unmount()); root = createRoot(host);
        settings = { pending_migration: true };
        await mount();
        expect(q('[data-testid=lbs-pending]')).not.toBeNull();
        act(() => root.unmount()); root = createRoot(host);
        settings = apiErr(500);
        await mount();
        expect(q('[data-testid=lbs-error]')).not.toBeNull();
    });
});
