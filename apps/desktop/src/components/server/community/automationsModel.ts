/**
 * Automations page logic (docs/plans/mod-automations-api.md section 3, SPEC 5.14): plain-language summaries of a stored
 * automation, status words, request bodies,
 * the run-log words and ONE error map for every automation call. Pure (no React, no I/O): unit-tested in automationsModel.test.ts.
 * The server never reads message content; everything here is metadata (joins, roles, warns, reports).
 */
import {
    Permissions, automationTriggers, flattenActions, hasPermission, roleIsDangerousForAutomation, staffPowersOf, type StaffPower,
    type AnyAutomationDoc, type AutomationAction, type AutomationTrigger,
} from '@cipherline/shared';
import { formatDateTime } from '../../../utils/a11y/timeFormat';
import { cronPhrase, viewerZone } from './cronWords';
import * as i18n from '../../../i18n';

// ── Shapes the API answers with ─────────────────────────────────────────────────────────────────────

export interface AutomationRowView {
    /** `trigger_kind` is the (first) trigger's kind; `trigger_kinds` lists them all, only on rows with several. Summaries come from the document. */
    id: string; name: string; category: string; trigger_kind: string; trigger_kinds?: string[]; enabled: boolean; mode: 'on' | 'test';
    paused_reason: string | null; paused_at: string | null; version: number; runs_on: 'server';
    /** The stored document, v1 or v2. The page strips the v1 view the API adds to a v2 document (`fromApiDoc`) as soon as it arrives. */
    updated_at: string; automation: AnyAutomationDoc;
    /** Not returned by the API today; shown only if a later version adds it. */
    runs_7d?: number;
}
export interface AutomationListView {
    pending_migration: boolean; automations: AutomationRowView[]; limits?: { automations: number; schedules: number }; used?: { total: number; schedules: number };
    /** false = view only (a moderator). Missing from an older API, which only answered managers. */
    can_edit?: boolean;
}

export interface RunRow {
    id: string; automation_id: string | null; automation_name: string | null; at: string; trigger_kind: string;
    target_user_id: string | null; action: string; outcome: string; error_code: string | null;
}
export interface RunsPage { pending_migration: boolean; runs: RunRow[]; retention_days?: number }
export const RUNS_PAGE = 30;

export interface RoleLite { role_id: string; name: string; position: number; permissions: string; is_everyone: boolean }
export interface ChannelLite { channel_id: string; name: string; kind: string }
/**
 * A room people join with voice: a Calls channel ('huddle', what the server creates today) or an older 'voice' one. Both start "someone joins
 * voice" and "a call starts" on the server, so both are offered wherever those triggers want a channel.
 */
export const isVoiceRoom = (kind: string): boolean => kind === 'huddle' || kind === 'voice';
/** The channels a picker offers: voice rooms, text channels (not a voice room, not a category), or every one. */
export function channelsOfKind<C extends ChannelLite>(channels: readonly C[], kind?: 'voice' | 'text'): C[] {
    if (kind === 'voice') return channels.filter(c => isVoiceRoom(c.kind));
    if (kind === 'text') return channels.filter(c => !isVoiceRoom(c.kind) && c.kind !== 'category');
    return [...channels];
}

export const roleIsDangerous = (r: RoleLite): boolean => {
    try { return roleIsDangerousForAutomation(BigInt(r.permissions)); } catch { return true; }
};
const STAFF_POWER_TEXT: Record<StaffPower, () => string> = {
    manage_messages: () => i18n.t('delete and pin other people’s messages'),
    mute_members: () => i18n.t('time members out'),
    moderate_call_media: () => i18n.t('mute people in calls'),
    manage_call_members: () => i18n.t('move or disconnect people in calls'),
    manage_nicknames: () => i18n.t('change other people’s nicknames'),
    view_audit_log: () => i18n.t('read the audit log'),
    mention_everyone: () => i18n.t('mention @everyone'),
    manage_emojis: () => i18n.t('manage the server’s emoji'),
    view_mod_inbox: () => i18n.t('read the moderators’ inbox'),
};
/** What a role lets its holder do to OTHER members, in words ("delete and pin other people’s messages, time members out"); null for an ordinary role. */
export function staffPowersText(r: RoleLite): string | null {
    let bits: bigint;
    try { bits = BigInt(r.permissions); } catch { return null; }
    const p = staffPowersOf(bits);
    return p.length ? p.map(k => STAFF_POWER_TEXT[k]()).join(', ') : null;
}

/** Roles an automation or the welcome row may hand out: not @everyone, never a powerful one. The API re-checks and refuses the rest. */
export const grantableRoles = (roles: readonly RoleLite[]): RoleLite[] =>
    roles.filter(r => !r.is_everyone && !roleIsDangerous(r)).sort((a, b) => b.position - a.position);

/** Who may see and change automations: the owner, an administrator or MANAGE_SERVER (the server's `canManageAutomations`). */
export const canManageAutomationsClient = (perms: bigint): boolean => hasPermission(perms, Permissions.ADMINISTRATOR) || hasPermission(perms, Permissions.MANAGE_SERVER);
/**
 * Who may LOOK at them (the list, one automation, the run log): managers, plus moderators who can kick, ban or delete others' messages
 * (the server's `canViewAutomations`). UX only: the server enforces both.
 */
export const canViewAutomationsClient = (perms: bigint): boolean => canManageAutomationsClient(perms)
    || hasPermission(perms, Permissions.KICK_MEMBERS) || hasPermission(perms, Permissions.BAN_MEMBERS) || hasPermission(perms, Permissions.MANAGE_MESSAGES);
/** The words a view-only page shows at the top. */
export const VIEW_ONLY_NOTE = i18n.msg('View only. You can see what each automation does and what it did. Only people who manage the server can add, change, pause or delete automations.');

// ── Status ──────────────────────────────────────────────────────────────────────────────────────────

export type AutomationStatus = 'on' | 'test' | 'paused' | 'off';
export const STATUS_WORD: Record<AutomationStatus, string> = { get on() { return i18n.t('On'); }, get test() { return i18n.t('Test only'); }, get paused() { return i18n.t('Paused'); }, get off() { return i18n.t('Off'); } };

export function statusOf(a: Pick<AutomationRowView, 'enabled' | 'mode' | 'paused_reason'>): AutomationStatus {
    if (a.paused_reason) return 'paused';
    if (!a.enabled) return 'off';
    return a.mode === 'test' ? 'test' : 'on';
}
/** The toggle is "running" for On and Test only; Paused and Off are off. */
export const isRunning = (a: Pick<AutomationRowView, 'enabled' | 'mode' | 'paused_reason'>): boolean => { const s = statusOf(a); return s === 'on' || s === 'test'; };

const PAUSE_WORD: Record<string, string> = {
    get MANUAL() { return i18n.t('Paused by hand. Turn it back on when you are ready.'); },
    get AUTHORITY() { return i18n.t('Paused because the person who last edited it can no longer do what it does.'); },
    get EDITOR_LEFT() { return i18n.t('Paused because the person who last edited it left.'); },
    get EDITOR_LOST_AUTHORITY() { return i18n.t('Paused because the person who last edited it can no longer do what it does.'); },
    get EDITOR_GONE() { return i18n.t('Paused because the person who last edited it left.'); },
    get RATE_CAP() { return i18n.t('Paused because it ran too many actions in a minute.'); },
};
/** A moderator's view-only page cannot turn anything back on, so its pause line stops before saying to. */
const PAUSE_WORD_VIEW_ONLY: Record<string, string> = { MANUAL: 'Paused by hand.' };
export const pausedWhy = (reason: string | null, viewOnly = false): string | null => {
    if (!reason) return null;
    if (viewOnly) return PAUSE_WORD_VIEW_ONLY[reason] ?? PAUSE_WORD[reason] ?? 'Paused.';
    return PAUSE_WORD[reason] ?? 'Paused. Turn it back on to check it again.';
};

// ── Plain-language summaries ────────────────────────────────────────────────────────────────────────

export interface Names { role: (id: string) => string; channel: (id: string) => string; /** An app on this server, by install. */ app?: (installId: string) => string }

/** What an app trigger reads as ("a “signup” form in #apply is approved"). The box is the name the app gave that form. */
export function appTriggerWords(t: Extract<AutomationTrigger, { kind: `app_${string}` }>, n: Names): string {
    const app = n.app?.(t.install_id) ?? i18n.t('an app');
    switch (t.kind) {
        case 'app_submission': return i18n.t('someone sends the “{box}” form in {app}', { box: t.box, app });
        case 'app_submission_approved': return i18n.t('a “{box}” form in {app} is approved', { box: t.box, app });
        case 'app_submission_rejected': return i18n.t('a “{box}” form in {app} is rejected', { box: t.box, app });
        // `door` is one of several checks of the app; only the app knows its name, so this says "one of".
        case 'app_verification_passed': return t.door ? i18n.t('someone passes one of the checks in {app}', { app }) : i18n.t('someone passes the check in {app}', { app });
        default: return t.why === 'timeout' ? i18n.t('someone does not finish the check in {app} in time', { app })
            : t.why === 'lost' ? i18n.t('someone\'s check in {app} runs out', { app })
            : i18n.t('someone fails the check in {app}', { app });
    }
}
export const namesFrom = (roles: readonly RoleLite[], channels: readonly ChannelLite[]): Names => {
    const r = new Map(roles.map(x => [x.role_id.toLowerCase(), x.name]));
    const c = new Map(channels.map(x => [x.channel_id.toLowerCase(), x.name]));
    return { role: id => r.get(id.toLowerCase()) ?? 'a deleted role', channel: id => c.get(id.toLowerCase()) ?? 'a deleted channel' };
};

const days = (n: number) => `${n} day${n === 1 ? '' : 's'}`;
/** The unit word that sits beside a number box ("1 day", "7 days"): drops the trailing s for exactly 1. */
export const unitWord = (unit: string, n: unknown): string => (Number(n) === 1 && unit.length > 1 && unit.endsWith('s') ? unit.slice(0, -1) : unit);
const secs = (s: number): string => {
    if (s % 86_400 === 0) return days(s / 86_400);
    if (s % 3600 === 0) return `${s / 3600} hour${s === 3600 ? '' : 's'}`;
    if (s % 60 === 0) return `${s / 60} minute${s === 60 ? '' : 's'}`;
    return `${s} second${s === 1 ? '' : 's'}`;
};

/** The first trigger in words; a v2 document with several says how many more (the builder's `rowSummary` names them all). */
export function triggerSummary(doc: AnyAutomationDoc, n: Names): string {
    const ts = automationTriggers(doc);
    if (!ts.length) return i18n.t('When something happens');
    const first = triggerWords(ts[0], n);
    return ts.length === 1 ? first : (ts.length === 2 ? i18n.t('{first}, or {count} other thing', { first, count: ts.length - 1 }) : i18n.t('{first}, or {count} other things', { first, count: ts.length - 1 }));
}

/** One trigger as the list says it ("When someone joins"). */
export function triggerWords(t: AutomationTrigger, n: Names): string {
    switch (t.kind) {
        case 'member_joined': return 'When someone joins';
        case 'member_verified': return 'When someone passes the join checks';
        case 'rules_accepted': return 'When someone accepts the rules';
        case 'role_added': return `When someone gets ${n.role(t.role_id)}`;
        case 'role_removed': return `When someone loses ${n.role(t.role_id)}`;
        case 'warn_count_reached': return `When a member reaches ${t.count} warning${t.count === 1 ? '' : 's'}`;
        case 'voice_joined': return t.channel_id ? `When someone joins ${n.channel(t.channel_id)}` : 'When someone joins a voice channel';
        case 'call_started': return t.channel_id ? `When a call starts in ${n.channel(t.channel_id)}` : 'When a call starts';
        case 'schedule': { const w = cronPhrase(t.cron ?? '', t.tz ?? 'UTC', { viewer: viewerZone() }); return w.startsWith('on the schedule') ? `On a schedule (${t.cron}, ${t.tz})` : w.charAt(0).toUpperCase() + w.slice(1); }
        case 'report_filed': return t.category ? `When a ${t.category} report is filed` : 'When a report is filed';
        case 'activity_threshold': return `When someone reaches ${t.at} ${unitWord(t.metric === 'messages' ? 'messages' : t.metric === 'voice_hours' ? 'voice hours' : 'active days', t.at)}`;
        case 'app_submission': case 'app_submission_approved': case 'app_submission_rejected': case 'app_verification_passed': case 'app_verification_failed':
            return i18n.t('When {what}', { what: appTriggerWords(t, n) });
        default: return i18n.t('When something happens');
    }
}

/** One action as the list says it ("after 10 minutes, give Member"), lower case. */
export function actionWords(a: AutomationAction, n: Names): string {
    const wait = a.delay_s ? `after ${secs(a.delay_s)}, ` : '';
    switch (a.type) {
        case 'add_role': return `${wait}give ${n.role(a.role_id)}${a.expires_in_days ? ` for ${days(a.expires_in_days)}` : a.while_in_voice ? ' while in voice' : ''}`;
        case 'remove_role': return `${wait}take away ${n.role(a.role_id)}`;
        case 'send_notice': return `${wait}send a notice`;
        case 'post_scheduled_message': return `${wait}post a saved message`;
        case 'send_email': return `${wait}${a.to === 'team' ? i18n.t('email the team') : i18n.t('email them')}`;
        case 'timeout': return `${wait}time out for ${secs(a.seconds)}`;
        case 'kick': return `${wait}kick`;
        case 'ban': return `${wait}ban${a.duration_s ? ` for ${secs(a.duration_s)}` : ''}`;
        case 'alert_mods': return `${wait}tell the moderators`;
        case 'lock_channel': return `${wait}lock ${n.channel(a.channel_id)}`;
        case 'unlock_channel': return `${wait}unlock ${n.channel(a.channel_id)}`;
        case 'slowmode': return `${wait}${a.seconds ? `set slowmode to ${secs(a.seconds)} in` : 'turn slowmode off in'} ${n.channel(a.channel_id)}`;
        default: return i18n.t('{wait}do something', { wait });
    }
}
export const capFirst = (s: string): string => s.charAt(0).toUpperCase() + s.slice(1);
/** Every action in order (for a v2 document, every path flattened; the builder's `rowSummary` says the paths). */
export function actionSummary(doc: AnyAutomationDoc, n: Names): string {
    return capFirst(flattenActions(doc).map(x => actionWords(x.action, n)).join(', then '));
}

/** "Runs on Cipherline's servers": every automation here is server-run (metadata only). */
export const RUNS_ON_SERVER = i18n.msg("Runs on Cipherline's servers");

// ── Request bodies ──────────────────────────────────────────────────────────────────────────────────

export const createBody = <D extends AnyAutomationDoc>(doc: D) => ({ automation: doc });
/** "Turn on" from Test only (and on / off through a save): the SAME document with a new mode, saved against the version we saw. */
export const setModeBody = <D extends AnyAutomationDoc>(row: { automation: D; version: number }, mode: 'on' | 'test') => ({ automation: { ...row.automation, mode, enabled: true } as D, expected_version: row.version });
export const setEnabledBody = <D extends AnyAutomationDoc>(row: { automation: D; version: number }, enabled: boolean) => ({ automation: { ...row.automation, enabled } as D, expected_version: row.version });
export const simulateBody = (doc: AnyAutomationDoc) => ({ automation: doc });
/** "Try it on a member": which trigger, as whom, in which channel and at what time. The API decides everything and writes nothing. */
export interface TryInput { trigger_kind: string; user_id?: string; channel_id?: string; at?: string }
export const tryBody = (doc: AnyAutomationDoc, t: TryInput) => ({ automation: doc, try: t });
/** An older API refuses the `try` field outright (400 "property try should not exist"): that means "not available yet", not an error. */
export function tryUnsupported(e: unknown): boolean {
    const r = (e as { response?: { status?: number; data?: { message?: unknown } } })?.response;
    if (r?.status !== 400) return false;
    const m = r.data?.message;
    const text = Array.isArray(m) ? m.join(' ') : typeof m === 'string' ? m : '';
    return /\btry\b/.test(text) && /should not exist/.test(text);
}

// ── Simulate, in words ──────────────────────────────────────────────────────────────────────────────

/** What one trigger's estimate says (the same fields a one-trigger answer carries at the top). */
export interface SimulateEstimate {
    trigger?: string; next_runs?: string[]; tz?: string; would_affect?: number; capped?: boolean; joins_last_7_days?: number; would_match?: number; note?: string; sample_user_ids?: string[];
}
/** "Try it on a member": whether the gate held, which way each If went (by path) and the actions that would run, by global index. */
export interface TryPlan {
    trigger_kind?: string; gate?: boolean;
    /** When the gate failed: the ONE part of "Only if" that did not hold (ids and numbers; words come from `conditionWords`). */
    stopped_by?: Record<string, string | number | boolean>;
    branches?: Array<{ path: string; took: 'then' | 'else' | 'neither'; stopped_by?: Record<string, string | number | boolean> }>;
    actions?: Array<{ index: number; path: string; type: string; delay_s?: number }>;
}
export interface SimulateResult extends SimulateEstimate {
    dry_run?: boolean; problems?: Array<{ path?: string; code?: string; message: string }>; actions?: string[];
    /** One per trigger, from a newer API. An older API leaves it out: the fields above are shown as before. */
    estimates?: SimulateEstimate[];
    /** Only when the request carried `try` and the API knows it. */
    plan?: TryPlan;
}
/** One run time shown in the VIEWER's time zone (the one on their clock), with the zone named. `tz` is the schedule's own zone and is ignored: a time is shown where the reader is. */
export function formatRunTime(iso: string, _tz?: string, zoneOverride?: string): string {
    const d = new Date(iso);
    if (!Number.isFinite(d.getTime())) return iso;
    const zone = zoneOverride || viewerZone();
    const shape = { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' } as const;
    // The clock goes through the shared formatter so the person's 12 / 24 hour choice applies.
    try { return `${formatDateTime(d, 'en-US', { ...shape, timeZone: zone })} (${zone})`; }
    catch { return i18n.t('{d} (UTC)', { d: formatDateTime(d, 'en-US', { ...shape, timeZone: 'UTC' }) }); }
}
export function simulateWords(r: SimulateResult): { ok: boolean; lines: string[] } {
    const problems = Array.isArray(r.problems) ? r.problems : [];
    if (problems.length) return { ok: false, lines: problems.map(p => (p.code && CODE_WORD[p.code]) || p.message) };
    const lines: string[] = [];
    if (typeof r.joins_last_7_days === 'number') lines.push(i18n.t('{joins_last_7_days, plural, one {In the last 7 days # person joined; {count} would have matched.} other {In the last 7 days # people joined; {count} would have matched.}}', { count: r.would_match ?? 0, joins_last_7_days: r.joins_last_7_days }));
    if (typeof r.would_affect === 'number') lines.push((r.capped ? i18n.t('{would_affect, plural, one {It would change #+ member right now.} other {It would change #+ members right now.}}', { would_affect: r.would_affect }) : i18n.t('{would_affect, plural, one {It would change # member right now.} other {It would change # members right now.}}', { would_affect: r.would_affect })));
    if (r.next_runs?.length) lines.push(i18n.t('Next runs: {map}.', { map: r.next_runs.slice(0, 3).map(d => formatRunTime(d, r.tz)).join('; ') }));
    if (r.note) lines.push(r.note);
    if (!lines.length) lines.push(i18n.t('Nothing in it stops it from running.'));
    return { ok: true, lines };
}

// ── Run log ─────────────────────────────────────────────────────────────────────────────────────────

export const OUTCOME_WORD: Record<string, string> = { get done() { return i18n.t('Done'); }, get skipped() { return i18n.t('Skipped'); }, get paused() { return i18n.t('Paused'); }, get capped() { return i18n.t('Held back'); }, get failed() { return i18n.t('Failed'); }, get dry_run() { return i18n.t('Test only'); } };
export const outcomeTone = (o: string): 'on' | 'test' | 'attention' | 'off' => (o === 'done' ? 'on' : o === 'dry_run' ? 'test' : o === 'failed' || o === 'paused' || o === 'capped' ? 'attention' : 'off');

const RUN_ERROR_WORD: Record<string, string> = {
    get ROLE_DANGEROUS() { return i18n.t('The role carries a powerful permission, so it can never be handed out automatically.'); },
    get ROLE_ABOVE_EDITOR() { return i18n.t('The role is above the person who set this up.'); },
    get ROLE_NOT_FOUND() { return i18n.t('The role no longer exists.'); },
    get CHANNEL_NOT_FOUND() { return i18n.t('The channel no longer exists.'); },
    get NO_MEMBER() { return i18n.t('The member had already left.'); },
    get AUTHORITY() { return i18n.t('The person who set this up can no longer do this.'); },
    get RATE_CAP() { return i18n.t('Too many actions in a minute, so this one was held back.'); },
    get PROTECTED() { return i18n.t('The member is protected from automatic actions.'); },
    get PROTECTED_ROLE() { return i18n.t('The member is protected from automatic actions.'); },
    get MEMBER_GONE() { return i18n.t('The member had already left.'); },
    get ALREADY() { return i18n.t('It had already been done.'); },
    get APP_TRIGGER_CAP() { return i18n.t('This person set it off too many times in an hour, so the rest were held back.'); },
    get SELF_REVIEW() { return i18n.t('Nobody gets a role for approving their own form.'); },
    get REVIEWER_LACKS_PERMISSION() { return i18n.t('The person who reviewed it may not do this by hand, so nothing was done.'); },
    get RATE_WAIT() { return i18n.t('Waiting for its turn: the server is doing a lot at once. It will run shortly.'); },
    get TARGET_NOT_MEMBER() { return i18n.t('The member had already left.'); },
    get EMAIL_OFF() { return i18n.t('Automation email is not switched on yet.'); },
    get EMAIL_NOTE() { return i18n.t('The note is not allowed in an email. Edit it.'); },
    get EMAIL_SERVER_NAME() { return i18n.t('A server whose name looks like a link or like an official account cannot send email.'); },
    get EMAIL_REPORTED() { return i18n.t('Email from this server is stopped because recipients reported it.'); },
    get EMAIL_NOT_ALLOWED() { return i18n.t('This app is not allowed to send email.'); },
    get EMAIL_NOT_OPTED_IN() { return i18n.t('No email: they did not ask for it in this app.'); },
    get EMAIL_UNCONFIRMED() { return i18n.t('No email: their address is not confirmed.'); },
    get EMAIL_STOPPED() { return i18n.t('No email: that address asked to stop.'); },
    get EMAIL_CAP() { return i18n.t('No email: the sending limit was reached.'); },
    get EMAIL_ALREADY_SENT() { return i18n.t('That email had already been queued.'); },
    get EMAIL_NO_RECIPIENT() { return i18n.t('Nobody to email: add yourself or a confirmed address.'); },
};
/** The words for a run-log code this app knows, or null for a code it has never seen. */
export const knownRunErrorWords = (code: string | null): string | null => (code ? (RUN_ERROR_WORD[code] ?? CODE_WORD[code] ?? null) : null);
export const runErrorWords = (code: string | null): string | null => (code ? (knownRunErrorWords(code) ?? i18n.t('It did not finish. Open the audit log for details.')) : null);

const ACTION_WORD: Record<string, string> = {
    get add_role() { return i18n.t('give a role'); }, get remove_role() { return i18n.t('take a role away'); }, get send_notice() { return i18n.t('send a notice'); }, get post_scheduled_message() { return i18n.t('post a saved message'); }, get timeout() { return i18n.t('time out'); },
    get send_email() { return i18n.t('send an email'); }, kick: 'kick', ban: 'ban', get alert_mods() { return i18n.t('tell the mods'); }, get lock_channel() { return i18n.t('lock a channel'); }, get unlock_channel() { return i18n.t('unlock a channel'); }, get slowmode() { return i18n.t('set slowmode'); },
};
export const runActionWord = (a: string): string => ACTION_WORD[a] ?? a.replace(/_/g, ' ');

const RUN_TRIGGER_WORD: Record<string, string> = {
    get member_joined() { return i18n.t('after someone joined'); }, get member_verified() { return i18n.t('after someone passed the join checks'); }, get rules_accepted() { return i18n.t('after someone accepted the rules'); },
    get role_added() { return i18n.t('after someone got a role'); }, get role_removed() { return i18n.t('after someone lost a role'); }, get warn_count_reached() { return i18n.t('after warnings added up'); }, get voice_joined() { return i18n.t('after someone joined voice'); },
    get call_started() { return i18n.t('after a call started'); }, get schedule() { return i18n.t('on its schedule'); }, get report_filed() { return i18n.t('after a report was filed'); }, get activity_threshold() { return i18n.t('after someone reached an activity level'); },
    get app_submission() { return i18n.t('after a form was sent'); }, get app_submission_approved() { return i18n.t('after a form was approved'); }, get app_submission_rejected() { return i18n.t('after a form was rejected'); },
    get app_verification_passed() { return i18n.t('after someone passed an app\'s check'); }, get app_verification_failed() { return i18n.t('after someone failed an app\'s check'); },
};
/** Which trigger started a run, in words ("after someone joined"); null for anything else, so a raw kind or "multi" is never shown. */
export const runTriggerWords = (kind: string | null | undefined): string | null => (kind ? RUN_TRIGGER_WORD[kind] ?? null : null);

/** Keyset paging: the cursor is the `at` of the last row; a short page is the end. */
export function nextCursor(page: readonly RunRow[], limit = RUNS_PAGE): string | null {
    return page.length >= limit ? page[page.length - 1].at : null;
}
export function mergeRuns(current: readonly RunRow[], incoming: readonly RunRow[]): RunRow[] {
    const seen = new Set(current.map(r => r.id));
    return [...current, ...incoming.filter(r => !seen.has(r.id))];
}
/** A live refresh keeps older pages: new rows go first, then what we had. */
export function mergeFirstRuns(current: readonly RunRow[], first: readonly RunRow[]): RunRow[] {
    const ids = new Set(first.map(r => r.id));
    return [...first, ...current.filter(r => !ids.has(r.id))];
}

// ── One error map ───────────────────────────────────────────────────────────────────────────────────

export type AutoErrKind = 'pending' | 'forbidden' | 'stale' | 'cap' | 'invalid' | 'rate' | 'not_found' | 'other';
export interface AutoError { kind: AutoErrKind; message: string; code: string }
interface ErrShape { response?: { status?: number; data?: { code?: string; message?: string | string[]; errors?: Array<{ code?: string; message?: string }> } } }

const CODE_WORD: Record<string, string> = {
    get MIGRATION_PENDING() { return i18n.t('Automations aren\'t switched on for this server yet. Nothing was saved.'); },
    get CONTENT_TRIGGER_NOT_SERVER_SIDE() { return i18n.t('That rule needs to read messages, which only members\' devices can do. Add it under Rules & filters instead.'); },
    get STALE_VERSION() { return i18n.t('Another moderator changed this first. The list has been refreshed; try again.'); },
    get AUTOMATION_CAP() { return i18n.t('This server already has the most automations it can have. Delete one first.'); },
    get SCHEDULE_CAP() { return i18n.t('This server already has the most schedules it can have.'); },
    get ROLE_DANGEROUS() { return i18n.t('That role carries a powerful permission (administrator, manage server, roles or channels, kick or ban). Automations can never hand it out.'); },
    get ROLE_ABOVE_EDITOR() { return i18n.t('That role is at or above your highest role, so you cannot automate it.'); },
    get ROLE_NOT_FOUND() { return i18n.t('That role no longer exists in this server.'); },
    get ROLE_IS_EVERYONE() { return i18n.t('@everyone is given to everybody already.'); },
    get CHANNEL_NOT_FOUND() { return i18n.t('That channel no longer exists in this server.'); },
    get ROLE_CYCLE() { return i18n.t('These automations would keep giving each other roles in a loop.'); },
    get SELF_LOOP() { return i18n.t('This automation would trigger itself.'); },
    get NO_MEMBER() { return i18n.t('This trigger has nobody to act on.'); },
    get ADD_AND_REMOVE_SAME_ROLE() { return i18n.t('The same role is both given and taken away.'); },
    get VOICE_LINKED_TRIGGER() { return i18n.t('A voice-linked role only works with the “Someone joins voice” trigger.'); },
    get VOICE_LINKED_EXPIRY() { return i18n.t('A voice-linked role goes away when they leave voice, so it cannot also run out after some days.'); },
    get VOICE_LINKED_DELAY() { return i18n.t('A voice-linked role is given right away, so it cannot wait first.'); },
    get ROLE_TOUCHES_VIEW_CHANNEL() { return i18n.t('That role changes who can see a channel, so it cannot be tied to voice. Pick a role that does not.'); },
    get CHANNEL_KIND() { return i18n.t('That kind of channel cannot be used here. Pick a text channel.'); },
    get CHANNEL_COND() { return i18n.t('A channel condition only works with the voice and call triggers.'); },
    get CATEGORY_MISMATCH() { return i18n.t('That group does not fit this trigger. Pick another group.'); },
    get SCHEDULE() { return i18n.t('That schedule is not valid, or it would run more than once an hour.'); },
    get NAME() { return i18n.t('Give it a name.'); },
    get ROLE_ID() { return i18n.t('Pick a role.'); },
    get CHANNEL_ID() { return i18n.t('Pick a channel.'); },
    get COUNT() { return i18n.t('Pick a number of warnings from 1 to 50.'); },
    get DAYS() { return i18n.t('Pick a number of days from 0 to 36,500.'); },
    get DELAY() { return i18n.t('A wait can be from 1 second to 28 days.'); },
    get EXPIRES() { return i18n.t('A role can last from 1 day to 365 days.'); },
    get AT() { return i18n.t('Pick a level of at least 1.'); },
    get TRIGGER() { return i18n.t('Pick what starts it.'); },
    get ACTIONS() { return i18n.t('Add at least one thing for it to do (up to 5).'); },
    get CONDITIONS() { return i18n.t('An automation can have at most 5 conditions.'); },
    get METRIC() { return i18n.t('Pick what is counted: messages, hours in voice or active days.'); },
    get NOTICE_KIND() { return i18n.t('Pick the kind of notice.'); },
    get SCHEDULED_ID() { return i18n.t('Pick the scheduled message to post.'); },
    get TEMPLATE() { return i18n.t('The notice template id must be short letters and numbers.'); },
    get NOTICE_NO_TEXT() { return i18n.t('Write the notice message first, or pick another kind of notice.'); },
    get INCLUDE_RETURNING() { return i18n.t('Choose whether returning members are included.'); },
    get RATE_CAP() { return i18n.t('It ran too often (more than 60 actions a minute across the server), so it was paused. Check what it does, then resume it.'); },
    // Automations v2: several triggers, condition groups, If steps.
    get TRIGGERS() { return i18n.t('Pick from 1 to 5 things that start it.'); },
    get DUPLICATE_TRIGGER() { return i18n.t('This trigger is in the list twice. Remove one.'); },
    get ONE_SCHEDULE() { return i18n.t('An automation can have only one schedule. Put the times in one schedule, or make a second automation.'); },
    get TIME() { return i18n.t('Pick a time, like 9:30.'); },
    get TIME_EMPTY() { return i18n.t('The start and the end are the same time, so this window never happens.'); },
    get TZ() { return i18n.t('Pick a time zone.'); },
    get DAYS_OF_WEEK() { return i18n.t('Pick at least one day.'); },
    get TRIGGER_IS() { return i18n.t('Pick at least one trigger.'); },
    get TRIGGER_IS_NOT_A_TRIGGER() { return i18n.t('That trigger is no longer in the When list. Pick another one, or remove this check.'); },
    get UNREACHABLE() { return i18n.t('This can never happen: none of the triggers can get here.'); },
    get GROUP_DEPTH() { return i18n.t('Groups can only go three levels deep.'); },
    get GROUP_EMPTY() { return i18n.t('Add a condition here, or remove it.'); },
    get BRANCH_DEPTH() { return i18n.t('An If can sit inside one other If, not deeper.'); },
    get IFS() { return i18n.t('An automation can have up to 5 If steps.'); },
    get STEPS() { return i18n.t('Add at least one step here (up to 10).'); },
    get TRY_TRIGGER_NOT_IN_AUTOMATION() { return i18n.t('That trigger is not in this automation any more. Pick one from the When list.'); },
    get TRY_USER_NOT_MEMBER() { return i18n.t('That person is not a member of this server any more. Pick someone else.'); },
    get TRY_AT() { return i18n.t('Pick a date and time, or leave it empty for now.'); },
    get SCHEMA() { return i18n.t('This server does not understand several triggers or If steps yet. Keep it to one trigger and no If, or save again after the server is updated.'); },
    get APP_NOT_FOUND() { return i18n.t('That app is not on this server any more.'); },
    get APP_NOT_ALLOWED() { return i18n.t('That app was not allowed to start automations.'); },
    get APP_NO_EMAIL() { return i18n.t('That app was not allowed to send email.'); },
    get APP_EMAIL_OFF() { return i18n.t('Saved. Email is not switched on yet, so no email will go out until it is.'); },
    get EMAIL_SERVER_NAME() { return i18n.t('Saved. This server\'s name looks like a link or an official account, so no email will go out under it.'); },
    get EMAIL_APP_ONLY() { return i18n.t('Email can only be sent when something happens in an app.'); },
    get EMAIL_MEMBER_NOT_YOU() { return i18n.t('You can only add yourself. Other managers add themselves.'); },
    get EMAIL_MEMBER_GONE() { return i18n.t('Someone on the email list is not a manager here any more. Remove them.'); },
    get EMAIL_ADDRESS_NOT_FOUND() { return i18n.t('An address on the list was removed. Pick the addresses again.'); },
    get EMAIL_NOBODY() { return i18n.t('Add yourself or a confirmed address to email.'); },
    get BOX() { return i18n.t('This needs the name of one of the app\'s forms.'); },
    get INSTALL_ID() { return i18n.t('This needs an app on this server.'); },
    get ACTIVITY_COUNTING_OFF() { return i18n.t('Activity counting is off, so this will not run until you turn it on.'); },
    get NO_MOD_LOG_CHANNEL() { return i18n.t('Create or choose a mod-log channel first.'); },
};
/** The plain sentence for any API, validator or run-log code, or null when we have none. */
export const codeWords = (code: string | null | undefined): string | null => (code ? (CODE_WORD[code] ?? null) : null);

/** Branch on `code`, then on the first listed problem, then on the status. The server's own sentence is used when it has one. */
export function mapAutomationError(e: unknown, fallback = 'That did not work. Check your connection and try again.'): AutoError {
    const r = (e as ErrShape)?.response;
    const code = typeof r?.data?.code === 'string' ? r.data.code : '';
    const raw = typeof r?.data?.message === 'string' ? r.data.message : '';
    const first = Array.isArray(r?.data?.errors) ? r!.data!.errors![0] : undefined;
    if (code === 'MIGRATION_PENDING') return { kind: 'pending', code, message: CODE_WORD.MIGRATION_PENDING };
    if (code === 'STALE_VERSION') return { kind: 'stale', code, message: CODE_WORD.STALE_VERSION };
    // Someone saved a v2 form of it since we loaded the list (so we sent its old simple form): the same as a stale version. Reloading picks up
    // the v2 row, and the next save sends v2.
    if (code === 'AUTOMATION_NEWER_FORMAT') return { kind: 'stale', code, message: CODE_WORD.STALE_VERSION };
    if (code === 'AUTOMATION_CAP' || code === 'SCHEDULE_CAP') return { kind: 'cap', code, message: CODE_WORD[code] };
    if (code === 'CONTENT_TRIGGER_NOT_SERVER_SIDE') return { kind: 'invalid', code, message: CODE_WORD[code] };
    const problemCode = first?.code ?? code;
    if (problemCode && CODE_WORD[problemCode]) return { kind: 'invalid', code: problemCode, message: first?.message || CODE_WORD[problemCode] };
    if (r?.status === 429) return { kind: 'rate', code: 'RATE', message: i18n.t('Slow down a little. Try again in a minute.') };
    if (r?.status === 404) return { kind: 'not_found', code: 'NOT_FOUND', message: i18n.t('That automation no longer exists. The list has been refreshed.') };
    if (r?.status === 403) return { kind: 'forbidden', code: code || 'FORBIDDEN', message: raw || i18n.t('You do not have permission to manage automations on this server.') };
    if (first?.message) return { kind: 'invalid', code: problemCode, message: first.message };
    if (r?.status === 400) return { kind: 'invalid', code: code || 'INVALID', message: raw && raw !== 'Invalid automation' ? raw : i18n.t('The server did not accept that automation.') };
    return { kind: 'other', code: code || 'OTHER', message: raw || fallback };
}
