// @vitest-environment jsdom
/** The Automations page over the real contract: Yours (pause / turn on / delete / stale), Recipes (role pick, Test only, API refusals), Activity (keyset paging) and the states. */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { Permissions } from '@cipherline/shared';
import { formatRunTime } from './automationsModel';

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

vi.mock('./messages/MessagesPanel', () => ({ MessagesPanel: () => React.createElement('div', { 'data-testid': 'messages-panel' }), default: () => null }));

const { AutomationsTab } = await import('./AutomationsTab');
const { MOD_INBOX_EVENT, AUTOMATION_PAUSED_EVENT } = await import('../../../utils/modEvents');
const { recipeDoc } = await import('./automationRecipes');
const { UnsavedChangesContext, useUnsavedChangesGuard } = await import('../../../hooks/useUnsavedChangesGuard');
/** Server Settings' unsaved-changes shell, minimal: the provider and the prompt. */
const GuardShell: React.FC<{ children?: React.ReactNode; onApi: (g: { guard: (a: () => void) => void }) => void }> = ({ children, onApi }) => {
    const u = useUnsavedChangesGuard('Your server changes');
    onApi(u);
    return React.createElement(React.Fragment, null, React.createElement(UnsavedChangesContext.Provider, { value: u.context }, children), u.dialog);
};

const SID = '3d4e5f6a-7b8c-4d9e-8f0a-1b2c3d4e5f6a';
const MEMBER = '5d4e5f6a-7b8c-4d9e-8f0a-1b2c3d4e5f60';
const MODS = '6d4e5f6a-7b8c-4d9e-8f0a-1b2c3d4e5f61';
const MANAGE = Permissions.MANAGE_SERVER;
const apiErr = (status: number, data: Record<string, unknown> = {}) => ({ response: { status, data } });
const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString();

const CH_TEXT = '7d4e5f6a-7b8c-4d9e-8f0a-1b2c3d4e5f62';
const CH_VOICE = '8d4e5f6a-7b8c-4d9e-8f0a-1b2c3d4e5f63';
const SCHED = '9d4e5f6a-7b8c-4d9e-8f0a-1b2c3d4e5f64';
const aRow = (id: string, over: Record<string, unknown> = {}) => ({
    id, name: `Auto ${id}`, category: 'roles', trigger_kind: 'member_joined', enabled: true, mode: 'test', paused_reason: null, paused_at: null, version: 4, runs_on: 'server', updated_at: ago(5),
    automation: { ...recipeDoc('welcome_role', { role: MEMBER }, 'test'), name: (over.name as string | undefined) ?? `Auto ${id}` }, ...over,
});
const aRun = (n: number, over: Record<string, unknown> = {}) => ({ id: `r${n}`, automation_id: 'a1', automation_name: 'Auto a1', at: ago(n), trigger_kind: 'member_joined', target_user_id: null, action: 'add_role', outcome: 'done', error_code: null, ...over });

let list: unknown;
let runs: (params: Record<string, unknown>) => unknown;
let root: Root;
let host: HTMLDivElement;
beforeEach(() => {
    get.mockReset(); post.mockReset(); put.mockReset(); del.mockReset(); push.mockReset();
    list = { pending_migration: false, automations: [aRow('a1'), aRow('a2', { mode: 'on', name: 'Live one' }), aRow('a3', { paused_reason: 'AUTHORITY', name: 'Stuck' })], limits: { automations: 50, schedules: 20 }, used: { total: 3, schedules: 0 } };
    runs = () => ({ pending_migration: false, runs: [aRun(1), aRun(2, { outcome: 'failed', error_code: 'ROLE_DANGEROUS' }), aRun(3, { outcome: 'dry_run' })], retention_days: 30 });
    get.mockImplementation(async (url: string, cfg?: { params?: Record<string, unknown> }) => {
        if (/\/automations\/runs$/.test(url)) { const r = runs(cfg?.params ?? {}); if (r instanceof Error) throw r; return { data: r }; }
        if (/\/automations$/.test(url)) { if (list instanceof Error) throw list; return { data: list }; }
        if (/\/roles$/.test(url)) return { data: [
            { role_id: MEMBER, name: 'Member', position: 1, permissions: '0', is_everyone: false },
            { role_id: MODS, name: 'Mods', position: 5, permissions: String(Permissions.KICK_MEMBERS), is_everyone: false },
            { role_id: 'e', name: '@everyone', position: 0, permissions: '0', is_everyone: true }] };
        if (/\/channels$/.test(url)) return { data: [{ channel_id: CH_TEXT, name: 'general', kind: 'text' }, { channel_id: CH_VOICE, name: 'Lounge', kind: 'voice' }] };
        if (/\/scheduled-messages$/.test(url)) return { data: { pending_migration: false, series: [], messages: [
            { id: SCHED, channel_id: CH_TEXT, release_at: new Date(Date.now() + 86_400_000 * 30).toISOString(), status: 'pending', series_id: null, created_by: 'u1' },
            { id: 'gone-1', channel_id: CH_TEXT, release_at: ago(60), status: 'released', series_id: null, created_by: 'u1' }] } };
        throw new Error('unexpected GET ' + url);
    });
    post.mockResolvedValue({ data: { ok: true } });
    put.mockResolvedValue({ data: {} });
    del.mockResolvedValue({ data: { ok: true } });
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
});
afterEach(() => { act(() => root.unmount()); host.remove(); document.body.innerHTML = ''; });

const settle = async (n = 12) => { for (let i = 0; i < n; i++) await act(async () => { await Promise.resolve(); }); };
async function mount(over: Record<string, unknown> = {}, perms: bigint = MANAGE) {
    await act(async () => { root.render(React.createElement(AutomationsTab, { server: { server_id: SID, name: 'Game night' }, token: 'tok', userId: 'u1', myPermissions: perms, showRawDocument: true, ...over } as never)); });
    await settle();
}
const q = <T extends Element = HTMLElement>(sel: string) => document.querySelector<T>(sel);
const qa = (sel: string) => Array.from(document.querySelectorAll<HTMLElement>(sel));
const click = async (el: Element | null | undefined) => { await act(async () => { (el as HTMLElement).click(); }); await settle(); };
const btn = (re: RegExp) => qa('button').find(b => re.test(b.textContent ?? '') || re.test(b.getAttribute('aria-label') ?? ''));
const inCard = (card: Element, re: RegExp) => Array.from(card.querySelectorAll('button')).find(b => re.test(b.textContent ?? ''));
/** A recipe shows its questions once opened with "Set up" (one at a time, so an open card never stretches its neighbours). */
const openRecipe = async (id: string) => {
    const card = q(`[data-testid=mcm-recipe-${id}]`)!;
    const setUp = inCard(card, /^Set up$/);
    if (setUp) await click(setUp);
    return q(`[data-testid=mcm-recipe-${id}]`)!;
};
const pick = async (trigger: Element | null | undefined, text: string) => {
    await click(trigger);
    await click(qa('[role=option]').find(o => o.textContent === text));
    await act(async () => { await new Promise(r => setTimeout(r, 260)); }); // ClSelect defers onChange 170 ms (the row flash)
    await settle();
};
const type = async (el: Element | null | undefined, value: string) => {
    const input = el as HTMLInputElement;
    await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
        input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await settle();
};
const goTab = async (name: RegExp) => click(qa('.seg button, [role=tab], button').find(b => name.test(b.textContent ?? '')));

describe('Yours', () => {
    it('lists the automations with the plain trigger, where it runs, and a status tag', async () => {
        await mount();
        await goTab(/^Yours$/);
        const rows = qa('[data-testid=mcm-row]');
        expect(rows).toHaveLength(3);
        expect(rows[0].textContent).toContain('Auto a1');
        expect(rows[0].textContent).toContain('Test only');
        expect(rows[0].textContent).toContain('When someone joins. Give Member.');
        expect(rows[0].textContent).toContain("Runs on Cipherline's servers");
        expect(rows[1].textContent).toContain('On');
        expect(rows[2].textContent).toContain('Paused');
        expect(rows[2].textContent).toContain('can no longer do');
        expect(document.body.textContent).toContain('3 of 50 automations used.');
    });

    it('the toggle pauses a running automation and resumes a paused one', async () => {
        await mount();
        await goTab(/^Yours$/);
        await click(q('button[aria-label^="Live one:"]'));
        expect(post.mock.calls.some(c => /\/automations\/a2\/pause$/.test(String(c[0])))).toBe(true);
        await click(q('button[aria-label^="Stuck:"]'));
        expect(post.mock.calls.some(c => /\/automations\/a3\/resume$/.test(String(c[0])))).toBe(true);
        expect(push).toHaveBeenCalledWith(expect.objectContaining({ kind: 'success' }));
    });

    it('Turn on saves the same document as "on" against the version it saw', async () => {
        await mount();
        await goTab(/^Yours$/);
        await click(btn(/^Turn on$/));
        const c = put.mock.calls.find(x => /\/automations\/a1$/.test(String(x[0])));
        expect(c).toBeTruthy();
        expect(c![1]).toMatchObject({ expected_version: 4, automation: { mode: 'on', enabled: true } });
    });

    it('a stale version shows the plain sentence and reloads the list', async () => {
        put.mockRejectedValueOnce(apiErr(409, { code: 'STALE_VERSION', message: 'Another moderator changed this automation.', current_version: 5 }));
        await mount();
        await goTab(/^Yours$/);
        const before = get.mock.calls.filter(c => /\/automations$/.test(String(c[0]))).length;
        await click(btn(/^Turn on$/));
        expect(q('[data-testid=mcm-row-err]')?.textContent).toMatch(/Another moderator changed this first/);
        expect(get.mock.calls.filter(c => /\/automations$/.test(String(c[0]))).length).toBe(before + 1);
    });

    it('a refused resume shows the server sentence under the row', async () => {
        post.mockRejectedValueOnce(apiErr(403, { code: 'AUTHORITY', message: 'You do not have the permissions this automation needs, so you cannot resume it.' }));
        await mount();
        await goTab(/^Yours$/);
        await click(q('button[aria-label^="Stuck:"]'));
        expect(q('[data-testid=mcm-row-err]')?.textContent).toMatch(/cannot resume it/);
    });

    it('empty list points at the recipes', async () => {
        list = { pending_migration: false, automations: [], limits: { automations: 50, schedules: 20 }, used: { total: 0, schedules: 0 } };
        await mount();
        await goTab(/^Yours$/);
        expect(q('[data-testid=mcm-yours-empty]')?.textContent).toContain('No automations yet.');
    });
});

describe('Recipes', () => {
    it('shows nine recipes, each saying where it runs', async () => {
        await mount();
        const cards = qa('[data-testid^=mcm-recipe-]');
        expect(cards).toHaveLength(9);
        expect(cards.map(c => c.getAttribute('data-testid'))).toEqual(['welcome_role', 'rules_role', 'timed_role', 'voice_role', 'report_nudge', 'lock_overnight', 'warn_timeout', 'role_follow', 'check_in'].map(i => `mcm-recipe-${i}`));
        for (const c of cards) expect(c.textContent).toContain("Runs on Cipherline's servers");
    });

    it('a recipe that needs a role refuses until one is picked, and never offers a powerful role', async () => {
        await mount();
        const card = await openRecipe('timed_role');
        await click(inCard(card, /^Turn on$/));
        expect(card.textContent).toContain('Pick a role first.');
        expect(post.mock.calls.filter(c => /\/automations$/.test(String(c[0])))).toHaveLength(0);
        await click(card.querySelector('button[aria-label="Role to give for Give a role for a while"]'));
        const options = qa('[role=option]').map(o => o.textContent);
        expect(options).toContain('Member');
        expect(options).not.toContain('Mods');
        expect(options).not.toContain('@everyone');
    });

    it('Turn on creates it ON with the picked role and the days', async () => {
        await mount();
        const card = await openRecipe('timed_role');
        await pick(card.querySelector('button[aria-label="Role to give for Give a role for a while"]'), 'Member');
        await click(inCard(card, /^Turn on$/));
        const c = post.mock.calls.find(x => /\/automations$/.test(String(x[0])));
        expect(c![1]).toMatchObject({ automation: { mode: 'on', enabled: true, trigger: { kind: 'member_joined' }, actions: [{ type: 'add_role', role_id: MEMBER, expires_in_days: 7 }] } });
        expect(push).toHaveBeenCalledWith(expect.objectContaining({ kind: 'success', message: 'Give a role for a while is on.' }));
    });

    it('Add as Test only creates it as Test only and says nothing changes yet', async () => {
        await mount();
        const card = await openRecipe('rules_role');
        await pick(card.querySelector('button[aria-label="Role to give for Give a role when rules are accepted"]'), 'Member');
        await click(inCard(card, /^Add as Test only$/));
        expect(post.mock.calls.find(x => /\/automations$/.test(String(x[0])))![1]).toMatchObject({ automation: { mode: 'test' } });
        expect(push).toHaveBeenCalledWith(expect.objectContaining({ message: expect.stringContaining('Test only') }));
    });

    it('every collapsed card has one footer: state text and one Set up button', async () => {
        await mount();
        for (const c of qa('[data-testid^=mcm-recipe-]')) {
            const buttons = Array.from(c.querySelectorAll('.mcm-card-foot button')).map(b => b.textContent?.trim());
            expect(buttons).toHaveLength(1);
            expect(buttons[0]).toMatch(/^(Set up|See it in Yours)$/); // an installed recipe points to it instead
            expect(c.querySelector('.mcm-card-foot .mcm-needs')?.textContent).toMatch(/^(Ready to turn on|\d+ questions? to answer|Added)$/);
        }
    });

    it('a recipe that needs answers stays one line until "Set up"; only one is open at a time', async () => {
        await mount();
        const timed = q('[data-testid=mcm-recipe-timed_role]')!;
        expect(timed.querySelector('button[aria-label="Role to give for Give a role for a while"]')).toBeNull();
        expect(inCard(timed, /^Turn on$/)).toBeUndefined();
        await openRecipe('timed_role');
        expect(q('[data-testid=mcm-recipe-timed_role]')!.querySelector('button[aria-label="Role to give for Give a role for a while"]')).toBeTruthy();
        await openRecipe('rules_role');
        expect(q('[data-testid=mcm-recipe-timed_role]')!.querySelector('button[aria-label="Role to give for Give a role for a while"]')).toBeNull();
    });

    it('a recipe with no choices has the same collapsed footer as the rest, and turns on from its set-up view', async () => {
        await mount();
        const collapsed = q('[data-testid=mcm-recipe-report_nudge]')!;
        expect(collapsed.textContent).toContain('Ready to turn on');
        expect(inCard(collapsed, /^Turn on$/)).toBeUndefined();
        expect(inCard(collapsed, /Check first/)).toBeUndefined();
        await click(inCard(await openRecipe('report_nudge'), /^Turn on$/));
        expect(post.mock.calls.find(x => /\/automations$/.test(String(x[0])))![1]).toMatchObject({ automation: { mode: 'on', trigger: { kind: 'report_filed' }, actions: [{ type: 'alert_mods' }] } });
    });

    it('the voice recipe offers only voice channels and sends a voice-linked role', async () => {
        await mount();
        const card = await openRecipe('voice_role');
        await pick(card.querySelector('button[aria-label="Role to give for A role while someone is in voice"]'), 'Member');
        await click(card.querySelector('button[aria-label="Only in this channel for A role while someone is in voice"]'));
        const opts = qa('[role=option]').map(o => o.textContent);
        expect(opts).toContain('Lounge');
        expect(opts).toContain('Any voice channel');
        expect(opts).not.toContain('general');
        await click(qa('[role=option]').find(o => o.textContent === 'Lounge'));
        await act(async () => { await new Promise(r => setTimeout(r, 260)); });
        await click(inCard(card, /^Turn on$/));
        expect(post.mock.calls.find(x => /\/automations$/.test(String(x[0])))![1]).toMatchObject({ automation: { trigger: { kind: 'voice_joined', channel_id: CH_VOICE }, actions: [{ type: 'add_role', role_id: MEMBER, while_in_voice: true }] } });
    });

    it('the overnight recipe prefills hours and the viewer time zone, and checks the numbers in words', async () => {
        await mount();
        const card = await openRecipe('lock_overnight');
        expect(card.querySelector('button[aria-label^="Pauses at"]')?.textContent).toContain('10 PM');
        expect(card.querySelector('button[aria-label^="Time zone"]')?.textContent?.trim()).toBeTruthy();
        await pick(card.querySelector('button[aria-label="Channel to pause for Pause a channel overnight"]'), 'general');
        await type(card.querySelector('input[aria-label^="Reopens after"]'), '30');
        await click(inCard(card, /^Turn on$/));
        expect(card.querySelector('.mcm-err')?.textContent).toMatch(/must be between 1 and 24/);
        expect(post.mock.calls.filter(c => /\/automations$/.test(String(c[0])))).toHaveLength(0);
    });

    it('a swap recipe may watch any role (a powerful one is fine to watch)', async () => {
        await mount();
        await click((await openRecipe('role_follow')).querySelector('button[aria-label="When they get for Swap one role for another"]'));
        expect(qa('[role=option]').map(o => o.textContent)).toContain('Mods');
    });

    it('the API refusing a role shows its message on the card', async () => {
        post.mockRejectedValueOnce(apiErr(400, { code: 'INVALID_AUTOMATION', message: 'Invalid automation', errors: [{ code: 'ROLE_ABOVE_EDITOR', message: '"Member" is at or above your highest role, so you cannot automate it.' }] }));
        await mount();
        const card = await openRecipe('warn_timeout');
        await click(inCard(card, /^Turn on$/));
        expect(card.querySelector('.mcm-err')?.textContent).toMatch(/at or above your highest role/);
    });

    it('"Check first" simulates the draft and says the result in words, writing nothing', async () => {
        post.mockImplementation(async (url: string) => (/simulate$/.test(url) ? { data: { dry_run: true, problems: [], joins_last_7_days: 8, would_match: 8 } } : { data: { ok: true } }));
        await mount();
        const card = await openRecipe('warn_timeout');
        await click(inCard(card, /Check first/));
        expect(post.mock.calls.some(x => /\/automations\/simulate$/.test(String(x[0])))).toBe(true);
        expect(post.mock.calls.some(x => /\/automations$/.test(String(x[0])))).toBe(false);
        expect(card.querySelector('[data-testid^=mab-sim]')?.textContent).toContain('In the last 7 days 8 people joined');
    });

    it('an installed recipe says Added and shows its status instead of offering Turn on again', async () => {
        list = { ...(list as object), automations: [aRow('a1', { mode: 'on' })] };
        await mount();
        const card = q('[data-testid=mcm-recipe-welcome_role]')!;
        expect(card.textContent).toContain('Added');
        expect(card.querySelector('.mk-tag')?.textContent).toBe('On');
        expect(card.textContent).not.toContain('Turn on');
    });

    it('a 503 while adding says the feature is not on yet', async () => {
        post.mockRejectedValueOnce(apiErr(503, { code: 'MIGRATION_PENDING' }));
        await mount();
        const card = await openRecipe('report_nudge');
        await click(inCard(card, /^Turn on$/));
        expect(card.querySelector('.mcm-err')?.textContent).toContain("aren't switched on");
    });

    it('at the automation limit the buttons are off and it says why', async () => {
        list = { ...(list as object), used: { total: 50, schedules: 0 }, limits: { automations: 50, schedules: 20 } };
        await mount();
        expect((inCard(await openRecipe('report_nudge'), /^Turn on$/) as HTMLButtonElement).disabled).toBe(true);
        expect(document.body.textContent).toContain('most automations it can have');
    });
});

describe('Build your own', () => {
    const openBuilder = async () => {
        await mount();
        await click(btn(/^Start building$/));
    };

    it('is a visible card under the recipes (no hidden "Advanced" fold), and the builder opens on demand', async () => {
        await mount();
        expect(q('[data-testid=mab-advanced]')?.textContent).toContain('Test only for 24 hours');
        expect(q('[data-testid=mab]')).toBeNull();
        await click(btn(/^Start building$/));
        expect(q('[data-testid=mab]')).toBeTruthy();
    });

    it('starts as Test only with the sentence in words, and shows nothing wrong until you try to save', async () => {
        await openBuilder();
        expect(q('[data-testid=mab-sentence]')?.textContent).toContain('When someone joins, give them a role.');
        expect(qa('.seg button').map(b => b.textContent)).toContain('Test only for 24 hours');
        expect(qa('[data-testid=mab-problem]')).toHaveLength(0);
    });

    it('Save with problems says them in words and sends nothing', async () => {
        await openBuilder();
        await click(btn(/^Save automation$/));
        const said = qa('[data-testid=mab-problem]').map(p => p.textContent);
        expect(said).toContain('Give it a name.');
        expect(said).toContain('Pick a role.');
        expect(q('[data-testid=mab-count]')?.textContent).toBe('2 things need fixing before this can run.');
        expect(post.mock.calls.filter(c => /\/automations$/.test(String(c[0])))).toHaveLength(0);
    });

    it('a filled draft saves as Test only and goes to Yours', async () => {
        await openBuilder();
        await type(q('input[aria-label="Name"]'), 'Greeter');
        await pick(q('button[aria-label="Then 1"] ~ *') ?? q('[role=group][aria-label="Then 1"] button[aria-label="The role"]'), 'Member');
        await click(btn(/^Save automation$/));
        const c = post.mock.calls.find(x => /\/automations$/.test(String(x[0])));
        expect(c![1]).toMatchObject({ automation: { name: 'Greeter', mode: 'test', enabled: true, trigger: { kind: 'member_joined' }, actions: [{ type: 'add_role', role_id: MEMBER }] } });
        expect(q('[data-testid=mab]')).toBeNull();
        expect(q('[data-testid=mcm-yours]')).toBeTruthy();
    });

    it('no step ever asks for a raw id: a notice is written in words, a scheduled message is picked from a list (owner 2026-11-28)', async () => {
        await openBuilder();
        await pick(q('[role=group][aria-label="Then 1"] button[aria-label="Then 1"]'), 'Send a notice');
        const then1 = q('[role=group][aria-label="Then 1"]')!;
        expect(then1.querySelector('[data-testid=mab-wording]')).toBeTruthy();
        expect(then1.textContent).not.toMatch(/short id|template id/i);
        expect(then1.textContent).toMatch(/Members see:/);
        // The first menu may still be closing; choose from the menu that just opened (the last one in the document).
        await click(q('button[aria-label="Add a step"]'));
        await click(qa('[role=option]').filter(o => o.textContent === 'Post a scheduled message').pop());
        await act(async () => { await new Promise(r => setTimeout(r, 300)); }); await settle();
        const then2 = q('[role=group][aria-label="Then 2"]')!;
        expect(then2.textContent).not.toMatch(/its id/i);
        expect(then2.querySelector('input[aria-label="The message"]')).toBeNull();
        await click(then2.querySelector('button[aria-label="The scheduled message"]'));
        const lists = qa('[role=listbox]');
        const opts = Array.from(lists[lists.length - 1].querySelectorAll('[role=option]')).map(o => o.textContent ?? '');
        expect(opts).toHaveLength(1); // the released one is not offered
        expect(opts[0]).toMatch(/^Untitled message · #general · /);
        expect(inCard(then2, /Write a new one/)).toBeTruthy();
    });

    it('an alert label is typed in words and stored as the short code the API takes', async () => {
        await openBuilder();
        await pick(q('[role=group][aria-label="Then 1"] button[aria-label="Then 1"]'), 'Alert the moderators');
        await type(q('input[aria-label="Label on the alert"]'), 'Spam wave!');
        await click(btn(/Show the raw document/));
        expect(q('[data-testid=mab-raw]')?.textContent).toContain('"code": "spam_wave"');
    });

    it('inside Server Settings an edited automation is unsaved work: leaving asks, Keep editing keeps it, Save is offered', async () => {
        let shell: { guard: (a: () => void) => void } | null = null;
        await act(async () => { root.render(React.createElement(GuardShell, { onApi: g => { shell = g; } }, React.createElement(AutomationsTab, { server: { server_id: SID, name: 'Game night' }, token: 'tok', userId: 'u1', myPermissions: MANAGE } as never))); });
        await settle();
        await click(btn(/^Start building$/));
        await type(q('input[aria-label="Name"]'), 'Welcome role');
        await click(qa('.seg button').find(b => b.textContent === 'Messages'));
        await act(async () => { await new Promise(r => setTimeout(r, 200)); }); await settle();
        expect(document.body.textContent).toContain('You have unsaved changes');
        expect(document.body.textContent).toContain('This automation');
        expect(btn(/^Save$/)).toBeTruthy();
        await click(btn(/^Keep editing$/));
        await act(async () => { await new Promise(r => setTimeout(r, 300)); }); await settle();
        expect((q('input[aria-label="Name"]') as HTMLInputElement).value).toBe('Welcome role');
        const close = vi.fn();
        act(() => shell!.guard(close));
        await act(async () => { await new Promise(r => setTimeout(r, 200)); }); await settle();
        await click(btn(/^Discard$/));
        expect(close).toHaveBeenCalledTimes(1);
    });

    it('never offers a powerful role in a "give a role" step', async () => {
        await openBuilder();
        await click(q('[role=group][aria-label="Then 1"] button[aria-label="The role"]'));
        const options = qa('[role=option]').map(o => o.textContent);
        expect(options).toContain('Member');
        expect(options).not.toContain('Mods');
        expect(options).not.toContain('@everyone');
    });

    it('an If can be added and removed, with a sentence that follows', async () => {
        await openBuilder();
        await pick(q('button[aria-label="Add a condition"]'), 'Their account is at least this old');
        expect(q('[data-testid=mab-sentence]')?.textContent).toContain('if their account is at least 7 days old');
        await click(btn(/^Remove condition 1$/));
        expect(q('[data-testid=mab-sentence]')?.textContent).not.toContain('if ');
    });

    it('a blocked choice says why instead of doing nothing', async () => {
        await openBuilder();
        await pick(q('button[aria-label="When"]'), 'A report is filed');
        await click(q('[role=group][aria-label="Then 1"] button[aria-label="Then 1"]'));
        const blocked = qa('[role=option]').find(o => /Give a role \(not with this trigger\)/.test(o.textContent ?? ''));
        expect(blocked).toBeTruthy();
        await click(blocked);
        await act(async () => { await new Promise(r => setTimeout(r, 260)); });
        await settle();
        expect(document.body.textContent).toContain('This trigger has nobody to act on.');
    });

    it('a schedule shows the next runs in the chosen zone, and Simulate lists five', async () => {
        post.mockImplementation(async (url: string) => (/simulate$/.test(url)
            ? { data: { dry_run: true, problems: [], tz: 'America/Chicago', next_runs: ['2026-12-01T15:00:00Z', '2026-12-02T15:00:00Z', '2026-12-03T15:00:00Z', '2026-12-04T15:00:00Z', '2026-12-05T15:00:00Z'] } }
            : { data: { ok: true } }));
        await openBuilder();
        await type(q('input[aria-label="Name"]'), 'Daily');
        await pick(q('button[aria-label="When"]'), 'On a schedule');
        // The zone is picked from a searchable list of real zones, never typed as a raw name.
        await click(q('button[aria-label="Time zone"]'));
        await type(q('[role=listbox] input, .cl-select-search input, input[placeholder="Find a city or region"]'), 'chicago');
        await click(qa('[role=option]').find(o => o.textContent === 'America/Chicago'));
        await act(async () => { await new Promise(r => setTimeout(r, 260)); }); await settle();
        expect(q('[data-testid=mab-when-runs]')?.textContent).toMatch(/\(America\/Chicago\)/);
        await pick(q('[role=group][aria-label="Then 1"] button[aria-label="Then 1"]'), 'Alert the moderators');
        await click(btn(/Simulate/));
        const call = post.mock.calls.find(x => /simulate$/.test(String(x[0])))!;
        expect(call[1]).toMatchObject({ automation: { trigger: { kind: 'schedule', tz: 'America/Chicago' }, mode: 'test' } });
        expect(qa('[data-testid=mab-next-runs] li')).toHaveLength(5);
        // Shown on the VIEWER's clock with the zone named, not the schedule's (the schedule's own zone is in the picker above).
        expect(qa('[data-testid=mab-next-runs] li')[0].textContent).toBe(formatRunTime('2026-12-01T15:00:00Z'));
        expect(post.mock.calls.some(x => /\/automations$/.test(String(x[0])))).toBe(false);
    });

    it('Simulate problems and failures are said plainly, and are never saved', async () => {
        post.mockImplementation(async (url: string) => { if (/simulate$/.test(url)) throw apiErr(429); return { data: { ok: true } }; });
        await openBuilder();
        await type(q('input[aria-label="Name"]'), 'X');
        await pick(q('[role=group][aria-label="Then 1"] button[aria-label="The role"]'), 'Member');
        await click(btn(/Simulate/));
        expect(q('[data-testid=mab-sim]')?.textContent).toContain('Slow down a little');
    });

    it('the API refusing a save puts its sentence on the step and keeps the draft', async () => {
        post.mockRejectedValueOnce(apiErr(400, { code: 'INVALID_AUTOMATION', errors: [{ path: 'actions[0].role_id', code: 'ROLE_NOT_FOUND', message: 'raw' }] }));
        await openBuilder();
        await type(q('input[aria-label="Name"]'), 'Greeter');
        await pick(q('[role=group][aria-label="Then 1"] button[aria-label="The role"]'), 'Member');
        await click(btn(/^Save automation$/));
        expect(q('[data-testid=mab]')).toBeTruthy();
        expect(q('[role=group][aria-label="Then 1"]')?.textContent).toContain('That role no longer exists in this server.');
        expect((q('input[aria-label="Name"]') as HTMLInputElement).value).toBe('Greeter');
    });

    it('the raw document is a read-only fold', async () => {
        await openBuilder();
        expect(q('[data-testid=mab-raw]')).toBeNull();
        await click(btn(/Show the raw document/));
        expect(q('[data-testid=mab-raw]')?.textContent).toContain('"schema": "cipherline.automation/v1"');
        expect(q('[data-testid=mab-raw]')?.tagName).toBe('PRE');
    });

    it('leaving with changes asks first', async () => {
        await openBuilder();
        await type(q('input[aria-label="Name"]'), 'Half done');
        await click(btn(/Back to automations/));
        expect(document.body.textContent).toContain('Leave without saving?');
        await click(btn(/^Discard changes$/));
        expect(q('[data-testid=mab]')).toBeNull();
    });

    it('Ctrl+Enter saves', async () => {
        await openBuilder();
        await act(async () => { q('[data-testid=mab]')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', ctrlKey: true, bubbles: true })); });
        await settle();
        expect(qa('[data-testid=mab-problem]').length).toBeGreaterThan(0);
    });
});

describe('Editing, duplicating, pausing', () => {
    it('Edit opens the builder with the stored document and saves with the version it saw', async () => {
        await mount();
        await goTab(/^Yours$/);
        await click(btn(/^Edit Auto a1$/));
        expect((q('input[aria-label="Name"]') as HTMLInputElement).value).toBe('Auto a1');
        await type(q('input[aria-label="Name"]'), 'Renamed');
        await click(btn(/^Save changes$/));
        const c = put.mock.calls.find(x => /\/automations\/a1$/.test(String(x[0])))!;
        expect(c[1]).toMatchObject({ expected_version: 4, automation: { name: 'Renamed', mode: 'test' } });
        expect(q('[data-testid=mab]')).toBeNull();
    });

    it('a stale version reloads the list, keeps the edits and says so', async () => {
        put.mockRejectedValueOnce(apiErr(409, { code: 'STALE_VERSION', message: 'Another moderator changed this automation.', current_version: 5 }));
        await mount();
        await goTab(/^Yours$/);
        await click(btn(/^Edit Auto a1$/));
        await type(q('input[aria-label="Name"]'), 'Mine');
        list = { ...(list as object), automations: [aRow('a1', { version: 5, name: 'Theirs' }), aRow('a2', { mode: 'on' })] };
        const before = get.mock.calls.filter(c => /\/automations$/.test(String(c[0]))).length;
        await click(btn(/^Save changes$/));
        expect(get.mock.calls.filter(c => /\/automations$/.test(String(c[0]))).length).toBe(before + 1);
        expect(q('[data-testid=mab-save-err]')?.textContent).toMatch(/Another moderator changed this first.*your changes are still here/i);
        expect((q('input[aria-label="Name"]') as HTMLInputElement).value).toBe('Mine');
        await click(btn(/^Save changes$/));
        expect(put.mock.calls[1][1]).toMatchObject({ expected_version: 5, automation: { name: 'Mine' } });
    });

    it('editing something that was deleted meanwhile closes the builder and says so', async () => {
        put.mockRejectedValueOnce(apiErr(404));
        await mount();
        await goTab(/^Yours$/);
        await click(btn(/^Edit Auto a1$/));
        list = { ...(list as object), automations: [aRow('a2', { mode: 'on' })] };
        await click(btn(/^Save changes$/));
        expect(q('[data-testid=mab]')).toBeNull();
        expect(push).toHaveBeenCalledWith(expect.objectContaining({ kind: 'error', message: expect.stringContaining('no longer exists') }));
    });

    it('Duplicate posts a copy that starts as Test only', async () => {
        await mount();
        await goTab(/^Yours$/);
        await click(q('button[aria-label="More for Live one"]'));
        await click(qa('[role=menuitem]').find(i => /^Duplicate/.test(i.textContent ?? '')));
        const c = post.mock.calls.find(x => /\/automations$/.test(String(x[0])))!;
        expect(c[1]).toMatchObject({ automation: { name: 'Live one copy', mode: 'test' } });
    });

    it('delete is in the row menu and still asks first', async () => {
        await mount();
        await goTab(/^Yours$/);
        await click(q('button[aria-label="More for Auto a1"]'));
        await click(qa('[role=menuitem]').find(i => /^Delete/.test(i.textContent ?? '')));
        expect(del).not.toHaveBeenCalled();
        expect(document.body.textContent).toContain('Delete Auto a1?');
        await click(btn(/^Delete automation$/));
        expect(del.mock.calls[0][0]).toMatch(/\/automations\/a1$/);
    });

    it('"See its run log" opens the run log for that automation only', async () => {
        await mount();
        await goTab(/^Yours$/);
        await click(q('button[aria-label="More for Auto a1"]'));
        await click(qa('[role=menuitem]').find(i => /^See its run log/.test(i.textContent ?? '')));
        const c = get.mock.calls.filter(x => /\/automations\/runs$/.test(String(x[0]))).pop()!;
        expect(c[1].params).toEqual({ limit: 30, automation_id: 'a1' });
    });

    it('a paused event for this server reloads the list; another server does not', async () => {
        await mount();
        await goTab(/^Yours$/);
        const n = () => get.mock.calls.filter(c => /\/automations$/.test(String(c[0]))).length;
        const before = n();
        await act(async () => { window.dispatchEvent(new CustomEvent(AUTOMATION_PAUSED_EVENT, { detail: { server_id: 'other', automation_key: 'x', reason: 'RATE_CAP', name: 'n' } })); });
        await settle();
        expect(n()).toBe(before);
        list = { ...(list as object), automations: [aRow('a1', { paused_reason: 'RATE_CAP', name: 'Now paused' })] };
        await act(async () => { window.dispatchEvent(new CustomEvent(AUTOMATION_PAUSED_EVENT, { detail: { server_id: SID, automation_key: 'a1', reason: 'RATE_CAP', name: 'Now paused' } })); });
        await settle();
        expect(n()).toBe(before + 1);
        expect(qa('[data-testid=mcm-row]')[0].textContent).toContain('Paused');
        expect(qa('[data-testid=mcm-row]')[0].textContent).toContain('too many actions');
    });

    it('a Test only automation older than a day offers to be turned on', async () => {
        list = { ...(list as object), automations: [aRow('a1', { updated_at: ago(60 * 30) })] };
        await mount();
        await goTab(/^Yours$/);
        expect(q('[data-testid=mab-test-over]')?.textContent).toContain('over a day');
    });
});

describe('Messages', () => {
    it('opens the messages panel (another page owns its content)', async () => {
        await mount();
        await goTab(/^Messages$/);
        expect(q('[data-testid=messages-panel]')).toBeTruthy();
    });
    it('is not shown to someone who cannot manage automations', async () => {
        await mount({}, Permissions.KICK_MEMBERS);
        expect(q('[data-testid=messages-panel]')).toBeNull();
    });
    it('the four sub-pages are Recipes, Yours, Messages and Run log', async () => {
        await mount();
        expect(qa('.seg button').map(b => b.textContent)).toEqual(['Recipes', 'Yours', 'Messages', 'Run log']);
    });
});

describe('View only: moderators look, managers change (owner decision, gallery problem 14)', () => {
    const MOD = Permissions.KICK_MEMBERS;
    it.each([['kick', Permissions.KICK_MEMBERS], ['ban', Permissions.BAN_MEMBERS], ['delete messages', Permissions.MANAGE_MESSAGES]])(
        'a moderator who can %s sees Yours and Run log only, says View only, and has no controls that change anything', async (_n, bit) => {
            list = { ...(list as object), can_edit: false };
            await mount({}, bit);
            expect(q('[data-testid=mcm-forbidden]')).toBeNull();
            expect(qa('.seg button').map(b => b.textContent)).toEqual(['Yours', 'Run log']);
            expect(q('[data-testid=mcm-viewonly]')?.textContent).toContain('View only');
            const rows = qa('[data-testid=mcm-row]');
            expect(rows).toHaveLength(3);
            expect(rows[0].textContent).toContain('When someone joins. Give Member.');
            expect(rows[2].textContent).toContain('Paused');
            for (const r of rows) {
                expect(r.querySelector('[role=switch], .clt')).toBeNull();
                expect(r.querySelector('[aria-haspopup=menu]')).toBeNull();
                expect(Array.from(r.querySelectorAll('button')).map(b => b.textContent)).toEqual(['View', 'Run log']);
            }
            expect(btn(/Build your own/)).toBeUndefined();
            expect(btn(/^Turn on$/)).toBeUndefined();
            expect(q('[data-testid=messages-panel]')).toBeNull();
        });

    it('View opens the automation with every control disabled, no Simulate, Try or Save, and nothing is ever written', async () => {
        await mount({}, MOD);
        await click(btn(/^View Auto a1$/));
        const page = q('[data-testid=mab]')!;
        expect(page.className).toContain('is-readonly');
        expect(page.textContent).toContain('View only');
        expect(q('[data-testid=mab-sentence]')?.textContent).toContain('When someone joins, give them');
        const body = page.querySelector<HTMLFieldSetElement>('fieldset.mab-body')!;
        expect(body.disabled).toBe(true);
        const name = page.querySelector<HTMLInputElement>('input[aria-label=Name]')!;
        expect(name.value).toBe('Auto a1');
        expect(name.matches(':disabled')).toBe(true);
        expect(btn(/^Simulate$/)).toBeUndefined();
        expect(btn(/Save (changes|automation)/)).toBeUndefined();
        expect(btn(/Try it on a member/i)).toBeUndefined();
        await act(async () => { page.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', ctrlKey: true, bubbles: true })); });
        await settle();
        await click(qa('button').find(b => b.textContent === 'Back to automations' && !b.closest('.mab-top')));
        expect(q('[data-testid=mab]')).toBeNull();
        expect(qa('[data-testid=mcm-row]')).toHaveLength(3);
        expect(post).not.toHaveBeenCalled(); expect(put).not.toHaveBeenCalled(); expect(del).not.toHaveBeenCalled();
    });

    it('a row\'s Run log opens the run log filtered to it', async () => {
        await mount({}, MOD);
        await click(btn(/^Run log for Live one$/));
        expect(q('[data-testid=mcm-runs-error], [data-testid=mcm-runs-empty], .mcm-runs, [data-testid=mcm-runs]')).toBeTruthy();
        expect(get.mock.calls.some(([url, cfg]) => /\/automations\/runs$/.test(String(url)) && (cfg as { params?: { automation_id?: string } })?.params?.automation_id === 'a2')).toBe(true);
    });

    it('a manager whose rights the server no longer sees (can_edit: false) gets the view-only page too', async () => {
        list = { ...(list as object), can_edit: false };
        await mount({}, MANAGE);
        expect(qa('.seg button').map(b => b.textContent)).toEqual(['Yours', 'Run log']);
        expect(q('[data-testid=mcm-viewonly]')).toBeTruthy();
    });

    it('a manager keeps the full page (can_edit: true)', async () => {
        list = { ...(list as object), can_edit: true };
        await mount();
        expect(qa('.seg button').map(b => b.textContent)).toEqual(['Recipes', 'Yours', 'Messages', 'Run log']);
        expect(q('[data-testid=mcm-viewonly]')).toBeNull();
    });
});

describe('Activity', () => {
    it('shows the run log in words, with failures explained', async () => {
        await mount();
        await goTab(/^Run log$/);
        const rows = qa('[data-testid=mcm-run]');
        expect(rows).toHaveLength(3);
        expect(rows[0].textContent).toContain('Done');
        expect(rows[1].textContent).toContain('Failed');
        expect(rows[1].textContent).toMatch(/powerful permission/);
        expect(rows[2].textContent).toContain('Test only');
        expect(rows[2].textContent).toContain('Would give the member a role');
        expect(get.mock.calls.find(c => /\/automations\/runs$/.test(String(c[0])))![1].params).toEqual({ limit: 30 });
    });

    it('a full page offers older activity, fetched by the last row time (keyset)', async () => {
        const full = Array.from({ length: 30 }, (_, i) => aRun(i + 1));
        runs = (p) => (p.before ? { pending_migration: false, runs: [aRun(40)], retention_days: 30 } : { pending_migration: false, runs: full, retention_days: 30 });
        await mount();
        await goTab(/^Run log$/);
        await click(btn(/Show older activity/));
        const c = get.mock.calls.filter(x => /\/automations\/runs$/.test(String(x[0]))).pop()!;
        expect(c[1].params).toEqual({ limit: 30, before: full[29].at });
        expect(qa('[data-testid=mcm-run]')).toHaveLength(31);
        expect(btn(/Show older activity/)).toBeUndefined();
    });

    it('settings history points at the audit log', async () => {
        const open = vi.fn();
        await mount({ onOpenAudit: open });
        await goTab(/^Run log$/);
        expect(q('[data-testid=mcm-audit-note]')?.textContent).toContain('Settings history lives in the audit log.');
        await click(btn(/Open the audit log/));
        expect(open).toHaveBeenCalledTimes(1);
    });

    it('no audit link without a handler, and the empty state is plain', async () => {
        runs = () => ({ pending_migration: false, runs: [], retention_days: 30 });
        await mount();
        await goTab(/^Run log$/);
        expect(q('[data-testid=mcm-runs-empty]')).toBeTruthy();
        expect(btn(/Open the audit log/)).toBeUndefined();
    });

    it('a server poke refetches the open log (never polls)', async () => {
        await mount();
        await goTab(/^Run log$/);
        const n = () => get.mock.calls.filter(c => /\/automations\/runs$/.test(String(c[0]))).length;
        const before = n();
        await act(async () => { window.dispatchEvent(new CustomEvent(MOD_INBOX_EVENT, { detail: { server_id: SID, kind: 'automation_alert' } })); });
        await settle();
        expect(n()).toBe(before + 1);
        await act(async () => { window.dispatchEvent(new CustomEvent(MOD_INBOX_EVENT, { detail: { server_id: 'other', kind: 'automation_alert' } })); });
        await settle();
        expect(n()).toBe(before + 1);
    });

    it('a pending migration and a failed read are said plainly', async () => {
        runs = () => ({ pending_migration: true, runs: [] });
        await mount();
        await goTab(/^Run log$/);
        expect(q('[data-testid=mcm-runs-pending]')).toBeTruthy();
    });
    it('a failed read offers Try again', async () => {
        runs = () => Object.assign(new Error('x'), apiErr(500));
        await mount();
        await goTab(/^Run log$/);
        expect(q('[data-testid=mcm-runs-error]')).toBeTruthy();
    });
});

describe('States', () => {
    it('a member who neither manages nor moderates is told, and nothing is fetched', async () => {
        await mount({}, Permissions.SEND_MESSAGES | Permissions.MUTE_MEMBERS | Permissions.VIEW_AUDIT_LOG);
        expect(q('[data-testid=mcm-forbidden]')).toBeTruthy();
        expect(get).not.toHaveBeenCalled();
    });
    it('a 403 from the server reads the same', async () => {
        list = Object.assign(new Error('x'), apiErr(403));
        await mount();
        expect(q('[data-testid=mcm-forbidden]')).toBeTruthy();
    });
    it('pending_migration says it is not switched on, and 503 on a save is explained', async () => {
        list = { pending_migration: true, automations: [] };
        await mount();
        expect(q('[data-testid=mcm-pending]')?.textContent).toContain("aren't switched on");
    });
    it('a failed list read keeps the header and offers Try again', async () => {
        list = Object.assign(new Error('x'), apiErr(500));
        await mount();
        expect(q('[data-testid=mcm-error]')).toBeTruthy();
        expect(document.body.textContent).toContain('Automations');
    });
});

describe('Activity filters', () => {
    it('filters by automation and by result through the API, and Clear filters resets', async () => {
        await mount();
        await goTab(/^Run log$/);
        await pick(q('button[aria-label="Show results"]'), 'Failed');
        let c = get.mock.calls.filter(x => /\/automations\/runs$/.test(String(x[0]))).pop()!;
        expect(c[1].params).toEqual({ limit: 30, outcome: 'failed' });
        await pick(q('button[aria-label="Show runs for"]'), 'Live one');
        c = get.mock.calls.filter(x => /\/automations\/runs$/.test(String(x[0]))).pop()!;
        expect(c[1].params).toEqual({ limit: 30, automation_id: 'a2', outcome: 'failed' });
        await click(btn(/^Clear filters$/));
        c = get.mock.calls.filter(x => /\/automations\/runs$/.test(String(x[0]))).pop()!;
        expect(c[1].params).toEqual({ limit: 30 });
    });

    it('older pages keep the filters (keyset by the last row time)', async () => {
        const full = Array.from({ length: 30 }, (_, i) => aRun(i + 1));
        runs = (p) => (p.before ? { pending_migration: false, runs: [aRun(40)], retention_days: 30 } : { pending_migration: false, runs: full, retention_days: 30 });
        await mount();
        await goTab(/^Run log$/);
        await pick(q('button[aria-label="Show results"]'), 'Done');
        await click(btn(/Show older activity/));
        const c = get.mock.calls.filter(x => /\/automations\/runs$/.test(String(x[0]))).pop()!;
        expect(c[1].params).toEqual({ limit: 30, outcome: 'done', before: full[29].at });
    });

    it('a filter with no matches says what to change', async () => {
        runs = (p) => ({ pending_migration: false, runs: p.outcome ? [] : [aRun(1)], retention_days: 30 });
        await mount();
        await goTab(/^Run log$/);
        await pick(q('button[aria-label="Show results"]'), 'Held back');
        expect(q('[data-testid=mcm-runs-empty]')?.textContent).toContain('Nothing matches those filters.');
    });

    it('reads each row as what happened, with the role named, and explains a row a condition stopped', async () => {
        runs = () => ({ pending_migration: false, retention_days: 30, runs: [
            aRun(1, { detail: { role_id: MEMBER } }),
            aRun(2, { outcome: 'failed', error_code: 'ROLE_NOT_FOUND', detail: { role_id: MEMBER } }),
            aRun(3, { action: 'condition', outcome: 'skipped', error_code: 'CONDITION', detail: { cond: 'has_role', role_id: MODS } }),
            aRun(4, { action: 'welcome_row', outcome: 'skipped', error_code: 'POSTING_OFF', detail: { channel_id: CH_VOICE } }),
        ] });
        await mount();
        await goTab(/^Run log$/);
        const text = qa('[data-testid=mcm-run-text]').map(t => t.textContent);
        expect(text[0]).toBe('Gave the member the Member role.');
        expect(text[1]).toBe('Could not give the member the Member role. The role no longer exists.');
        expect(text[2]).toBe('Did not run: the member does not have the Mods role.');
        expect(text[3]).toContain('for members online');
        expect(document.body.textContent).not.toMatch(/Tried to/);
    });

    it('says every outcome in words and the retention', async () => {
        runs = () => ({ pending_migration: false, runs: ['done', 'skipped', 'paused', 'capped', 'failed', 'dry_run'].map((o, i) => aRun(i + 1, { outcome: o, error_code: o === 'capped' ? 'RATE_CAP' : o === 'failed' ? 'VOICE_LINKED_DELAY' : null })), retention_days: 30 });
        await mount();
        await goTab(/^Run log$/);
        const tags = qa('[data-testid=mcm-run] .mk-tag').map(t => t.textContent);
        expect(tags).toEqual(['Done', 'Skipped', 'Paused', 'Held back', 'Failed', 'Test only']);
        expect(qa('[data-testid=mcm-run]')[3].textContent).toContain('Too many actions in a minute');
        expect(qa('[data-testid=mcm-run]')[4].textContent).toContain('given right away');
        expect(document.body.textContent).toContain('The run log is kept for 30 days.');
    });
});

describe('polish: what the tester found on desktop', () => {
    it('owners do not see "Show the raw document" (a developer aid, off unless asked for)', async () => {
        await mount({ showRawDocument: false });
        await click(btn(/^Start building$/));
        expect(q('[data-testid=mab]')).toBeTruthy();
        expect(btn(/raw document/)).toBeUndefined();
        expect(q('[data-testid=mab-raw]')).toBeNull();
    });

    it('the run-log tab is called "Run log" ("Activity" is the member counts, elsewhere)', async () => {
        await mount();
        const labels = qa('.seg button').map(b => b.textContent);
        expect(labels).toContain('Run log');
        expect(labels).not.toContain('Activity');
    });

    it('a long name in Yours keeps its full text in a tooltip (CSS wraps it to two lines)', async () => {
        await mount();
        await goTab(/^Yours$/);
        const names = qa('.mcm-row-name');
        expect(names.length).toBeGreaterThan(0);
        for (const n of names) expect(n.getAttribute('title')).toBe(n.textContent);
    });
});
