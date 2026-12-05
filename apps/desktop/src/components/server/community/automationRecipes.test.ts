import { describe, it, expect } from 'vitest';
import { validateAutomation } from '@cipherline/shared';
import { RECIPES, recipeDefaults, recipeDoc, recipeInUse, recipeProblem, recipeRoleChoices, type RecipeAnswers, type RecipeId } from './automationRecipes';
import type { AutomationRowView } from './automationsModel';
import { BUILTIN_NOTICE_TEXT } from '../../../utils/automationNotices';

const ROLE = '3d4e5f6a-7b8c-4d9e-8f0a-1b2c3d4e5f6a';
const ROLE2 = '9d4e5f6a-7b8c-4d9e-8f0a-1b2c3d4e5f6a';
const CH = '4d4e5f6a-7b8c-4d9e-8f0a-1b2c3d4e5f6b';
/** A complete set of answers for every recipe. */
const FULL: RecipeAnswers = { role: ROLE, role2: ROLE2, channel: CH, days: '7', hour: '22', hours: '8', tz: 'America/Chicago', count: '3' };
const row = (id: RecipeId, answers: RecipeAnswers = FULL, over: Partial<AutomationRowView> = {}): AutomationRowView => ({
    id: `row-${id}`, name: id, category: 'roles', trigger_kind: 'x', enabled: true, mode: 'on', paused_reason: null, paused_at: null, version: 1, runs_on: 'server', updated_at: '2026-11-27T10:00:00Z', automation: recipeDoc(id, answers), ...over,
});

describe('the gallery', () => {
    it('has the nine recipes the phones have, minus the level role (the Levels page owns it)', () => {
        expect(RECIPES.map(r => r.id)).toEqual(['welcome_role', 'rules_role', 'timed_role', 'voice_role', 'report_nudge', 'lock_overnight', 'warn_timeout', 'role_follow', 'check_in']);
    });
    it('every recipe is a valid document with full answers, in both modes', () => {
        for (const r of RECIPES) for (const mode of ['on', 'test'] as const) {
            const v = validateAutomation(recipeDoc(r.id, FULL, mode));
            expect(v.ok, `${r.id}: ${v.ok ? '' : v.errors.map(e => e.message).join('; ')}`).toBe(true);
        }
    });
    it('recipes start ON (a known shape) unless asked for Test only', () => {
        expect(recipeDoc('welcome_role', FULL).mode).toBe('on');
        expect(recipeDoc('welcome_role', FULL, 'test').mode).toBe('test');
        expect(recipeDoc('welcome_role', FULL).enabled).toBe(true);
    });
    it('every card title fits the 60-character name limit', () => { for (const r of RECIPES) expect(recipeDoc(r.id, FULL).name.length).toBeLessThanOrEqual(60); });
});

describe('recipe documents', () => {
    it('the temporary-role recipe takes the role back after the chosen days', () => {
        expect(recipeDoc('timed_role', { role: ROLE, days: '14' }).actions[0]).toEqual({ type: 'add_role', role_id: ROLE, expires_in_days: 14 });
    });
    it('the voice-role recipe is a voice_joined trigger with a while_in_voice role, in one channel or any', () => {
        const any = recipeDoc('voice_role', { role: ROLE });
        expect(any.trigger).toEqual({ kind: 'voice_joined' });
        expect(any.actions[0]).toEqual({ type: 'add_role', role_id: ROLE, while_in_voice: true });
        expect(recipeDoc('voice_role', { role: ROLE, channel: CH }).trigger).toEqual({ kind: 'voice_joined', channel_id: CH });
    });
    it('the overnight recipe is a daily cron in the chosen zone that pauses the channel for the chosen hours', () => {
        const d = recipeDoc('lock_overnight', FULL);
        expect(d.trigger).toEqual({ kind: 'schedule', cron: '0 22 * * *', tz: 'America/Chicago' });
        expect(d.actions[0]).toEqual({ type: 'lock_channel', channel_id: CH, duration_s: 8 * 3600 });
        expect(d.category).toBe('schedule');
    });
    it('the warnings recipe times out for the chosen hours', () => {
        expect(recipeDoc('warn_timeout', { count: '5', hours: '2' })).toMatchObject({ trigger: { kind: 'warn_count_reached', count: 5 }, actions: [{ type: 'timeout', seconds: 7200 }] });
    });
    it('swap and check-in use the role in the right place', () => {
        expect(recipeDoc('role_follow', FULL)).toMatchObject({ trigger: { kind: 'role_added', role_id: ROLE }, actions: [{ type: 'remove_role', role_id: ROLE2 }] });
        expect(recipeDoc('check_in', FULL)).toMatchObject({ conditions: [{ type: 'lacks_role', role_id: ROLE }], actions: [{ type: 'send_notice', kind: 'custom', delay_s: 86400 }] });
    });
    it('the check-in notice carries a template id the device knows, so it is never blank (it used to be a custom notice with no words)', () => {
        const act = recipeDoc('check_in', FULL).actions[0] as { template_id?: string };
        expect(act.template_id).toBe('check_in');
        expect(BUILTIN_NOTICE_TEXT[act.template_id as string]?.trim().length).toBeGreaterThan(20);
        expect(validateAutomation(recipeDoc('check_in', FULL)).ok).toBe(true);
    });
    it('every recipe that sends a notice names its words', () => {
        for (const r of RECIPES) for (const a of recipeDoc(r.id, FULL).actions) if (a.type === 'send_notice' && a.kind === 'custom') expect(a.template_id).toBeTruthy();
    });
    it('defaults prefill the numbers and the viewer zone', () => {
        expect(recipeDefaults('lock_overnight', 'Europe/Paris')).toEqual({ channel: '', hour: '22', hours: '8', tz: 'Europe/Paris' });
        expect(recipeDefaults('timed_role')).toEqual({ role: '', days: '7' });
        expect(recipeDefaults('report_nudge')).toEqual({});
    });
});

describe('recipeProblem (boundaries and the shared validator)', () => {
    it('asks for the role and the channel before anything else', () => {
        expect(recipeProblem('welcome_role', {})).toBe('Pick a role first.');
        expect(recipeProblem('lock_overnight', { ...FULL, channel: '' })).toBe('Pick a channel first.');
        expect(recipeProblem('welcome_role', { role: 'not-an-id' })).toBe('Pick a role.');
    });
    it('the voice recipe does not need a channel', () => { expect(recipeProblem('voice_role', { role: ROLE })).toBeNull(); });
    it('no-choice recipes are ready at once', () => { expect(recipeProblem('report_nudge', {})).toBeNull(); });
    it.each([
        ['timed_role', 'days', '0', false], ['timed_role', 'days', '1', true], ['timed_role', 'days', '365', true], ['timed_role', 'days', '366', false],
        ['lock_overnight', 'hour', '-1', false], ['lock_overnight', 'hour', '0', true], ['lock_overnight', 'hour', '23', true], ['lock_overnight', 'hour', '24', false],
        ['lock_overnight', 'hours', '24', true], ['lock_overnight', 'hours', '25', false],
        ['warn_timeout', 'count', '1', true], ['warn_timeout', 'count', '50', true], ['warn_timeout', 'count', '51', false],
        ['warn_timeout', 'hours', '672', true], ['warn_timeout', 'hours', '673', false], ['warn_timeout', 'hours', '1.5', false], ['warn_timeout', 'hours', '', false],
    ] as Array<[RecipeId, string, string, boolean]>)('%s %s=%s is %s', (id, key, value, ok) => {
        const problem = recipeProblem(id, { ...FULL, [key]: value });
        expect(problem === null).toBe(ok);
        if (!ok) expect(problem).toMatch(/whole number|between/);
    });
    it('a role cannot be swapped for itself', () => { expect(recipeProblem('role_follow', { role: ROLE, role2: ROLE })).toBe('Pick two different roles.'); });
    it('an unknown time zone is refused in words by the shared validator', () => {
        expect(recipeProblem('lock_overnight', { ...FULL, tz: 'Mars/Base' })).toMatch(/not a valid|not valid|isn.t valid|time zone/i);
    });
});

describe('already installed', () => {
    it('is matched by trigger and action shape, so the card shows On', () => {
        expect(recipeInUse('welcome_role', [row('welcome_role')])?.id).toBe('row-welcome_role');
        expect(recipeInUse('rules_role', [row('welcome_role')])).toBeNull();
        expect(recipeInUse('timed_role', [row('welcome_role')])).toBeNull();
        expect(recipeInUse('voice_role', [row('welcome_role')])).toBeNull();
    });
    it('each recipe is distinct from every other', () => {
        for (const a of RECIPES) for (const b of RECIPES) expect(recipeInUse(a.id, [row(b.id)]) !== null, `${a.id} vs ${b.id}`).toBe(a.id === b.id);
    });
    it('ignores rows without a document', () => { expect(recipeInUse('welcome_role', [{ ...row('welcome_role'), automation: undefined as never }])).toBeNull(); });
});

describe('role choices', () => {
    it('a granting recipe is offered only the grantable roles, a watching one any role', () => {
        const need = (key: string) => RECIPES.find(r => r.id === 'role_follow')!.needs.find(n => n.key === key)!;
        expect(recipeRoleChoices(need('role'), ['g'], ['g', 'any'])).toEqual(['g', 'any']);
        expect(recipeRoleChoices(RECIPES[0].needs[0], ['g'], ['g', 'any'])).toEqual(['g']);
    });
});
