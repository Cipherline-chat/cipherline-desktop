// @vitest-environment jsdom
/**
 * The server menu's member pages (UX round 2026-12-02), on the REAL host and pages: the Server guide (screen 08: welcome card, rules
 * with the agree button, where to start), the Roles page (screens 12/13), page swaps inside one pop-up, focus, and the rules
 * acceptance reaching every other screen that holds the rules hook. Fakes: axios, the toast sink, the info-card reads (the welcome
 * card's fetch + on-device decrypt, which has its own tests), the server icon and the activity card (ActivityPanel.render.test.ts).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
vi.hoisted(() => {
    window.matchMedia = ((q: string) => ({
        matches: false, media: q, onchange: null,
        addEventListener: () => {}, removeEventListener: () => {},
        addListener: () => {}, removeListener: () => {}, dispatchEvent: () => false,
    })) as unknown as typeof window.matchMedia;
});
Element.prototype.scrollIntoView = function scrollIntoView() {};

const get = vi.fn();
const post = vi.fn();
vi.mock('axios', () => ({ default: { get: (...a: unknown[]) => get(...a), post: (...a: unknown[]) => post(...a), isCancel: () => false } }));
const push = vi.fn();
vi.mock('../../../contexts/ToastContext', () => ({ useToast: () => ({ push }) }));
vi.mock('../../../utils/openExternalLink', () => ({ openExternalLink: () => ({ ok: true }) }));
vi.mock('../../embeds/useEmbedThumb', () => ({ useEmbedThumb: () => ({ url: null, failed: false }) }));
vi.mock('../ServerIcon', () => ({ ServerIcon: () => null }));
vi.mock('../community/MemberActivityCard', async () => {
    const { createElement } = await import('react');
    return { MemberActivityCard: (p: { server: { name: string } }) => createElement('div', { 'data-testid': 'mca-stub' }, p.server.name) };
});
const listInfoCards = vi.fn();
const loadInfoCardContent = vi.fn();
vi.mock('../../../utils/infoCards', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../../../utils/infoCards')>()),
    listInfoCards: (...a: unknown[]) => listInfoCards(...a),
    loadInfoCardContent: (...a: unknown[]) => loadInfoCardContent(...a),
}));

const { ServerPagesHost } = await import('./ServerPagesHost');
const { openServerPage } = await import('./serverPages');
const { useRulesAcceptance } = await import('../../../hooks/useRulesAcceptance');
const { orderMenus } = await import('./ServerRolesPage');

const SID = '3d4e5f6a-7b8c-4d9e-8f0a-1b2c3d4e5f6a';
const M1 = '1d4e5f6a-7b8c-4d9e-8f0a-1b2c3d4e5f61';
const M2 = '2d4e5f6a-7b8c-4d9e-8f0a-1b2c3d4e5f62';
const R1 = '5d4e5f6a-7b8c-4d9e-8f0a-1b2c3d4e5f60';
const R2 = '6d4e5f6a-7b8c-4d9e-8f0a-1b2c3d4e5f61';
const SERVER = {
    server_id: SID, name: 'Game night', description: 'Board games on Fridays.', icon_attachment: null, icon_key_b64: null, icon_nonce_b64: null,
    banner_attachment: null, banner_key_b64: null, banner_nonce_b64: null, owner_user_id: 'owner', created_at: '', system_channel_id: 'c-welcome',
};
const CHANNELS = [
    { channel_id: 'c-welcome', name: 'welcome', kind: 'text', position: 0 },
    { channel_id: 'c-rules', name: 'rules', kind: 'text', position: 1 },
    { channel_id: 'c-intro', name: 'introductions', kind: 'text', position: 2 },
    { channel_id: 'c-roles', name: 'pick-your-roles', kind: 'text', position: 3 },
];
const WELCOME = {
    card: { title: 'Welcome to Game night', body: 'Read #rules, then say hi in #introductions.', buttons: [{ kind: 'role_menu', label: 'Choose your pings', menu_id: M2 }] },
    fallback_text: 'Welcome to Game night',
};
const menu = (id: string, name: string, channel_id: string | null = null) => ({
    id, my_claim_role_id: null,
    menu: { name, mode: 'multi', channel_id, blocked_role_ids: [], also_remove_role_ids: [], paused: false, options: [{ id: 'a', role_id: R1, label: 'News' }, { id: 'b', role_id: R2, label: 'Events' }] },
    options: [{ id: 'a', role_id: R1, held_by_me: false }, { id: 'b', role_id: R2, held_by_me: false }],
});

let rules: unknown;
let menus: unknown;
let root: Root;
let host: HTMLDivElement;
const onOpenChannel = vi.fn();
beforeEach(() => {
    get.mockReset(); post.mockReset(); push.mockReset(); onOpenChannel.mockReset(); listInfoCards.mockReset(); loadInfoCardContent.mockReset();
    rules = { rules: [{ title: 'Be kind', detail: 'No harassment.' }], gate: true, rules_version: 1, accepted: false };
    menus = { pending_migration: false, menus: [menu(M1, 'Games', 'c-roles'), menu(M2, 'Pings')] };
    get.mockImplementation(async (url: string) => {
        const pick = (v: unknown) => { if (v && typeof v === 'object' && 'response' in (v as object)) throw v; return { data: v }; };
        if (/\/rules$/.test(url)) return pick(rules);
        if (/\/role-menus$/.test(url)) return pick(menus);
        throw new Error('unexpected GET ' + url);
    });
    post.mockImplementation(async (url: string) => (/\/select$/.test(url) ? { data: { added: [R1] } } : { data: { ok: true } }));
    listInfoCards.mockResolvedValue({ pending_migration: false, cards: [{ channel_id: 'c-welcome', message_id: 'm1', position: 'top' }] });
    loadInfoCardContent.mockResolvedValue({ kind: 'ok', content: WELCOME });
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
});
afterEach(() => { act(() => root.unmount()); host.remove(); document.body.innerHTML = ''; });

const settle = async (n = 10) => { for (let i = 0; i < n; i++) await act(async () => { await new Promise(r => setTimeout(r, 0)); }); };
const wait = async (ms: number) => { await act(async () => { await new Promise(r => setTimeout(r, ms)); }); };
const q = <T extends HTMLElement = HTMLElement>(sel: string) => document.querySelector<T>(sel);
const qa = (sel: string) => Array.from(document.querySelectorAll<HTMLElement>(sel));
const click = async (el: Element | null | undefined) => { if (!el) throw new Error('nothing to click'); await act(async () => { (el as HTMLElement).click(); }); await settle(); };
const btn = (re: RegExp) => qa('button').find(b => re.test(b.textContent ?? '') || re.test(b.getAttribute('aria-label') ?? ''));

/** A second screen holding the rules hook for the same server (stands for the message box's line). */
const RulesProbe: React.FC = () => {
    const r = useRulesAcceptance(SID, 'tok', true);
    return React.createElement('span', { 'data-testid': 'probe' }, r.card ? (r.needsAccept ? 'asks' : 'agreed') : 'none');
};

let servers: unknown[] = [SERVER];
async function mount(extra?: React.ReactElement) {
    await act(async () => {
        root.render(React.createElement(React.Fragment, null,
            React.createElement(ServerPagesHost, { token: 'tok', userId: 'u1', servers: servers as never, channelsOf: () => CHANNELS as never, onOpenChannel }),
            extra ?? null,
        ));
    });
    await settle();
}
const open = async (req: Parameters<typeof openServerPage>[0]) => {
    let handled = false;
    await act(async () => { handled = openServerPage(req); });
    await settle();
    return handled;
};

describe('ServerPagesHost', () => {
    beforeEach(() => { servers = [SERVER]; });

    it('draws nothing until asked; a request for a server this account is not in is not taken', async () => {
        await mount();
        expect(q('.spg')).toBeNull();
        expect(await open({ serverId: 'someone-else', page: 'guide' })).toBe(false);
        expect(q('.spg')).toBeNull();
    });

    it('one pop-up per page, titled with the page and the server', async () => {
        await mount();
        expect(await open({ serverId: SID, page: 'activity' })).toBe(true);
        expect(q('[data-testid=server-page-activity]')).not.toBeNull();
        expect(q('[data-testid=server-page-title]')?.textContent).toBe('Leaderboard & my activity');
        expect(q('.spg-sub')?.textContent).toBe('Game night');
        expect(q('[data-testid=mca-stub]')).not.toBeNull();
        expect(q('[role=dialog]')?.getAttribute('aria-label')).toBe('Leaderboard & my activity, Game night');
    });

    it('Close returns focus to whatever opened the page', async () => {
        await mount();
        const opener = document.createElement('button');
        document.body.appendChild(opener);
        opener.focus();
        await open({ serverId: SID, page: 'roles' });
        expect(document.activeElement).not.toBe(opener);
        await click(btn(/^Close$/));
        await wait(320);
        expect(q('.spg')).toBeNull();
        expect(document.activeElement).toBe(opener);
    });

    it('a page whose server goes away closes itself', async () => {
        await mount();
        await open({ serverId: SID, page: 'guide' });
        expect(q('.spg')).not.toBeNull();
        servers = [];
        await mount();
        expect(q('.spg')).toBeNull();
    });
});

describe('Server guide (screen 08)', () => {
    beforeEach(() => { servers = [SERVER]; });

    it('three parts: the welcome card, the rules with the agree button, and where to start', async () => {
        await mount();
        await open({ serverId: SID, page: 'guide' });
        expect(q('[data-testid=server-page-title]')?.textContent).toBe('Server guide');
        // Welcome: the pinned card of the system channel, drawn by the safe card renderer.
        expect(listInfoCards).toHaveBeenCalledWith(SID, 'tok', { force: false });
        expect(loadInfoCardContent).toHaveBeenCalledWith('c-welcome', 'm1', 'tok');
        expect(q('[data-testid=guide-welcome-card]')?.textContent).toContain('Welcome to Game night');
        // Rules: the list, "Not agreed yet", the footer and the button.
        const rulesSec = q('[data-testid=guide-rules]')!;
        expect(rulesSec.textContent).toContain('Be kind');
        expect(rulesSec.textContent).toContain('Not agreed yet');
        expect(q('[data-testid=guide-rules-agree]')?.textContent).toContain('You can read without agreeing. Agreeing lets you chat.');
        expect(q('[data-testid=guide-rules-agree] button')?.textContent).toBe('I’ll follow these rules');
        // Where to start: "Choose your roles" (the server has role menus), then the channels the card names, in its order.
        expect(q('[data-testid=guide-start-roles]')?.textContent).toContain('Choose your roles');
        expect(qa('[data-testid=guide-start-channel]').map(b => b.textContent)).toEqual(['rules', 'introductions']);
    });

    it('agreeing: POST rules/accept, the page says so, and every other screen holding the rules stops asking', async () => {
        await mount(React.createElement(RulesProbe));
        expect(q('[data-testid=probe]')?.textContent).toBe('asks');
        await open({ serverId: SID, page: 'guide' });
        const getsBefore = get.mock.calls.length;
        await click(q('[data-testid=guide-rules-agree] button'));
        expect(post.mock.calls[0][0]).toMatch(new RegExp(`/servers/${SID}/rules/accept$`));
        expect(q('[data-testid=guide-rules-agree]')).toBeNull();
        expect(q('[data-testid=guide-rules-agreed]')?.textContent).toContain('You agreed to these rules.');
        expect(q('[data-testid=guide-rules]')?.textContent).toContain('You agreed');
        expect(q('[data-testid=probe]')?.textContent).toBe('agreed');
        expect(get.mock.calls.length).toBe(getsBefore); // heard, not re-fetched
    });

    it('a failed agree keeps the button and says why', async () => {
        post.mockRejectedValueOnce({ response: { status: 500 } });
        await mount();
        await open({ serverId: SID, page: 'guide' });
        await click(q('[data-testid=guide-rules-agree] button'));
        expect(q('[data-testid=guide-rules-agree] [role=alert]')?.textContent).toMatch(/Try again/);
        expect(q('[data-testid=guide-rules-agree] button')).not.toBeNull();
    });

    it('"Read the rules" (focus: rules) lands on the agree button', async () => {
        await mount();
        await open({ serverId: SID, page: 'guide', focus: 'rules' });
        await wait(120);
        expect(document.activeElement).toBe(q('[data-testid=guide-rules-agree] button'));
    });

    it('already agreed: a quiet "You agreed" line, no button', async () => {
        rules = { rules: [{ title: 'Be kind' }], gate: true, rules_version: 1, accepted: true };
        await mount();
        await open({ serverId: SID, page: 'guide' });
        expect(q('[data-testid=guide-rules-agreed]')).not.toBeNull();
        expect(q('[data-testid=guide-rules-agree]')).toBeNull();
    });

    it('no rules written: says so; the gate off: no pill, no button', async () => {
        rules = { rules: [], gate: false, rules_version: 1, accepted: false };
        await mount();
        await open({ serverId: SID, page: 'guide' });
        expect(q('[data-testid=guide-rules-empty]')).not.toBeNull();
        expect(q('[data-testid=guide-rules]')?.textContent).not.toContain('Not agreed yet');
        expect(q('[data-testid=guide-rules-agree]')).toBeNull();
    });

    it('the rules read fails: a Retry that loads them', async () => {
        const good = rules;
        rules = { response: { status: 500 } };
        await mount();
        await open({ serverId: SID, page: 'guide' });
        expect(q('[data-testid=guide-rules-error]')).not.toBeNull();
        rules = good;
        await click(btn(/^Retry$/));
        expect(q('[data-testid=guide-rules-error]')).toBeNull();
        expect(q('[data-testid=guide-rules]')?.textContent).toContain('Be kind');
    });

    it('no pinned card: the server description stands in; with no description either, the Welcome part is left out', async () => {
        listInfoCards.mockResolvedValue({ pending_migration: false, cards: [] });
        await mount();
        await open({ serverId: SID, page: 'guide' });
        expect(q('[data-testid=guide-description]')?.textContent).toBe('Board games on Fridays.');
        expect(loadInfoCardContent).not.toHaveBeenCalled();
        // No card names any channel: the system channel is where to start.
        expect(qa('[data-testid=guide-start-channel]').map(b => b.textContent)).toEqual(['welcome']);

        act(() => root.unmount());
        root = createRoot(host);
        servers = [{ ...SERVER, description: null }];
        await mount();
        await open({ serverId: SID, page: 'guide' });
        expect(q('#spg-welcome-h')).toBeNull();
        expect(q('[data-testid=guide-rules]')).not.toBeNull();
    });

    it('a card this device cannot open yet: a note with Try again, which re-reads it', async () => {
        loadInfoCardContent.mockResolvedValueOnce({ kind: 'locked' });
        await mount();
        await open({ serverId: SID, page: 'guide' });
        expect(q('[data-testid=guide-welcome-error]')).not.toBeNull();
        await click(btn(/^Try again$/));
        expect(listInfoCards).toHaveBeenLastCalledWith(SID, 'tok', { force: true });
        expect(q('[data-testid=guide-welcome-card]')).not.toBeNull();
    });

    it('a "Where to start" channel closes the page and goes there', async () => {
        await mount();
        await open({ serverId: SID, page: 'guide' });
        await click(qa('[data-testid=guide-start-channel]')[1]);
        expect(onOpenChannel).toHaveBeenCalledWith('c-intro');
        await wait(320);
        expect(q('.spg')).toBeNull();
    });

    it('no role menus: no "Choose your roles" row', async () => {
        menus = { pending_migration: false, menus: [] };
        await mount();
        await open({ serverId: SID, page: 'guide' });
        expect(q('[data-testid=guide-start-roles]')).toBeNull();
    });

    it('"Choose your roles" swaps to the Roles page in the same pop-up and focus moves to its title', async () => {
        await mount();
        await open({ serverId: SID, page: 'guide' });
        await click(q('[data-testid=guide-start-roles]'));
        expect(q('[data-testid=server-page-roles]')).not.toBeNull();
        expect(qa('[role=dialog]')).toHaveLength(1);
        expect(document.activeElement).toBe(q('[data-testid=server-page-title]'));
        expect(q('[data-testid=server-page-title]')?.textContent).toBe('Roles');
    });

    it('screen 12: the welcome card\'s "Choose your pings" opens the Roles page with that menu first', async () => {
        await mount();
        await open({ serverId: SID, page: 'guide' });
        await click(q('[data-testid=guide-welcome-card] [data-kind="role_menu"]'));
        expect(q('[data-testid=server-page-roles]')).not.toBeNull();
        expect(qa('.spg-role-menu').map(m => m.dataset.menuId)).toEqual([M2, M1]);
        expect(q('[data-testid=card-role-menu]')).toBeNull(); // the page, not the old card dialog
    });
});

describe('Roles page (screen 13)', () => {
    beforeEach(() => { servers = [SERVER]; });

    it('every role menu of the server, in the server\'s order, each saying which channel also shows it', async () => {
        await mount();
        await open({ serverId: SID, page: 'roles' });
        const shown = qa('.spg-role-menu');
        expect(shown.map(m => m.dataset.menuId)).toEqual([M1, M2]);
        expect(shown[0].querySelector('.rmv-name')?.textContent).toBe('Games');
        expect(shown[0].textContent).toContain('Also in #pick-your-roles');
        expect(shown[1].textContent).not.toContain('Also in');
    });

    it('a pick is the same select call as the channel, then the toast and a fresh read', async () => {
        await mount();
        await open({ serverId: SID, page: 'roles' });
        const menuReads = () => get.mock.calls.filter(c => /\/role-menus$/.test(String(c[0]))).length;
        const before = menuReads();
        const opt = qa('.spg-role-menu')[0].querySelectorAll<HTMLButtonElement>('.rmv-opt')[0];
        await click(opt);
        expect(post.mock.calls[0][0]).toMatch(new RegExp(`/servers/${SID}/role-menus/${M1}/select$`));
        expect(push).toHaveBeenCalledWith(expect.objectContaining({ kind: 'success' }));
        expect(menuReads()).toBe(before + 1);
    });

    it('a refused pick is an error toast; the menus are read again', async () => {
        post.mockRejectedValueOnce({ response: { status: 403, data: { code: 'ROLE_MENU_BLOCKED' } } });
        await mount();
        await open({ serverId: SID, page: 'roles' });
        await click(qa('.spg-role-menu')[0].querySelector('.rmv-opt'));
        expect(push).toHaveBeenCalledWith(expect.objectContaining({ kind: 'error' }));
    });

    it('no role menus: a plain empty state', async () => {
        menus = { pending_migration: false, menus: [] };
        await mount();
        await open({ serverId: SID, page: 'roles' });
        expect(q('[data-testid=roles-page-empty]')?.textContent).toContain('This server has no role menus yet.');
    });

    it('the read fails: Try again loads them', async () => {
        menus = { response: { status: 500 } };
        await mount();
        await open({ serverId: SID, page: 'roles' });
        expect(q('[data-testid=roles-page-failed]')).not.toBeNull();
        menus = { pending_migration: false, menus: [menu(M1, 'Games')] };
        await click(btn(/^Try again$/));
        expect(q('[data-testid=roles-page-failed]')).toBeNull();
        expect(qa('.spg-role-menu')).toHaveLength(1);
    });
});

describe('orderMenus', () => {
    const list = [{ id: 'a' }, { id: 'B' }, { id: 'c' }];
    it('the named menu first (any case), the rest in the server\'s order', () => {
        expect(orderMenus(list, 'b').map(m => m.id)).toEqual(['B', 'a', 'c']);
    });
    it('no name, or a name the server does not have: unchanged, and never the same array', () => {
        expect(orderMenus(list, null)).toEqual(list);
        expect(orderMenus(list, 'zzz')).toEqual(list);
        expect(orderMenus(list, undefined)).not.toBe(list);
    });
});
