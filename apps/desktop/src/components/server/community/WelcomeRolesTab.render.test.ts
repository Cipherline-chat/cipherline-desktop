// @vitest-environment jsdom
/** The Welcome & roles page over the real contract: read, save each section with the whole document, what the server answered, role menus (list + delete only), limited and error states. */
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
const del = vi.fn();
vi.mock('axios', () => ({ default: { get: (...a: unknown[]) => get(...a), put: (...a: unknown[]) => put(...a), delete: (...a: unknown[]) => del(...a), isCancel: () => false } }));
const push = vi.fn();
vi.mock('../../../contexts/ToastContext', () => ({ useToast: () => ({ push }) }));

const { WelcomeRolesTab } = await import('./WelcomeRolesTab');

const SID = '3d4e5f6a-7b8c-4d9e-8f0a-1b2c3d4e5f6a';
const MEMBER = '5d4e5f6a-7b8c-4d9e-8f0a-1b2c3d4e5f60';
const CH = '7d4e5f6a-7b8c-4d9e-8f0a-1b2c3d4e5f62';
const MANAGE = Permissions.MANAGE_SERVER;
const apiErr = (status: number, data: Record<string, unknown> = {}) => ({ response: { status, data } });

const baseSettings = () => ({
    pending_migration: false,
    activity: { enabled: false, leaderboard: false, excluded_channel_ids: [CH], tz: 'America/Chicago' },
    welcome: { enabled: true, on: 'join', channel_id: CH, template_id: 'tpl1', notice: true, variant_template_ids: [], role_ids: [MEMBER] },
    sticky_roles: { enabled: true, window_days: 14, blocked_role_ids: [], restore_after_kick: false },
    onboarding: { enabled: false, questions: [] },
});
const aMenu = (id: string, name: string, mode: string) => ({ id, menu: { name, channel_id: CH, mode, blocked_role_ids: [], also_remove_role_ids: [], paused: false, options: [{ id: 'a', role_id: MEMBER, label: 'A' }, { id: 'b', role_id: 'x', label: 'B' }] } });

let settings: unknown;
let menus: unknown;
let root: Root;
let host: HTMLDivElement;
beforeEach(() => {
    get.mockReset(); put.mockReset(); del.mockReset(); push.mockReset();
    settings = baseSettings();
    menus = { pending_migration: false, menus: [aMenu('m1', 'Colour roles', 'unique'), aMenu('m2', 'Pings', 'multi')] };
    get.mockImplementation(async (url: string) => {
        if (/\/automation-settings$/.test(url)) { if (settings instanceof Error) throw settings; return { data: settings }; }
        if (/\/role-menus$/.test(url)) { if (menus instanceof Error) throw menus; return { data: menus }; }
        if (/\/roles$/.test(url)) return { data: [{ role_id: MEMBER, name: 'Member', position: 1, permissions: '0', is_everyone: false }, { role_id: 'k', name: 'Kickers', position: 3, permissions: String(Permissions.KICK_MEMBERS), is_everyone: false }] };
        if (/\/automations$/.test(url)) return { data: { pending_migration: false, automations: [] } };
        if (/\/channels$/.test(url)) return { data: [{ channel_id: CH, name: 'general', kind: 'text' }, { channel_id: 'v', name: 'Lounge', kind: 'voice' }] };
        throw new Error('unexpected GET ' + url);
    });
    put.mockImplementation(async (url: string, body: { value: Record<string, unknown> }) => ({ data: { ok: true, [String(url).split('/').pop() as string]: body.value } }));
    del.mockResolvedValue({ data: { ok: true } });
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
});
afterEach(() => { act(() => root.unmount()); host.remove(); document.body.innerHTML = ''; });

const settle = async (n = 12) => { for (let i = 0; i < n; i++) await act(async () => { await Promise.resolve(); }); };
async function mount(over: Record<string, unknown> = {}, perms: bigint = MANAGE) {
    await act(async () => { root.render(React.createElement(WelcomeRolesTab, { server: { server_id: SID, name: 'Game night' }, token: 'tok', userId: 'u1', myPermissions: perms, ...over } as never)); });
    await settle();
}
const q = <T extends Element = HTMLElement>(sel: string) => document.querySelector<T>(sel);
const qa = (sel: string) => Array.from(document.querySelectorAll<HTMLElement>(sel));
const click = async (el: Element | null | undefined) => { await act(async () => { (el as HTMLElement).click(); }); await settle(); };
const btn = (re: RegExp) => qa('button').find(b => re.test(b.textContent ?? '') || re.test(b.getAttribute('aria-label') ?? ''));
const lastPut = (section: string) => put.mock.calls.filter(c => new RegExp(`/automation-settings/${section}$`).test(String(c[0]))).pop();

describe('reads', () => {
    it('shows each section from GET automation-settings, in words', async () => {
        await mount();
        const w = q('[data-testid=mcm-welcome-card]')!;
        expect(w.textContent).toContain('Everyone gets Member as soon as they join.');
        expect(w.textContent).toContain('A join line goes in #general');
        expect(q('[data-testid=mcm-sticky]')!.textContent).toContain('within 14 days');
        // Activity counting, the leaderboard and level roles moved to their own page (2026-12-06): one pointer line is left here.
        expect(q('[data-testid=mca-panel]')).toBeNull();
        expect(q('[data-testid=mcm-leaderboard-note]')!.textContent).toContain('Insights & activity');
        expect(q('[data-testid=mcm-infocard-note]')!.textContent).toContain('Pinned info cards');
    });
    it('offers to set up onboarding when there are no questions (managers only) and summarises it when there are', async () => {
        await mount();
        expect(q('[data-testid=mcm-onboarding-card]')!.textContent).toContain('No questions yet.');
        expect(btn(/^Onboarding questions: Set up|Set up/)).toBeTruthy();
        act(() => root.unmount());
        root = createRoot(host);
        await mount({}, 0n);
        expect(q('[data-testid=mcm-onboarding-card]')).toBeNull();
        act(() => root.unmount());
        root = createRoot(host);
        settings = { ...baseSettings(), onboarding: { enabled: true, questions: [{ id: 'q', title: 'T', multiple: false, required: false, options: [{ id: 'o', label: 'O', role_ids: [] }] }] } };
        await mount();
        expect(q('[data-testid=mcm-onboarding-card]')!.textContent).toContain('1 question, 1 answer.');
    });
});

describe('saves', () => {
    it('the welcome toggle sends the whole section and keeps the template, then says what the server answered', async () => {
        await mount();
        await click(q('[data-testid=mcm-welcome-card] button[aria-label^="Welcome and starting roles:"]'));
        const c = lastPut('welcome')!;
        expect(c[1]).toEqual({ value: { enabled: false, on: 'join', channel_id: CH, template_id: 'tpl1', notice: true, variant_template_ids: [], role_ids: [MEMBER] } });
        expect(push).toHaveBeenCalledWith(expect.objectContaining({ kind: 'success', message: 'Welcome saved. Off. New members just arrive.' }));
        expect(q('[data-testid=mcm-welcome-card]')!.textContent).toContain('Off. New members just arrive.');
    });

    it('the editor changes the moment and saves it with the other fields untouched', async () => {
        await mount();
        await click(btn(/^Change$/));
        expect(q('[data-testid=mcm-welcome-editor]')).toBeTruthy();
        const save = btn(/^Save welcome$/)!;
        expect((save as HTMLButtonElement).disabled).toBe(true);
        await click(btn(/^Passes checks$/));
        await click(btn(/^Save welcome$/));
        expect(lastPut('welcome')![1].value).toMatchObject({ on: 'verified', role_ids: [MEMBER], channel_id: CH, template_id: 'tpl1' });
    });

    it('the starting-role picker offers no powerful role', async () => {
        await mount();
        await click(btn(/^Change$/));
        await click(q('button[aria-label^="Starting roles:"]'));
        const items = qa('[role=menuitemcheckbox]').map(i => i.textContent);
        expect(items).toContain('Member');
        expect(items).not.toContain('Kickers');
    });

    it('the keep-roles window commits on blur and carries the blocked list', async () => {
        settings = { ...baseSettings(), sticky_roles: { enabled: true, window_days: 14, blocked_role_ids: [CH], restore_after_kick: false } };
        await mount();
        const input = q<HTMLInputElement>('input[aria-label="Days to keep roles"]')!;
        await act(async () => {
            input.focus();
            const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
            set.call(input, '21'); input.dispatchEvent(new Event('input', { bubbles: true }));
        });
        await act(async () => { input.blur(); });
        await settle();
        expect(lastPut('sticky_roles')![1]).toEqual({ value: { enabled: true, window_days: 21, blocked_role_ids: [CH], restore_after_kick: false } });
    });

    it('a refused save shows the server sentence under the control and re-reads the truth', async () => {
        put.mockRejectedValueOnce(apiErr(400, { code: 'INVALID_SETTINGS', message: 'Invalid settings', errors: [{ code: 'ROLE_DANGEROUS', message: '"Mods" carries a powerful permission. It can never be handed out automatically.' }] }));
        await mount();
        const reads = () => get.mock.calls.filter(c => /\/automation-settings$/.test(String(c[0]))).length;
        const before = reads();
        await click(q('[data-testid=mcm-welcome-card] button[aria-label^="Welcome and starting roles:"]'));
        expect(document.body.textContent).toContain('"Mods" carries a powerful permission.');
        expect(reads()).toBe(before + 1);
    });
});

describe('role menus', () => {
    it('lists the menus with their mode and roles, with New and Edit for managers', async () => {
        await mount();
        const rows = qa('[data-testid=mcm-menu]');
        expect(rows).toHaveLength(2);
        expect(rows[0].textContent).toContain('Colour roles');
        expect(rows[0].textContent).toContain('Pick one');
        expect(rows[0].textContent).toContain('2 roles · in #general');
        expect(btn(/new role menu/i)).toBeTruthy();
        expect(qa('[data-testid=mcm-menu-edit]')).toHaveLength(2);
    });
    it('delete asks, then sends DELETE and reloads the list', async () => {
        await mount();
        await click(btn(/^Delete the role menu Pings$/));
        expect(del).not.toHaveBeenCalled();
        await click(btn(/^Delete role menu$/));
        expect(del.mock.calls[0][0]).toMatch(/\/role-menus\/m2$/);
        expect(get.mock.calls.filter(c => /\/role-menus$/.test(String(c[0])))).toHaveLength(2);
    });
    it('an empty list says so plainly', async () => {
        menus = { pending_migration: false, menus: [] };
        await mount();
        expect(q('[data-testid=mcm-menus-empty]')?.textContent).toContain('No role menus on this server.');
    });
    it('a failed read offers Retry', async () => {
        menus = Object.assign(new Error('x'), apiErr(500));
        await mount();
        expect(q('[data-testid=mcm-menus-error]')).toBeTruthy();
    });
});

describe('limited and error states', () => {
    it('a viewer without manager rights sees the menus read-only and no settings are fetched', async () => {
        await mount({}, Permissions.SEND_MESSAGES);
        expect(q('[data-testid=mcm-w-limited]')).toBeTruthy();
        expect(get.mock.calls.some(c => /\/automation-settings$/.test(String(c[0])))).toBe(false);
        expect(qa('[data-testid=mcm-menu]')).toHaveLength(2);
        expect(btn(/^Delete the role menu/)).toBeUndefined();
        expect(q('[data-testid=mcm-activity]')).toBeNull();
    });
    it('a 403 from the server reads the same', async () => {
        settings = Object.assign(new Error('x'), apiErr(403));
        await mount();
        expect(q('[data-testid=mcm-w-limited]')).toBeTruthy();
    });
    it('pending_migration says the settings are not switched on', async () => {
        settings = { pending_migration: true };
        await mount();
        expect(q('[data-testid=mcm-w-pending]')?.textContent).toContain("aren't switched on");
    });
    it('a failed read keeps the header and offers Retry', async () => {
        settings = Object.assign(new Error('x'), apiErr(500));
        await mount();
        expect(q('[data-testid=mcm-w-error]')).toBeTruthy();
        expect(document.body.textContent).toContain('Welcome & roles');
    });
});
