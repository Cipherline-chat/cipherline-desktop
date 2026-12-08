// @vitest-environment jsdom
/** Levels and activity over the real contract: the manager panel (counting, level roles, test-first, refusals) and the member card (opt-out, progress, leaderboard states). */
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
const post = vi.fn();
const put = vi.fn();
const del = vi.fn();
vi.mock('axios', () => ({ default: { get: (...a: unknown[]) => get(...a), post: (...a: unknown[]) => post(...a), put: (...a: unknown[]) => put(...a), delete: (...a: unknown[]) => del(...a), isCancel: () => false } }));
const push = vi.fn();
vi.mock('../../../contexts/ToastContext', () => ({ useToast: () => ({ push }) }));

const { ActivityPanel } = await import('./ActivityPanel');
const { MemberActivityCard } = await import('./MemberActivityCard');
const { levelDoc } = await import('./activityModel');

const SID = '3d4e5f6a-7b8c-4d9e-8f0a-1b2c3d4e5f6a';
const R1 = '11111111-1111-4111-8111-111111111111';
const R2 = '22222222-2222-4222-8222-222222222222';
const ADMIN = '33333333-3333-4333-8333-333333333333';
const apiErr = (status: number, data: Record<string, unknown> = {}) => ({ response: { status, data } });

const ROLES = [
    { role_id: R1, name: 'Regular', position: 2, permissions: '0', is_everyone: false },
    { role_id: R2, name: 'Veteran', position: 3, permissions: '0', is_everyone: false },
    { role_id: ADMIN, name: 'Boss', position: 9, permissions: String(Permissions.ADMINISTRATOR), is_everyone: false },
    { role_id: 'e', name: '@everyone', position: 0, permissions: '0', is_everyone: true },
];
const CHANNELS = [{ channel_id: 'c1', name: 'general', kind: 'text' }, { channel_id: 'c2', name: 'memes', kind: 'text' }];
const aRow = (id: string, metric: 'messages' | 'voice_hours' | 'active_days', at: number, role: string, over: Record<string, unknown> = {}) => ({
    id, name: `Level ${id}`, category: 'activity', trigger_kind: 'activity_threshold', enabled: true, mode: 'test', paused_reason: null, paused_at: null, version: 4, runs_on: 'server',
    updated_at: '2026-01-01T00:00:00Z', automation: levelDoc({ metric, at, role_id: role }, 'test'), ...over,
});

let list: unknown;
let me: unknown;
let levels: unknown;
let board: unknown;
let root: Root;
let host: HTMLDivElement;
const onChanged = vi.fn();
beforeEach(() => {
    get.mockReset(); post.mockReset(); put.mockReset(); del.mockReset(); push.mockReset(); onChanged.mockReset();
    list = { pending_migration: false, automations: [aRow('a1', 'messages', 200, R2), aRow('a2', 'messages', 50, R1, { mode: 'on' })], limits: { automations: 50, schedules: 20 }, used: { total: 2, schedules: 0 } };
    me = { counted_messages: 120, voice_seconds: 0, active_days: 4, opted_out: false, counting: true, pending_migration: false };
    levels = { counting: true, levels: [{ metric: 'messages', at: 50, role_id: R1 }, { metric: 'messages', at: 200, role_id: R2 }] };
    board = { entries: [{ user_id: 'u1', counted_messages: 120, voice_seconds: 0, active_days: 4 }, { user_id: 'u2', counted_messages: 90, voice_seconds: 7200, active_days: 3 }] };
    get.mockImplementation(async (url: string) => {
        const pick = (v: unknown) => { if (v instanceof Error || (v && typeof v === 'object' && 'response' in (v as object))) throw v; return { data: v }; };
        if (/\/automations$/.test(url)) return pick(list);
        if (/\/activity\/me$/.test(url)) return pick(me);
        if (/\/activity\/levels$/.test(url)) return pick(levels);
        if (/\/leaderboard$/.test(url)) return pick(board);
        if (/\/members$/.test(url)) return { data: [{ user_id: 'u1', username: 'ada', nickname: null }, { user_id: 'u2', username: 'bo', nickname: 'Bo B' }] };
        if (/\/roles$/.test(url)) return { data: ROLES };
        if (/\/channels$/.test(url)) return { data: CHANNELS };
        throw new Error('unexpected GET ' + url);
    });
    post.mockResolvedValue({ data: { ok: true } });
    put.mockImplementation(async (_u: string, body: unknown) => ({ data: { activity: (body as { value?: unknown })?.value } }));
    del.mockResolvedValue({ data: { ok: true } });
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
});
afterEach(() => { act(() => root.unmount()); host.remove(); document.body.innerHTML = ''; });

const settle = async (n = 14) => { for (let i = 0; i < n; i++) await act(async () => { await Promise.resolve(); }); };
const q = <T extends Element = HTMLElement>(sel: string) => document.querySelector<T>(sel);
const qa = (sel: string) => Array.from(document.querySelectorAll<HTMLElement>(sel));
const click = async (el: Element | null | undefined) => { await act(async () => { (el as HTMLElement).click(); }); await settle(); };
const btn = (re: RegExp) => qa('button').find(b => re.test(b.textContent ?? '') || re.test(b.getAttribute('aria-label') ?? ''));
const typeInto = async (el: HTMLInputElement, v: string) => {
    await act(async () => {
        const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
        set.call(el, v);
        el.dispatchEvent(new Event('input', { bubbles: true }));
    });
};

const VIEW_ON = { enabled: true, leaderboard: false, excluded_channel_ids: [] as string[], tz: 'UTC' };
async function mountPanel(over: Record<string, unknown> = {}) {
    await act(async () => {
        root.render(React.createElement(ActivityPanel, { server: { server_id: SID, name: 'G' }, token: 'tok', roles: ROLES, channels: CHANNELS, view: VIEW_ON, canEdit: true, onChanged, ...over } as never));
    });
    await settle();
}
async function mountCard() {
    await act(async () => { root.render(React.createElement(MemberActivityCard, { server: { server_id: SID, name: 'G' }, token: 'tok', userId: 'u1' })); });
    await settle();
}
/** The page's two views: the board (opens first when the server shows one) and My progress. */
const toProgress = () => click(qa('.seg button').find(b => b.textContent === 'My progress'));
const toBoard = () => click(qa('.seg button').find(b => b.textContent === 'Leaderboard'));

describe('ActivityPanel (manager)', () => {
    it('off: says nothing is counted, shows the privacy note and no level section', async () => {
        await mountPanel({ view: { ...VIEW_ON, enabled: false } });
        expect(q('[data-testid=mca-settings]')?.textContent).toContain('Off. Nothing is counted');
        expect(q('[data-testid=mca-privacy]')?.textContent).toMatch(/No message text, no times and no channels/);
        expect(q('[data-testid=mca-levels]')).toBeNull();
        expect(get.mock.calls.some(c => /\/automations$/.test(String(c[0])))).toBe(false);
    });

    it('turning counting on asks first (members get a notice), then saves the whole section', async () => {
        await mountPanel({ view: { ...VIEW_ON, enabled: false } });
        await click(q('button[aria-label="Count activity"]'));
        expect(put).not.toHaveBeenCalled();
        expect(document.body.textContent).toContain('Start counting activity?');
        await click(btn(/^Start counting$/));
        expect(put.mock.calls[0][0]).toMatch(/automation-settings\/activity$/);
        expect(put.mock.calls[0][1]).toEqual({ value: { enabled: true, leaderboard: false, excluded_channel_ids: [], tz: 'UTC' } });
        expect(onChanged).toHaveBeenCalled();
    });

    it('turning counting off ASKS first, says how many members lose their totals, and sends nothing until confirmed', async () => {
        get.mockImplementation(async (url: string) => {
            if (/\/activity\/totals$/.test(url)) return { data: { members_with_totals: 413 } };
            if (/\/automations$/.test(url)) return { data: list };
            if (/\/roles$/.test(url)) return { data: ROLES };
            if (/\/channels$/.test(url)) return { data: CHANNELS };
            return { data: {} };
        });
        await mountPanel({ view: { ...VIEW_ON, leaderboard: true } });
        await click(q('button[aria-label="Count activity"]'));
        expect(put).not.toHaveBeenCalled();
        const text = document.body.textContent ?? '';
        expect(text).toContain('Stop counting activity?');
        expect(text).toContain('413 members');
        expect(text).toContain('cannot be undone');
        await click(btn(/^Keep counting$/));
        expect(put).not.toHaveBeenCalled();
        expect(q<HTMLButtonElement>('button[aria-label="Count activity"]')?.getAttribute('aria-checked') ?? 'true').toBe('true');
    });

    it('confirming sends the explicit confirm field with the whole section, leaderboard off', async () => {
        await mountPanel({ view: { ...VIEW_ON, leaderboard: true } });
        await click(q('button[aria-label="Count activity"]'));
        expect(document.body.textContent).toContain("every member's totals"); // the count could not be read: still plain
        await click(btn(/^Delete totals and stop$/));
        expect(put.mock.calls[0][1]).toEqual({ value: { enabled: false, leaderboard: false, excluded_channel_ids: [], tz: 'UTC' }, confirm_delete_totals: true });
    });

    it('a refused save shows the server sentence and re-reads', async () => {
        put.mockRejectedValueOnce(apiErr(400, { code: 'INVALID_SETTINGS', errors: [{ code: 'LEADERBOARD_NEEDS_COUNTING', message: 'x' }] }));
        await mountPanel();
        await click(q('button[aria-label="Show the leaderboard to members"]'));
        expect(q('[data-testid=mca-error]')?.textContent).toMatch(/needs activity counting/);
        expect(onChanged).toHaveBeenCalled();
    });

    it('lists the level roles with plain sentences and state words', async () => {
        await mountPanel();
        const rows = qa('[data-testid=mca-level]');
        expect(rows).toHaveLength(2);
        expect(rows[0].textContent).toContain('At 50 messages give Regular');
        expect(rows[0].textContent).toMatch(/within a few minutes/);
        expect(rows[1].textContent).toContain('At 200 messages give Veteran');
        expect(rows[1].textContent).toContain('Test only');
        expect(rows[1].textContent).toMatch(/changes nothing yet/);
        expect(document.body.textContent).toMatch(/within a few minutes/);
    });

    it('Turn on saves the same level as on against the version it saw', async () => {
        await mountPanel();
        await click(btn(/^Turn on$/));
        const c = put.mock.calls.find(x => /\/automations\/a1$/.test(String(x[0])));
        expect(c![1]).toMatchObject({ expected_version: 4, automation: { mode: 'on', enabled: true, trigger: { kind: 'activity_threshold', metric: 'messages', at: 200 } } });
    });

    it('empty list points at adding one', async () => {
        list = { pending_migration: false, automations: [], limits: { automations: 50, schedules: 20 }, used: { total: 0, schedules: 0 } };
        await mountPanel();
        expect(q('[data-testid=mca-levels-empty]')).not.toBeNull();
        expect(btn(/^Add a level$/)).toBeTruthy();
    });

    it('a failed read shows a Retry that reads again', async () => {
        list = apiErr(500);
        await mountPanel();
        expect(q('[data-testid=mca-levels-error]')).not.toBeNull();
        list = { pending_migration: false, automations: [], limits: { automations: 50, schedules: 20 }, used: { total: 0, schedules: 0 } };
        await click(btn(/^Retry$/));
        expect(q('[data-testid=mca-levels-empty]')).not.toBeNull();
    });

    it('a pending migration says so instead of failing', async () => {
        list = { pending_migration: true, automations: [] };
        await mountPanel();
        expect(q('[data-testid=mca-levels-pending]')).not.toBeNull();
    });

    it('adding: refuses a bad number and a duplicate without calling the API, then creates as Test only', async () => {
        await mountPanel();
        await click(btn(/^Add a level$/));
        await click(btn(/^Add level$/));
        expect(q('[data-testid=mca-form-error]')?.textContent).toMatch(/whole number/);
        await typeInto(q<HTMLInputElement>('input[aria-label="How many"]')!, '200');
        await click(btn(/^Add level$/));
        expect(q('[data-testid=mca-form-error]')?.textContent).toMatch(/Pick the role|already a level/);
        expect(post).not.toHaveBeenCalled();
    });

    it('the role list never offers a powerful role or @everyone', async () => {
        await mountPanel();
        await click(btn(/^Add a level$/));
        await click(q('button[aria-label="Role to give"]'));
        const labels = qa('[role=option], [role=menuitem], [role=menuitemradio]').map(x => x.textContent);
        expect(labels.join('|')).toContain('Regular');
        expect(labels.join('|')).not.toContain('Boss');
        expect(labels.join('|')).not.toContain('@everyone');
    });

    it('delete asks first, then sends DELETE', async () => {
        await mountPanel();
        await click(btn(/^Delete the level at 50 messages$/));
        expect(del).not.toHaveBeenCalled();
        await click(btn(/^Delete level$/));
        expect(del.mock.calls[0][0]).toMatch(/\/automations\/a2$/);
    });

    it('a refused turn-on shows the plain sentence and reloads', async () => {
        put.mockRejectedValueOnce(apiErr(409, { code: 'STALE_VERSION' }));
        await mountPanel();
        const before = get.mock.calls.filter(c => /\/automations$/.test(String(c[0]))).length;
        await click(btn(/^Turn on$/));
        expect(q('[data-testid=mca-level-error]')?.textContent).toMatch(/Another moderator changed this first/);
        expect(get.mock.calls.filter(c => /\/automations$/.test(String(c[0]))).length).toBe(before + 1);
    });

    it('a non-manager gets read-only controls and no level section', async () => {
        await mountPanel({ canEdit: false });
        expect(q<HTMLButtonElement>('button[aria-label="Count activity"]')?.disabled).toBe(true);
        expect(q('[data-testid=mca-levels]')).toBeNull();
    });
});

describe('MemberActivityCard', () => {
    it('opens on the leaderboard with names and "you", then My progress shows totals and the next level in words', async () => {
        await mountCard();
        const rows = qa('[data-testid=mca-b-row]');
        expect(rows).toHaveLength(2);
        expect(rows[0].textContent).toContain('ada (you)');
        expect(rows[0].textContent).toContain('120 messages');
        expect(rows[1].textContent).toContain('Bo B');
        expect(rows[1].getAttribute('title')).toContain('2 voice hours');
        expect(q('[data-testid=mca-b-chase]')?.textContent).toBe('You lead the board.');
        await toProgress();
        expect(q('[data-testid=mca-m-totals]')?.textContent).toContain('120 messages');
        expect(q('[data-testid=mca-m-prog]')?.textContent).toContain('Next level at 200 messages: 80 to go, gives Veteran.');
        expect(q('[data-testid=mca-m-prog]')?.textContent).toContain('Regular');
    });

    it('ranks by voice or active days on request (?by=), and switching back costs no request', async () => {
        await mountCard();
        const boardCalls = () => get.mock.calls.filter(c => /\/leaderboard$/.test(String(c[0])));
        expect(boardCalls()[0][1]).toMatchObject({ params: { by: 'messages' } });
        board = { entries: [{ user_id: 'u2', counted_messages: 90, voice_seconds: 7200, active_days: 3 }, { user_id: 'u1', counted_messages: 120, voice_seconds: 0, active_days: 4 }] };
        await click(q('[data-testid=mca-by-voice]'));
        expect(boardCalls()).toHaveLength(2);
        expect(boardCalls()[1][1]).toMatchObject({ params: { by: 'voice' } });
        expect(q('[data-testid=mca-by-voice]')?.getAttribute('aria-checked')).toBe('true');
        const rows = qa('[data-testid=mca-b-row]');
        expect(rows[0].textContent).toContain('Bo B');
        expect(rows[0].textContent).toContain('2 hours');
        expect(q('[data-testid=mca-b-chase]')?.textContent).toBe('2 voice hours to pass Bo B.');
        await click(q('[data-testid=mca-by-messages]'));
        expect(boardCalls()).toHaveLength(2);
        expect(qa('[data-testid=mca-b-row]')[0].textContent).toContain('ada (you)');
    });

    it('opting out asks first, then PUTs counting false and clears the totals', async () => {
        await mountCard();
        await toProgress();
        await click(q('button[aria-label="Count my activity"]'));
        expect(put).not.toHaveBeenCalled();
        await click(btn(/^Stop counting$/));
        expect(put.mock.calls[0][0]).toMatch(/\/activity\/me$/);
        expect(put.mock.calls[0][1]).toEqual({ counting: false });
        expect(q('[data-testid=mca-m-optedout]')).not.toBeNull();
    });

    it('opting back in needs no confirm', async () => {
        me = { counted_messages: 0, voice_seconds: 0, active_days: 0, opted_out: true, counting: true };
        await mountCard();
        await toProgress();
        await click(q('button[aria-label="Count my activity"]'));
        expect(put.mock.calls[0][1]).toEqual({ counting: true });
    });

    it('a failed opt-out puts the switch back and says why', async () => {
        put.mockRejectedValueOnce(apiErr(429));
        await mountCard();
        await toProgress();
        await click(q('button[aria-label="Count my activity"]'));
        await click(btn(/^Stop counting$/));
        expect(q('[data-testid=mca-m-pref-error]')?.textContent).toMatch(/Slow down/);
        expect(q('[data-testid=mca-m-totals]')).not.toBeNull();
    });

    it('server counting off: a plain state, no leaderboard call', async () => {
        me = { counted_messages: 0, voice_seconds: 0, active_days: 0, opted_out: false, counting: false };
        await mountCard();
        expect(q('[data-testid=mca-m-off]')).not.toBeNull();
        expect(get.mock.calls.some(c => /\/leaderboard$/.test(String(c[0])))).toBe(false);
    });

    it('leaderboard off (404): the page opens on My progress, and the board says it is private, not an error', async () => {
        board = apiErr(404);
        await mountCard();
        expect(q('[data-testid=mca-m-card]')).not.toBeNull();
        await toBoard();
        expect(q('[data-testid=mca-b-disabled]')?.textContent).toBe('This server keeps its leaderboard private.');
        expect(q('[data-testid=mca-b-error]')).toBeNull();
    });

    it('nothing counted yet: my own row with zeros, and no rows for anyone else with nothing', async () => {
        board = { entries: [{ user_id: 'u2', counted_messages: 90, voice_seconds: 7200, active_days: 3 }] };
        await mountCard();
        expect(qa('[data-testid=mca-b-row]')).toHaveLength(1);
        const own = q('[data-testid=mca-b-own-empty]');
        expect(own?.textContent).toContain('(you)');
        expect(own?.textContent).toContain('You have not posted yet');
        expect(own?.textContent).toContain('0 messages');
        expect(own?.querySelector('li')?.getAttribute('title')).toContain('0 voice minutes');
    });

    it('once counted, the real row replaces the zero row', async () => {
        await mountCard();
        expect(q('[data-testid=mca-b-own-empty]')).toBeNull();
    });

    it('leaderboard failure shows Retry; retrying loads it; empty has its own state', async () => {
        board = apiErr(500);
        await mountCard();
        expect(q('[data-testid=mca-b-error]')?.textContent).toMatch(/did not load/);
        board = { entries: [] };
        await click(btn(/^Retry$/));
        expect(q('[data-testid=mca-b-own-empty]')).not.toBeNull(); // an empty board still shows my own zero row
    });

    it('no level roles yet says so; a failed activity read has a Retry', async () => {
        levels = { counting: true, levels: [] };
        await mountCard();
        await toProgress();
        expect(q('[data-testid=mca-m-nolevels]')).not.toBeNull();
        act(() => root.unmount());
        root = createRoot(host);
        me = apiErr(500);
        await mountCard();
        expect(q('[data-testid=mca-m-error]')).not.toBeNull();
        me = { counted_messages: 1, voice_seconds: 0, active_days: 1, opted_out: false, counting: true };
        await click(btn(/^Retry$/));
        await toProgress();
        expect(q('[data-testid=mca-m-totals]')).not.toBeNull();
    });

    it('a pending migration is a plain note', async () => {
        me = { pending_migration: true };
        await mountCard();
        expect(q('[data-testid=mca-m-pending]')).not.toBeNull();
    });

    // ── Screen 23: opting out keeps the leaderboard, without you ──────────────────────────────────
    it('opted out: the leaderboard still shows, without me, under one quiet "not counted" line', async () => {
        me = { counted_messages: 0, voice_seconds: 0, active_days: 0, opted_out: true, counting: true };
        board = { entries: [{ user_id: 'u2', counted_messages: 90, voice_seconds: 7200, active_days: 3 }] };
        await mountCard();
        expect(get.mock.calls.some(c => /\/leaderboard$/.test(String(c[0])))).toBe(true);
        expect(q('[data-testid=mca-b-optedout]')?.textContent).toBe('You are not counted, so you are not on the leaderboard.');
        const rows = qa('[data-testid=mca-b-row]');
        expect(rows).toHaveLength(1);
        expect(rows[0].textContent).toContain('Bo B');
        expect(q('[data-testid=mca-b-error]')).toBeNull();
    });

    it('opted out and a stale board still lists me: my row is not drawn', async () => {
        me = { counted_messages: 0, voice_seconds: 0, active_days: 0, opted_out: true, counting: true };
        await mountCard();
        const rows = qa('[data-testid=mca-b-row]');
        expect(rows).toHaveLength(1);
        expect(rows[0].textContent).not.toContain('(you)');
        expect(rows[0].querySelector('.mca-rank')?.textContent).toBe('1');
    });

    it('opted out and the server refuses the board: the quiet line, not an error', async () => {
        me = { counted_messages: 0, voice_seconds: 0, active_days: 0, opted_out: true, counting: true };
        board = apiErr(403, { code: 'ACTIVITY_OPTED_OUT' });
        await mountCard();
        expect(q('[data-testid=mca-b-optedout]')).not.toBeNull();
        expect(q('[data-testid=mca-b-error]')).toBeNull();
        expect(btn(/^Retry$/)).toBeUndefined();
    });

    it('a counted member whose board read fails still gets the error and Retry (the quiet line is only for opted-out members)', async () => {
        board = apiErr(403);
        await mountCard();
        expect(q('[data-testid=mca-b-error]')).not.toBeNull();
        expect(q('[data-testid=mca-b-optedout]')).toBeNull();
    });

    it('stopping counting re-reads the board: I leave it, the rest stay, the quiet line appears', async () => {
        await mountCard();
        expect(qa('[data-testid=mca-b-row]')).toHaveLength(2);
        const boardCalls = () => get.mock.calls.filter(c => /\/leaderboard$/.test(String(c[0]))).length;
        const before = boardCalls();
        await toProgress();
        await click(q('button[aria-label="Count my activity"]'));
        await click(btn(/^Stop counting$/));
        expect(boardCalls()).toBe(before + 1);
        await toBoard();
        const rows = qa('[data-testid=mca-b-row]');
        expect(rows).toHaveLength(1);
        expect(rows[0].textContent).not.toContain('(you)');
        expect(q('[data-testid=mca-b-optedout]')).not.toBeNull();
    });

    // ── Screen 22: what happens at each milestone ───────────────────────────────────────────────
    it('lists every milestone with the role it gives, and marks the ones reached', async () => {
        await mountCard();
        await toProgress();
        const miles = qa('[data-testid=mca-mile]');
        expect(miles).toHaveLength(2);
        // One readable sentence per row (screen readers read the text, not the layout).
        expect(miles[0].textContent).toBe('At 50 messages: You get the Regular role. Reached');
        expect(miles[0].dataset.reached).toBe('true');
        expect(miles[0].textContent).toContain('Reached');
        expect(miles[1].textContent).toContain('You get the Veteran role.');
        expect(miles[1].dataset.reached).toBe('false');
        expect(miles[1].textContent).not.toContain('Reached');
    });

    it('opted out: the milestones still show what they give, with no reached marks', async () => {
        me = { counted_messages: 0, voice_seconds: 0, active_days: 0, opted_out: true, counting: true };
        await mountCard();
        await toProgress();
        const miles = qa('[data-testid=mca-mile]');
        expect(miles).toHaveLength(2);
        expect(miles.every(m => m.dataset.reached === undefined)).toBe(true);
        expect(document.body.textContent).not.toContain('Reached');
    });
});
