// @vitest-environment jsdom
/** The Welcome & roles builders over the real contract: welcome wording (encrypted on this device, only the id saved), role menu edit, onboarding editor, the member onboarding card, a channel's role menus, and the notices card. */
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
const post = vi.fn();
const del = vi.fn();
vi.mock('axios', () => ({ default: { get: (...a: unknown[]) => get(...a), put: (...a: unknown[]) => put(...a), post: (...a: unknown[]) => post(...a), delete: (...a: unknown[]) => del(...a), isCancel: () => false } }));
const push = vi.fn();
vi.mock('../../../contexts/ToastContext', () => ({ useToast: () => ({ push }) }));
const readFresh = vi.fn();
const saveTemplate = vi.fn();
const loadTemplate = vi.fn();
vi.mock('../../../utils/serverTemplatesIo', () => ({
    readServerTemplateFresh: (...a: unknown[]) => readFresh(...a), saveServerTemplate: (...a: unknown[]) => saveTemplate(...a), loadServerTemplate: (...a: unknown[]) => loadTemplate(...a),
}));

const { WelcomeRolesTab } = await import('./WelcomeRolesTab');
const { OnboardingPrompt } = await import('./OnboardingFlow');
const { ChannelRoleMenus } = await import('./ChannelRoleMenus');
const { AutomationNoticeHost } = await import('./AutomationNoticeHost');
const { AUTOMATION_NOTICE_EVENT } = await import('../../../utils/modEvents');

const SID = '3d4e5f6a-7b8c-4d9e-8f0a-1b2c3d4e5f6a';
const MEMBER = '5d4e5f6a-7b8c-4d9e-8f0a-1b2c3d4e5f60';
const CH = '7d4e5f6a-7b8c-4d9e-8f0a-1b2c3d4e5f62';

const settings = () => ({
    pending_migration: false,
    activity: { enabled: false, leaderboard: false, excluded_channel_ids: [], tz: 'UTC' },
    welcome: { enabled: true, on: 'join', channel_id: CH, template_id: 'tpl1', notice: true, variant_template_ids: [], role_ids: [MEMBER] },
    sticky_roles: { enabled: false, window_days: 30, blocked_role_ids: [], restore_after_kick: false },
    onboarding: { enabled: false, questions: [] },
});
const menu = () => ({ id: 'm1', menu: { name: 'Pings', channel_id: CH, mode: 'multi', blocked_role_ids: [], also_remove_role_ids: [], paused: false, options: [{ id: 'a', role_id: MEMBER, label: 'Member pings' }] }, options: [{ id: 'a', role_id: MEMBER, held_by_me: false }] });

let root: Root;
let host: HTMLDivElement;
beforeEach(() => {
    for (const m of [get, put, post, del, push, readFresh, saveTemplate, loadTemplate]) m.mockReset();
    get.mockImplementation(async (url: string) => {
        if (/\/automation-settings$/.test(url)) return { data: settings() };
        if (/\/role-menus$/.test(url)) return { data: { pending_migration: false, menus: [menu()] } };
        if (/\/roles$/.test(url)) return { data: [{ role_id: MEMBER, name: 'Member', position: 1, permissions: '0', is_everyone: false }] };
        if (/\/channels$/.test(url)) return { data: [{ channel_id: CH, name: 'general', kind: 'text' }] };
        if (/\/automations$/.test(url)) return { data: { pending_migration: false, automations: [] } };
        throw new Error('unexpected GET ' + url);
    });
    put.mockImplementation(async (url: string, body: { value?: Record<string, unknown> }) => ({ data: { ok: true, [String(url).split('/').pop() as string]: body.value } }));
    post.mockResolvedValue({ data: { ok: true } });
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
});
afterEach(() => { act(() => root.unmount()); host.remove(); document.body.innerHTML = ''; });

const settle = async (n = 14) => { for (let i = 0; i < n; i++) await act(async () => { await Promise.resolve(); }); };
const render = async (el: React.ReactElement) => { await act(async () => { root.render(el); }); await settle(); };
const q = <T extends Element = HTMLElement>(sel: string) => document.querySelector<T>(sel);
const qa = (sel: string) => Array.from(document.querySelectorAll<HTMLElement>(sel));
const click = async (el: Element | null | undefined) => { expect(el).toBeTruthy(); await act(async () => { (el as HTMLElement).click(); }); await settle(); };
const btn = (re: RegExp) => qa('button').find(b => re.test(b.textContent ?? '') || re.test(b.getAttribute('aria-label') ?? ''));
const typeInto = async (el: Element | null, value: string) => {
    expect(el).toBeTruthy();
    const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    await act(async () => {
        Object.getOwnPropertyDescriptor(proto, 'value')!.set!.call(el, value);
        el!.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await settle(4);
};
const tab = () => render(React.createElement(WelcomeRolesTab, { server: { server_id: SID, name: 'Game night' }, token: 'tok', userId: 'u1', myPermissions: Permissions.MANAGE_SERVER } as never));
const lastPut = (section: string) => put.mock.calls.filter(c => new RegExp(`/automation-settings/${section}$`).test(String(c[0]))).pop();

describe('welcome wording', () => {
    it('reads the stored wording on this device, saves an edit as a NEW encrypted template and sends only its id', async () => {
        readFresh.mockResolvedValue({ kind: 'ok', text: 'Hi {user}' });
        saveTemplate.mockResolvedValue({ ok: true, id: 'tpl2' });
        await tab();
        await click(q('[data-testid=mcm-welcome-card] button[aria-label^="Welcome and starting roles:"]') && btn(/^Change$/));
        expect(readFresh).toHaveBeenCalledWith(SID, 'tpl1', 'welcome');
        const ta = q<HTMLTextAreaElement>('textarea[aria-label="Welcome message"]');
        expect(ta!.value).toBe('Hi {user}');
        await typeInto(ta, 'Welcome to {server}, {user}!');
        expect(q('[data-testid=wlw-preview]')!.textContent).toBe('Welcome to Game night, Wren!');
        await click(btn(/^Save welcome$/));
        expect(saveTemplate).toHaveBeenCalledWith(SID, 'welcome', 'Welcome to {server}, {user}!');
        expect(lastPut('welcome')![1].value).toMatchObject({ template_id: 'tpl2', variant_template_ids: [], role_ids: [MEMBER], channel_id: CH });
        // the words never reach the server
        expect(JSON.stringify(put.mock.calls)).not.toContain('Welcome to {server}');
    });
    it('saves nothing to the setting when the encryption step fails, and says why', async () => {
        readFresh.mockResolvedValue({ kind: 'ok', text: 'Hi' });
        saveTemplate.mockResolvedValue({ ok: false, code: 'keys', message: 'Keys are still syncing.' });
        await tab();
        await click(btn(/^Change$/));
        await typeInto(q('textarea[aria-label="Welcome message"]'), 'Changed');
        await click(btn(/^Save welcome$/));
        expect(lastPut('welcome')).toBeUndefined();
        expect(document.body.textContent).toContain('Keys are still syncing.');
    });
    it('keeps an unreadable stored wording when nothing is typed over it', async () => {
        readFresh.mockResolvedValue({ kind: 'unavailable' });
        await tab();
        await click(btn(/^Change$/));
        expect(q('[data-testid=wlw-unreadable]')).toBeTruthy();
        await click(btn(/^Reset$/));
        expect(saveTemplate).not.toHaveBeenCalled();
    });
});

describe('role menus', () => {
    it('opens an existing menu in the builder with its values, and Save changes sends PUT with the whole menu', async () => {
        await tab();
        await click(btn(/^Edit the role menu Pings$/));
        expect(q('[data-testid=rmb]')).toBeTruthy();
        expect((q<HTMLInputElement>('#rmb-name'))!.value).toBe('Pings');
        await typeInto(q('#rmb-name'), 'Server pings');
        await click(btn(/Save changes/));
        const c = put.mock.calls.find(x => /\/role-menus\/m1$/.test(String(x[0])));
        expect(c).toBeTruthy();
        expect(c![1].menu).toMatchObject({ name: 'Server pings', mode: 'multi', channel_id: CH });
        expect(c![1].menu.options[0]).toMatchObject({ role_id: MEMBER, label: 'Member pings' });
        // back on the list, which re-read the menus
        expect(q('[data-testid=rmb]')).toBeNull();
        expect(get.mock.calls.filter(x => /\/role-menus$/.test(String(x[0])))).toHaveLength(2);
    });
    it('New role menu offers starters', async () => {
        await tab();
        await click(btn(/New role menu/));
        expect(q('[data-testid=rmb-start]')).toBeTruthy();
        await click(q('[data-testid=rmb-starter-verify]'));
        expect(q<HTMLInputElement>('#rmb-name')!.value).toBe('Verify');
    });
});

describe('onboarding editor', () => {
    it('builds a question with two answers and saves the whole section', async () => {
        await tab();
        await click(btn(/^Onboarding questions: .*Set up|^Set up$/));
        expect(q('[data-testid=ob-editor]')).toBeTruthy();
        await click(btn(/Add a question/));
        await typeInto(q('input[aria-label="Question 1"]'), 'What do you play?');
        await typeInto(q('input[aria-label="Answer 1 of question 1"]'), 'Chess');
        await typeInto(q('input[aria-label="Answer 2 of question 1"]'), 'Go');
        await click(btn(/Save questions/));
        expect(lastPut('onboarding')![1]).toEqual({ value: { enabled: true, questions: [{ id: 'q1', title: 'What do you play?', multiple: false, required: false, options: [{ id: 'o1', label: 'Chess', role_ids: [] }, { id: 'o2', label: 'Go', role_ids: [] }] }] } });
    });
    it('a failed save keeps everything typed (the reload after the error must not wipe the editor)', async () => {
        put.mockImplementation(async () => { throw Object.assign(new Error('400'), { response: { status: 400, data: { code: 'INVALID_SETTINGS', message: 'Invalid settings' } } }); });
        await tab();
        await click(btn(/^Onboarding questions: .*Set up|^Set up$/));
        await click(btn(/Add a question/));
        await typeInto(q('input[aria-label="Question 1"]'), 'What do you play?');
        await typeInto(q('input[aria-label="Answer 1 of question 1"]'), 'Chess');
        await typeInto(q('input[aria-label="Answer 2 of question 1"]'), 'Go');
        const reads = get.mock.calls.length;
        await click(btn(/Save questions/));
        expect(put).toHaveBeenCalled();
        expect(get.mock.calls.length).toBeGreaterThan(reads); // the settings were re-read
        expect(q('[data-testid=ob-editor]')).toBeTruthy();
        expect(q<HTMLInputElement>('input[aria-label="Question 1"]')!.value).toBe('What do you play?');
        expect(q<HTMLInputElement>('input[aria-label="Answer 2 of question 1"]')!.value).toBe('Go');
    });
    it('a second question gets answer ids of its own', async () => {
        await tab();
        await click(btn(/^Onboarding questions: .*Set up|^Set up$/));
        await click(btn(/Add a question/));
        await click(btn(/Add a question/));
        for (const [i, t] of [[1, 'One?'], [2, 'Two?']] as const) {
            await typeInto(q(`input[aria-label="Question ${i}"]`), t);
            await typeInto(q(`input[aria-label="Answer 1 of question ${i}"]`), 'A');
            await typeInto(q(`input[aria-label="Answer 2 of question ${i}"]`), 'B');
        }
        await click(btn(/Save questions/));
        const ids = (lastPut('onboarding')![1].value.questions as Array<{ options: Array<{ id: string }> }>).flatMap(x => x.options.map(o => o.id));
        expect(ids).toEqual(['o1', 'o2', 'o3', 'o4']);
    });
    it('says what is missing instead of sending an incomplete question', async () => {
        await tab();
        await click(btn(/^Onboarding questions: .*Set up|^Set up$/));
        await click(btn(/Add a question/));
        await typeInto(q('input[aria-label="Question 1"]'), 'Only a title');
        await click(btn(/Save questions/));
        expect(q('[data-testid=ob-problems]')!.textContent).toContain('at least two answers');
        expect(lastPut('onboarding')).toBeUndefined();
    });
});

describe('member onboarding card', () => {
    const asked = { enabled: true, version: 2, answered: false, questions: [{ id: 'q1', title: 'Pick one', multiple: false, required: true, options: [{ id: 'o1', label: 'Alpha' }, { id: 'o2', label: 'Beta' }] }] };
    const mountPrompt = () => render(React.createElement(OnboardingPrompt, { serverId: SID, serverName: 'Game night', token: 'tok' }));
    beforeEach(async () => { (await import('./onboardingModel')).resetSkipped(); });

    it('asks, blocks Done until a required question is answered, then posts option ids only', async () => {
        get.mockImplementation(async (url: string) => (/\/onboarding$/.test(url) ? { data: asked } : { data: [{ role_id: MEMBER, name: 'Member' }] }));
        post.mockResolvedValue({ data: { ok: true, added: [MEMBER], skipped: [] } });
        await mountPrompt();
        expect(q('[data-testid=obq]')).toBeTruthy();
        await click(btn(/^Done$/));
        expect(post).not.toHaveBeenCalled();
        expect(document.body.textContent).toContain('Please answer this one.');
        await click(qa('[data-testid=obq-answer]')[1]);
        await click(btn(/^Done$/));
        expect(post.mock.calls[0][0]).toMatch(/\/onboarding$/);
        expect(post.mock.calls[0][1]).toEqual({ option_ids: ['o2'] });
        expect(push.mock.calls[0][0].message).toBe('Thanks. You now have Member.');
        expect(q('[data-testid=obq]')).toBeNull();
    });
    it('Later closes it and it does not come back for this version', async () => {
        get.mockImplementation(async () => ({ data: asked }));
        await mountPrompt();
        await click(btn(/^Later$/));
        expect(q('[data-testid=obq]')).toBeNull();
        act(() => root.unmount());
        root = createRoot(host);
        await mountPrompt();
        expect(q('[data-testid=obq]')).toBeNull();
    });
    it('stays silent when the member already answered, the server asks nothing, or the read fails', async () => {
        get.mockImplementation(async () => ({ data: { ...asked, answered: true } }));
        await mountPrompt();
        expect(q('[data-testid=obq]')).toBeNull();
        get.mockImplementation(async () => { throw new Error('offline'); });
        act(() => root.unmount());
        root = createRoot(host);
        await mountPrompt();
        expect(q('[data-testid=obq]')).toBeNull();
    });
    it('rules first: while the server asks them to accept its rules the questions wait, then appear once the rules are accepted', async () => {
        let rules = { gate: true, accepted: false, rules_version: 1, rules: [{ title: 'Be kind' }] };
        get.mockImplementation(async (url: string) => (/\/rules$/.test(url) ? { data: rules } : { data: asked }));
        await mountPrompt();
        expect(q('[data-testid=obq]')).toBeNull();
        rules = { ...rules, accepted: true };
        const { RULES_ACCEPTED_EVENT } = await import('../../../hooks/useRulesAcceptance');
        await act(async () => { window.dispatchEvent(new CustomEvent(RULES_ACCEPTED_EVENT, { detail: { serverId: SID } })); });
        expect(q('[data-testid=obq]')).toBeTruthy();
    });
    it('a rules read that fails does not hold the questions back (the server is the gate)', async () => {
        get.mockImplementation(async (url: string) => { if (/\/rules$/.test(url)) throw new Error('offline'); return { data: asked }; });
        await mountPrompt();
        expect(q('[data-testid=obq]')).toBeTruthy();
    });
    it('shows the server sentence and keeps the answers when the save is refused', async () => {
        get.mockImplementation(async () => ({ data: asked }));
        post.mockRejectedValue({ response: { status: 400, data: { code: 'ANSWER_REQUIRED' } } });
        await mountPrompt();
        await click(qa('[data-testid=obq-answer]')[0]);
        await click(btn(/^Done$/));
        expect(q('[data-testid=obq-error]')!.textContent).toMatch(/required/);
        expect(qa('[data-testid=obq-answer]')[0].getAttribute('aria-pressed')).toBe('true');
    });
});

describe('role menus in a channel', () => {
    const mountMenus = () => render(React.createElement(ChannelRoleMenus, { serverId: SID, channelId: CH, token: 'tok' }));
    it('shows the menus placed in this channel and a click posts the clicked role, then says what happened', async () => {
        post.mockResolvedValue({ data: { added: [MEMBER], removed: [], skipped: [] } });
        await mountMenus();
        expect(q('[data-testid=channel-role-menu]')!.textContent).toContain('Member pings');
        await click(qa('.rmv-opt')[0]);
        expect(post.mock.calls[0][0]).toMatch(/\/role-menus\/m1\/select$/);
        expect(post.mock.calls[0][1]).toEqual({ role_ids: [MEMBER] });
        expect(push.mock.calls[0][0]).toMatchObject({ kind: 'success', message: 'You now have Member pings.' });
    });
    it('says why a refused pick did not work and refreshes', async () => {
        post.mockRejectedValue({ response: { status: 409, data: { code: 'MENU_FULL' } } });
        await mountMenus();
        await click(qa('.rmv-opt')[0]);
        expect(push.mock.calls[0][0]).toMatchObject({ kind: 'error', message: 'That role is full.' });
    });
    it('renders nothing for a channel without a menu, and nothing when the read fails', async () => {
        await render(React.createElement(ChannelRoleMenus, { serverId: SID, channelId: 'other-channel', token: 'tok' }));
        expect(q('[data-testid=channel-role-menus]')).toBeNull();
        get.mockImplementation(async () => { throw new Error('offline'); });
        act(() => root.unmount());
        root = createRoot(host);
        await mountMenus();
        expect(q('[data-testid=channel-role-menus]')).toBeNull();
    });
});

describe('notices card', () => {
    it('draws the moderator wording read on this device, dismissible', async () => {
        loadTemplate.mockResolvedValue({ kind: 'ok', text: 'Hello {user}, welcome to {server}.' });
        await render(React.createElement(AutomationNoticeHost, { token: 'tok', userId: 'u1', username: 'Wren', serverName: () => 'Game night' }));
        await act(async () => {
            window.dispatchEvent(new CustomEvent(AUTOMATION_NOTICE_EVENT, { detail: { server_id: SID, kind: 'welcome', template_id: 'tpl1', variant_template_ids: [], channel_id: null, automation_id: null, actor_user_id: null, role_id: null } }));
        });
        await settle(20);
        expect(q('[data-testid=anh-card]')!.textContent).toContain('Hello Wren, welcome to Game night.');
        expect(loadTemplate).toHaveBeenCalledWith(SID, 'tpl1', 'welcome');
        await click(btn(/^Dismiss: Welcome$/));
        expect(q('[data-testid=anh-card]')).toBeNull();
    });
});
