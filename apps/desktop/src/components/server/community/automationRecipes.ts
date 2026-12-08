/**
 * The recipe gallery (SPEC 5.14): nine ready-made automations, the same set and words the phones use (core/cl-sync/src/mod_auto.rs `recipes()`),
 * minus the level-role recipe, which the Levels page owns. Each recipe is a working automation after one or two answers; every document is run
 * through the shared `validateAutomation`. Pure (no React, no I/O).
 */
import { AUTOMATION_SCHEMA, isAutomationV2, validateAutomation, type AutomationDoc } from '@cipherline/shared';
import { codeWords, type AutomationRowView } from './automationsModel';
import { t } from '../../../i18n';

export type RecipeId = 'welcome_role' | 'rules_role' | 'timed_role' | 'voice_role' | 'report_nudge' | 'lock_overnight' | 'warn_timeout' | 'role_follow' | 'check_in';

/** One thing a recipe asks for. `scope` says which roles may be offered: `grant` = never a powerful role; `any` = any role but @everyone. */
export interface RecipeNeed {
    key: string; label: string; kind: 'role' | 'channel' | 'number' | 'text'; hint: string; defaultValue: string;
    min?: number; max?: number; optional?: boolean; scope?: 'grant' | 'any'; channelKind?: 'voice' | 'text';
    /** The unit shown right after a number ("7 days"), so a label never needs "(hours)" in it. */
    unit?: string;
}
export interface Recipe { id: RecipeId; title: string; blurb: string; category: AutomationDoc['category']; needs: RecipeNeed[]; careful?: boolean }

/** The built-in wording the check-in notice uses (utils/automationNotices.ts `BUILTIN_NOTICE_TEXT`): a custom notice has no default, so without it the member sees nothing. */
export const CHECK_IN_TEMPLATE_ID = 'check_in';

const role = (key: string, label: string, scope: 'grant' | 'any' = 'grant', hint = ''): RecipeNeed => ({ key, label, kind: 'role', hint, defaultValue: '', scope });
const num = (key: string, label: string, hint: string, defaultValue: string, min: number, max: number, unit?: string): RecipeNeed => ({ key, label, kind: 'number', hint, defaultValue, min, max, ...(unit ? { unit } : {}) });

export const RECIPES: readonly Recipe[] = [
    { id: 'welcome_role', get title() { return t('Give new members a role'); }, get blurb() { return t('Everyone who joins gets the role you pick.'); }, category: 'welcome', needs: [role('role', t('Role to give'))] },
    { id: 'rules_role', get title() { return t('Give a role when rules are accepted'); }, get blurb() { return t('Members unlock the role once they accept the rules.'); }, category: 'welcome', needs: [role('role', t('Role to give'))] },
    { id: 'timed_role', get title() { return t('Give a role for a while'); }, get blurb() { return t('A role that goes away by itself after some days.'); }, category: 'roles', needs: [role('role', t('Role to give')), num('days', 'Lasts for', '1 to 365 days', '7', 1, 365, 'days')] },
    {
        id: 'voice_role', get title() { return t('A role while someone is in voice'); }, get blurb() { return t('Given when they join voice, taken back when they leave.'); }, category: 'roles',
        needs: [role('role', t('Role to give'), 'grant', t('Not a role that changes who can see a channel.')), { key: 'channel', get label() { return t('Only in this channel'); }, kind: 'channel', get hint() { return t('Leave empty for any voice channel.'); }, defaultValue: '', optional: true, channelKind: 'voice' }],
    },
    { id: 'report_nudge', get title() { return t('Nudge the moderators when a report is filed'); }, get blurb() { return t('Adds a note to the moderator inbox the moment a report comes in.'); }, category: 'notify', needs: [] },
    {
        id: 'lock_overnight', get title() { return t('Pause a channel overnight'); }, get blurb() { return t('Closes a channel at the same time every day and reopens it later.'); }, category: 'schedule',
        needs: [
            { key: 'channel', get label() { return t('Channel to pause'); }, kind: 'channel', hint: '', defaultValue: '', channelKind: 'text' },
            num('hour', 'Pauses at', t('Every day, in the time zone below.'), '22', 0, 23),
            num('hours', 'Reopens after', '1 to 24 hours', '8', 1, 24, 'hours'),
            { key: 'tz', get label() { return t('Time zone'); }, kind: 'text', hint: '', defaultValue: '' },
        ],
    },
    { id: 'warn_timeout', get title() { return t('Time someone out after a number of warnings'); }, get blurb() { return t('A short break once their warnings add up.'); }, category: 'protect', careful: true, needs: [num('count', t('After this many open warnings'), '1 to 50', '3', 1, 50, 'warnings'), num('hours', t('Time out for'), '1 to 672 hours (28 days)', '24', 1, 672, 'hours')] },
    { id: 'role_follow', get title() { return t('Swap one role for another'); }, get blurb() { return t('When someone gets the first role, take the second away.'); }, category: 'roles', needs: [role('role', t('When they get'), 'any'), role('role2', 'Take away', 'any')] },
    { id: 'check_in', get title() { return t('Check in on new members after a day'); }, get blurb() { return t('A gentle notice a day later for anyone who still lacks a role.'); }, category: 'welcome', needs: [role('role', t('They should have'), 'any')] },
];

export type RecipeAnswers = Record<string, string>;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The answers a card starts with (the numbers' defaults; the time zone is the viewer's own). */
export function recipeDefaults(id: RecipeId, localZone = 'UTC'): RecipeAnswers {
    const r = RECIPES.find(x => x.id === id);
    const out: RecipeAnswers = {};
    for (const n of r?.needs ?? []) out[n.key] = n.key === 'tz' ? localZone : n.defaultValue;
    return out;
}

const ans = (a: RecipeAnswers, k: string): string => (a[k] ?? '').trim();
const int = (a: RecipeAnswers, k: string, fallback: number): number => { const v = Number(ans(a, k)); return Number.isInteger(v) && ans(a, k) !== '' ? v : fallback; };

/** The document for a recipe, as an ON automation (a recipe is a known shape). Missing answers stay empty so the validator names them. */
export function recipeDoc(id: RecipeId, answers: RecipeAnswers = {}, mode: 'on' | 'test' = 'on'): AutomationDoc {
    const r = RECIPES.find(x => x.id === id)!;
    const base = { schema: AUTOMATION_SCHEMA, enabled: true, mode, conditions: [] as AutomationDoc['conditions'], name: r.title.slice(0, 60), category: r.category };
    const roleId = ans(answers, 'role');
    switch (id) {
        case 'welcome_role': return { ...base, trigger: { kind: 'member_joined' }, actions: [{ type: 'add_role', role_id: roleId }] };
        case 'rules_role': return { ...base, trigger: { kind: 'rules_accepted' }, actions: [{ type: 'add_role', role_id: roleId }] };
        case 'timed_role': return { ...base, trigger: { kind: 'member_joined' }, actions: [{ type: 'add_role', role_id: roleId, expires_in_days: int(answers, 'days', 7) }] };
        case 'voice_role': {
            const ch = ans(answers, 'channel');
            return { ...base, trigger: ch ? { kind: 'voice_joined', channel_id: ch } : { kind: 'voice_joined' }, actions: [{ type: 'add_role', role_id: roleId, while_in_voice: true }] };
        }
        case 'report_nudge': return { ...base, trigger: { kind: 'report_filed' }, actions: [{ type: 'alert_mods', code: 'report' }] };
        case 'lock_overnight':
            return { ...base, trigger: { kind: 'schedule', cron: `0 ${int(answers, 'hour', 22)} * * *`, tz: ans(answers, 'tz') || 'UTC' }, actions: [{ type: 'lock_channel', channel_id: ans(answers, 'channel'), duration_s: int(answers, 'hours', 8) * 3600 }] };
        case 'warn_timeout':
            return { ...base, trigger: { kind: 'warn_count_reached', count: int(answers, 'count', 3) }, actions: [{ type: 'timeout', seconds: int(answers, 'hours', 24) * 3600, reason: 'Several warnings' }] };
        case 'role_follow': return { ...base, trigger: { kind: 'role_added', role_id: roleId }, actions: [{ type: 'remove_role', role_id: ans(answers, 'role2') }] };
        case 'check_in':
            return { ...base, trigger: { kind: 'member_joined' }, conditions: [{ type: 'lacks_role', role_id: roleId }], actions: [{ type: 'send_notice', kind: 'custom', template_id: CHECK_IN_TEMPLATE_ID, delay_s: 86_400 }] };
    }
}

/** The first plain sentence that stops a recipe, or null when it is ready: answers are checked first, then the shared validator. */
export function recipeProblem(id: RecipeId, answers: RecipeAnswers): string | null {
    const r = RECIPES.find(x => x.id === id);
    if (!r) return 'That recipe is not available.';
    for (const n of r.needs) {
        const v = ans(answers, n.key);
        if (n.kind === 'number') {
            const x = Number(v);
            if (v === '' || !Number.isInteger(x)) return `Enter a whole number for "${n.label}".`;
            if (x < (n.min ?? 0) || x > (n.max ?? 0)) return `"${n.label}" must be between ${n.min} and ${n.max}.`;
        } else if (n.kind === 'role' || n.kind === 'channel') {
            if (!v) { if (n.optional) continue; return n.kind === 'role' ? 'Pick a role first.' : 'Pick a channel first.'; }
            if (!UUID.test(v)) return `Pick a ${n.kind}.`;
        }
    }
    if (id === 'role_follow' && ans(answers, 'role') === ans(answers, 'role2')) return 'Pick two different roles.';
    const v = validateAutomation(recipeDoc(id, answers));
    return v.ok ? null : codeWords(v.errors[0]?.code) ?? v.errors[0]?.message ?? 'That is not a valid automation.';
}

const shape = (d: AutomationDoc): string => [
    d.trigger.kind, d.conditions.map(c => c.type).join('+'),
    d.actions.map(a => `${a.type}${a.type === 'add_role' ? `${a.expires_in_days ? ':exp' : ''}${a.while_in_voice ? ':voice' : ''}` : ''}${a.delay_s ? ':wait' : ''}`).join('>'),
].join('|');

/** The installed automation that already does this (same trigger and action shape), so the card can say On. */
export function recipeInUse(id: RecipeId, rows: readonly AutomationRowView[]): AutomationRowView | null {
    const probe = shape(recipeDoc(id));
    // A v2 document (several triggers, Ifs) is never a recipe, so it is not read as one.
    return rows.find(r => r.automation && !isAutomationV2(r.automation) && shape(r.automation) === probe) ?? null;
}

/** Roles the recipe's picker may offer, given the grantable list and the full list. */
export function recipeRoleChoices<T>(need: RecipeNeed, grantable: readonly T[], anyRole: readonly T[]): readonly T[] { return need.scope === 'any' ? anyRole : grantable; }
