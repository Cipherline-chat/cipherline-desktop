// @vitest-environment jsdom
/**
 * Server Settings -> Moderation: the report list (Mod inbox v0), bulk ban and purge.
 * The privacy rules are asserted, not assumed: the list never shows or needs the reporter.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';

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
vi.mock('axios', () => ({ default: { get: (...a: unknown[]) => get(...a), post: (...a: unknown[]) => post(...a), patch: (...a: unknown[]) => patch(...a) } }));
const push = vi.fn();
vi.mock('../../contexts/ToastContext', () => ({ useToast: () => ({ push }) }));
vi.mock('../EncryptedAvatar', () => ({ EncryptedAvatar: () => React.createElement('span') }));

const { ServerModerationTab } = await import('./ServerModerationTab');
const { ageLabel, categoryLabel } = await import('../../utils/modReports');
const { MOD_REPORT_EVENT } = await import('../../utils/modEvents');

const SERVER = { server_id: '3d4e5f6a-7b8c-4d9e-8f0a-1b2c3d4e5f6a', name: 'Game night' };
const U1 = '00000000-0000-4000-8000-0000000000c1';
const CH = '00000000-0000-4000-8000-0000000000d1';

const report = (over: Record<string, unknown> = {}) => ({
    id: 'r1', channel_id: CH, channel_name: 'general', message_id: 'm1', target_user_id: U1, target_username: 'Mira',
    category: 'harassment', status: 'open', claimed_by: null, claimed_by_username: null,
    created_at: new Date(Date.now() - 5 * 60_000).toISOString(), resolved_at: null, other_reports: 0, ...over,
});

let root: Root;
let host: HTMLDivElement;
beforeEach(() => {
    vi.useFakeTimers();
    get.mockReset(); post.mockReset(); patch.mockReset(); push.mockReset();
    get.mockImplementation(async (url: string) => {
        if (String(url).endsWith('/reports')) return { data: [] };
        if (String(url).endsWith('/channels')) return { data: [{ channel_id: CH, name: 'general', kind: 'text' }, { channel_id: 'v1', name: 'Voice', kind: 'huddle' }] };
        if (String(url).endsWith('/members')) return { data: [{ user_id: U1, username: 'Mira', nickname: null }] };
        return { data: [] };
    });
    patch.mockResolvedValue({ data: { ok: true } });
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
});
afterEach(() => { act(() => root.unmount()); host.remove(); document.body.innerHTML = ''; vi.useRealTimers(); });

async function mount() {
    await act(async () => { root.render(React.createElement(ServerModerationTab, { server: SERVER, token: 'tok', myPermissions: (1n << 40n) - 1n, isOwner: true, initialTab: 'tools' })); });
    for (let i = 0; i < 6; i++) await act(async () => { await Promise.resolve(); });
}
const settle = async (n = 6) => { for (let i = 0; i < n; i++) await act(async () => { await Promise.resolve(); }); };
const reportsCalls = () => get.mock.calls.filter(c => String(c[0]).endsWith('/reports'));
const btn = (re: RegExp, scope: ParentNode = document) => [...scope.querySelectorAll('button')].find(b => re.test(b.textContent ?? '')) as HTMLButtonElement | undefined;

describe('pure helpers', () => {
    it('ageLabel', () => {
        const now = Date.parse('2026-11-27T12:00:00Z');
        expect(ageLabel(new Date(now - 10_000).toISOString(), now)).toBe('just now');
        expect(ageLabel(new Date(now - 5 * 60_000).toISOString(), now)).toBe('5 minutes ago');
        expect(ageLabel(new Date(now - 3 * 3_600_000).toISOString(), now)).toBe('3 hours ago');
        expect(ageLabel(new Date(now - 4 * 86_400_000).toISOString(), now)).toBe('4 days ago');
        expect(ageLabel('garbage', now)).toBe('');
    });
    it('categoryLabel uses the shared 12 and degrades for an unknown one', () => {
        expect(categoryLabel('hate')).toBe('Hate speech or discrimination');
        expect(categoryLabel('brand_new')).toBe('brand_new');
    });
});

describe('Reports (Mod inbox v0)', () => {
    it('loads open reports and shows category, author, channel and age, never a reporter', async () => {
        get.mockImplementation(async (url: string) => (String(url).endsWith('/reports')
            ? { data: [report({ other_reports: 2 })] } : { data: [] }));
        await mount();
        const row = document.querySelector('[data-testid="mod-report-row"]')!;
        expect(row.textContent).toContain('Harassment or bullying');
        expect(row.textContent).toContain('Mira');
        expect(row.textContent).toContain('#general');
        expect(row.textContent).toContain('2 other reports of this');
        expect(row.textContent).not.toMatch(/reporter|reported by/i);
        expect(reportsCalls()[0][1]).toMatchObject({ params: { status: 'open' } });
        expect(document.querySelector('[data-testid="mod-reports"]')!.textContent).toMatch(/never who reported it/);
    });

    it('says so when there is nothing to do', async () => {
        await mount();
        expect(document.body.textContent).toMatch(/No open reports/);
    });

    it('switching to Resolved refetches with that status', async () => {
        await mount();
        const resolved = [...document.querySelectorAll('.seg button, [role="tab"], button')].find(b => b.textContent?.trim() === 'Resolved') as HTMLButtonElement;
        await act(async () => { resolved.click(); });
        for (let i = 0; i < 4; i++) await act(async () => { await Promise.resolve(); });
        expect(reportsCalls().some(c => (c[1] as { params: { status: string } }).params.status === 'resolved')).toBe(true);
    });

    it('"I\'m on it" claims, Resolve resolves, Dismiss dismisses - each a PATCH of that report', async () => {
        get.mockImplementation(async (url: string) => (String(url).endsWith('/reports') ? { data: [report()] } : { data: [] }));
        await mount();
        await act(async () => { btn(/I'm on it/)!.click(); });
        await settle();
        expect(patch.mock.calls[0][1]).toEqual({ claim: true });
        expect(String(patch.mock.calls[0][0])).toContain('/reports/r1');
        await act(async () => { btn(/Resolve$/)!.click(); });
        await settle();
        expect(patch.mock.calls[1][1]).toEqual({ status: 'resolved' });
        await act(async () => { btn(/Dismiss$/)!.click(); });
        await settle();
        expect(patch.mock.calls[2][1]).toEqual({ status: 'dismissed' });
        expect(push).toHaveBeenCalledWith(expect.objectContaining({ kind: 'success', message: 'Report resolved' }));
    });

    it('a claimed report offers Release and shows who is on it', async () => {
        get.mockImplementation(async (url: string) => (String(url).endsWith('/reports') ? { data: [report({ claimed_by: 'u9', claimed_by_username: 'Ana' })] } : { data: [] }));
        await mount();
        expect(document.body.textContent).toContain('Ana is on it');
        await act(async () => { btn(/Release/)!.click(); });
        expect(patch.mock.calls[0][1]).toEqual({ claim: false });
    });

    it('a refused action is toasted with the server\'s message', async () => {
        get.mockImplementation(async (url: string) => (String(url).endsWith('/reports') ? { data: [report()] } : { data: [] }));
        patch.mockRejectedValue({ response: { status: 403, data: { message: 'You lack the required permission for this action' } } });
        await mount();
        await act(async () => { btn(/Resolve$/)!.click(); });
        await settle();
        expect(push).toHaveBeenCalledWith({ kind: 'error', message: 'You lack the required permission for this action' });
    });

    it.each([
        [403, undefined, /do not have permission/],
        [503, { code: 'MIGRATION_PENDING' }, /not available yet/],
        [500, undefined, /Could not load reports/],
    ])('load failure %s is a clear state, with Try again for a transient one', async (status, data, re) => {
        get.mockImplementation(async (url: string) => {
            if (String(url).endsWith('/reports')) throw { response: { status, data } };
            return { data: [] };
        });
        await mount();
        expect(document.querySelector('[data-testid="mod-reports"]')!.textContent).toMatch(re as RegExp);
        if (status === 500) expect(btn(/Try again/)).toBeDefined();
    });

    it('refetches when a mod_report poke arrives for THIS server only', async () => {
        await mount();
        const before = reportsCalls().length;
        await act(async () => { window.dispatchEvent(new CustomEvent(MOD_REPORT_EVENT, { detail: { server_id: 'other-server', report_id: 'x', category: 'spam' } })); });
        for (let i = 0; i < 3; i++) await act(async () => { await Promise.resolve(); });
        expect(reportsCalls().length).toBe(before);
        await act(async () => { window.dispatchEvent(new CustomEvent(MOD_REPORT_EVENT, { detail: { server_id: SERVER.server_id, report_id: 'x', category: 'spam' } })); });
        for (let i = 0; i < 3; i++) await act(async () => { await Promise.resolve(); });
        expect(reportsCalls().length).toBe(before + 1);
    });

    it('Ban… opens the Moderate dialog on Ban for the reported author, and confirming posts the ban with the chosen options', async () => {
        get.mockImplementation(async (url: string) => (String(url).endsWith('/reports') ? { data: [report()] } : { data: [] }));
        post.mockResolvedValue({ data: { ok: true } });
        await mount();
        await act(async () => { btn(/^Ban…/)!.click(); });
        await act(async () => { vi.advanceTimersByTime(80); });
        expect(document.querySelector('.modd-title')?.textContent).toBe('Moderate Mira');
        const ta = document.querySelector('.modd-card textarea') as HTMLTextAreaElement;
        const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!;
        await act(async () => { setter.call(ta, 'harassing members'); ta.dispatchEvent(new Event('input', { bubbles: true })); });
        const confirm = [...document.querySelectorAll('.dlg-foot-actions button')].find(b => b.textContent?.trim() === 'Ban Mira forever') as HTMLButtonElement;
        await act(async () => { confirm.click(); });
        for (let i = 0; i < 3; i++) await act(async () => { await Promise.resolve(); });
        expect(String(post.mock.calls[0][0])).toContain(`/members/${U1}/ban`);
        expect(post.mock.calls[0][1]).toEqual({ reason: 'harassing members' });
    });

    it('a resolved report can be reopened and has no kick / ban shortcuts', async () => {
        get.mockImplementation(async (url: string) => (String(url).endsWith('/reports') ? { data: [report({ status: 'resolved' })] } : { data: [] }));
        await mount();
        expect(btn(/Reopen/)).toBeDefined();
        expect(btn(/^Ban…/)).toBeUndefined();
    });
});

describe('Bulk ban', () => {
    const textarea = () => document.querySelector('[aria-label="User ids to ban"]') as HTMLTextAreaElement;
    const type = async (text: string) => {
        // Pasting ids is behind "Paste user IDs instead"; picking members by name is the everyday way.
        if (!textarea()) { const open = [...document.querySelectorAll('[data-testid="mod-bulk-ban"] button')].find(b => /Paste user IDs instead/.test(b.textContent ?? '')) as HTMLButtonElement; await act(async () => { open.click(); }); }
        const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!;
        await act(async () => { setter.call(textarea(), text); textarea().dispatchEvent(new Event('input', { bubbles: true })); });
    };
    const banBtn = () => [...document.querySelectorAll('[data-testid="mod-bulk-ban"] button')].find(b => /^Ban\s*\d*\s*members?…/.test(b.textContent?.trim() ?? '')) as HTMLButtonElement;

    it('members are picked by name, shown as names (never ids), and counted in the button', async () => {
        await mount();
        expect(textarea()).toBeNull(); // no raw-id box by default
        await act(async () => { (document.querySelector('[aria-label="Add a member to ban"]') as HTMLElement).click(); });
        const opt = [...document.querySelectorAll('[role="option"]')].find(o => o.textContent === 'Mira') as HTMLElement;
        await act(async () => { opt.click(); });
        await act(async () => { vi.advanceTimersByTime(300); });
        const chips = document.querySelector('[data-testid="bulk-picked"]')!;
        expect(chips.textContent).toContain('Mira');
        expect(chips.textContent).not.toContain(U1);
        expect(banBtn().textContent).toMatch(/Ban 1\s+member/);
    });

    it('is disabled with no valid ids, counts valid ones and flags junk', async () => {
        await mount();
        expect(banBtn().disabled).toBe(true);
        await type(`${U1}\nnot-an-id`);
        expect(document.querySelector('[data-testid="mod-bulk-ban"]')!.textContent).toMatch(/1 valid ID/);
        expect(document.querySelector('[data-testid="mod-bulk-ban"]')!.textContent).toMatch(/1 not a user ID/);
        expect(banBtn().disabled).toBe(false);
    });

    it('asks for confirmation naming the count, and only then posts the ids once', async () => {
        post.mockResolvedValue({ data: { ok: true, banned: 1, results: [{ user_id: U1, status: 'banned' }] } });
        await mount();
        await type(U1);
        await act(async () => { banBtn().click(); });
        await act(async () => { vi.advanceTimersByTime(80); });
        expect(post).not.toHaveBeenCalled();
        expect(document.querySelector('.dlg-title')?.textContent).toBe('Ban 1 member from Game night?');
        const confirm = [...document.querySelectorAll('.dlg-foot-actions button')].find(b => b.textContent?.trim() === 'Ban 1') as HTMLButtonElement;
        await act(async () => { confirm.click(); });
        for (let i = 0; i < 4; i++) await act(async () => { await Promise.resolve(); });
        expect(post).toHaveBeenCalledTimes(1);
        expect(String(post.mock.calls[0][0])).toContain('/bans/bulk');
        expect(post.mock.calls[0][1]).toEqual({ user_ids: [U1] });
        expect(document.querySelector('[data-testid="mod-bulk-ban"]')!.textContent).toMatch(/1 of 1 banned/);
    });

    it('a 429 says bulk actions are limited, a refusal shows the server message', async () => {
        post.mockRejectedValueOnce({ response: { status: 429, data: {} } });
        await mount();
        await type(U1);
        await act(async () => { banBtn().click(); });
        await act(async () => { vi.advanceTimersByTime(80); });
        await act(async () => { ([...document.querySelectorAll('.dlg-foot-actions button')].find(b => b.textContent?.trim() === 'Ban 1') as HTMLButtonElement).click(); });
        for (let i = 0; i < 4; i++) await act(async () => { await Promise.resolve(); });
        expect(push).toHaveBeenCalledWith({ kind: 'error', message: expect.stringMatching(/2 a minute/) });
    });
});

describe('Purge', () => {
    it('lists only TEXT channels, validates the count, and is disabled until a channel is chosen', async () => {
        await mount();
        const section = document.querySelector('[data-testid="mod-purge"]')!;
        const purge = [...section.querySelectorAll('button')].find(b => /^Purge…/.test(b.textContent?.trim() ?? '')) as HTMLButtonElement;
        expect(purge.disabled).toBe(true);
        const count = section.querySelector('[aria-label="Number of messages"]') as HTMLInputElement;
        const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
        await act(async () => { setter.call(count, '501'); count.dispatchEvent(new Event('input', { bubbles: true })); });
        expect(section.textContent).toMatch(/At most 500/);
        // open the channel picker: only #general (the huddle is not purgeable)
        await act(async () => { (section.querySelector('button[aria-label="Channel to purge"], button.selt') as HTMLButtonElement).click(); });
        const options = [...document.querySelectorAll('[role="option"]')].map(o => o.textContent);
        expect(options).toContain('#general');
        expect(options.join('|')).not.toMatch(/Voice/);
    });
});
