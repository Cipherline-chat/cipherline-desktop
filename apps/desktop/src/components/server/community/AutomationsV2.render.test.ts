// @vitest-environment jsdom
/**
 * Automations v2 in the real page: several triggers, All / Any groups with "doesn't", If / Otherwise (nested once), the NO_MEMBER fix, limits
 * shown as disabled add buttons, "Try it on a member" (with and without `plan`, and an older API), v1 documents saving back as v1, v2 rows
 * saving as v2, and the list, Activity and Simulate words for several triggers.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { AUTOMATION_SCHEMA_V2, Permissions } from '@cipherline/shared';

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
const { recipeDoc } = await import('./automationRecipes');

const SID = '3d4e5f6a-7b8c-4d9e-8f0a-1b2c3d4e5f6a';
const MEMBER = '5d4e5f6a-7b8c-4d9e-8f0a-1b2c3d4e5f60';
const MODS = '6d4e5f6a-7b8c-4d9e-8f0a-1b2c3d4e5f61';
const CH_TEXT = '7d4e5f6a-7b8c-4d9e-8f0a-1b2c3d4e5f62';
const CH_VOICE = '8d4e5f6a-7b8c-4d9e-8f0a-1b2c3d4e5f63';
/** Calls channels: what the server creates for voice rooms today ('voice' is the older kind). */
const CH_HANGOUT = 'ad4e5f6a-7b8c-4d9e-8f0a-1b2c3d4e5f65';
const CH_EVENTS = 'bd4e5f6a-7b8c-4d9e-8f0a-1b2c3d4e5f66';
const apiErr = (status: number, data: Record<string, unknown> = {}) => ({ response: { status, data } });
const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString();

/** Two triggers and an If with an Otherwise: what the server stores (and lists) as v2. */
const TWO_WAYS = {
    schema: AUTOMATION_SCHEMA_V2, name: 'Two ways', category: 'welcome', enabled: true, mode: 'test',
    triggers: [{ kind: 'member_joined' }, { kind: 'schedule', cron: '0 9 * * *', tz: 'UTC' }],
    steps: [{ type: 'if', if: { all: [{ type: 'trigger_is', kinds: ['member_joined'] }] }, then: [{ type: 'add_role', role_id: MEMBER }], else: [{ type: 'alert_mods' }] }],
};
/** Every limit reached: five triggers, ten conditions, ten actions. */
const FULL = {
    schema: AUTOMATION_SCHEMA_V2, name: 'Full', category: 'roles', enabled: true, mode: 'test',
    triggers: [{ kind: 'member_joined' }, { kind: 'member_verified' }, { kind: 'rules_accepted' }, { kind: 'role_added', role_id: MEMBER }, { kind: 'schedule', cron: '0 9 * * *', tz: 'UTC' }],
    when: { all: Array.from({ length: 10 }, () => ({ type: 'day_of_week', days: [1, 2, 3, 4, 5], tz: 'UTC' })) },
    steps: Array.from({ length: 10 }, () => ({ type: 'alert_mods' })),
};
const aRow = (id: string, over: Record<string, unknown> = {}) => ({
    id, name: `Auto ${id}`, category: 'roles', trigger_kind: 'member_joined', enabled: true, mode: 'test', paused_reason: null, paused_at: null, version: 4, runs_on: 'server', updated_at: ago(5),
    automation: { ...recipeDoc('welcome_role', { role: MEMBER }, 'test'), name: (over.name as string | undefined) ?? `Auto ${id}` }, ...over,
});
const v2Row = aRow('v2', { name: 'Two ways', category: 'welcome', trigger_kind: 'member_joined', trigger_kinds: ['member_joined', 'schedule'], version: 7, automation: TWO_WAYS });
const aRun = (n: number, over: Record<string, unknown> = {}) => ({ id: `r${n}`, automation_id: 'a1', automation_name: 'Auto a1', at: ago(n), trigger_kind: 'member_joined', target_user_id: null, action: 'add_role', outcome: 'done', error_code: null, ...over });

let list: unknown;
let runs: unknown;
let root: Root;
let host: HTMLDivElement;
beforeEach(() => {
    get.mockReset(); post.mockReset(); put.mockReset(); del.mockReset(); push.mockReset();
    list = { pending_migration: false, automations: [aRow('a1'), v2Row], limits: { automations: 50, schedules: 20 }, used: { total: 2, schedules: 1 } };
    runs = { pending_migration: false, runs: [aRun(1, { automation_id: 'v2', automation_name: 'Two ways', trigger_kind: 'schedule', action: 'alert_mods' }), aRun(2, { automation_id: 'v2', automation_name: 'Two ways', outcome: 'dry_run' }), aRun(3)], retention_days: 30 };
    get.mockImplementation(async (url: string) => {
        if (/\/automations\/runs$/.test(url)) return { data: runs };
        if (/\/automations$/.test(url)) return { data: list };
        if (/\/roles$/.test(url)) return { data: [
            { role_id: MEMBER, name: 'Member', position: 1, permissions: '0', is_everyone: false },
            { role_id: MODS, name: 'Mods', position: 5, permissions: String(Permissions.KICK_MEMBERS), is_everyone: false },
            { role_id: 'e', name: '@everyone', position: 0, permissions: '0', is_everyone: true }] };
        if (/\/channels$/.test(url)) return { data: [
            { channel_id: CH_TEXT, name: 'general', kind: 'text' }, { channel_id: CH_VOICE, name: 'Lounge', kind: 'voice' },
            { channel_id: CH_HANGOUT, name: 'Hangout', kind: 'huddle' }, { channel_id: CH_EVENTS, name: 'Events', kind: 'huddle' }] };
        if (/\/scheduled-messages$/.test(url)) return { data: { pending_migration: false, series: [], messages: [] } };
        if (/\/members$/.test(url)) return { data: [{ user_id: 'u2', username: 'sam', nickname: 'Sam' }, { user_id: 'u3', username: 'alex', nickname: null }] };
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
const tick = async (ms = 10) => { await act(async () => { await new Promise(r => setTimeout(r, ms)); }); await settle(); };
async function mount() {
    await act(async () => { root.render(React.createElement(AutomationsTab, { server: { server_id: SID, name: 'Game night' }, token: 'tok', userId: 'u1', myPermissions: Permissions.MANAGE_SERVER } as never)); });
    await settle();
}
const q = <T extends Element = HTMLElement>(sel: string) => document.querySelector<T>(sel);
const qa = (sel: string) => Array.from(document.querySelectorAll<HTMLElement>(sel));
const click = async (el: Element | null | undefined) => { expect(el, 'element to click').toBeTruthy(); await act(async () => { (el as HTMLElement).click(); }); await settle(); };
const btn = (re: RegExp) => qa('button').find(b => re.test(b.textContent ?? '') || re.test(b.getAttribute('aria-label') ?? ''));
/** A group (a step, an If, a section of conditions) or a control, by its accessible name; never the page <section> of the same name. */
const lab = (label: string) => q(`[role=group][aria-label="${label}"], button[aria-label="${label}"], input[aria-label="${label}"]`);
/** The select button itself: a group of the same name holds it. */
const ctl = (el: Element | null | undefined) => (el && el.tagName !== 'BUTTON' ? el.querySelector(`button[aria-label="${el.getAttribute('aria-label')}"]`) ?? el : el);
const pick = async (trigger: Element | null | undefined, text: string) => {
    await click(ctl(trigger));
    // The newest menu: a menu just closed stays mounted ~200 ms more (its fade), with rows of the same names.
    await click(qa('[role=option]').filter(o => o.textContent === text).pop());
    await tick(260); // ClSelect defers onChange 170 ms (the row flash)
};
const optionTexts = async (trigger: Element | null | undefined) => {
    await tick(260); // let a menu that just closed finish its fade and unmount, so only this one's rows are read
    await click(ctl(trigger));
    const texts = qa('[role=option]').map(o => o.textContent ?? '');
    await act(async () => { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); });
    await tick(260);
    return texts;
};
const type = async (el: Element | null | undefined, value: string) => {
    const input = el as HTMLInputElement;
    await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
        input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await settle();
};
/** The sentence, without its "In words" label. */
const sentence = () => (q('[data-testid=mab-sentence]')?.textContent ?? '').replace(/^In words/, '');
const goTab = async (name: RegExp) => click(qa('.seg button, [role=tab], button').find(b => name.test(b.textContent ?? '')));
const openBuilder = async () => { await mount(); await click(btn(/^Start building$/)); };
/** A draft that passes the check: named, giving Member. */
const fillDraft = async (name = 'Greeter') => {
    await type(q('input[aria-label="Name"]'), name);
    await pick(q('[role=group][aria-label="Then 1"] button[aria-label="The role"]'), 'Member');
};
const focusedIn = (label: string) => !!lab(label)?.contains(document.activeElement);
const problems = () => qa('[data-testid=mab-problem]').map(p => p.textContent ?? '');

describe('several triggers', () => {
    it('"Also when someone rejoins" is offered on the join trigger and saved as include_returning', async () => {
        await openBuilder();
        await fillDraft('Rejoin check');
        const sw = q('[role=switch][aria-label="Also when someone rejoins"]');
        expect(sw, 'rejoin switch').toBeTruthy();
        expect(sw!.getAttribute('aria-checked')).toBe('false');
        await click(sw);
        await click(btn(/^Save automation$/));
        const body = post.mock.calls.find(x => /\/automations$/.test(String(x[0])))![1] as { automation: Record<string, unknown> };
        expect(JSON.stringify(body.automation)).toContain('"include_returning":true');
    });
    it('"Add another trigger" makes When 1 / When 2, the sentence names both, focus follows, and the last one cannot be removed', async () => {
        await openBuilder();
        expect(lab('When')).toBeTruthy();
        expect(btn(/^Remove trigger 1$/)).toBeUndefined();
        await pick(lab('Add another trigger'), 'Someone accepts the rules');
        expect(lab('When 1')).toBeTruthy();
        expect(lab('When 2')).toBeTruthy();
        expect(focusedIn('When 2')).toBe(true);
        expect(q('.mab-or')?.textContent).toBe('or');
        expect(sentence()).toContain('When someone joins or someone accepts the rules, give them a role.');
        // A kind already there is offered but marked, so it never doubles up.
        expect(await optionTexts(lab('Add another trigger'))).toContain('Someone joins (already in the list)');
        await click(btn(/^Remove trigger 2$/));
        await tick();
        expect(lab('When')).toBeTruthy();
        expect(lab('When 2')).toBeNull();
        expect(focusedIn('When')).toBe(true);
        expect(btn(/^Remove trigger 1$/)).toBeUndefined();
    });

    it('a schedule is offered only once', async () => {
        await openBuilder();
        await pick(lab('Add another trigger'), 'On a schedule');
        expect(lab('When 2')).toBeTruthy();
        expect(q('[data-testid=mab-when-runs]')).toBeTruthy();
        expect(await optionTexts(lab('Add another trigger'))).toContain('On a schedule (only one schedule)');
    });

    it('a member action under mixed triggers says which trigger has nobody, and one click puts it inside "If it was someone joins"', async () => {
        await openBuilder();
        await fillDraft();
        await pick(lab('Add another trigger'), 'On a schedule');
        // A choice just made shows its problem at once, with the fix beside it.
        expect(problems()).toContain('“the schedule” is not about one member, so this has nobody to act on then. Put this inside “If it was someone joins”');
        await click(btn(/^Put this inside “If it was someone joins”$/));
        expect(lab('If 1')).toBeTruthy();
        expect(problems()).toHaveLength(0);
        expect(sentence()).toMatch(/^When someone joins or every day at 9:00 AM \(.+\), if it was “someone joins”, give them Member\.$/);
        await click(btn(/^Save automation$/));
        const c = post.mock.calls.find(x => /\/automations$/.test(String(x[0])))!;
        expect(c[1]).toMatchObject({ automation: {
            schema: AUTOMATION_SCHEMA_V2, triggers: [{ kind: 'member_joined' }, { kind: 'schedule' }],
            steps: [{ type: 'if', if: { all: [{ type: 'trigger_is', kinds: ['member_joined'] }] }, then: [{ type: 'add_role', role_id: MEMBER }] }],
        } });
    });

    it('a blocked step says "not with these triggers" when none of them has a member', async () => {
        await openBuilder();
        await pick(lab('When'), 'A report is filed');
        await pick(lab('Add another trigger'), 'On a schedule');
        expect(await optionTexts(lab('Add a step'))).toContain('Give a role (not with these triggers)');
    });
});

describe('the voice switch on a Give-a-role step without a voice trigger', () => {
    it('is a disabled switch with the reason as its tooltip and description, and no paragraph under the step', async () => {
        await openBuilder();
        await fillDraft();
        const sw = q<HTMLButtonElement>('[role=group][aria-label="Then 1"] [role=switch][aria-label="Only while they are in voice"]');
        expect(sw, 'voice switch').toBeTruthy();
        expect(sw!.disabled).toBe(true);
        expect(sw!.title).toMatch(/voice/i);
        expect(document.getElementById(sw!.getAttribute('aria-describedby') ?? 'none')?.textContent).toBe(sw!.title);
        expect(q('.mab-blocked-note')).toBeNull();
        expect(document.body.textContent).not.toMatch(/is off here/);
    });
});

describe('Only if: All / Any groups and "doesn\'t"', () => {
    it('a condition reads the other way with "They don\'t", two make All / Any, and a sub-group saves as a v2 group', async () => {
        await openBuilder();
        await fillDraft();
        await pick(lab('Add a condition'), 'They have a role');
        expect(focusedIn('Condition 1')).toBe(true);
        await pick(q('[role=group][aria-label="Condition 1"] button[aria-label="The role"]'), 'Mods');
        expect(sentence()).toContain('if they have Mods');
        await click(qa('[aria-label="Condition 1: which way"] button').find(b => b.textContent === 'They don\'t'));
        expect(sentence()).toContain('if they do not have Mods');
        // One condition needs no All / Any; two do.
        expect(lab('Only if: how they combine')).toBeNull();
        await pick(lab('Add a condition'), 'Their account is at least this old');
        expect(lab('Only if: how they combine')).toBeTruthy();
        await click(qa('[aria-label="Only if: how they combine"] button').find(b => b.textContent === 'Any of these'));
        expect(sentence()).toContain('if they do not have Mods or their account is at least 7 days old');
        await click(btn(/^Add a group$/));
        expect(lab('Group 1')).toBeTruthy();
        expect(lab('Group 1: how they combine')).toBeTruthy();
        // One level of groups: a group has no "Add a group" of its own.
        expect(btn(/^Add a group to Group 1$/)).toBeUndefined();
        await pick(lab('Add a condition to Group 1'), 'They joined within the last');
        await pick(lab('Add a condition to Group 1'), 'They have been in the server at least');
        expect(sentence()).toBe('When someone joins, if they do not have Mods or their account is at least 7 days old or (they joined within the last 7 days and they have been here at least 7 days), give them Member.');
        await click(btn(/^Save automation$/));
        const body = post.mock.calls.find(x => /\/automations$/.test(String(x[0])))![1] as { automation: Record<string, unknown> };
        expect(body.automation).toMatchObject({ schema: AUTOMATION_SCHEMA_V2, triggers: [{ kind: 'member_joined' }] });
        const when = body.automation.when as { any: unknown[] };
        expect(when.any[0]).toEqual({ not: { type: 'has_role', role_id: MODS } });
        expect(when.any[2]).toMatchObject({ all: [{ type: 'member_age_max_days' }, { type: 'member_age_min_days' }] });
    });

    it('the time window explains wrapping past midnight; "which trigger" is offered only with two triggers', async () => {
        await openBuilder();
        expect(await optionTexts(lab('Add a condition'))).not.toContain('Which trigger started it');
        await pick(lab('Add a condition'), 'The time of day is in a window');
        expect(q('[role=group][aria-label="Condition 1"] [data-testid=mab-note]')?.textContent).toBe('From 9:00 AM until 5:00 PM.');
        await type(q('[role=group][aria-label="Condition 1"] input[aria-label="From"]'), '22:00');
        await type(q('[role=group][aria-label="Condition 1"] input[aria-label="Until"]'), '06:00');
        expect(q('[role=group][aria-label="Condition 1"] [data-testid=mab-note]')?.textContent).toBe('Overnight: from 10:00 PM until 6:00 AM the next day.');
        await pick(lab('Add another trigger'), 'Someone accepts the rules');
        expect(await optionTexts(lab('Add a condition'))).toContain('Which trigger started it');
    });
});

describe('Then: If / Otherwise, nested once', () => {
    it('adds an If with an Otherwise and an If inside it; deeper is a disabled button with the reason', async () => {
        await openBuilder();
        await fillDraft();
        await click(btn(/^Add an If$/));
        await tick();
        expect(lab('If 1')).toBeTruthy();
        expect(focusedIn('If 1')).toBe(true);
        await pick(lab('Add a condition to If 1'), 'They have a role');
        await pick(q('[role=group][aria-label="If 1, condition 1"] button[aria-label="The role"]'), 'Mods');
        await pick(lab('Add a step to If 1, then'), 'Alert the moderators');
        await click(btn(/^Add “Otherwise” to If 1$/));
        expect(lab('If 1: otherwise')).toBeTruthy();
        await pick(lab('Add a step to If 1, otherwise'), 'Send a notice');
        await click(btn(/^Add an If to If 1, then$/));
        await tick();
        expect(q('[aria-label="If 1"] [aria-label="If 2"]')).toBeTruthy();
        // An If inside an If cannot hold another.
        const deeper = btn(/^Add an If to If 2, then$/) as HTMLButtonElement;
        expect(deeper.disabled).toBe(true);
        expect(q('[aria-label="If 2"] [data-testid=mab-limit]')?.textContent).toContain('An If can sit inside one other If, not deeper.');
        // The inner If is bracketed, so "otherwise" plainly belongs to If 1.
        expect(sentence()).toBe('When someone joins, give them Member, then if they have Mods, alert the moderators, then (if a condition you still need to pick, do nothing yet) (otherwise send them a notice).');
        // Moving: the If can go above the first step, and focus stays on its move button.
        await click(btn(/^Move If 1 up$/));
        await tick();
        expect(q('[data-testid=mab] [aria-label="Then"] .mab-steps > :first-child')?.getAttribute('aria-label')).toBe('If 1');
        expect(document.activeElement?.getAttribute('aria-label')).toMatch(/^Move If 1 (up|down)$/);
    });

    it('a new If on an automation with two triggers starts with NO trigger ticked, so the person chooses', async () => {
        await openBuilder();
        await fillDraft();
        await pick(lab('Add another trigger'), 'Someone accepts the rules');
        await click(btn(/^Add an If$/));
        await tick();
        const kinds = q('[aria-label="If 1, condition 1"] [role=group][aria-label="Started by"]');
        expect(kinds, 'the "Started by" choices').toBeTruthy();
        const boxes = Array.from(kinds!.querySelectorAll<HTMLElement>('[role=checkbox], input[type=checkbox]'));
        expect(boxes.length).toBeGreaterThanOrEqual(2);
        expect(boxes.every(b => (b.getAttribute('aria-checked') ?? String((b as HTMLInputElement).checked)) === 'false')).toBe(true);
    });

    it('the voice note under "Only while they are in voice" shows only when that switch is on', async () => {
        await openBuilder();
        await pick(lab('When'), 'Someone joins voice');
        const note = () => q('[role=group][aria-label="Then 1"]')?.textContent ?? '';
        expect(q('[role=switch][aria-label="Only while they are in voice"]'), 'the switch').toBeTruthy();
        expect(note()).not.toContain('Taken back when they leave that channel.');
        await click(q('[role=switch][aria-label="Only while they are in voice"]'));
        expect(note()).toContain('Taken back when they leave that channel.');
        await click(q('[role=switch][aria-label="Only while they are in voice"]'));
        expect(note()).not.toContain('Taken back when they leave that channel.');
    });

    it('removing an If that holds steps asks first; an empty Otherwise goes at once', async () => {
        await openBuilder();
        await fillDraft();
        await click(btn(/^Add an If$/));
        await click(btn(/^Add “Otherwise” to If 1$/));
        await click(btn(/^Remove “Otherwise” from If 1$/));
        expect(lab('If 1: otherwise')).toBeNull();
        await pick(lab('Add a step to If 1, then'), 'Alert the moderators');
        await click(btn(/^Remove If 1$/));
        expect(document.body.textContent).toContain('Its conditions and every step inside it go too.');
        expect(lab('If 1')).toBeTruthy();
        await click(qa('button').filter(b => b.textContent === 'Remove If 1').pop());
        await tick();
        expect(lab('If 1')).toBeNull();
    });
});

describe('limits', () => {
    it('at every limit the add controls are disabled and say why', async () => {
        list = { ...(list as object), automations: [aRow('full', { name: 'Full', trigger_kinds: FULL.triggers.map(t => t.kind), automation: FULL })] };
        await mount();
        await goTab(/^Yours$/);
        await click(btn(/^Edit Full$/));
        expect((lab('Add another trigger') as HTMLButtonElement).disabled).toBe(true);
        expect((lab('Add a condition') as HTMLButtonElement).disabled).toBe(true);
        expect((lab('Add a group') as HTMLButtonElement).disabled).toBe(true);
        expect((lab('Add a step') as HTMLButtonElement).disabled).toBe(true);
        expect((lab('Add an If') as HTMLButtonElement).disabled).toBe(true);
        const why = qa('[data-testid=mab-limit]').map(x => x.textContent ?? '').join(' ');
        expect(why).toContain('Up to 5 triggers.');
        expect(why).toContain('Up to 10 conditions in one automation, counting the ones inside Ifs.');
        expect(why).toContain('Up to 10 actions in one automation, counting every path.');
    });
});

describe('Try it on a member', () => {
    const openTry = async () => {
        await openBuilder();
        await fillDraft();
        await click(btn(/Try it on a member…/));
        expect(q('[data-testid=mab-try]')).toBeTruthy();
    };

    it('shows the path for one member: which way it went and what would run, writing nothing', async () => {
        post.mockImplementation(async (url: string, body: { try?: unknown }) => (/simulate$/.test(url) && body.try
            ? { data: { dry_run: true, problems: [], plan: { trigger_kind: 'member_joined', gate: true, branches: [], actions: [{ index: 0, path: 'steps[0]', type: 'add_role', delay_s: 600 }] } } }
            : { data: { ok: true } }));
        await openTry();
        expect(get.mock.calls.some(c => /\/members$/.test(String(c[0])))).toBe(true);
        expect(btn(/^Try it$/)?.hasAttribute('disabled')).toBe(true);
        await pick(lab('Member'), 'Sam');
        await click(btn(/^Try it$/));
        const call = post.mock.calls.find(x => /simulate$/.test(String(x[0])))!;
        expect(call[1]).toMatchObject({ automation: { name: 'Greeter', trigger: { kind: 'member_joined' } }, try: { trigger_kind: 'member_joined', user_id: 'u2' } });
        const out = q('[data-testid=mab-try-result]')!;
        expect(out.textContent).toContain('For Sam: One action would run.');
        expect(qa('[data-testid=mab-try-result] .mab-plan li').map(l => l.textContent)).toEqual(['Give them Member']);
        expect(post.mock.calls.some(x => /\/automations$/.test(String(x[0])))).toBe(false);
        expect(put).not.toHaveBeenCalled();
    });

    it('which way each If went, by the If\'s own name', async () => {
        post.mockImplementation(async (url: string, body: { try?: unknown }) => (/simulate$/.test(url) && body.try
            ? { data: { dry_run: true, problems: [], plan: { gate: true, branches: [{ path: 'steps[1]', took: 'else' }], actions: [{ index: 0, path: 'steps[0]', type: 'add_role' }, { index: 2, path: 'steps[1].else[0]', type: 'kick' }] } } }
            : { data: { ok: true } }));
        await openTry();
        await click(btn(/^Add an If$/));
        await pick(lab('Add a condition to If 1'), 'They have a role');
        await pick(q('[role=group][aria-label="If 1, condition 1"] button[aria-label="The role"]'), 'Mods');
        await pick(lab('Add a step to If 1, then'), 'Alert the moderators');
        await click(btn(/^Add “Otherwise” to If 1$/));
        await pick(lab('Add a step to If 1, otherwise'), 'Kick them');
        await pick(lab('Member'), 'Sam');
        await click(btn(/^Try it$/));
        const lines = qa('[data-testid=mab-try-result] .mab-plan li').map(l => l.textContent);
        expect(lines).toEqual(['If 1 (they have Mods): no, so it takes Otherwise.', 'Give them Member', 'Remove them from the server (they can rejoin with an invite)']);
    });

    it('an answer without `plan` (an API that ignores `try`) is a calm "not yet", not an error', async () => {
        post.mockImplementation(async (url: string) => (/simulate$/.test(url) ? { data: { dry_run: true, problems: [], joins_last_7_days: 3, would_match: 3 } } : { data: { ok: true } }));
        await openTry();
        await pick(lab('Member'), 'Sam');
        await click(btn(/^Try it$/));
        expect(q('[data-testid=mab-try-note]')?.textContent).toContain('This server cannot try an automation on a member yet.');
        expect(q('[data-testid=mab-try-result]')).toBeNull();
    });

    it('an older API refusing the `try` field is the same calm note', async () => {
        post.mockImplementation(async (url: string) => { if (/simulate$/.test(url)) throw apiErr(400, { message: ['property try should not exist'], error: 'Bad Request' }); return { data: { ok: true } }; });
        await openTry();
        await pick(lab('Member'), 'Sam');
        await click(btn(/^Try it$/));
        expect(q('[data-testid=mab-try-note]')).toBeTruthy();
        expect(q('[role=alert][data-testid=mab-try-result]')).toBeNull();
    });

    it('a member who left is said plainly', async () => {
        post.mockImplementation(async (url: string) => { if (/simulate$/.test(url)) throw apiErr(400, { code: 'TRY_USER_NOT_MEMBER', message: 'raw' }); return { data: { ok: true } }; });
        await openTry();
        await pick(lab('Member'), 'Sam');
        await click(btn(/^Try it$/));
        expect(q('[data-testid=mab-try-result]')?.textContent).toContain('That person is not a member of this server any more. Pick someone else.');
    });

    it('a draft with problems shows them instead of trying', async () => {
        await openBuilder();
        await click(btn(/Try it on a member…/));
        await pick(lab('Member'), 'Sam');
        await click(btn(/^Try it$/));
        expect(post.mock.calls.some(x => /simulate$/.test(String(x[0])))).toBe(false);
        expect(problems()).toContain('Pick a role.');
    });
});

describe('versions: v1 stays v1, v2 stays v2', () => {
    it('a v1 automation opens in the builder and saves back as v1', async () => {
        await mount();
        await goTab(/^Yours$/);
        await click(btn(/^Edit Auto a1$/));
        expect(lab('When')).toBeTruthy();
        await type(q('input[aria-label="Name"]'), 'Renamed');
        await click(btn(/^Save changes$/));
        const c = put.mock.calls.find(x => /\/automations\/a1$/.test(String(x[0])))!;
        const sent = (c[1] as { automation: Record<string, unknown> }).automation;
        expect(c[1]).toMatchObject({ expected_version: 4 });
        expect(sent).toMatchObject({ schema: 'cipherline.automation/v1', name: 'Renamed', trigger: { kind: 'member_joined' }, actions: [{ type: 'add_role', role_id: MEMBER }] });
        expect(sent).not.toHaveProperty('triggers');
        expect(sent).not.toHaveProperty('steps');
    });

    it('a v2 automation opens with its triggers and If, and saves as v2 against the version it saw', async () => {
        await mount();
        await goTab(/^Yours$/);
        await click(btn(/^Edit Two ways$/));
        expect(lab('When 1')).toBeTruthy();
        expect(lab('When 2')).toBeTruthy();
        expect(lab('If 1')).toBeTruthy();
        expect(lab('If 1: otherwise')).toBeTruthy();
        await type(q('input[aria-label="Name"]'), 'Two ways, renamed');
        await click(btn(/^Save changes$/));
        const c = put.mock.calls.find(x => /\/automations\/v2$/.test(String(x[0])))!;
        expect(c[1]).toMatchObject({ expected_version: 7, automation: { ...TWO_WAYS, name: 'Two ways, renamed' } });
    });

    it('a 409 "newer format" reloads the list and keeps the draft', async () => {
        put.mockRejectedValueOnce(apiErr(409, { code: 'AUTOMATION_NEWER_FORMAT', message: 'Update Cipherline to change it.' }));
        await mount();
        await goTab(/^Yours$/);
        await click(btn(/^Edit Auto a1$/));
        await type(q('input[aria-label="Name"]'), 'Mine');
        const before = get.mock.calls.filter(c => /\/automations$/.test(String(c[0]))).length;
        await click(btn(/^Save changes$/));
        expect(get.mock.calls.filter(c => /\/automations$/.test(String(c[0]))).length).toBeGreaterThan(before);
        expect(q('[data-testid=mab-save-err]')?.textContent).toContain('your changes are still here');
        expect((q('input[aria-label="Name"]') as HTMLInputElement).value).toBe('Mine');
    });
});

describe('lists and Simulate in words', () => {
    it('Yours says every trigger and the paths, never "multi"', async () => {
        await mount();
        await goTab(/^Yours$/);
        const row = qa('[data-testid=mcm-row]').find(r => r.textContent?.includes('Two ways'))!;
        expect(row.textContent).toContain('When someone joins or every day at 9:00 AM (UTC). One of 2 paths.');
        expect(document.body.textContent).not.toMatch(/multi/i);
    });

    it('Activity says which trigger started a run, only for automations with several', async () => {
        await mount();
        await goTab(/^Run log$/);
        const rows = qa('[data-testid=mcm-run]');
        expect(rows[0].textContent).toContain('Told the moderators on its schedule.');
        expect(rows[1].textContent).toContain('Would give the member a role after someone joined.');
        expect(rows[2].textContent).toContain('Gave the member a role.');
        expect(rows[2].textContent).not.toContain('after');
    });

    it('Simulate shows one section per trigger from a newer API', async () => {
        post.mockImplementation(async (url: string) => (/simulate$/.test(url)
            ? { data: { dry_run: true, problems: [], joins_last_7_days: 4, would_match: 2, estimates: [
                { trigger: 'member_joined', joins_last_7_days: 4, would_match: 2 },
                { trigger: 'rules_accepted' },
            ] } }
            : { data: { ok: true } }));
        await openBuilder();
        await fillDraft();
        await pick(lab('Add another trigger'), 'Someone accepts the rules');
        await click(btn(/Simulate/));
        const secs = qa('[data-testid=mab-sim-sec]');
        expect(secs.map(s => s.querySelector('h5')?.textContent)).toEqual(['Someone joins', 'Someone accepts the rules']);
        expect(secs[0].textContent).toMatch(/4 people joined; 2 would have matched/);
        expect(secs[1].textContent).toContain('No estimate for this one.');
    });

    it('recipes still add v1 documents, unchanged', async () => {
        await mount();
        const card = q('[data-testid=mcm-recipe-rules_role]')!;
        const setUp = Array.from(card.querySelectorAll('button')).find(b => b.textContent === 'Set up');
        if (setUp) await click(setUp);
        const open = q('[data-testid=mcm-recipe-rules_role]')!;
        await pick(open.querySelector('button[aria-label="Role to give for Give a role when rules are accepted"]'), 'Member');
        await click(Array.from(open.querySelectorAll('button')).find(b => /^Add as Test only$/.test(b.textContent ?? '')));
        const c = post.mock.calls.find(x => /\/automations$/.test(String(x[0])));
        expect(c?.[1]).toMatchObject({ automation: { schema: 'cipherline.automation/v1', mode: 'test', trigger: { kind: 'rules_accepted' }, actions: [{ type: 'add_role', role_id: MEMBER }] } });
        expect((c?.[1] as { automation: object }).automation).not.toHaveProperty('steps');
    });
});

describe('end-to-end fixes: voice rooms and the row menu', () => {
    it('"A role while someone is in voice" lists every voice room (Calls channels too), never a text channel, and saves the one picked', async () => {
        await mount();
        const card0 = q('[data-testid=mcm-recipe-voice_role]')!;
        const setUp = Array.from(card0.querySelectorAll('button')).find(b => b.textContent === 'Set up');
        if (setUp) await click(setUp);
        const card = q('[data-testid=mcm-recipe-voice_role]')!;
        await pick(card.querySelector('button[aria-label="Role to give for A role while someone is in voice"]'), 'Member');
        const opts = await optionTexts(card.querySelector('button[aria-label="Only in this channel for A role while someone is in voice"]'));
        expect(opts).toEqual(['Any voice channel', 'Lounge', 'Hangout', 'Events']);
        await pick(card.querySelector('button[aria-label="Only in this channel for A role while someone is in voice"]'), 'Hangout');
        await click(Array.from(card.querySelectorAll('button')).find(b => /^Turn on$/.test(b.textContent ?? '')));
        expect(post.mock.calls.find(x => /\/automations$/.test(String(x[0])))![1]).toMatchObject({ automation: { trigger: { kind: 'voice_joined', channel_id: CH_HANGOUT } } });
    });

    it('the text-channel recipe no longer offers voice rooms', async () => {
        await mount();
        const card0 = q('[data-testid=mcm-recipe-lock_overnight]')!;
        const setUp = Array.from(card0.querySelectorAll('button')).find(b => b.textContent === 'Set up');
        if (setUp) await click(setUp);
        const card = q('[data-testid=mcm-recipe-lock_overnight]')!;
        const picker = card.querySelector('button[aria-label="Channel to pause for Pause a channel overnight"]');
        expect(await optionTexts(picker)).toEqual(['general']);
    });

    it('in the builder, a voice trigger and "in these channels" offer voice rooms only', async () => {
        await openBuilder();
        await pick(lab('When'), 'Someone joins voice');
        expect(await optionTexts(q('[role=group][aria-label="When"] button[aria-label="In this channel"]'))).toEqual(['Any voice channel', 'Lounge', 'Hangout', 'Events']);
        await pick(lab('Add a condition'), 'It happens in these channels');
        await click(q('[role=group][aria-label="Condition 1"] button[aria-label^="Channels"]'));
        const items = qa('[role=menuitemcheckbox]').map(i => i.textContent ?? '');
        expect(items).toEqual(['Lounge', 'Hangout', 'Events']);
    });

    it('Try it on a member offers voice rooms for a voice trigger', async () => {
        await openBuilder();
        await pick(lab('When'), 'Someone joins voice');
        await click(btn(/Try it on a member…/));
        expect(await optionTexts(lab('In channel'))).toEqual(['Any channel', 'Lounge', 'Hangout', 'Events']);
    });

    it('the ⋯ menu on a row has its own width (not the 30 px button\'s), with rows that scroll inside it', async () => {
        await mount();
        await goTab(/^Yours$/);
        await click(btn(/^More for Auto a1$/));
        const menu = q('[role=menu][aria-label="Actions for Auto a1"]')!;
        expect(menu).toBeTruthy();
        expect(menu.style.width).toBe('248px');
        expect(menu.querySelector('.mk-scroll')?.querySelectorAll('[data-mk-item]')).toHaveLength(4);
    });
});
