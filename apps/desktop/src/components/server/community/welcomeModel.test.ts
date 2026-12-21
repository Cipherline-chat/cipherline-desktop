import { describe, it, expect } from 'vitest';
import {
    ACTIVITY_PRIVACY, DEFAULT_VIEW, activityBody, menuLine, modeWord, normaliseView, onboardingBody, onboardingSummary, onboardingToggleable, savedWords, sectionProblem, stickyBody, stickySummary,
    welcomeBody, welcomeSavePatch, welcomeSummary, mapSettingsError, mergeWelcomeDraft, type RoleMenuRow,
} from './welcomeModel';
import { namesFrom } from './automationsModel';

const ROLE = '3d4e5f6a-7b8c-4d9e-8f0a-1b2c3d4e5f6a';
const CH = '4d4e5f6a-7b8c-4d9e-8f0a-1b2c3d4e5f6b';
const names = namesFrom([{ role_id: ROLE, name: 'Member', position: 1, permissions: '0', is_everyone: false }], [{ channel_id: CH, name: 'general', kind: 'text' }]);
const apiErr = (status: number, data: Record<string, unknown> = {}) => ({ response: { status, data } });

describe('settings view', () => {
    it('fills anything the server left out', () => {
        const v = normaliseView({ welcome: { enabled: true } as never });
        expect(v.welcome).toMatchObject({ enabled: true, on: 'join', role_ids: [], channel_id: null });
        expect(v.sticky_roles.window_days).toBe(30);
        expect(v.onboarding.questions).toEqual([]);
        expect(normaliseView(null)).toEqual(DEFAULT_VIEW);
    });
});

describe('welcome', () => {
    it('says what it does with real names', () => {
        expect(welcomeSummary(DEFAULT_VIEW.welcome, names)).toBe('Off. New members just arrive.');
        expect(welcomeSummary({ ...DEFAULT_VIEW.welcome, enabled: true, role_ids: [ROLE], channel_id: CH, on: 'rules_accepted' }, names))
            .toBe('Everyone gets Member once they accept the rules. A join line goes in #general, and the new member gets your message.');
    });
    it('a save carries over the fields this page does not edit', () => {
        const cur = { ...DEFAULT_VIEW.welcome, template_id: 'tpl1', variant_template_ids: ['a'], notice: false };
        expect(welcomeBody(cur, { enabled: true }).value).toEqual({ ...cur, enabled: true });
        expect(sectionProblem('welcome', welcomeBody(cur, { enabled: true }).value)).toBeNull();
    });
    it('the shared validator stops a bad section before it is sent', () => {
        expect(sectionProblem('welcome', welcomeBody(DEFAULT_VIEW.welcome, { role_ids: ['not-an-id'] }).value)).toMatch(/role ids/);
    });
});

describe('keeping roles', () => {
    it('the window is 7 to 30 days and a patch keeps the blocked list', () => {
        const cur = { ...DEFAULT_VIEW.sticky_roles, blocked_role_ids: [ROLE] };
        expect(stickyBody(cur, { window_days: 14 }).value).toEqual({ ...cur, window_days: 14 });
        expect(sectionProblem('sticky_roles', stickyBody(cur, { window_days: 6 }).value)).toMatch(/7 to 30/);
        expect(sectionProblem('sticky_roles', stickyBody(cur, { window_days: 31 }).value)).toMatch(/7 to 30/);
        expect(sectionProblem('sticky_roles', stickyBody(cur, { window_days: 7 }).value)).toBeNull();
    });
    it('the summary names the window and the kick rule', () => {
        expect(stickySummary({ ...DEFAULT_VIEW.sticky_roles, enabled: true, window_days: 14, restore_after_kick: true })).toBe('A member who leaves and comes back within 14 days gets their roles back, even after a kick. Never after a ban.');
    });
});

describe('activity counters', () => {
    it('turning counting off turns the leaderboard off with it', () => {
        const on = { ...DEFAULT_VIEW.activity, enabled: true, leaderboard: true };
        expect(activityBody(on, { enabled: false }).value).toMatchObject({ enabled: false, leaderboard: false });
        expect(sectionProblem('activity', activityBody(on, { enabled: false }).value)).toBeNull();
        expect(sectionProblem('activity', { ...DEFAULT_VIEW.activity, leaderboard: true })).toMatch(/needs activity counting/);
    });
    it('the privacy sentence promises totals only', () => {
        expect(ACTIVITY_PRIVACY).toMatch(/No message text/);
        expect(ACTIVITY_PRIVACY).toMatch(/opt out/);
    });
});

describe('onboarding', () => {
    const q = { id: 'q1', title: 'Games?', multiple: true, required: false, options: [{ id: 'o1', label: 'Chess', role_ids: [] }, { id: 'o2', label: 'Go', role_ids: [] }] };
    it('only offers a toggle when there are questions, and keeps them when toggling', () => {
        expect(onboardingToggleable(DEFAULT_VIEW.onboarding)).toBe(false);
        const o = { enabled: false, questions: [q] };
        expect(onboardingToggleable(o)).toBe(true);
        expect(onboardingBody(o, true).value).toEqual({ enabled: true, questions: [q] });
        expect(onboardingSummary(o)).toBe('1 question, 2 answers. Off for now.');
    });
});

describe('what the server answered, in words', () => {
    it('reads the saved section, not what was sent', () => {
        expect(savedWords('welcome', { welcome: { ...DEFAULT_VIEW.welcome, enabled: true, role_ids: [ROLE] } }, names)).toBe('Welcome saved. Everyone gets Member as soon as they join.');
        expect(savedWords('activity', { activity: { ...DEFAULT_VIEW.activity, enabled: true } }, names)).toMatch(/Counting on/);
        expect(savedWords('sticky_roles', null, names)).toBe('Keeping roles saved.');
    });
});

describe('role menus', () => {
    const m: RoleMenuRow = { id: 'm1', menu: { name: 'Colours', channel_id: CH, mode: 'unique', blocked_role_ids: [], also_remove_role_ids: [], paused: false, options: [{ id: 'a', role_id: ROLE, label: 'A' }, { id: 'b', role_id: ROLE, label: 'B' }] } };
    it('the mode and the line say what a member sees', () => {
        expect(modeWord('unique')).toBe('Pick one'); expect(modeWord('permanent')).toBe('Pick one, forever'); expect(modeWord('new_mode')).toBe('new_mode');
        expect(menuLine(m, [{ channel_id: CH, name: 'roles', kind: 'text' }])).toBe('2 roles · in #roles');
        expect(menuLine({ ...m, menu: { ...m.menu, paused: true, channel_id: null } }, [])).toBe('2 roles · paused');
    });
});

describe('settings errors', () => {
    it('uses the server sentence for a refused settings field', () => {
        const e = apiErr(400, { code: 'INVALID_SETTINGS', errors: [{ code: 'ROLE_DANGEROUS', message: '"Mods" carries a powerful permission.' }] });
        expect(mapSettingsError(e)).toMatchObject({ kind: 'invalid', code: 'ROLE_DANGEROUS', message: '"Mods" carries a powerful permission.' });
        expect(mapSettingsError(apiErr(400, { code: 'INVALID_SETTINGS', errors: [{ code: 'NO_MOD_LOG_CHANNEL', message: 'x' }] })).message).toBe('Create or choose a mod-log channel first.');
        expect(mapSettingsError(apiErr(503, { code: 'MIGRATION_PENDING' })).kind).toBe('pending');
        expect(mapSettingsError(apiErr(403)).kind).toBe('forbidden');
    });
});

describe('welcomeSavePatch (audit 2026-12-07: saving a set-up welcome left it off)', () => {
    const off = { ...DEFAULT_VIEW.welcome, enabled: false };
    const ids = { template_id: 'tpl', variant_template_ids: [] };
    it('turns the welcome on when it is saved with a channel, starting roles or a new message', () => {
        expect(welcomeSavePatch(off, { on: 'join', role_ids: [], channel_id: 'c1' }, ids, false).enabled).toBe(true);
        expect(welcomeSavePatch(off, { on: 'join', role_ids: ['r1'], channel_id: null }, ids, false).enabled).toBe(true);
        expect(welcomeSavePatch(off, { on: 'join', role_ids: [], channel_id: null }, ids, true).enabled).toBe(true);
    });
    it('never switches it on when nothing is set up, and never touches the switch when it is already on', () => {
        expect(welcomeSavePatch(off, { on: 'join', role_ids: [], channel_id: null }, ids, false)).not.toHaveProperty('enabled');
        expect(welcomeSavePatch({ ...off, enabled: true }, { on: 'join', role_ids: [], channel_id: 'c1' }, ids, false)).not.toHaveProperty('enabled');
    });
    it('carries the edited fields and the template ids', () => {
        expect(welcomeSavePatch(off, { on: 'rules_accepted', role_ids: ['r1'], channel_id: 'c1' }, ids, false))
            .toEqual({ on: 'rules_accepted', role_ids: ['r1'], channel_id: 'c1', template_id: 'tpl', variant_template_ids: [], enabled: true });
    });
});

describe('mergeWelcomeDraft: the on/off switch never wipes an open editor', () => {
    const saved = { ...DEFAULT_VIEW.welcome, enabled: false, on: 'join' as const, channel_id: null, role_ids: [] as string[] };
    it('keeps fields the person changed, takes the server value for the rest', () => {
        const draft = { ...saved, on: 'rules_accepted' as typeof saved.on, channel_id: 'c-welcome' };
        const next = { ...saved, enabled: true };
        expect(mergeWelcomeDraft(saved, next, draft)).toEqual({ ...next, on: 'rules_accepted', channel_id: 'c-welcome' });
    });
    it('with nothing edited the draft simply becomes the saved value', () => {
        const next = { ...saved, enabled: true, role_ids: ['r1'] };
        expect(mergeWelcomeDraft(saved, next, saved)).toEqual(next);
    });
});
