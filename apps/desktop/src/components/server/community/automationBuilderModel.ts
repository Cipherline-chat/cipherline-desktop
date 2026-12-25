/**
 * "Build your own" (SPEC 5.14, plan docs/plans/mod-automations-api.md section 3): the When / If / Then builder's pure logic. The draft IS the stored
 * document (`AutomationDoc`), so what the builder offers is what the API accepts. Option lists mirror the phones (core/cl-sync/src/mod_auto.rs),
 * the check is the shared `validateAutomation` plus the one thing it cannot know (a powerful role), and every code reads as a sentence.
 * No React, no I/O: unit-tested in automationBuilderModel.test.ts.
 *
 * Automations v2 (2026-12-03: several triggers, All / Any groups, "doesn't", If / Otherwise): the builder edits the v2 document
 * (`AutomationDocV2`, see automationTree.ts for the tree edits); every function here that takes a document takes either version and answers
 * a v1 document exactly as before. What is SENT is `storedForm(doc)`: the v1 form when the automation is simple, so an older API still takes it.
 */
import type { AutomationRowView } from './automationsModel';
import {
    AUTOMATION_LIMITS, AUTOMATION_SCHEMA, automationTriggers, flattenActions, isAutomationV2, isIfStep, isValidTimeZone, nextScheduleRuns, triggerHasMember,
    validateAutomation, validateAutomationV2,
    type AnyAutomationDoc, type AutomationAction, type AutomationCategory, type AutomationCondition, type AutomationConditionLeaf, type AutomationDoc,
    type AutomationDocV2, type AutomationStep, type AutomationTrigger, type ConditionNode, type ServerTriggerKind,
} from '@cipherline/shared';
import { cronPhrase, hm, partsFromCron, WEEKDAYS, type CronParts } from './cronWords';
import { actionWords, appTriggerWords, capFirst, codeWords, roleIsDangerous, runActionWord, triggerSummary, actionSummary, type Names, type RoleLite, type SimulateEstimate, type SimulateResult, type TryPlan, simulateWords } from './automationsModel';
import {
    LIMIT_WORDS, canAddCondition, canWrapInIf, distinctKinds, getAt, groupKids, liveInfo, liveMap, nodeKindOf, triggerKindBlocked, v1PathToV2,
    type KindSet, type LiveInfo,
} from './automationTree';
import { conditionWords, type RunNames } from './automationBuilder/runLogText';
import { REPORT_CATEGORIES } from '../../../utils/reportCategories';
import * as i18n from '../../../i18n';

// ── Option lists ────────────────────────────────────────────────────────────────────────────────────

/**
 * How a field is drawn. Never a raw id box (owner, 2026-11-28: "it's asking for template IDs and message IDs, I have no idea where to build these"):
 *   wording    a send_notice's text, written right here and saved encrypted (the stored value is the template id the save returns);
 *   scheduled  a pick from this server's scheduled messages, with "Write a new one" that comes back with it selected;
 *   zone       a searchable list of real time zones;
 *   slug       a short label typed in words and stored as the lowercase code the API accepts ("Spam wave" -> spam_wave).
 */
export type FieldKind = 'role' | 'channel' | 'channels' | 'number' | 'duration' | 'text' | 'choice' | 'toggle' | 'cron' | 'wording' | 'scheduled' | 'zone' | 'slug'
    /** v2 conditions: a clock time ("HH:MM"), days of the week (0 = Sunday), and which of this automation's triggers (from `choices`). */
    | 'time' | 'days' | 'kinds'
    /** send_email: the admins' note, and who on the team gets it (the person themselves in `members`, outside `addresses`). */
    | 'email_note' | 'email_team';
export interface FieldSpec {
    key: string; label: string; kind: FieldKind; required: boolean; hint: string; min?: number; max?: number;
    choices?: Array<{ value: string; label: string }>;
    /** Why this field cannot be used with the chosen When. */
    blocked?: string;
    /** Roles: `any` offers every role but @everyone (a trigger or condition); the default offers only roles an automation may hand out. */
    anyRole?: boolean;
    /** A toggle's hint is about what ON does: show it only while the toggle is on. */
    hintWhenOn?: boolean;
    /** Shown right after a number ("7 days"), so the label never needs "(days)". */
    unit?: string;
    /** Channels: only voice rooms (a voice or call trigger, "in these channels"); every channel when left out. */
    channelKind?: 'voice';
    /** Draw the field only when this holds for the step. */
    when?: (step: object) => boolean;
}
export interface BuilderOption {
    id: string; label: string; hint: string; fields: FieldSpec[]; available: boolean; blockedReason: string; careful: boolean;
    /** Usable here for some of the triggers only: picking it shows how to put it inside an If. */
    partial?: boolean;
    /** Said after the label in a list instead of the usual "(not with this trigger)" ("only one schedule"). */
    suffix?: string;
    /** A live note under the fields, worked out from the step ("Overnight: from 10:00 PM until 6:00 AM the next day."). */
    note?: (step: object) => string | null;
}

const f = (key: string, label: string, kind: FieldKind, required: boolean, hint = '', extra: Partial<FieldSpec> = {}): FieldSpec => ({ key, label, kind, required, hint, ...extra });
const opt = (id: string, label: string, hint: string, fields: FieldSpec[] = []): BuilderOption => ({ id, label, hint, fields, available: true, blockedReason: '', careful: false });
const DAY = 86_400;

export const CONTENT_TRIGGER_NOTE = i18n.msg('Rules that read messages (words, links, caps, auto-replies) run on members\' devices, so they live in Rules & filters, not here. Cipherline\'s servers never read messages.');
export const NO_MEMBER_NOTE = i18n.msg('This trigger is not about one person.');

/** How an option reads in a list: a blocked one says so, one that only works for some of the triggers says that. */
export function optionLabel(o: BuilderOption, several = false): string {
    if (o.suffix) return `${o.label} (${o.suffix})`;
    if (!o.available) return (several ? i18n.t('{oLabel} (not with these triggers)', { oLabel: o.label }) : i18n.t('{oLabel} (not with this trigger)', { oLabel: o.label }));
    if (o.partial) return i18n.t('{oLabel} (not for every trigger)', { oLabel: o.label });
    return o.label;
}

export function triggerOptions(): BuilderOption[] {
    const channel = f('channel_id', i18n.t('In this channel'), 'channel', false, i18n.t('Leave empty for any channel.'), { channelKind: 'voice' });
    const returning = f('include_returning', i18n.t('Also when someone rejoins'), 'toggle', false, i18n.t('Off: only people new to the server, like the starting roles in Welcome & roles.'));
    return [
        opt('member_joined', 'Someone joins', i18n.t('As soon as they join the server.'), [returning]),
        opt('member_verified', i18n.t('Someone passes the join checks'), i18n.t('After the join checks let them in.'), [returning]),
        opt('rules_accepted', i18n.t('Someone accepts the rules'), i18n.t('When they accept the server rules.')),
        opt('role_added', i18n.t('Someone gets a role'), i18n.t('When a member is given the role you pick.'), [f('role_id', 'The role', 'role', true, '', { anyRole: true })]),
        opt('role_removed', i18n.t('Someone loses a role'), i18n.t('When a member loses the role you pick.'), [f('role_id', 'The role', 'role', true, '', { anyRole: true })]),
        opt('warn_count_reached', i18n.t('Someone reaches a number of warnings'), i18n.t('Counts the warnings that are still open.'), [f('count', 'Warnings', 'number', true, '1 to 50', { min: 1, max: 50 })]),
        opt('voice_joined', i18n.t('Someone joins voice'), i18n.t('Each time a member joins a voice channel.'), [channel]),
        opt('call_started', i18n.t('A call starts'), i18n.t('When the first person starts a call.'), [channel]),
        opt('schedule', i18n.t('On a schedule'), i18n.t('At most once an hour. Runs in the time zone you pick.'), [f('cron', 'When', 'cron', true), f('tz', 'Time zone', 'zone', true)]),
        opt('report_filed', i18n.t('A report is filed'), i18n.t('When a member reports something.'), [f('category', 'About', 'choice', false, '', { choices: [{ value: '', label: i18n.t('Any kind of report') }, ...REPORT_CATEGORIES.map(c => ({ value: c.value, label: c.label }))] })]),
        opt('activity_threshold', i18n.t('Someone reaches an activity level'), i18n.t('Needs activity counting to be on.'), [
            f('metric', 'Counted by', 'choice', true, i18n.t('Counts only: no times, no channels.'), { choices: [{ value: 'messages', label: i18n.t('Messages') }, { value: 'voice_hours', label: i18n.t('Hours in voice') }, { value: 'active_days', label: i18n.t('Active days') }] }),
            f('at', 'Level', 'number', true, '1 to 1,000,000', { min: 1, max: 1_000_000 }),
        ]),
    ];
}

const V1_CONDITION_IDS: readonly string[] = ['has_role', 'lacks_role', 'account_age_min_days', 'member_age_min_days', 'member_age_max_days', 'channel_is'];
/** The one-trigger (v1) condition list, unchanged: what a v1 document can hold. */
export function conditionOptions(triggerKind: string): BuilderOption[] {
    return conditionOptionsAt(liveInfo(new Set([triggerKind as ServerTriggerKind])), []).filter(o => V1_CONDITION_IDS.includes(o.id));
}
/** Usable when every trigger allows it; usable "with an If" when some do; blocked (and saying why) when none do. */
const markFor = (o: BuilderOption, some: boolean, all: boolean, reason: string) => {
    if (!some) { o.available = false; o.blockedReason = reason; } else if (!all) o.partial = true;
};
const METRIC_CHOICES = [{ value: 'messages', get label() { return i18n.t('Messages'); } }, { value: 'voice_hours', get label() { return i18n.t('Hours in voice'); } }, { value: 'active_days', get label() { return i18n.t('Active days'); } }];
/**
 * Every condition the builder offers at one point of a v2 automation: what can still have started it there (`info`) decides what is usable;
 * `kindChoices` are this automation's own triggers, for "Which trigger started it" (only usable with two or more different ones).
 */
export function conditionOptionsAt(info: LiveInfo, kindChoices: Array<{ value: string; label: string }>): BuilderOption[] {
    const days = () => f('days', 'Days', 'number', true, '0 to 36,500', { min: 0, max: 36_500, unit: 'days' });
    const role = () => f('role_id', 'The role', 'role', true, '', { anyRole: true });
    const member = [
        opt('has_role', i18n.t('They have a role'), '', [role()]),
        opt('lacks_role', i18n.t('They do not have a role'), '', [role()]),
        opt('account_age_min_days', i18n.t('Their account is at least this old'), '', [days()]),
        opt('member_age_min_days', i18n.t('They have been in the server at least'), '', [days()]),
        opt('member_age_max_days', i18n.t('They joined within the last'), '', [days()]),
    ];
    const activity = opt('activity_at_least', i18n.t('They are active enough'), i18n.t('Needs activity counting to be on. Counts only: no times, no channels.'), [
        f('metric', 'Counted by', 'choice', true, '', { choices: METRIC_CHOICES }), f('at', 'At least', 'number', true, '1 to 1,000,000', { min: 1, max: 1_000_000 }),
    ]);
    for (const o of [...member, activity]) markFor(o, info.someMember, info.allMember, codeWords('NO_MEMBER') ?? i18n.tDynamic(NO_MEMBER_NOTE));
    const ch = opt('channel_is', i18n.t('It happens in these channels'), i18n.t('Voice and call triggers only.'), [f('channel_ids', 'Channels', 'channels', true, i18n.t('Up to 25.'), { channelKind: 'voice' })]);
    markFor(ch, info.someVoiceCall, info.allVoiceCall, codeWords('CHANNEL_COND') ?? '');
    const time = opt('time_between', i18n.t('The time of day is in a window'), i18n.t('Uses the clock in the time zone you pick. The end time is not included.'), [
        f('from', 'From', 'time', true), f('to', 'Until', 'time', true), f('tz', 'Time zone', 'zone', true),
    ]);
    time.note = step => windowNote(String(valueOf(step, 'from') ?? ''), String(valueOf(step, 'to') ?? ''));
    const dow = opt('day_of_week', i18n.t('It is one of these days'), i18n.t('Uses the calendar in the time zone you pick.'), [f('days', 'Days', 'days', true), f('tz', 'Time zone', 'zone', true)]);
    const which = opt('trigger_is', i18n.t('Which trigger started it'), i18n.t('Do different things for different triggers.'), [f('kinds', 'Started by', 'kinds', true, '', { choices: kindChoices })]);
    if (kindChoices.length < 2) { which.available = false; which.blockedReason = 'This needs two or more different triggers in the When list.'; }
    return [...member, ch, activity, time, dow, which];
}

const MEMBER_ACTIONS = ['add_role', 'remove_role', 'timeout', 'kick', 'ban'];
/** The one-trigger (v1) action list, unchanged. */
export function actionOptions(triggerKind: string): BuilderOption[] { return actionOptionsAt(liveInfo(new Set([triggerKind as ServerTriggerKind]))); }
/** Every action at one point of a v2 automation, usable or not by what can still have started it there. */
export function actionOptionsAt(info: LiveInfo): BuilderOption[] {
    const member = info.allMember;
    const delay = () => f('delay_s', 'Wait first', 'duration', false, i18n.t('From 1 second to 28 days.'), { min: 1, max: AUTOMATION_LIMITS.delayMaxDays * DAY });
    const reason = () => f('reason', 'Reason', 'text', false, i18n.t('Up to 500 characters. Members can see it.'));
    const voiceBlocked = info.allVoiceJoined ? null
        : info.someVoiceJoined ? 'Something other than “someone joins voice” can start this step too. Put it inside “If it was someone joins voice” to use it.' : codeWords('VOICE_LINKED_TRIGGER') ?? '';
    const voiceToggle = f('while_in_voice', i18n.t('Only while they are in voice'), 'toggle', false, i18n.t('Taken back when they leave that channel.'), voiceBlocked === null ? { hintWhenOn: true } : { blocked: voiceBlocked, hintWhenOn: true });
    const v = [
        opt('add_role', i18n.t('Give a role'), i18n.t('Never a role with powerful permissions.'), [f('role_id', 'The role', 'role', true), f('expires_in_days', i18n.t('Takes it back after'), 'number', false, '1 to 365 days. Leave empty to keep it. Not with a voice-linked role.', { min: 1, max: AUTOMATION_LIMITS.tempRoleMaxDays, unit: 'days' }), voiceToggle, delay()]),
        opt('remove_role', i18n.t('Take a role away'), '', [f('role_id', 'The role', 'role', true, '', { anyRole: true }), delay()]),
        opt('send_notice', i18n.t('Send a notice'), i18n.t('A card each person\'s app writes from its own encrypted template.'), [
            f('kind', 'Kind', 'choice', true, '', { choices: [{ value: 'welcome', label: i18n.t('Welcome') }, { value: 'role_added', label: i18n.t('Got a role') }, { value: 'level_up', label: i18n.t('Level up') }, { value: 'call_ping', label: i18n.t('A call started') }, { value: 'custom', label: i18n.t('Custom') }] }),
            f('template_id', i18n.t('What it says'), 'wording', false, i18n.t('Leave it as is for the standard wording. Your own words are encrypted on this device; Cipherline never sees them.')),
            f('to_role_id', i18n.t('Tell everyone with this role'), 'role', !member, member ? 'Leave empty to tell the member.' : 'Needed here, because there is no single member to tell.', { anyRole: true }),
            delay(),
        ]),
        opt('post_scheduled_message', i18n.t('Post a scheduled message'), i18n.t('Sends one of your scheduled cards now, instead of at its time.'), [f('scheduled_message_id', 'The message', 'scheduled', true, i18n.t('Pick one you scheduled, or write a new one. Give a new one a time far ahead if it should only go out when this runs.')), delay()]),
        opt('timeout', i18n.t('Time them out'), i18n.t('Real people: try Test only first.'), [f('seconds', 'For', 'duration', true, '1 minute to 28 days.', { min: 60, max: 28 * DAY }), reason(), delay()]),
        opt('kick', 'Kick them', i18n.t('Real people: try Test only first.'), [reason(), delay()]),
        opt('ban', 'Ban them', i18n.t('Real people: try Test only first.'), [f('duration_s', 'For', 'duration', false, '1 minute to a year. Leave empty for no end.', { min: 60, max: 365 * DAY }), reason(), delay()]),
        opt('alert_mods', i18n.t('Alert the moderators'), i18n.t('Shows up in the moderator inbox.'), [f('code', i18n.t('Label on the alert'), 'slug', false, i18n.t('A few words so mods know what it is about, like “spam wave”.')), delay()]),
        opt('lock_channel', i18n.t('Pause a channel'), i18n.t('Members can read but not post.'), [f('channel_id', 'The channel', 'channel', true), f('duration_s', 'For', 'duration', false, '1 minute to 7 days. Leave empty until a moderator reopens it.', { min: 60, max: 7 * DAY }), reason(), delay()]),
        opt('unlock_channel', i18n.t('Reopen a channel'), '', [f('channel_id', 'The channel', 'channel', true), delay()]),
        opt('slowmode', 'Set slowmode', '0 turns it off.', [f('channel_id', 'The channel', 'channel', true), f('seconds', i18n.t('Each member waits'), 'number', true, '0 to 21,600 seconds (6 hours) between messages.', { min: 0, max: 21_600, unit: 'seconds' }), delay()]),
    ];
    // Email is only for things that happen in an app (the person's choice to get it is per app), so it is not listed otherwise.
    if (info.someApp) {
        const email = opt('send_email', i18n.t('Send an email'), i18n.t('From Cipherline\'s mail service, with your short note. Never what anyone wrote or answered.'), [
            f('to', i18n.t('To'), 'choice', true, '', { choices: [{ value: 'subject', label: i18n.t('The person') }, { value: 'team', label: i18n.t('Your team') }] }),
            f('body', i18n.t('Your note'), 'email_note', true),
            f('team', i18n.t('Who on your team'), 'email_team', true, '', { when: step => valueOf(step, 'to') === 'team' }),
            delay(),
        ]);
        email.note = step => (valueOf(step, 'to') === 'team'
            ? i18n.t('Managers who add themselves, and outside addresses that pressed Confirm.')
            : i18n.t('Only reaches people who ticked “Email me” in this app and have a confirmed address.'));
        markFor(email, info.someApp, info.allApp, codeWords('EMAIL_APP_ONLY') ?? '');
        v.push(email);
    }
    for (const o of v) {
        o.careful = ['timeout', 'kick', 'ban'].includes(o.id);
        if (MEMBER_ACTIONS.includes(o.id)) markFor(o, info.someMember, info.allMember, codeWords('NO_MEMBER') ?? i18n.tDynamic(NO_MEMBER_NOTE));
    }
    return v;
}

/** Trigger choices for trigger `index` of a v2 automation (-1: a new one): one schedule at most, and no second copy of a trigger with nothing to set. */
export function triggerOptionsFor(doc: AutomationDocV2, index: number): BuilderOption[] {
    return triggerOptions().map(o => {
        const why = triggerKindBlocked(doc, o.id, index);
        return why ? { ...o, available: false, blockedReason: why, suffix: why === LIMIT_WORDS.oneSchedule ? 'only one schedule' : 'already in the list' } : o;
    });
}

export const CATEGORY_OPTIONS: Array<{ value: AutomationCategory; label: string }> = [
    { value: 'protect', get label() { return i18n.t('Protect'); } }, { value: 'welcome', get label() { return i18n.t('Welcome'); } }, { value: 'roles', get label() { return i18n.t('Roles'); } }, { value: 'activity', get label() { return i18n.t('Activity and levels'); } },
    { value: 'schedule', get label() { return i18n.t('Schedule'); } }, { value: 'notify', get label() { return i18n.t('Notify'); } },
];
/** The list in its automation groups, in the order the builder offers them (owner 2026-12-24: the builder asked for a group and
 *  nothing showed it). A heading stands before the first of each group; with one group only there is nothing to tell apart. */
export function byGroup(rows: readonly AutomationRowView[]): Array<{ row: AutomationRowView; heading: string | null }> {
    const order = CATEGORY_OPTIONS.map(c => c.value as string);
    const rank = (r: AutomationRowView) => { const i = order.indexOf(r.category); return i < 0 ? order.length : i; };
    const sorted = rows.map((row, i) => ({ row, i })).sort((a, b) => rank(a.row) - rank(b.row) || a.i - b.i).map(x => x.row);
    const several = new Set(rows.map(rank)).size > 1;
    return sorted.map((row, i) => ({
        row,
        heading: several && (i === 0 || rank(sorted[i - 1]!) !== rank(row)) ? CATEGORY_OPTIONS[rank(row)]?.label ?? i18n.t('Auto-replies') : null,
    }));
}

/**
 * Yours: the saved automations in words, where each runs, On / Test only / Paused, and the few things you do to one. `readOnly` (a moderator):
 * the same rows with only View and Run log; no switch, no Turn on, no menu.
 */
export const categoryFor = (kind: string): AutomationCategory => (
    kind === 'app_submission' ? 'notify' : kind === 'app_submission_approved' || kind === 'app_verification_passed' ? 'roles'
        : kind === 'app_submission_rejected' || kind === 'app_verification_failed' ? 'protect' :
    kind === 'schedule' ? 'schedule' : kind === 'activity_threshold' ? 'activity' : kind === 'role_added' || kind === 'role_removed' || kind === 'voice_joined' || kind === 'call_started' ? 'roles'
        : kind === 'warn_count_reached' ? 'protect' : kind === 'report_filed' ? 'notify' : 'welcome');

// ── The draft ───────────────────────────────────────────────────────────────────────────────────────

/** A new custom automation: "Test only" (it records what it WOULD do and changes nothing), "Someone joins" then "Give a role". Not valid until it has a name and a role. */
export const newDoc = (): AutomationDoc => ({
    schema: AUTOMATION_SCHEMA, name: '', category: 'welcome', enabled: true, mode: 'test', trigger: { kind: 'member_joined' }, conditions: [], actions: [{ type: 'add_role', role_id: '' }],
});
export const newCondition = (type: string): AutomationCondition => (
    type === 'channel_is' ? { type, channel_ids: [] } : type.endsWith('_days') ? ({ type, days: 7 } as AutomationCondition) : ({ type, role_id: '' } as AutomationCondition));
/**
 * A new condition of any kind. A time window starts as office hours and days as the working week, both in `tz` (the viewer's zone); "which
 * trigger" starts on the first of `kinds`.
 */
export function newLeaf(type: string, opts: { tz?: string; kinds?: readonly ServerTriggerKind[] } = {}): AutomationConditionLeaf {
    const tz = opts.tz || 'UTC';
    switch (type) {
        case 'time_between': return { type, from: '09:00', to: '17:00', tz };
        case 'day_of_week': return { type, days: [1, 2, 3, 4, 5], tz };
        case 'activity_at_least': return { type, metric: 'messages', at: 100 };
        case 'trigger_is': return { type, kinds: opts.kinds?.length ? [opts.kinds[0]] : [] };
        default: return newCondition(type);
    }
}
export function newAction(type: string): AutomationAction {
    switch (type) {
        case 'send_notice': return { type, kind: 'custom' };
        case 'timeout': return { type, seconds: 3600 };
        case 'slowmode': return { type, channel_id: '', seconds: 10 };
        case 'lock_channel': return { type, channel_id: '', duration_s: 3600 };
        case 'unlock_channel': return { type, channel_id: '' };
        case 'add_role': case 'remove_role': return { type, role_id: '' } as AutomationAction;
        case 'post_scheduled_message': return { type, scheduled_message_id: '' };
        case 'send_email': return { type, to: 'subject', body: '' };
        case 'alert_mods': case 'kick': case 'ban': return { type } as AutomationAction;
        default: return { type: 'alert_mods' };
    }
}
export const DEFAULT_CRON = '0 9 * * *';
export function newTrigger(kind: string, tz = 'UTC'): AutomationTrigger {
    switch (kind) {
        case 'warn_count_reached': return { kind, count: 3 };
        case 'schedule': return { kind, cron: DEFAULT_CRON, tz };
        case 'activity_threshold': return { kind, metric: 'messages', at: 100 };
        case 'role_added': case 'role_removed': return { kind, role_id: '' };
        default: return { kind } as AutomationTrigger;
    }
}
/** Choose another When: its own fields reset, the group follows when it has to (the server refuses a mismatched schedule or activity group), steps that no longer fit stay and are marked by the check. */
export function switchTrigger(d: AutomationDoc, kind: string, tz = 'UTC'): AutomationDoc {
    let category = d.category;
    const sch = kind === 'schedule' && !['schedule', 'notify', 'protect', 'roles', 'welcome'].includes(category);
    const act = kind === 'activity_threshold' && !['activity', 'roles'].includes(category);
    if (sch || act || category === categoryFor(d.trigger.kind)) category = categoryFor(kind);
    return { ...d, category, trigger: newTrigger(kind, tz) };
}

/** Lists that stay in the step when emptied, so the check can say one is needed. */
const KEEP_EMPTY: readonly string[] = ['channel_ids', 'days', 'kinds'];
/** Set (or, for an empty value, clear) one field of a step. Pure. */
export function setField<T extends object>(step: T, key: string, value: string | number | boolean | string[] | number[] | undefined): T {
    const next = { ...step } as Record<string, unknown>;
    if (value === undefined || value === '' || value === false || (Array.isArray(value) && value.length === 0 && !KEEP_EMPTY.includes(key))) delete next[key]; else next[key] = value;
    // An email to the person has no team list; the API refuses one.
    if (key === 'to' && value === 'subject') { delete next.members; delete next.addresses; }
    // The note stays while it is being typed, even when emptied, so the step keeps saying one is needed.
    if (key === 'body' && value === '') next.body = '';
    return next as T;
}
export const valueOf = (step: object, key: string): unknown => (step as Record<string, unknown>)[key];

export function duplicateDoc<D extends AnyAutomationDoc>(d: D): D {
    const suffix = ' copy';
    return { ...d, name: `${d.name.slice(0, AUTOMATION_LIMITS.nameChars - suffix.length)}${suffix}`, mode: 'test', enabled: true } as D;
}

/**
 * "Doesn't" / "is not", per condition: the two ways a condition can read, the plain one first. The builder never shows a bare NOT; it shows
 * these as a choice under the condition.
 */
const SENSE: Record<string, readonly [string, string]> = {
    has_role: ['They have it', 'They don\'t'],
    lacks_role: ['They don\'t have it', 'They have it'],
    account_age_min_days: ['At least that old', 'Newer than that'],
    member_age_min_days: ['At least that long', 'Not that long yet'],
    member_age_max_days: ['Within that time', 'Longer ago'],
    channel_is: ['In one of them', 'Not in any of them'],
    time_between: ['Inside the window', 'Outside the window'],
    day_of_week: ['On one of these days', 'On another day'],
    activity_at_least: ['At least that much', 'Less than that'],
    trigger_is: ['Was one of these', 'Was not one of these'],
};
export const senseLabels = (type: string): { yes: string; no: string } | null => { const s = SENSE[type]; return s ? { yes: s[0], no: s[1] } : null; };

// ── Durations ───────────────────────────────────────────────────────────────────────────────────────

export type DurationUnit = 'seconds' | 'minutes' | 'hours' | 'days';
export const UNIT_SECONDS: Record<DurationUnit, number> = { seconds: 1, minutes: 60, hours: 3600, days: DAY };
export const DURATION_UNITS: DurationUnit[] = ['minutes', 'hours', 'days'];
/** The biggest unit that divides the seconds evenly, so 7200 reads "2 hours". */
export function splitDuration(s: number): { n: number; unit: DurationUnit } {
    if (!Number.isFinite(s) || s <= 0) return { n: 0, unit: 'minutes' };
    for (const u of ['days', 'hours', 'minutes'] as DurationUnit[]) if (s % UNIT_SECONDS[u] === 0) return { n: s / UNIT_SECONDS[u], unit: u };
    return { n: s, unit: 'seconds' };
}
const plural = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;
/** "1 hour 30 minutes", "7 days", "45 seconds". */
export function durationLabel(s: number): string {
    if (!Number.isFinite(s) || s <= 0) return i18n.t('0 seconds');
    const d = Math.floor(s / DAY), h = Math.floor((s % DAY) / 3600), m = Math.floor((s % 3600) / 60), sec = s % 60;
    const parts = [d && plural(d, 'day', 'days'), h && plural(h, 'hour', 'hours'), m && plural(m, 'minute', 'minutes'), sec && plural(sec, 'second', 'seconds')].filter(Boolean) as string[];
    return parts.slice(0, 2).join(' ');
}

// ── Schedules and clock times ───────────────────────────────────────────────────────────────────────

export { cronPhrase, partsFromCron, WEEKDAYS };
export type { CronMode, CronParts } from './cronWords';

export function cronFromParts(p: CronParts, custom = DEFAULT_CRON): string {
    switch (p.mode) {
        case 'hourly': return `${p.minute} * * * *`;
        case 'daily': return `${p.minute} ${p.hour} * * *`;
        case 'weekly': return `${p.minute} ${p.hour} * * ${p.dow}`;
        default: return custom;
    }
}
const toMinute = (s: string): number | null => { const m = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(s); return m ? Number(m[1]) * 60 + Number(m[2]) : null; };
/** "17:30" -> "5:30 PM"; anything else is shown as it is. */
export const clockLabel = (s: string): string => { const m = toMinute(s); return m === null ? s : hm(Math.floor(m / 60), m % 60); };
/**
 * A time window explained: "From 9:00 AM until 5:00 PM." or, when the end is earlier than the start, "Overnight: from 10:00 PM until 6:00 AM
 * the next day." Null when a time is missing or both are the same (the check says that one).
 */
export function windowNote(from: string, to: string): string | null {
    const a = toMinute(from), b = toMinute(to);
    if (a === null || b === null || a === b) return null;
    return a > b ? i18n.t('Overnight: from {clockLabel} until {clockLabel2} the next day.', { clockLabel: clockLabel(from), clockLabel2: clockLabel(to) }) : i18n.t('From {clockLabel} until {clockLabel2}.', { clockLabel: clockLabel(from), clockLabel2: clockLabel(to) });
}
/** The next runs worked out here (the shared function), shown in the schedule's own zone. Empty when the schedule is not valid. */
export function localNextRuns(cron: string, tz: string, n = 5, after: Date = new Date()): string[] {
    if (!isValidTimeZone(tz)) return [];
    return nextScheduleRuns(cron, tz, n, after).map(d => d.toISOString());
}
export const browserZone = (): string => { try { return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'; } catch { return 'UTC'; } };
/** "Spam wave!" -> "spam_wave": the alert label as the short lowercase code the API stores (letters, digits, _ . -; at most 40). */
export const slugCode = (text: string): string => text.toLowerCase().replace(/[^a-z0-9_.-]+/g, '_').replace(/_+/g, '_').replace(/^_|_$/g, '').slice(0, 40);
/** The code shown back as words: "spam_wave" -> "spam wave". */
export const codeWordsOf = (code: string): string => code.replace(/[_.-]+/g, ' ');

export function knownZones(current: string): string[] {
    let list: string[] = [];
    try { list = (Intl as unknown as { supportedValuesOf?: (k: string) => string[] }).supportedValuesOf?.('timeZone') ?? []; } catch { list = []; }
    const base = list.length ? list : ['UTC', 'America/New_York', 'America/Chicago', 'America/Denver', 'America/Los_Angeles', 'Europe/London', 'Europe/Berlin', 'Asia/Tokyo', 'Australia/Sydney'];
    return current && !base.includes(current) ? [current, ...base] : base;
}

// ── Sentences ───────────────────────────────────────────────────────────────────────────────────────

const nm = (id: string | undefined, fn: (id: string) => string, fallback: string): string => (id ? fn(id) : fallback);
const metricPhrase = (metric: string, at: number): string => (metric === 'voice_hours' ? i18n.t('{at} in voice', { at: plural(at, 'hour', 'hours') }) : metric === 'active_days' ? `${plural(at, 'active day', 'active days')}` : plural(at, 'message', 'messages'));
/** "a, b or c". */
const orList = (xs: readonly string[]): string => (xs.length <= 1 ? (xs[0] ?? '') : `${xs.slice(0, -1).join(', ')} or ${xs[xs.length - 1]}`);
const quoteList = (xs: readonly string[]): string => xs.map(x => `“${x}”`).join(' or ');

export function triggerPhrase(t: AutomationTrigger, n: Names): string {
    switch (t.kind) {
        case 'member_joined': return 'someone joins';
        case 'member_verified': return 'someone passes the join checks';
        case 'rules_accepted': return 'someone accepts the rules';
        case 'role_added': return `someone gets ${nm(t.role_id, n.role, 'a role')}`;
        case 'role_removed': return `someone loses ${nm(t.role_id, n.role, 'a role')}`;
        case 'warn_count_reached': return `someone reaches ${plural(t.count ?? 3, 'warning', 'warnings')}`;
        case 'voice_joined': return t.channel_id ? `someone joins voice in ${n.channel(t.channel_id)}` : 'someone joins voice';
        case 'call_started': return t.channel_id ? `a call starts in ${n.channel(t.channel_id)}` : 'a call starts';
        case 'schedule': return cronPhrase(t.cron ?? '', t.tz ?? 'UTC');
        case 'report_filed': return t.category ? `a report about ${t.category} is filed` : 'a report is filed';
        case 'activity_threshold': return `someone reaches ${metricPhrase(t.metric ?? 'messages', t.at ?? 100)}`;
        case 'app_submission': case 'app_submission_approved': case 'app_submission_rejected': case 'app_verification_passed': case 'app_verification_failed': return appTriggerWords(t, n);
        default: return i18n.t('something happens');
    }
}
const KIND_WORD: Record<string, string> = {
    get member_joined() { return i18n.t('someone joins'); }, get member_verified() { return i18n.t('someone passes the join checks'); }, get rules_accepted() { return i18n.t('someone accepts the rules'); }, get role_added() { return i18n.t('someone gets a role'); },
    get role_removed() { return i18n.t('someone loses a role'); }, get warn_count_reached() { return i18n.t('someone reaches a number of warnings'); }, get voice_joined() { return i18n.t('someone joins voice'); }, get call_started() { return i18n.t('a call starts'); },
    get schedule() { return i18n.t('the schedule'); }, get report_filed() { return i18n.t('a report is filed'); }, get activity_threshold() { return i18n.t('someone reaches an activity level'); },
    get app_submission() { return i18n.t('a form is sent'); }, get app_submission_approved() { return i18n.t('a form is approved'); }, get app_submission_rejected() { return i18n.t('a form is rejected'); },
    get app_verification_passed() { return i18n.t('someone passes an app\'s check'); }, get app_verification_failed() { return i18n.t('someone fails an app\'s check'); },
};
/** One of this automation's trigger kinds in words: its own trigger's phrase when only one trigger has that kind ("someone gets Member"), else the kind's. */
export function kindPhrase(doc: AnyAutomationDoc, kind: string, n: Names): string {
    const same = automationTriggers(doc).filter(t => t.kind === kind);
    if (same.length === 1 && kind !== 'schedule') return triggerPhrase(same[0], n);
    return KIND_WORD[kind] ?? i18n.t('something else');
}
/** The choices for "Which trigger started it": this automation's own trigger kinds, each once. */
export const triggerKindChoices = (doc: AutomationDocV2, n: Names): Array<{ value: string; label: string }> =>
    distinctKinds(doc).map(k => ({ value: k, label: capFirst(kindPhrase(doc, k, n)) }));

const daysPhrase = (days: readonly number[]): string => {
    const s = [...new Set(days)].sort((a, b) => a - b);
    const key = s.join(',');
    if (key === '1,2,3,4,5') return i18n.t('a weekday');
    if (key === '0,6') return i18n.t('a weekend day');
    if (s.length === 7) return i18n.t('any day');
    if (!s.length) return i18n.t('one of the chosen days');
    return `a ${orList(s.map(d => i18n.tDynamic(WEEKDAYS[d]) ?? '?'))}`;
};

/** One condition in words. `negated` reads it the other way ("they do not have Member"); a v1 condition reads exactly as before. */
export function conditionPhrase(c: AutomationConditionLeaf, n: Names, opts: { negated?: boolean; kind?: (k: string) => string } = {}): string {
    const neg = !!opts.negated;
    const kind = opts.kind ?? ((k: string) => KIND_WORD[k] ?? k);
    switch (c.type) {
        case 'has_role': return `they ${neg ? 'do not have' : 'have'} ${nm(c.role_id, n.role, 'a role')}`;
        case 'lacks_role': return `they ${neg ? 'have' : 'do not have'} ${nm(c.role_id, n.role, 'a role')}`;
        case 'account_age_min_days': return neg ? `their account is newer than ${plural(c.days ?? 0, 'day', 'days')}` : `their account is at least ${plural(c.days ?? 0, 'day', 'days')} old`;
        case 'member_age_min_days': return neg ? `they have been here less than ${plural(c.days ?? 0, 'day', 'days')}` : `they have been here at least ${plural(c.days ?? 0, 'day', 'days')}`;
        case 'member_age_max_days': return neg ? `they joined more than ${plural(c.days ?? 0, 'day', 'days')} ago` : `they joined within the last ${plural(c.days ?? 0, 'day', 'days')}`;
        case 'channel_is': return `it ${neg ? 'does not happen' : 'happens'} in ${c.channel_ids?.length ? c.channel_ids.map(n.channel).join(' or ') : 'a chosen channel'}`;
        case 'time_between': {
            const over = (toMinute(c.from ?? '') ?? 0) > (toMinute(c.to ?? '') ?? 0);
            return `it is ${neg ? 'not ' : ''}between ${clockLabel(c.from ?? '')} and ${clockLabel(c.to ?? '')}${over ? ' overnight' : ''} (${c.tz || 'UTC'})`;
        }
        case 'day_of_week': return `it is ${neg ? 'not ' : ''}${daysPhrase(Array.isArray(c.days) ? c.days : [])} (${c.tz || 'UTC'})`;
        case 'activity_at_least': return `they have ${neg ? 'fewer than' : 'at least'} ${metricPhrase(c.metric ?? 'messages', c.at ?? 0)}`;
        case 'trigger_is': return `it was ${neg ? 'not ' : ''}${c.kinds?.length ? quoteList(c.kinds.map(kind)) : 'a trigger you still need to pick'}`;
        default: return i18n.t('a condition holds');
    }
}
/** A condition tree in words: "and" / "or" inside a group, brackets around a group inside another. */
export function nodePhrase(node: ConditionNode, n: Names, kind: (k: string) => string, top = true): string {
    const k = nodeKindOf(node);
    if (k === 'leaf') return conditionPhrase(node as AutomationConditionLeaf, n, { kind });
    if (k === 'not') {
        const inner = (node as { not: ConditionNode }).not;
        return nodeKindOf(inner) === 'leaf' ? conditionPhrase(inner as AutomationConditionLeaf, n, { negated: true, kind }) : i18n.t('not ({nodePhrase})', { nodePhrase: nodePhrase(inner, n, kind, true) });
    }
    if (k === 'all' || k === 'any') {
        const kids = groupKids(node);
        if (!kids.length) return i18n.t('a condition you still need to pick');
        const j = kids.map(c => nodePhrase(c, n, kind, false)).join(k === 'all' ? ' and ' : ' or ');
        return top || kids.length === 1 ? j : `(${j})`;
    }
    return i18n.t('a condition holds');
}
/** Said where a step needs a member the trigger does not have: no "them" with nobody for it to mean. */
const MEMBER_ACTION_TYPES: ReadonlySet<string> = new Set(['add_role', 'remove_role', 'send_notice', 'timeout', 'kick', 'ban', 'send_email']);
const NEEDS_MEMBER = i18n.msg(' (this needs a member, which this trigger does not have)');
/** `memberless`: no trigger of the automation is about one member. Then a member action is worded without "them". */
export function actionPhrase(a: AutomationAction, n: Names, memberless = false): string {
    let core: string;
    if (memberless && MEMBER_ACTION_TYPES.has(a.type) && !(a.type === 'send_notice' && a.to_role_id)) {
        const m = a as { role_id?: string; seconds?: number; duration_s?: number };
        const tell = a.type === 'send_notice' ? 'send a notice (pick a role to tell)' : '';
        const bare: Record<string, string> = {
            add_role: `give ${nm(m.role_id, n.role, 'a role')}`, remove_role: `take ${nm(m.role_id, n.role, 'a role')} away`, send_notice: tell,
            timeout: `time someone out for ${durationLabel(m.seconds ?? 0)}`, kick: 'remove someone from the server', ban: m.duration_s ? `ban someone for ${durationLabel(m.duration_s)}` : 'ban someone',
        };
        const w = (bare[a.type] ?? '') + (a.type === 'send_notice' ? '' : i18n.tDynamic(NEEDS_MEMBER));
        return a.delay_s ? i18n.t('wait {durationLabel}, then {w}', { durationLabel: durationLabel(a.delay_s), w }) : w;
    }
    switch (a.type) {
        case 'add_role': core = `give them ${nm(a.role_id, n.role, 'a role')}${a.while_in_voice ? ' while they are in voice' : a.expires_in_days ? ` for ${plural(a.expires_in_days, 'day', 'days')}` : ''}`; break;
        case 'remove_role': core = `take ${nm(a.role_id, n.role, 'a role')} from them`; break;
        case 'send_notice': core = a.to_role_id ? `send a notice to everyone with ${n.role(a.to_role_id)}` : 'send them a notice'; break;
        case 'post_scheduled_message': core = 'post a scheduled message'; break;
        case 'send_email': core = a.to === 'team' ? i18n.t('email your team') : i18n.t('email them'); break;
        case 'timeout': core = `time them out for ${durationLabel(a.seconds ?? 0)}`; break;
        case 'kick': core = 'remove them from the server (they can rejoin with an invite)'; break;
        case 'ban': core = a.duration_s ? `ban them for ${durationLabel(a.duration_s)}` : 'ban them'; break;
        case 'alert_mods': core = 'alert the moderators'; break;
        case 'lock_channel': core = a.duration_s ? `pause ${nm(a.channel_id, n.channel, 'a channel')} for ${durationLabel(a.duration_s)}` : `pause ${nm(a.channel_id, n.channel, 'a channel')} until a moderator reopens it`; break;
        case 'unlock_channel': core = `reopen ${nm(a.channel_id, n.channel, 'a channel')}`; break;
        case 'slowmode': core = a.seconds ? `set slowmode in ${nm(a.channel_id, n.channel, 'a channel')} to ${durationLabel(a.seconds)}` : `turn slowmode off in ${nm(a.channel_id, n.channel, 'a channel')}`; break;
        default: core = 'do something';
    }
    return a.delay_s ? i18n.t('wait {durationLabel}, then {core}', { durationLabel: durationLabel(a.delay_s), core }) : core;
}
/**
 * Steps in words: one after another with "then"; an If reads "if …, … (otherwise …)". An If that more words follow (a later step, or the
 * "otherwise" of the If around it) is put in brackets, so what comes next never reads as part of it: "if they have Mods, alert the moderators,
 * then (if it was “the schedule”, post a saved message) (otherwise send them a notice)". `tail`: nothing follows this list in the sentence.
 */
export function stepsPhrase(steps: readonly AutomationStep[], n: Names, kind: (k: string) => string, tail = true, memberless = false): string {
    if (!steps.length) return i18n.t('do nothing yet');
    return steps.map((s, i) => {
        if (!isIfStep(s)) return actionPhrase(s, n, memberless);
        const last = tail && i === steps.length - 1;
        const words = (s.else ? i18n.t('if {nodePhrase}, {stepsPhrase} (otherwise {stepsPhrase2})', { nodePhrase: nodePhrase(s.if, n, kind), stepsPhrase: stepsPhrase(s.then ?? [], n, kind, last && !s.else, memberless), stepsPhrase2: stepsPhrase(s.else, n, kind, last, memberless) }) : i18n.t('if {nodePhrase}, {stepsPhrase}', { nodePhrase: nodePhrase(s.if, n, kind), stepsPhrase: stepsPhrase(s.then ?? [], n, kind, last && !s.else, memberless) }));
        return last ? words : `(${words})`;
    }).join(', then ');
}
const cap = (s: string): string => s.charAt(0).toUpperCase() + s.slice(1);
/**
 * The whole automation as one sentence: "When someone joins, give them Member." / "Every day at 9:00 PM (UTC), pause #rules for 8 hours." /
 * "When someone joins or every day at 9:00 AM (UTC), if it was “someone joins”, give them Member." A simple v2 document reads exactly like its v1 form.
 */
export function sentence(d: AnyAutomationDoc, n: Names): string {
    if (!isAutomationV2(d)) {
        const when = triggerPhrase(d.trigger, n);
        let s = d.trigger.kind === 'schedule' ? cap(when) : `When ${when}`;
        if (d.conditions.length) s += `, if ${d.conditions.map(c => conditionPhrase(c, n)).join(' and ')}`;
        const acts = d.actions.map(a => actionPhrase(a, n, !triggerHasMember(d.trigger.kind)));
        return `${s}, ${acts.length ? acts.join(', then ') : 'do nothing yet'}.`;
    }
    const kind = (k: string) => kindPhrase(d, k, n);
    const ts = d.triggers ?? [];
    const phrases = ts.map(t => triggerPhrase(t, n));
    let s = ts.length === 1 && ts[0].kind === 'schedule' ? cap(phrases[0]) : `When ${phrases.length ? orList(phrases) : 'something happens'}`;
    if (d.when !== undefined && (nodeKindOf(d.when) === 'leaf' || nodeKindOf(d.when) === 'not' || groupKids(d.when).length > 0)) s += `, if ${nodePhrase(d.when, n, kind)}`;
    return `${s}, ${stepsPhrase(d.steps ?? [], n, kind, true, ts.length > 0 && !ts.some(t => triggerHasMember(t.kind)))}.`;
}

// ── The live check ──────────────────────────────────────────────────────────────────────────────────

export type ProblemArea = 'name' | 'when' | 'if' | 'then' | 'other';
/** A one-click way out of a problem: put the step inside "If it was …", or check which trigger it was just before the condition. */
export interface ProblemFix { kind: 'wrap_if' | 'check_first'; label: string; kinds: ServerTriggerKind[]; at: string }
export interface Problem { path: string; code: string; sentence: string; area: ProblemArea; index: number | null; fix?: ProblemFix }
export function pathArea(path: string): { area: ProblemArea; index: number | null } {
    const idx = /\[(\d+)\]/.exec(path);
    const index = idx ? Number(idx[1]) : null;
    if (path === 'name') return { area: 'name', index: null };
    if (path.startsWith('triggers')) return { area: 'when', index };
    if (path.startsWith('trigger')) return { area: 'when', index: null };
    if (path.startsWith('conditions') || path.startsWith('when')) return { area: 'if', index };
    if (path.startsWith('actions') || path.startsWith('steps')) return { area: 'then', index };
    return { area: 'other', index: null };
}
/** An issue as a sentence. The amount codes say which step they belong to; the count codes say the v2 limits for a v2 document. */
export function problemSentence(code: string, message: string, actionType?: string, v2 = false): string {
    if (code === 'SECONDS' && actionType === 'timeout') return 'A time-out lasts from 1 minute to 28 days.';
    if (code === 'SECONDS' && actionType === 'slowmode') return 'Slowmode can be off, or from 1 second to 6 hours.';
    if (code === 'DURATION' && actionType === 'lock_channel') return 'Pausing a channel lasts from 1 minute to 7 days.';
    if (code === 'DURATION' && actionType === 'ban') return 'A ban lasts from 1 minute to a year. Leave it empty for no end.';
    if (code === 'REASON') return 'A reason can be up to 500 characters.';
    if (v2 && code === 'CONDITIONS') return 'An automation can check up to 10 conditions in all, counting the ones inside Ifs.';
    if (v2 && code === 'ACTIONS') return message.includes('at least') ? 'Add at least one thing for it to do.' : 'An automation can do up to 10 things in all, counting every path.';
    if (code === 'NO_MEMBER' && actionType === 'send_notice') return 'Pick a role to tell.';
    return codeWords(code) ?? message;
}
const STEP_PATH = /^steps\[\d+\](?:\.(?:then|else)\[\d+\])*/;
/** A path inside a condition ("when…", "steps[0].if…")? */
export const isConditionPath = (path: string): boolean => path.startsWith('when') || /\.if(\.|$)/.test(path);
/** The step a v2 path belongs to ("steps[1].then[0].role_id" -> "steps[1].then[0]"); null for a condition or a list. */
export const stepPathOf = (path: string): string | null => (isConditionPath(path) ? null : STEP_PATH.exec(path)?.[0] ?? null);

export const problemsFromIssues = (issues: Array<{ path?: string; code?: string; message?: string }>, doc?: AnyAutomationDoc): Problem[] => issues.map(i => {
    const path = i.path ?? '';
    const { area, index } = pathArea(path);
    let act: string | undefined;
    if (doc && isAutomationV2(doc)) {
        const sp = stepPathOf(path);
        const s = sp ? getAt(doc, sp) as { type?: unknown } | undefined : undefined;
        act = typeof s?.type === 'string' && s.type !== 'if' ? s.type : undefined;
    } else if (area === 'then' && index !== null) act = doc?.actions[index]?.type;
    const sentence = i.code === 'NAME' && doc && doc.name.trim() ? `Keep the name to ${AUTOMATION_LIMITS.nameChars} characters or fewer.` : problemSentence(i.code ?? '', i.message ?? 'That is not valid.', act, !!doc && isAutomationV2(doc));
    return { path, code: i.code ?? '', area, index, sentence };
});

/** Roles the shared validator cannot judge (it has no role data): @everyone and anything powerful, in any step that hands a role out. */
export function roleProblems(doc: AnyAutomationDoc, roles: readonly RoleLite[]): Problem[] {
    if (!roles.length) return [];
    const byId = new Map(roles.map(r => [r.role_id.toLowerCase(), r]));
    const out: Problem[] = [];
    const list: Array<{ path: string; action: AutomationAction; index: number }> = isAutomationV2(doc)
        ? flattenActions(doc).map(x => ({ path: x.path, action: x.action, index: Number(/\[(\d+)\]/.exec(x.path)?.[1] ?? 0) }))
        : doc.actions.map((action, i) => ({ path: `actions[${i}]`, action, index: i }));
    for (const { path, action: a, index } of list) {
        if (a.type !== 'add_role' || !a.role_id) continue;
        const r = byId.get(a.role_id.toLowerCase());
        if (!r) continue;
        if (r.is_everyone) out.push({ path: `${path}.role_id`, code: 'ROLE_IS_EVERYONE', area: 'then', index, sentence: codeWords('ROLE_IS_EVERYONE') ?? '' });
        else if (roleIsDangerous(r)) out.push({ path: `${path}.role_id`, code: 'ROLE_DANGEROUS', area: 'then', index, sentence: codeWords('ROLE_DANGEROUS') ?? '' });
    }
    return out;
}

const NEEDS: Record<string, (k: string) => boolean> = {
    NO_MEMBER: triggerHasMember,
    CHANNEL_COND: k => k === 'voice_joined' || k === 'call_started',
    VOICE_LINKED_TRIGGER: k => k === 'voice_joined',
};
/**
 * Under several triggers, "this has nobody to act on" is only true for SOME of them. Say which, and how to fix it: an action goes inside
 * "If it was <the triggers that work>" (one click when the limits allow), a condition inside an If gets "it was …" checked first, and a
 * condition under "Only if" moves into an If (it would otherwise stop every other trigger).
 */
export function guidanceFor(doc: AutomationDocV2, p: Problem, n: Names, live: ReadonlyMap<string, KindSet> = liveMap(doc)): Problem {
    const need = NEEDS[p.code];
    if (!need) return p;
    const cond = isConditionPath(p.path);
    const point = cond ? p.path : (stepPathOf(p.path) ?? p.path);
    const ks = [...(live.get(point) ?? [])];
    const good = ks.filter(need) as ServerTriggerKind[];
    const bad = ks.filter(k => !need(k));
    if (!good.length || !bad.length) return p;
    const phrase = (k: string) => kindPhrase(doc, k, n);
    const goodList = good.map(phrase).join(' or ');
    const badList = quoteList(bad.map(phrase));
    const many = bad.length > 1;
    const ifWords = i18n.t('“If it was {goodList}”', { goodList });
    const reason = p.code === 'NO_MEMBER'
        ? (many ? (cond ? i18n.t('{badList} are not about one member, so there is nobody to check then.', { badList }) : i18n.t('{badList} are not about one member, so this has nobody to act on then.', { badList })) : (cond ? i18n.t('{badList} is not about one member, so there is nobody to check then.', { badList }) : i18n.t('{badList} is not about one member, so this has nobody to act on then.', { badList })))
        : p.code === 'CHANNEL_COND'
            ? (many ? i18n.t('{badList} do not happen in a channel, so this cannot be checked then.', { badList }) : i18n.t('{badList} does not happen in a channel, so this cannot be checked then.', { badList }))
            : i18n.t('A voice-linked role needs “someone joins voice”, and {badList} can start this too.', { badList });
    if (!cond) {
        const sp = stepPathOf(p.path);
        if (sp && canWrapInIf(doc, sp)) return { ...p, sentence: reason, fix: { kind: 'wrap_if', label: i18n.t('Put this inside {ifWords}', { ifWords }), kinds: good, at: sp } };
        return { ...p, sentence: `${reason} Put it inside ${ifWords}.` };
    }
    const slot = p.path.replace(/\.not$/, '');
    if (p.path.startsWith('when')) return { ...p, sentence: `${reason} “Only if” applies to every trigger, so put this in an If under Then instead: ${ifWords}.` };
    if (/\.all\[\d+\]$/.test(slot) && canAddCondition(doc).ok) return { ...p, sentence: reason, fix: { kind: 'check_first', label: i18n.t('Check “it was {goodList}” first', { goodList }), kinds: good, at: slot } };
    return { ...p, sentence: `${reason} Check “it was ${goodList}” before it, in an “All of these” group.` };
}

/**
 * Problems shown as soon as they appear (they are about a choice just made, and say how to fix it). The rest are "not filled in yet" and wait
 * for the first Save or Simulate, so a fresh draft is not covered in red.
 */
const LIVE_CODES: ReadonlySet<string> = new Set([
    'NO_MEMBER', 'CHANNEL_COND', 'VOICE_LINKED_TRIGGER', 'VOICE_LINKED_EXPIRY', 'VOICE_LINKED_DELAY', 'SELF_LOOP', 'ADD_AND_REMOVE_SAME_ROLE', 'ONE_SCHEDULE',
    'DUPLICATE_TRIGGER', 'UNREACHABLE', 'TRIGGER_IS_NOT_A_TRIGGER', 'GROUP_DEPTH', 'BRANCH_DEPTH', 'IFS', 'CONDITIONS', 'CATEGORY_MISMATCH', 'TIME_EMPTY',
    'ROLE_DANGEROUS', 'ROLE_IS_EVERYONE', 'CONTENT_TRIGGER_NOT_SERVER_SIDE', 'EMAIL_APP_ONLY',
]);
export const isLiveCode = (code: string): boolean => LIVE_CODES.has(code);

export const TEST_ONLY_NOTE = i18n.msg('Test only: it records what it would do and changes nothing. Turn it on when you are happy with it.');
/** The same note on a moderator's view-only page, which cannot turn it on. */
export const TEST_ONLY_NOTE_VIEW_ONLY = i18n.msg('Test only: it records what it would do and changes nothing.');
export const CAREFUL_NOTE = i18n.msg('This acts on real people. Staff, the owner and anyone with a protected role are skipped. You can switch to Test only to watch it first.');
export const TEST_ONLY_HOURS = 24;
/** After the Test only day the row offers to turn it on. */
export const testPeriodOver = (updatedAt: string, now = Date.now()): boolean => { const t = Date.parse(updatedAt); return Number.isFinite(t) && now - t >= TEST_ONLY_HOURS * 3_600_000; };

const CAREFUL_TYPES: readonly string[] = ['timeout', 'kick', 'ban'];
export interface DraftCheck { problems: Problem[]; summary: string; canSave: boolean; testNote: string; carefulNote: string }
export function checkDoc(doc: AnyAutomationDoc, names: Names, roles: readonly RoleLite[] = []): DraftCheck {
    let problems: Problem[];
    if (isAutomationV2(doc)) {
        const v = validateAutomationV2(doc);
        const live = liveMap(doc);
        problems = [...(v.ok ? [] : problemsFromIssues(v.errors, doc).map(p => guidanceFor(doc, p, names, live))), ...roleProblems(doc, roles)];
    } else {
        const v = validateAutomation(doc);
        problems = [...(v.ok ? [] : problemsFromIssues(v.errors, doc)), ...roleProblems(doc, roles)];
    }
    const careful = flattenActions(doc).some(x => CAREFUL_TYPES.includes(x.action.type));
    return {
        problems, summary: sentence(doc, names), canSave: problems.length === 0,
        testNote: doc.mode === 'test' ? i18n.tDynamic(TEST_ONLY_NOTE) : '', carefulNote: careful && doc.mode === 'on' ? i18n.tDynamic(CAREFUL_NOTE) : '',
    };
}
/**
 * Problems the API sent back with a refused save (`errors: [{path, code, message}]`), as the same sentences. For a v2 draft the paths are put
 * in v2 terms first: a simple automation is sent in its v1 form, so the API answers with v1 paths (`actions[0]` is the builder's `steps[0]`).
 */
export function problemsFromError(e: unknown, doc?: AnyAutomationDoc): Problem[] {
    const errs = (e as { response?: { data?: { errors?: unknown } } })?.response?.data?.errors;
    if (!Array.isArray(errs)) return [];
    const list = errs.filter((x): x is { path?: string; code?: string; message?: string } => !!x && typeof x === 'object');
    const v2 = !!doc && isAutomationV2(doc);
    return problemsFromIssues(v2 ? list.map(x => ({ ...x, path: v1PathToV2(x.path ?? '') })) : list, doc);
}

/** True when the draft differs from what was loaded (the Save button and the discard prompt). */
export const isDirty = (a: unknown, b: unknown): boolean => JSON.stringify(a) !== JSON.stringify(b);

// ── The list, Simulate and "Try it on a member" in words ────────────────────────────────────────────

/** The first action anywhere in a list of steps, in the list's words. */
const firstActionWords = (steps: readonly AutomationStep[], n: Names): string | null => {
    for (const s of steps) {
        if (!isIfStep(s)) return actionWords(s, n);
        const inner = firstActionWords(s.then ?? [], n) ?? (s.else ? firstActionWords(s.else, n) : null);
        if (inner) return inner;
    }
    return null;
};
/**
 * One line for Yours: "When someone joins or every day at 9:00 AM (UTC). Give Member, then one of 2 paths." A v1 document reads exactly as
 * before ("When someone joins. Give Member."). Never shows a raw kind.
 */
export function rowSummary(doc: AnyAutomationDoc, n: Names): string {
    if (!isAutomationV2(doc)) return `${triggerSummary(doc, n)}. ${actionSummary(doc, n)}.`;
    const ts = doc.triggers ?? [];
    const when = ts.length > 1 ? `When ${orList(ts.map(t => triggerPhrase(t, n)))}` : triggerSummary(doc, n);
    const steps = doc.steps ?? [];
    if (!steps.some(isIfStep)) return `${when}. ${actionSummary(doc, n) || 'Nothing yet'}.`;
    const parts = steps.map(s => (isIfStep(s)
        ? s.else?.length ? 'one of 2 paths' : `sometimes ${firstActionWords(s.then ?? [], n) ?? 'nothing yet'}`
        : actionWords(s, n)));
    return `${when}. ${capFirst(parts.join(', then '))}.`;
}

/** Simulate's answer for one trigger of several: a heading and its lines (and a schedule's next runs). */
export interface EstimateSection { title: string; lines: string[]; runs: string[]; tz?: string }
/**
 * A newer API answers Simulate with one estimate per trigger. With more than one trigger each gets its own heading; with one (or from an older
 * API, which has no `estimates`) this is null and the answer reads as before.
 */
export function estimateSections(doc: AnyAutomationDoc, r: SimulateResult, n: Names): EstimateSection[] | null {
    const est = Array.isArray(r.estimates) ? r.estimates : [];
    const ts = automationTriggers(doc);
    if (est.length < 2 && ts.length < 2) return null;
    if (!est.length) return null;
    return est.map((e: SimulateEstimate, i) => {
        const t = ts[i]?.kind === e.trigger ? ts[i] : ts.find(x => x.kind === e.trigger);
        const title = capFirst(t ? (t.kind === 'schedule' ? cronPhrase(t.cron ?? '', t.tz ?? 'UTC') : triggerPhrase(t, n)) : KIND_WORD[e.trigger ?? ''] ?? 'Another trigger');
        const lines = simulateWords({ ...e, next_runs: undefined }).lines.filter(l => l !== 'Nothing in it stops it from running.');
        return { title, lines: lines.length ? lines : ['No estimate for this one.'], runs: Array.isArray(e.next_runs) ? e.next_runs.slice(0, 5) : [], tz: e.tz };
    });
}

export interface PlanLine { kind: 'gate' | 'branch' | 'action' | 'none'; text: string; ok: boolean }
/**
 * "Try it on a member" in words, from the API's plan: whether "Only if" let it through, which way each If went (named the way the builder
 * numbers them), and every action that would run (with its wait). Paths are the builder's own; a v1-form answer is mapped first.
 */
/** The builder's names as the run log's name lookups (a deleted role / channel reads as unknown there, so it gets its own wording). */
const runNames = (n: Names): RunNames => ({
    role: id => { const r = n.role(id); return r === 'a deleted role' ? null : r; },
    channel: id => { const c = n.channel(id); return c === 'a deleted channel' ? null : c; },
    member: () => null,
});

export function planWords(doc: AutomationDocV2, plan: TryPlan, n: Names, ifLabel: (path: string) => string): { headline: string; lines: PlanLine[] } {
    const lines: PlanLine[] = [];
    const kind = (k: string) => kindPhrase(doc, k, n);
    // Name only the part that failed (the API says which); an older API sends none and the whole rule is read out as before.
    const failed = (d: TryPlan['stopped_by']): string | null => conditionWords(d, runNames(n));
    if (plan.gate === false) {
        const part = failed(plan.stopped_by);
        lines.push({ kind: 'gate', ok: false, text: i18n.t('“Only if” did not pass ({count}), so nothing runs.', { count: part ?? (doc.when ? nodePhrase(doc.when, n, kind) : 'its conditions') }) });
        return { headline: i18n.t('Nothing would run.'), lines };
    }
    if (doc.when !== undefined) lines.push({ kind: 'gate', ok: true, text: i18n.t('“Only if” passed.') });
    for (const b of Array.isArray(plan.branches) ? plan.branches : []) {
        const path = v1PathToV2(b.path);
        const step = getAt(doc, path) as AutomationStep | undefined;
        const part = b.took === 'then' ? null : failed(b.stopped_by);
        const what = part ? ` (${part})` : step && isIfStep(step) ? ` (${nodePhrase(step.if, n, kind)})` : '';
        const text = b.took === 'then' ? i18n.t('{ifLabel}{what}: yes, so it takes Then.', { ifLabel: ifLabel(path), what }) : b.took === 'else' ? i18n.t('{ifLabel}{what}: no, so it takes Otherwise.', { ifLabel: ifLabel(path), what }) : i18n.t('{ifLabel}{what}: no, so it skips it.', { ifLabel: ifLabel(path), what });
        lines.push({ kind: 'branch', ok: b.took === 'then', text });
    }
    const acts = Array.isArray(plan.actions) ? plan.actions : [];
    for (const a of acts) {
        const at = getAt(doc, v1PathToV2(a.path)) as AutomationAction | undefined;
        const words = at && typeof at === 'object' && at.type === a.type ? actionPhrase(at, n) : (a.delay_s ? i18n.t('wait {durationLabel}, then {runActionWord}', { durationLabel: durationLabel(a.delay_s), runActionWord: runActionWord(a.type) }) : i18n.t('{runActionWord}', { runActionWord: runActionWord(a.type) }));
        lines.push({ kind: 'action', ok: true, text: capFirst(words) });
    }
    if (!acts.length) lines.push({ kind: 'none', ok: false, text: i18n.t('No action would run.') });
    return { headline: acts.length ? i18n.t('{count, plural, one {One action would run.} other {# actions would run.}}', { count: acts.length }) : i18n.t('Nothing would run.'), lines };
}
