// @vitest-environment jsdom
/**
 * The server menu (UX round 2026-12-02, screens 08/13/22/24), on the REAL ServerChannelList: the server NAME is the menu's button,
 * the old sliders button is gone, each row reaches its action (the member pages through the page bus, the member's own settings at
 * the right page, the staff rows only when the caller passed them), and focus comes back to the name. Only axios is faked.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { ChannelInfo, ServerInfo } from '../../hooks/useServers';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
vi.hoisted(() => {
    window.matchMedia = ((q: string) => ({
        matches: false, media: q, onchange: null,
        addEventListener: () => {}, removeEventListener: () => {},
        addListener: () => {}, removeListener: () => {}, dispatchEvent: () => false,
    })) as unknown as typeof window.matchMedia;
});
vi.mock('axios', async (importOriginal) => {
    const actual = await importOriginal<typeof import('axios')>();
    const ok = () => Promise.resolve({ data: [] });
    // This server has role menus and counts activity, so the menu keeps Roles and Leaderboard (they hide when empty or off).
    const get = (url: string) => Promise.resolve({ data: /\/role-menus$/.test(String(url)) ? { menus: [{ id: 'm1' }] } : /\/activity\/me$/.test(String(url)) ? { counting: true } : [] });
    return { ...actual, default: { ...actual.default, get, patch: ok, post: ok, put: ok, delete: ok } };
});

const { default: ServerChannelList } = await import('./ServerChannelList');
const { listenServerPages } = await import('./menu/serverPages');

const SERVER = {
    server_id: 's1', name: 'Maker Collective', description: null, icon_attachment: null, icon_key_b64: null, icon_nonce_b64: null,
    banner_attachment: null, banner_key_b64: null, banner_nonce_b64: null, owner_user_id: 'owner', created_at: '',
} as ServerInfo;
const CHANNELS: ChannelInfo[] = [{
    channel_id: 'general', server_id: 's1', kind: 'text', name: 'general', topic: null, icon_emoji: null, icon_name: null,
    position: 1000, parent_category_id: null, active_call_session_id: null, member_limit: null, max_calls: null,
}];

let host: HTMLDivElement;
let root: Root;
const offs: Array<() => void> = [];
beforeEach(() => {
    vi.useFakeTimers();
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
});
afterEach(() => {
    while (offs.length) offs.pop()!();
    act(() => root.unmount());
    host.remove();
    document.body.innerHTML = '';
    vi.useRealTimers();
});

async function mount(props: Record<string, unknown> = {}) {
    await act(async () => {
        root.render(React.createElement(ServerChannelList, {
            server: SERVER, channels: CHANNELS, categories: [], loading: false,
            activeChannelId: null, onSelectChannel: () => {}, token: 't', userId: 'member', ...props,
        }));
    });
}
const trigger = () => host.querySelector<HTMLButtonElement>('[data-testid="server-menu-open"]')!;
const rows = () => Array.from(document.querySelectorAll<HTMLButtonElement>('[role="menu"] [role="menuitem"]'));
const labels = () => rows().map(r => r.querySelector('.clabel')?.textContent ?? '');
const openMenu = async () => { await act(async () => { trigger().click(); }); };
/** Click a row, then let the pick flash (170 ms) and the close (120 ms) run. */
const pick = async (label: string) => {
    const r = rows().find(x => x.querySelector('.clabel')?.textContent === label);
    if (!r) throw new Error(`no row "${label}" in ${JSON.stringify(labels())}`);
    await act(async () => { r.click(); });
    await act(async () => { vi.advanceTimersByTime(400); });
};

describe('the server menu', () => {
    it('the server NAME is a menu button; the old sliders ("Server Options") button is gone', async () => {
        await mount({ onOpenMemberOptions: () => {} });
        const b = trigger();
        expect(b.textContent).toContain('Maker Collective');
        expect(b.getAttribute('aria-haspopup')).toBe('menu');
        expect(b.getAttribute('aria-expanded')).toBe('false');
        expect(host.querySelector('[aria-label="Server Options"]')).toBeNull();
        expect(host.querySelector('[title="Server Options"]')).toBeNull();
    });

    it('a member sees the pages, their own settings, Invite and Leave, and no staff rows', async () => {
        await mount({ onOpenMemberOptions: () => {}, onOpenInvite: () => {}, onLeaveServer: () => {} });
        await openMenu();
        expect(trigger().getAttribute('aria-expanded')).toBe('true');
        expect(labels()).toEqual([
            'Server guide', 'Roles', 'Leaderboard', 'Notifications', 'My profile here', 'Storage', 'Invite people', 'Boost server', 'Leave server',
        ]);
    });

    it('a moderator also sees Moderation and Server settings', async () => {
        await mount({ onOpenMemberOptions: () => {}, onOpenModInbox: () => {}, onOpenServerSettings: () => {}, onLeaveServer: () => {} });
        await openMenu();
        expect(labels()).toEqual(expect.arrayContaining(['Moderation', 'Server settings']));
        expect(labels().indexOf('Moderation')).toBeLessThan(labels().indexOf('Leave server'));
    });

    it('the owner\'s Leave row says they cannot, and is disabled', async () => {
        await mount({ userId: 'owner', onOpenMemberOptions: () => {} });
        await openMenu();
        const r = rows().find(x => x.textContent?.includes('Owner'))!;
        expect(r.disabled).toBe(true);
        expect(labels()).not.toContain('Leave server');
    });

    it.each([
        ['Server guide', 'guide'],
        ['Roles', 'roles'],
        ['Leaderboard', 'activity'],
    ] as const)('"%s" asks the page host for the %s page of THIS server', async (label, page) => {
        const seen = vi.fn(() => true);
        offs.push(listenServerPages(seen));
        await mount({ onOpenMemberOptions: () => {} });
        await openMenu();
        await pick(label);
        expect(seen).toHaveBeenCalledWith({ serverId: 's1', page });
    });

    it.each([
        ['Notifications', 'notifications'],
        ['My profile here', 'identity'],
        ['Storage', 'storage'],
    ] as const)('"%s" opens the member settings at the %s page', async (label, tab) => {
        const onOpenMemberOptions = vi.fn();
        await mount({ onOpenMemberOptions });
        await openMenu();
        await pick(label);
        expect(onOpenMemberOptions).toHaveBeenCalledWith(tab);
    });

    it('Moderation runs the Mod inbox opener it was given; Leave runs the leave action', async () => {
        const onOpenModInbox = vi.fn();
        const onLeaveServer = vi.fn();
        await mount({ onOpenModInbox, onLeaveServer });
        await openMenu();
        await pick('Moderation');
        expect(onOpenModInbox).toHaveBeenCalledTimes(1);
        await openMenu();
        await pick('Leave server');
        expect(onLeaveServer).toHaveBeenCalledTimes(1);
    });

    it('picking a row hands focus back to the name first (so a pop-up it opens returns focus there)', async () => {
        let focusedAtRun: Element | null = null;
        await mount({ onOpenMemberOptions: () => { focusedAtRun = document.activeElement; } });
        await openMenu();
        await pick('Storage');
        expect(focusedAtRun).toBe(trigger());
    });

    it('Escape closes the menu and focus returns to the name', async () => {
        await mount({ onOpenMemberOptions: () => {} });
        await openMenu();
        expect(rows().length).toBeGreaterThan(0);
        const menu = document.querySelector<HTMLElement>('[role="menu"]')!;
        await act(async () => { menu.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); });
        await act(async () => { vi.advanceTimersByTime(400); });
        expect(document.querySelector('[role="menu"]')).toBeNull();
        expect(trigger().getAttribute('aria-expanded')).toBe('false');
        expect(document.activeElement).toBe(trigger());
    });

    it('clicking the name again closes the menu', async () => {
        await mount({ onOpenMemberOptions: () => {} });
        await openMenu();
        await openMenu();
        await act(async () => { vi.advanceTimersByTime(400); });
        expect(document.querySelector('[role="menu"]')).toBeNull();
    });
});
