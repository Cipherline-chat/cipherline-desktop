// @vitest-environment jsdom
/**
 * A card's role-menu button, end to end over the real contract: the button opens THAT menu of the card's server, an option click is the same
 * `POST role-menus/:mid/select` the channel strip makes, and the menu's mode / picks / lock / full / expiry are honoured (shown from the
 * server's own read, decided by the server on every click). Only axios, the toast sink and the matchMedia stub are fakes.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
vi.hoisted(() => {
    (window as unknown as { matchMedia: unknown }).matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} });
});

const get = vi.fn();
const post = vi.fn();
vi.mock('axios', () => ({ default: { get: (...a: unknown[]) => get(...a), post: (...a: unknown[]) => post(...a), isCancel: () => false } }));
const push = vi.fn();
vi.mock('../../../contexts/ToastContext', () => ({ useToast: () => ({ push }) }));
vi.mock('../../../utils/openExternalLink', () => ({ openExternalLink: () => ({ ok: true }) }));
vi.mock('../../embeds/useEmbedThumb', () => ({ useEmbedThumb: () => ({ url: null, failed: false }) }));

const { InfoCardView } = await import('../../messageCard/InfoCardView');
const { listenServerPages } = await import('../menu/serverPages');

const SID = '3d4e5f6a-7b8c-4d9e-8f0a-1b2c3d4e5f6a';
const MID = '1d4e5f6a-7b8c-4d9e-8f0a-1b2c3d4e5f61';
const R1 = '5d4e5f6a-7b8c-4d9e-8f0a-1b2c3d4e5f60';
const R2 = '6d4e5f6a-7b8c-4d9e-8f0a-1b2c3d4e5f61';
const content = { card: { title: 'Roles', body: 'Pick yours.', buttons: [{ kind: 'role_menu', label: 'Pick roles', menu_id: MID }] }, fallback_text: 'Roles' };

type Held = { held: string[]; claim?: string };
const menu = (over: Record<string, unknown> = {}, h: Held = { held: [] }) => ({
    id: MID,
    my_claim_role_id: h.claim ?? null,
    menu: { name: 'Pings', mode: 'multi', blocked_role_ids: [], also_remove_role_ids: [], paused: false, options: [{ id: 'a', role_id: R1, label: 'News' }, { id: 'b', role_id: R2, label: 'Events' }], ...over },
    options: [{ id: 'a', role_id: R1, held_by_me: h.held.includes(R1) }, { id: 'b', role_id: R2, held_by_me: h.held.includes(R2) }],
});
const serve = (menus: unknown[]) => get.mockImplementation(async (url: string) => {
    if (/\/role-menus$/.test(url)) return { data: { pending_migration: false, menus } };
    throw new Error('unexpected GET ' + url);
});

let root: Root; let host: HTMLDivElement;
beforeEach(() => {
    get.mockReset(); post.mockReset(); push.mockReset();
    post.mockResolvedValue({ data: { added: [R1] } });
    host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host);
});
afterEach(() => { act(() => root.unmount()); host.remove(); document.body.innerHTML = ''; });
const flush = async () => { for (let i = 0; i < 6; i++) await act(async () => { await Promise.resolve(); await new Promise(r => setTimeout(r, 0)); }); };
const mount = (props: Record<string, unknown> = { server: { serverId: SID, token: 'tok' } }) => act(async () => { root.render(React.createElement(InfoCardView, { content, ...props })); });
const open = async () => { await act(async () => { host.querySelector<HTMLButtonElement>('[data-kind="role_menu"]')!.click(); }); await flush(); };
const dlg = () => document.querySelector<HTMLElement>('[data-testid="card-role-menu"]');
const opts = () => [...document.querySelectorAll<HTMLButtonElement>('[data-testid="card-role-menu-view"] .rmv-opt')];
const optByLabel = (l: string) => opts().find(b => b.textContent?.includes(l))!;

describe('card role-menu button', () => {
    it('is enabled when the card knows its server, and opens that server\'s menu list with the member token', async () => {
        serve([menu()]);
        await mount();
        expect(host.querySelector<HTMLButtonElement>('[data-kind="role_menu"]')!.disabled).toBe(false);
        await open();
        expect(get).toHaveBeenCalledTimes(1);
        expect(get.mock.calls[0][0]).toContain(`/servers/${SID}/role-menus`);
        expect(get.mock.calls[0][1]).toEqual({ headers: { Authorization: 'Bearer tok' } });
        expect(dlg()).not.toBeNull();
        expect(document.querySelector('[data-testid="card-role-menu"] .dlg-title')!.textContent).toBe('Pings');
        expect(opts().map(b => b.textContent)).toEqual([expect.stringContaining('News'), expect.stringContaining('Events')]);
    });

    it('stays disabled with neither a server nor a host', async () => {
        await mount({});
        expect(host.querySelector<HTMLButtonElement>('[data-kind="role_menu"]')!.disabled).toBe(true);
    });

    it('a host that takes the id itself (onOpenRoleMenu) gets it and no dialog opens', async () => {
        const onMenu = vi.fn();
        await mount({ onOpenRoleMenu: onMenu, server: { serverId: SID, token: 'tok' } });
        await act(async () => { host.querySelector<HTMLButtonElement>('[data-kind="role_menu"]')!.click(); });
        expect(onMenu).toHaveBeenCalledWith(MID);
        expect(dlg()).toBeNull();
        expect(get).not.toHaveBeenCalled();
    });

    it('screen 12: with the Roles page host mounted, the button opens that page for this menu and no dialog opens', async () => {
        const seen = vi.fn(() => true);
        const off = listenServerPages(seen);
        try {
            await mount();
            await open();
            expect(seen).toHaveBeenCalledWith({ serverId: SID, page: 'roles', menuId: MID });
            expect(dlg()).toBeNull();
            expect(get).not.toHaveBeenCalled();
        } finally { off(); }
    });

    it('a host that declines (not this account\'s server) leaves the card\'s own dialog to open', async () => {
        serve([menu()]);
        const off = listenServerPages(() => false);
        try {
            await mount();
            await open();
            expect(dlg()).not.toBeNull();
        } finally { off(); }
    });

    it('while the menu loads it says so (status), then shows it', async () => {
        let release!: (v: unknown) => void;
        get.mockImplementation(() => new Promise(r => { release = r; }));
        await mount();
        await act(async () => { host.querySelector<HTMLButtonElement>('[data-kind="role_menu"]')!.click(); });
        await flush();
        expect(document.querySelector('[data-testid="crmd-loading"]')!.getAttribute('role')).toBe('status');
        await act(async () => { release({ data: { pending_migration: false, menus: [menu()] } }); });
        await flush();
        expect(document.querySelector('[data-testid="crmd-loading"]')).toBeNull();
        expect(opts()).toHaveLength(2);
    });
});

describe('claiming from the card (the server decides, the card just asks)', () => {
    it('an option click posts the role CLICKED to select, toasts what the server said, and re-reads the menu', async () => {
        serve([menu()]);
        await mount(); await open();
        await act(async () => { optByLabel('News').click(); });
        await flush();
        expect(post).toHaveBeenCalledTimes(1);
        expect(post.mock.calls[0][0]).toContain(`/servers/${SID}/role-menus/${MID}/select`);
        expect(post.mock.calls[0][1]).toEqual({ role_ids: [R1] });
        expect(post.mock.calls[0][2]).toEqual({ headers: { Authorization: 'Bearer tok' } });
        expect(push).toHaveBeenCalledWith({ kind: 'success', message: 'You now have News.' });
        expect(get).toHaveBeenCalledTimes(2);                                   // the buttons show what you hold now
    });

    it('a role you hold shows as held and a click takes it off (multi mode toggles)', async () => {
        serve([menu({}, { held: [R1] })]);
        post.mockResolvedValue({ data: { removed: [R1] } });
        await mount(); await open();
        expect(optByLabel('News').getAttribute('aria-pressed')).toBe('true');
        await act(async () => { optByLabel('News').click(); });
        await flush();
        expect(post.mock.calls[0][1]).toEqual({ role_ids: [R1] });
        expect(push).toHaveBeenCalledWith({ kind: 'success', message: 'Removed News.' });
    });

    it('max picks: with the limit reached, the other roles are disabled with the reason, and no request is made', async () => {
        serve([menu({ max_picks: 1 }, { held: [R1] })]);
        await mount(); await open();
        const events = optByLabel('Events');
        expect(events.disabled).toBe(true);
        expect(events.getAttribute('data-state')).toBe('at_max');
        expect(events.textContent).toContain('most picks');
        await act(async () => { events.click(); });
        expect(post).not.toHaveBeenCalled();
    });

    it('permanent mode: after the permanent pick every option is closed, nothing can be posted', async () => {
        serve([menu({ mode: 'permanent' }, { held: [R1], claim: R1 })]);
        await mount(); await open();
        expect(document.querySelector('[data-testid="card-role-menu"] .dlg-subtitle')!.textContent).toContain('permanent');
        expect(optByLabel('Events').disabled).toBe(true);
        expect(optByLabel('Events').textContent).toContain('already made your permanent pick');
        await act(async () => { optByLabel('Events').click(); });
        expect(post).not.toHaveBeenCalled();
    });

    it('a paused menu says so and offers nothing to click', async () => {
        serve([menu({ paused: true })]);
        await mount(); await open();
        expect(document.querySelector('.rmv-lock')!.textContent).toBe('This menu is paused right now.');
        expect(opts().every(b => b.disabled)).toBe(true);
    });

    it('an ended menu (expiry in the past) is closed', async () => {
        serve([menu({ expires_at: '2020-01-01T00:00:00.000Z' })]);
        await mount(); await open();
        expect(document.querySelector('.rmv-lock')!.textContent).toBe('This menu has ended.');
        expect(opts().every(b => b.disabled)).toBe(true);
    });

    it('a role with a member limit that is full is disabled ("This role is full.")', async () => {
        const m = menu();
        (m.options[1] as Record<string, unknown>).remaining = 0;
        serve([m]);
        await mount(); await open();
        expect(optByLabel('Events').disabled).toBe(true);
        expect(optByLabel('Events').getAttribute('data-state')).toBe('full');
    });

    it('the server can still refuse a click the card thought was fine: its reason is shown and the menu is re-read', async () => {
        serve([menu()]);
        post.mockRejectedValue({ response: { status: 409, data: { code: 'MENU_FULL' } } });
        await mount(); await open();
        await act(async () => { optByLabel('News').click(); });
        await flush();
        expect(push).toHaveBeenCalledWith({ kind: 'error', message: 'That role is full.' });
        expect(get).toHaveBeenCalledTimes(2);
    });

    it('required role: the server answers MENU_LOCKED and the member is told why, in plain words', async () => {
        serve([menu({ required_role_id: R2 })]);
        post.mockRejectedValue({ response: { status: 403, data: { code: 'MENU_LOCKED', reason: 'REQUIRED_ROLE' } } });
        await mount(); await open();
        await act(async () => { optByLabel('News').click(); });
        await flush();
        expect(push).toHaveBeenCalledWith({ kind: 'error', message: 'You need a specific role to use this menu.' });
    });

    it('a rate limit is a calm sentence, not an error dump', async () => {
        serve([menu()]);
        post.mockRejectedValue({ response: { status: 429 } });
        await mount(); await open();
        await act(async () => { optByLabel('News').click(); });
        await flush();
        expect(push).toHaveBeenCalledWith({ kind: 'error', message: 'Slow down a little, then try again.' });
    });

    it('one claim at a time: every option is disabled while a request is in flight', async () => {
        serve([menu()]);
        let finish!: (v: unknown) => void;
        post.mockImplementation(() => new Promise(r => { finish = r; }));
        await mount(); await open();
        await act(async () => { optByLabel('News').click(); });
        expect(optByLabel('Events').disabled).toBe(true);
        expect(optByLabel('News').getAttribute('aria-busy')).toBe('true');
        await act(async () => { finish({ data: { added: [R1] } }); });
        await flush();
        expect(optByLabel('Events').disabled).toBe(false);
    });
});

describe('what the card can and cannot reach', () => {
    it('a menu id this server does not have (deleted, or another server\'s) is "no longer exists", with nothing to claim', async () => {
        serve([{ ...menu(), id: '2d4e5f6a-7b8c-4d9e-8f0a-1b2c3d4e5f62' }]);
        await mount(); await open();
        expect(document.querySelector('[data-testid="crmd-gone"]')!.textContent).toContain('no longer exists');
        expect(opts()).toHaveLength(0);
        expect(post).not.toHaveBeenCalled();
    });

    it('menus not switched on for the server (pending migration) reads as a load failure with a retry that works', async () => {
        get.mockImplementationOnce(async () => ({ data: { pending_migration: true, menus: [] } }));
        serve([menu()]);
        await mount(); await open();
        expect(document.querySelector('[data-testid="crmd-failed"]')).not.toBeNull();
        await act(async () => { [...document.querySelectorAll<HTMLButtonElement>('[data-testid="crmd-failed"] button')][0].click(); });
        await flush();
        expect(opts().length).toBeGreaterThan(0);
    });

    it('a failed read (network) shows the retry', async () => {
        get.mockRejectedValue(new Error('offline'));
        await mount(); await open();
        expect(document.querySelector('[data-testid="crmd-failed"]')).not.toBeNull();
        expect(opts()).toHaveLength(0);
    });

    it('no token (signed out): the same failure message, and nothing is requested', async () => {
        await mount({ server: { serverId: SID, token: null } }); await open();
        expect(document.querySelector('[data-testid="crmd-failed"]')).not.toBeNull();
        expect(get).not.toHaveBeenCalled();
        expect(post).not.toHaveBeenCalled();
    });

    it('Close dismisses the dialog and the card is untouched', async () => {
        serve([menu()]);
        await mount(); await open();
        const close = [...document.querySelectorAll<HTMLButtonElement>('[data-testid="card-role-menu"] button')].find(b => b.textContent === 'Close')!;
        await act(async () => { close.click(); });
        await act(async () => { await new Promise(r => setTimeout(r, 400)); });
        expect(dlg()).toBeNull();
        expect(host.querySelector('.icard-title')!.textContent).toBe('Roles');
    });
});
