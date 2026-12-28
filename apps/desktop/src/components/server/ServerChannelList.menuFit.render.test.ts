// @vitest-environment jsdom
/**
 * Menu fit (UX fix round 2026-12-03): the server menu is wide enough for its longest row, the header gives the name the room (invite
 * and gear moved into the menu; the Moderation shield stays), a banner shows whole (2.5:1, height follows width), and the member pages
 * share the Server guide / Roles / Leaderboard frame. Original header of the file this was cloned from:
 * The server menu (UX round 2026-12-02, screens 08/13/22/24), on the REAL ServerChannelList: the server NAME is the menu's button,
 * the old sliders button is gone, each row reaches its action (the member pages through the page bus, the member's own settings at
 * the right page, the staff rows only when the caller passed them), and focus comes back to the name. Only axios is faked.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { ChannelInfo, ServerInfo } from '../../hooks/useServers';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
const SERVER_MENU_CSS = readFileSync(join(__dirname, '..', '..', 'styles', 'server-menu.css'), 'utf8');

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

vi.mock('../../contexts/AuthContext', async (orig) => ({ ...(await orig<object>()), useAuth: () => ({ user: { username: 'ada', avatar_attachment: null } }) }));

const { default: ServerChannelList } = await import('./ServerChannelList');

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


const { buildServerMenuItems, SERVER_MENU_WIDTH } = await import('./menu/serverMenu');
const { ServerMemberOptionsModal } = await import('./ServerMemberOptionsModal');
const { ServerPageShell } = await import('./menu/ServerPageShell');

const BANNER = { ...SERVER, banner_attachment: 'att1', banner_key_b64: 'k', banner_nonce_b64: 'n' } as ServerInfo;

describe('menu fit', () => {
    it('the menu is wider than the right-click default and fits its longest label in full (no ellipsis)', async () => {
        await mount({ onOpenMemberOptions: () => {}, onOpenInvite: () => {}, onOpenModInbox: () => {}, onOpenServerSettings: () => {}, onLeaveServer: () => {} });
        await openMenu();
        const menu = document.querySelector<HTMLElement>('[role="menu"]')!;
        expect(parseInt(menu.style.width, 10)).toBe(SERVER_MENU_WIDTH);
        expect(SERVER_MENU_WIDTH).toBeGreaterThan(220);
        // Row = 11px padding x2 + 16px icon + 10px gap + label at 13.5px bold (about 8px per character, generously).
        const longest = Math.max(...labels().map(l => l.length));
        expect(labels()).toContain('Leaderboard');
        expect(longest * 8 + 22 + 16 + 10 + 12 /* menu padding */).toBeLessThanOrEqual(SERVER_MENU_WIDTH);
        const items = buildServerMenuItems({ isOwner: true, onBoost: () => {}, onGuide: () => {}, onRoles: () => {}, onActivity: () => {}, onNotifications: () => {}, onProfile: () => {}, onStorage: () => {}, onInvite: () => {}, onModeration: () => {}, onServerSettings: () => {} });
        const all = items.map(i => ('label' in i ? i.label : '')).filter(Boolean);
        expect(Math.max(...all.map(l => l.length)) * 8 + 60).toBeLessThanOrEqual(SERVER_MENU_WIDTH);
    });

    it('the header keeps only the Moderation shield: invite and gear live in the menu, the name has the room and a full-name tooltip', async () => {
        const name = 'Northwind Community Hub';
        await mount({ server: { ...SERVER, name }, onOpenInvite: () => {}, onOpenServerSettings: () => {}, onOpenModInbox: () => {}, modInboxCount: 3 });
        expect(host.querySelector('[data-testid="mod-inbox-open"]')).not.toBeNull();
        expect(host.querySelector('.mi-shield-badge')?.textContent).toBe('3');
        expect(host.querySelector('[aria-label="Invite People"], [aria-label="Manage Server"]')).toBeNull();
        expect(trigger().getAttribute('title')).toBe(name);
        const nameEl = trigger().querySelector<HTMLElement>('.srv-menu-name')!;
        expect(nameEl.textContent).toBe(name);
        await openMenu();
        expect(labels()).toEqual(expect.arrayContaining(['Invite people', 'Server settings']));
    });

    it('a banner shows whole: 2.5:1 with the height following the width, not a fixed height', async () => {
        await mount({ server: BANNER });
        const b = host.querySelector<HTMLElement>('[data-testid="server-banner"]')!;
        expect(b.style.aspectRatio.replace(/\s/g, '')).toBe('5/2');
        expect(b.className).not.toMatch(/\bh-36\b|\bh-\[/);
    });

    it('with a banner the server name sits UNDER it, never on top of it (owner, 2026-12-03: at 1000 wide the name hid the banner\'s own title)', async () => {
        await mount({ server: BANNER, onOpenModInbox: () => {}, modInboxCount: 2 });
        const b = host.querySelector<HTMLElement>('[data-testid="server-banner"]')!;
        const row = host.querySelector<HTMLElement>('[data-testid="server-title-row"]')!;
        expect(b.contains(trigger())).toBe(false);
        expect(b.contains(host.querySelector('[data-testid="mod-inbox-open"]'))).toBe(false);
        expect(row.contains(trigger())).toBe(true);
        expect(row.className).not.toMatch(/\babsolute\b/);
        // No text is laid over the picture.
        expect(b.querySelector('button, h2')).toBeNull();
        // Only a short fade at its foot (owner 2026-12-07: fade back, less drawn out): the picture's bottom 30%, never the old h-16 band.
        // No colour band is laid over it either: the fade is the banner's own mask.
        expect(b.querySelector('[class*="bg-gradient"], [data-testid="server-banner-fade"]')).toBeNull();
        expect(b.classList.contains('srv-banner-fade')).toBe(true);
        const rule = /\.srv-banner-fade\s*\{([^}]*)\}/.exec(SERVER_MENU_CSS)?.[1] ?? '';
        expect(rule).toMatch(/linear-gradient\(to top, transparent 0%,[^;]* black 30%\)/);
        expect(rule).toMatch(/(^|[\s;])mask-image:\s*var\(--srv-fade\)/);
        expect(rule).toMatch(/-webkit-mask-image:\s*var\(--srv-fade\)/);
        // The row follows the banner in the masthead.
        expect(b.compareDocumentPosition(row) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    });

    it('a server without a banner keeps its fixed identity strip', async () => {
        await mount();
        const m = host.querySelector<HTMLElement>('[data-testid="server-masthead"]')!;
        expect(m.getAttribute('style') ?? '').not.toContain('aspect-ratio');
        expect(m.className).toContain('h-[92px]');
    });

    it('a server-menu pop-up opens with focus on its title, so no "Close" tooltip shows and ONE Escape closes it (owner, 2026-12-03)', async () => {
        const onClose = vi.fn();
        await act(async () => {
            root.render(React.createElement(ServerPageShell, { open: true, server: SERVER as never, token: 't', title: 'Server guide', pageKey: 'guide', onClose, children: React.createElement('p', null, 'Welcome') }));
        });
        await act(async () => { vi.advanceTimersByTime(50); }); // ClModal focuses inside a requestAnimationFrame (faked here)
        const title = document.querySelector<HTMLElement>('[data-testid="server-page-title"]')!;
        expect(document.activeElement).toBe(title);
        expect(document.querySelector('[role="tooltip"]')).toBeNull();
        await act(async () => { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); });
        expect(onClose).toHaveBeenCalledTimes(1);
        act(() => root.render(React.createElement('div')));
    });

    it('Notifications / My profile here / Storage use the same frame as Server guide / Roles / Leaderboard', async () => {
        const page = (child: React.ReactElement) => act(async () => { root.render(child); });
        await page(React.createElement(ServerPageShell, { open: true, server: SERVER as never, token: 't', title: 'Roles', pageKey: 'roles', onClose: () => {}, children: 'x' }));
        const ref = { card: document.querySelector<HTMLElement>('[role=dialog]')!, head: document.querySelector('.spg-head')!.className, title: document.querySelector('.spg-title')!.tagName };
        const refWidth = ref.card.parentElement?.style.width || ref.card.style.width;
        act(() => root.render(React.createElement('div')));
        for (const tab of ['notifications', 'identity', 'storage'] as const) {
            await page(React.createElement(ServerMemberOptionsModal, {
                server: SERVER as never, page: tab, userId: 'u1', token: 't', notifMode: 'all', onSetNotif: () => {},
                localStats: { totalBytes: 0, messageCount: 0, attachmentCount: 0, attachmentBytes: 0 },
                defaultMessageRetention: 'never', defaultAttachmentRetention: 'never', onClose: () => {},
            }));
            expect(document.querySelector('.spg-head')!.className).toBe(ref.head);
            expect(document.querySelector('h2.spg-title')).not.toBeNull();
            expect(document.querySelector('.spg-icon')).not.toBeNull();
            const card = document.querySelector<HTMLElement>('[role=dialog]')!;
            expect(card.parentElement?.style.width || card.style.width).toBe(refWidth);
            expect(document.querySelector('.spg-body')).not.toBeNull();
        }
    });
});
