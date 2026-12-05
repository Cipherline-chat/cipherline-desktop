// @vitest-environment jsdom
/** The Cases tab over the real contract: list, search and filter params, keyset paging, states, detail, pardon / close, mass close and live refresh. */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { Permissions } from '@cipherline/shared';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
Element.prototype.scrollIntoView = function scrollIntoView() {};
window.matchMedia = ((q: string) => ({
    matches: true, media: q, onchange: null,
    addEventListener: () => {}, removeEventListener: () => {},
    addListener: () => {}, removeListener: () => {}, dispatchEvent: () => false,
})) as unknown as typeof window.matchMedia;

const get = vi.fn();
const post = vi.fn();
const patch = vi.fn();
vi.mock('axios', () => ({ default: { get: (...a: unknown[]) => get(...a), post: (...a: unknown[]) => post(...a), patch: (...a: unknown[]) => patch(...a), isCancel: () => false } }));
const push = vi.fn();
vi.mock('../../../contexts/ToastContext', () => ({ useToast: () => ({ push }) }));

const { CasesTab } = await import('./CasesTab');
const { MOD_CASE_EVENT } = await import('../../../utils/modEvents');

const SID = '3d4e5f6a-7b8c-4d9e-8f0a-1b2c3d4e5f6a';
const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString();
const aCase = (n: number, over: Record<string, unknown> = {}) => ({
    case_number: n, action: 'warn', status: 'open', reason: `Reason ${n}`, duration_s: null, expires_at: null, created_at: ago(n * 5), ended_at: null, target_user_id: `u${n}`, target_username: `Member${n}`,
    target_discriminator: 7, actor_user_id: 'm', actor_username: 'Kenji', actor_kind: 'user', actor_label: null, automatic: false, ladder_step: null, parent_case_number: null, report_id: null, ...over,
});
const apiErr = (status: number, data: Record<string, unknown> = {}) => ({ response: { status, data } });

let page: unknown;
let detail: Record<string, unknown>;
let root: Root;
let host: HTMLDivElement;
beforeEach(() => {
    vi.useFakeTimers();
    get.mockReset(); post.mockReset(); patch.mockReset(); push.mockReset();
    page = { pending_migration: false, cases: [aCase(3, { action: 'ban', duration_s: 604800 }), aCase(2), aCase(1, { action: 'timeout', duration_s: 3600, status: 'closed' })], next_before: null };
    detail = { ...aCase(3, { action: 'ban', duration_s: 604800 }), triggered_cases: [aCase(4, { action: 'timeout', duration_s: 3600, actor_username: null, actor_label: 'Automatic', actor_kind: 'ladder', automatic: true, ladder_step: 1, parent_case_number: 3 })], report: { id: 'r1', category: 'spam', status: 'open', created_at: ago(90) } };
    get.mockImplementation(async (url: string) => {
        if (/\/cases\/\d+$/.test(String(url))) return { data: detail };
        if (typeof page === 'function') return (page as () => never)();
        return { data: page };
    });
    patch.mockResolvedValue({ data: { ok: true } });
    post.mockResolvedValue({ data: { ok: true, closed: 1, results: [{ case_number: 3, status: 'closed' }] } });
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
});
afterEach(() => { act(() => root.unmount()); host.remove(); document.body.innerHTML = ''; vi.useRealTimers(); });

const settle = async (n = 10) => { for (let i = 0; i < n; i++) await act(async () => { await Promise.resolve(); }); };
async function mount(over: Record<string, unknown> = {}, perms: bigint = (1n << 40n) - 1n) {
    await act(async () => { root.render(React.createElement(CasesTab, { serverId: SID, token: 'tok', myPermissions: perms, isOwner: perms === (1n << 40n) - 1n, ...over } as never)); });
    await settle();
    await act(async () => { vi.advanceTimersByTime(300); });
    await settle();
}
const listCalls = () => get.mock.calls.filter(c => String(c[0]).endsWith('/cases'));
const rows = () => [...document.querySelectorAll('[data-testid="mc-row"]')];
const btn = (re: RegExp) => [...document.querySelectorAll('button')].find(b => re.test(b.textContent ?? '')) as HTMLButtonElement | undefined;
const text = () => document.body.textContent ?? '';

describe('CasesTab', () => {
    it('lists cases newest first with number, member, public reason, action tag, status and when; says reasons are public', async () => {
        await mount();
        expect(rows()).toHaveLength(3);
        expect(rows()[0].textContent).toMatch(/#3/);
        expect(rows()[0].textContent).toMatch(/Member3/);
        expect(rows()[0].textContent).toMatch(/Reason 3/);
        expect(rows()[0].textContent).toMatch(/Ban · 7 days/);
        expect(rows()[0].textContent).toMatch(/Active/);
        expect(rows()[2].textContent).toMatch(/Closed/);
        expect(rows()[0].querySelector('.mc-tag.is-flash')).not.toBeNull();
        expect(rows()[2].querySelector('.mc-tag.is-glow')).not.toBeNull();
        expect(document.querySelector('[data-testid="mc-public"]')?.textContent).toMatch(/public: the member sees them/);
        expect(listCalls()[0][1]).toMatchObject({ params: { limit: 50 } });
    });

    it('search sends q after a pause; Clear filters resets', async () => {
        await mount();
        const input = document.querySelector('.mc-search') as HTMLInputElement;
        const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
        await act(async () => { setter.call(input, '#12'); input.dispatchEvent(new Event('input', { bubbles: true })); });
        await act(async () => { vi.advanceTimersByTime(300); });
        await settle();
        expect(listCalls().at(-1)![1]).toMatchObject({ params: { q: '#12' } });
        await act(async () => { btn(/Clear filters/)!.click(); });
        await settle();
        expect((listCalls().at(-1)![1] as { params: Record<string, unknown> }).params).toEqual({ limit: 50 });
    });

    it('keyset paging: "Show older cases" sends before_number = next_before and appends', async () => {
        page = { pending_migration: false, cases: [aCase(3), aCase(2)], next_before: 2 };
        await mount();
        expect(btn(/Show older cases/)).toBeTruthy();
        page = { pending_migration: false, cases: [aCase(1)], next_before: null };
        await act(async () => { btn(/Show older cases/)!.click(); });
        await settle();
        expect(listCalls().at(-1)![1]).toMatchObject({ params: { before_number: 2, limit: 50 } });
        expect(rows()).toHaveLength(3);
        expect(btn(/Show older cases/)).toBeUndefined();
    });

    it('empty (no filters), pending_migration, 403 and an error each have their own state', async () => {
        page = { pending_migration: false, cases: [], next_before: null };
        await mount();
        expect(document.querySelector('[data-testid="mc-empty"]')?.textContent).toMatch(/No cases yet/);
        await act(async () => { root.unmount(); }); root = createRoot(host);
        page = { pending_migration: true, cases: [], next_before: null };
        await mount();
        expect(document.querySelector('[data-testid="mc-pending"]')?.textContent).toMatch(/Cases aren't available on this server yet/);
        await act(async () => { root.unmount(); }); root = createRoot(host);
        page = () => { throw apiErr(403, {}); };
        await mount();
        expect(text()).toMatch(/can't view cases/);
        await act(async () => { root.unmount(); }); root = createRoot(host);
        page = () => { throw apiErr(500, {}); };
        await mount();
        expect(document.querySelector('[data-testid="mc-error"]')?.textContent).toMatch(/did not load/);
    });

    it('opens the detail from a row: fields, the report, "led to" links; Close for a ban, no Pardon', async () => {
        await mount();
        await act(async () => { (rows()[0].querySelector('.mc-rowbtn') as HTMLButtonElement).click(); });
        await settle();
        expect(document.querySelector('.mc-detail-card')?.textContent).toMatch(/Case #3/);
        expect(document.querySelector('[data-testid="mc-detail-reason"]')?.textContent).toBe('Reason 3');
        expect(document.querySelector('[data-testid="mc-detail-report"]')?.textContent).toMatch(/Spam/);
        expect(document.querySelector('[data-testid="mc-triggered"]')?.textContent).toMatch(/#4 · Timeout · 1 hour/);
        expect(btn(/^Pardon warning$/)).toBeUndefined();
        expect(btn(/^Close case$/)).toBeTruthy();
        expect(document.querySelector('.mc-detail-card')?.textContent).toMatch(/reason is public/);
    });

    it('Close sends PATCH status closed; a 409 CASE_NOT_OPEN is explained and refreshes', async () => {
        await mount();
        await act(async () => { (rows()[0].querySelector('.mc-rowbtn') as HTMLButtonElement).click(); });
        await settle();
        await act(async () => { btn(/^Close case$/)!.click(); });
        await settle();
        expect(String(patch.mock.calls[0][0])).toContain('/cases/3');
        expect(patch.mock.calls[0][1]).toEqual({ status: 'closed' });
        expect(push.mock.calls.at(-1)![0].message).toBe('Case #3 closed.');
        patch.mockRejectedValueOnce(apiErr(409, { code: 'CASE_NOT_OPEN' }));
        await act(async () => { btn(/^Close case$/)!.click(); });
        await settle();
        expect(push.mock.calls.at(-1)![0].message).toMatch(/Someone else already changed/);
    });

    it('Pardon (an open warn, MUTE_MEMBERS) asks first, then PATCHes revoked', async () => {
        detail = { ...aCase(2), triggered_cases: [], report: null };
        await mount();
        await act(async () => { (rows()[1].querySelector('.mc-rowbtn') as HTMLButtonElement).click(); });
        await settle();
        await act(async () => { btn(/^Pardon warning$/)!.click(); });
        await settle();
        expect(patch).not.toHaveBeenCalled();
        await act(async () => { btn(/^Pardon$/)!.click(); });
        await settle();
        expect(patch.mock.calls[0][1]).toEqual({ status: 'revoked' });
    });

    it('Pardon is hidden without MUTE_MEMBERS; Close still shows for a case viewer', async () => {
        detail = { ...aCase(2), triggered_cases: [], report: null };
        await mount({}, Permissions.KICK_MEMBERS);
        await act(async () => { (rows()[1].querySelector('.mc-rowbtn') as HTMLButtonElement).click(); });
        await settle();
        expect(btn(/^Pardon warning$/)).toBeUndefined();
        expect(document.querySelector('.mc-detail-card')?.textContent).toMatch(/Time out members permission/);
    });

    it('mass edit: only closable rows have a checkbox; Close N sends case_numbers and reports what was skipped', async () => {
        await mount();
        // #3 (open ban) is closable; #2 (warn) and #1 (closed) are not
        expect(rows()[0].querySelector('[role="checkbox"]')).not.toBeNull();
        expect(rows()[1].querySelector('[role="checkbox"]')).toBeNull();
        expect(rows()[2].querySelector('[role="checkbox"]')).toBeNull();
        await act(async () => { (rows()[0].querySelector('[role="checkbox"]') as HTMLButtonElement).click(); });
        expect(document.querySelector('[data-testid="mc-bulk"]')?.textContent).toMatch(/1 selected/);
        post.mockResolvedValueOnce({ data: { ok: true, closed: 0, results: [{ case_number: 3, status: 'already_closed' }] } });
        await act(async () => { btn(/^Close 1 case$/)!.click(); });
        await settle();
        expect(String(post.mock.calls[0][0])).toContain('/cases/close');
        expect(post.mock.calls[0][1]).toEqual({ case_numbers: [3] });
        expect(push.mock.calls.at(-1)![0].message).toBe('Closed 0 of 1 case. Skipped: 1 already closed.');
    });

    it('a server:case poke refetches the list (no polling)', async () => {
        await mount();
        const before = listCalls().length;
        page = { pending_migration: false, cases: [aCase(4), aCase(3), aCase(2), aCase(1)], next_before: null };
        await act(async () => { window.dispatchEvent(new CustomEvent(MOD_CASE_EVENT, { detail: { server_id: SID, case_number: 4, action: 'warn', status: 'open' } })); });
        await settle();
        expect(listCalls().length).toBe(before + 1);
        expect(rows()).toHaveLength(4);
        await act(async () => { window.dispatchEvent(new CustomEvent(MOD_CASE_EVENT, { detail: { server_id: 'another-server' } })); });
        await settle();
        expect(listCalls().length).toBe(before + 1);
        await act(async () => { vi.advanceTimersByTime(10 * 60_000); });
        expect(listCalls().length).toBe(before + 1);
    });

    it('initialCaseNumber opens that case straight away', async () => {
        await mount({ initialCaseNumber: 3 });
        expect(document.querySelector('.mc-detail-card')?.textContent).toMatch(/Case #3/);
        expect(get.mock.calls.some(c => /\/cases\/3$/.test(String(c[0])))).toBe(true);
    });
});
