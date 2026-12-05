/**
 * Automations page logic (docs/plans/mod-automations-api.md section 3, SPEC 5.14): plain-language summaries of a stored
 * automation, status words, request bodies,
 * the run-log words and ONE error map for every automation call. Pure (no React, no I/O): unit-tested in automationsModel.test.ts.
 * The server never reads message content; everything here is metadata (joins, roles, warns, reports).
 */
import {
    Permissions, automationTriggers, flattenActions, hasPermission, roleIsDangerousForAutomation,
    type AnyAutomationDoc, type AutomationAction, type AutomationTrigger,
} from '@cipherline/shared';
import { formatDateTime } from '../../../utils/a11y/timeFormat';
import { cronPhrase, viewerZone } from './cronWords';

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
export const VIEW_ONLY_NOTE = 'View only. You can see what each automation does and what it did. Only people who manage the server can add, change, pause or delete automations.';

// ── Status ──────────────────────────────────────────────────────────────────────────────────────────

export type AutomationStatus = 'on' | 'test' | 'paused' | 'off';
export const STATUS_WORD: Record<AutomationStatus, string> = { on: 'On', test: 'Test only', paused: 'Paused', off: 'Off' };

export function statusOf(a: Pick<AutomationRowView, 'enabled' | 'mode' | 'paused_reason'>): AutomationStatus {
    if (a.paused_reason) return 'paused';
    if (!a.enabled) return 'off';
    return a.mode === 'test' ? 'test' : 'on';
}
/** The toggle is "running" for On and Test only; Paused and Off are off. */
export const isRunning = (a: Pick<AutomationRowView, 'enabled' | 'mode' | 'paused_reason'>): boolean => { const s = statusOf(a); return s === 'on' || s === 'test'; };

const PAUSE_WORD: Record<string, string> = {
    MANUAL: 'Paused by hand. Turn it back on when you are ready.',
    AUTHORITY: 'Paused because the person who last edited it can no longer do what it does.',
    EDITOR_LEFT: 'Paused because the person who last edited it left.',
    EDITOR_LOST_AUTHORITY: 'Paused because the person who last edited it can no longer do what it does.',
    EDITOR_GONE: 'Paused because the person who last edited it left.',
    RATE_CAP: 'Paused because it ran too many actions in a minute.',
};
/** A moderator's view-only page cannot turn anything back on, so its pause line stops before saying to. */
const PAUSE_WORD_VIEW_ONLY: Record<string, string> = { MANUAL: 'Paused by hand.' };
export const pausedWhy = (reason: string | null, viewOnly = false): string | null => {
    if (!reason) return null;
    if (viewOnly) return PAUSE_WORD_VIEW_ONLY[reason] ?? PAUSE_WORD[reason] ?? 'Paused.';
    return PAUSE_WORD[reason] ?? 'Paused. Turn it back on to check it again.';
};

// ── Plain-language summaries ────────────────────────────────────────────────────────────────────────

export interface Names { role: (id: string) => string; channel: (id: string) => string }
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
    if (!ts.length) return 'When something happens';
    const first = triggerWords(ts[0], n);
    return ts.length === 1 ? first : `${first}, or ${ts.length - 1} other thing${ts.length === 2 ? '' : 's'}`;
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
        default: return 'When something happens';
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
        case 'timeout': return `${wait}time out for ${secs(a.seconds)}`;
        case 'kick': return `${wait}kick`;
        case 'ban': return `${wait}ban${a.duration_s ? ` for ${secs(a.duration_s)}` : ''}`;
        case 'alert_mods': return `${wait}tell the moderators`;
        case 'lock_channel': return `${wait}lock ${n.channel(a.channel_id)}`;
        case 'unlock_channel': return `${wait}unlock ${n.channel(a.channel_id)}`;
        case 'slowmode': return `${wait}${a.seconds ? `set slowmode to ${secs(a.seconds)} in` : 'turn slowmode off in'} ${n.channel(a.channel_id)}`;
        default: return `${wait}do something`;
    }
}
export const capFirst = (s: string): string => s.charAt(0).toUpperCase() + s.slice(1);
/** Every action in order (for a v2 document, every path flattened; the builder's `rowSummary` says the paths). */
export function actionSummary(doc: AnyAutomationDoc, n: Names): string {
    return capFirst(flattenActions(doc).map(x => actionWords(x.action, n)).join(', then '));
}

/** "Runs on Cipherline's servers": every automation here is server-run (metadata only). */
export const RUNS_ON_SERVER = "Runs on Cipherline's servers";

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
    catch { return `${formatDateTime(d, 'en-US', { ...shape, timeZone: 'UTC' })} (UTC)`; }
}
export function simulateWords(r: SimulateResult): { ok: boolean; lines: string[] } {
    const problems = Array.isArray(r.problems) ? r.problems : [];
    if (problems.length) return { ok: false, lines: problems.map(p => (p.code && CODE_WORD[p.code]) || p.message) };
    const lines: string[] = [];
    if (typeof r.joins_last_7_days === 'number') lines.push(`In the last 7 days ${r.joins_last_7_days} ${r.joins_last_7_days === 1 ? 'person' : 'people'} joined; ${r.would_match ?? 0} would have matched.`);
    if (typeof r.would_affect === 'number') lines.push(`It would change ${r.would_affect}${r.capped ? '+' : ''} ${r.would_affect === 1 ? 'member' : 'members'} right now.`);
    if (r.next_runs?.length) lines.push(`Next runs: ${r.next_runs.slice(0, 3).map(d => formatRunTime(d, r.tz)).join('; ')}.`);
    if (r.note) lines.push(r.note);
    if (!lines.length) lines.push('Nothing in it stops it from running.');
    return { ok: true, lines };
}

// ── Run log ─────────────────────────────────────────────────────────────────────────────────────────

export const OUTCOME_WORD: Record<string, string> = { done: 'Done', skipped: 'Skipped', paused: 'Paused', capped: 'Held back', failed: 'Failed', dry_run: 'Test only' };
export const outcomeTone = (o: string): 'on' | 'test' | 'attention' | 'off' => (o === 'done' ? 'on' : o === 'dry_run' ? 'test' : o === 'failed' || o === 'paused' || o === 'capped' ? 'attention' : 'off');

const RUN_ERROR_WORD: Record<string, string> = {
    ROLE_DANGEROUS: 'The role carries a powerful permission, so it can never be handed out automatically.',
    ROLE_ABOVE_EDITOR: 'The role is above the person who set this up.',
    ROLE_NOT_FOUND: 'The role no longer exists.',
    CHANNEL_NOT_FOUND: 'The channel no longer exists.',
    NO_MEMBER: 'The member had already left.',
    AUTHORITY: 'The person who set this up can no longer do this.',
    RATE_CAP: 'Too many actions in a minute, so this one was held back.',
    PROTECTED: 'The member is protected from automatic actions.',
    PROTECTED_ROLE: 'The member is protected from automatic actions.',
    MEMBER_GONE: 'The member had already left.',
    ALREADY: 'It had already been done.',
};
/** The words for a run-log code this app knows, or null for a code it has never seen. */
export const knownRunErrorWords = (code: string | null): string | null => (code ? (RUN_ERROR_WORD[code] ?? CODE_WORD[code] ?? null) : null);
export const runErrorWords = (code: string | null): string | null => (code ? (knownRunErrorWords(code) ?? 'It did not finish. Open the audit log for details.') : null);

const ACTION_WORD: Record<string, string> = {
    add_role: 'give a role', remove_role: 'take a role away', send_notice: 'send a notice', post_scheduled_message: 'post a saved message', timeout: 'time out',
    kick: 'kick', ban: 'ban', alert_mods: 'tell the mods', lock_channel: 'lock a channel', unlock_channel: 'unlock a channel', slowmode: 'set slowmode',
};
export const runActionWord = (a: string): string => ACTION_WORD[a] ?? a.replace(/_/g, ' ');

const RUN_TRIGGER_WORD: Record<string, string> = {
    member_joined: 'after someone joined', member_verified: 'after someone passed the join checks', rules_accepted: 'after someone accepted the rules',
    role_added: 'after someone got a role', role_removed: 'after someone lost a role', warn_count_reached: 'after warnings added up', voice_joined: 'after someone joined voice',
    call_started: 'after a call started', schedule: 'on its schedule', report_filed: 'after a report was filed', activity_threshold: 'after someone reached an activity level',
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
    MIGRATION_PENDING: "Automations aren't switched on for this server yet. Nothing was saved.",
    CONTENT_TRIGGER_NOT_SERVER_SIDE: "That rule needs to read messages, which only members' devices can do. Add it under Rules & filters instead.",
    STALE_VERSION: 'Another moderator changed this first. The list has been refreshed; try again.',
    AUTOMATION_CAP: 'This server already has the most automations it can have. Delete one first.',
    SCHEDULE_CAP: 'This server already has the most schedules it can have.',
    ROLE_DANGEROUS: 'That role carries a powerful permission (administrator, manage server, roles or channels, kick or ban). Automations can never hand it out.',
    ROLE_ABOVE_EDITOR: 'That role is at or above your highest role, so you cannot automate it.',
    ROLE_NOT_FOUND: 'That role no longer exists in this server.',
    ROLE_IS_EVERYONE: '@everyone is given to everybody already.',
    CHANNEL_NOT_FOUND: 'That channel no longer exists in this server.',
    ROLE_CYCLE: 'These automations would keep giving each other roles in a loop.',
    SELF_LOOP: 'This automation would trigger itself.',
    NO_MEMBER: 'This trigger has nobody to act on.',
    ADD_AND_REMOVE_SAME_ROLE: 'The same role is both given and taken away.',
    VOICE_LINKED_TRIGGER: 'A voice-linked role only works with the “Someone joins voice” trigger.',
    VOICE_LINKED_EXPIRY: 'A voice-linked role goes away when they leave voice, so it cannot also run out after some days.',
    VOICE_LINKED_DELAY: 'A voice-linked role is given right away, so it cannot wait first.',
    ROLE_TOUCHES_VIEW_CHANNEL: 'That role changes who can see a channel, so it cannot be tied to voice. Pick a role that does not.',
    CHANNEL_KIND: 'That kind of channel cannot be used here. Pick a text channel.',
    CHANNEL_COND: 'A channel condition only works with the voice and call triggers.',
    CATEGORY_MISMATCH: 'That group does not fit this trigger. Pick another group.',
    SCHEDULE: 'That schedule is not valid, or it would run more than once an hour.',
    NAME: 'Give it a name.',
    ROLE_ID: 'Pick a role.',
    CHANNEL_ID: 'Pick a channel.',
    COUNT: 'Pick a number of warnings from 1 to 50.',
    DAYS: 'Pick a number of days from 0 to 36,500.',
    DELAY: 'A wait can be from 1 second to 28 days.',
    EXPIRES: 'A role can last from 1 day to 365 days.',
    AT: 'Pick a level of at least 1.',
    TRIGGER: 'Pick what starts it.',
    ACTIONS: 'Add at least one thing for it to do (up to 5).',
    CONDITIONS: 'An automation can have at most 5 conditions.',
    METRIC: 'Pick what is counted: messages, hours in voice or active days.',
    NOTICE_KIND: 'Pick the kind of notice.',
    SCHEDULED_ID: 'Pick the scheduled message to post.',
    TEMPLATE: 'The notice template id must be short letters and numbers.',
    NOTICE_NO_TEXT: 'Write the notice message first, or pick another kind of notice.',
    INCLUDE_RETURNING: 'Choose whether returning members are included.',
    RATE_CAP: 'It ran too often (more than 60 actions a minute across the server), so it was paused. Check what it does, then resume it.',
    // Automations v2: several triggers, condition groups, If steps.
    TRIGGERS: 'Pick from 1 to 5 things that start it.',
    DUPLICATE_TRIGGER: 'This trigger is in the list twice. Remove one.',
    ONE_SCHEDULE: 'An automation can have only one schedule. Put the times in one schedule, or make a second automation.',
    TIME: 'Pick a time, like 9:30.',
    TIME_EMPTY: 'The start and the end are the same time, so this window never happens.',
    TZ: 'Pick a time zone.',
    DAYS_OF_WEEK: 'Pick at least one day.',
    TRIGGER_IS: 'Pick at least one trigger.',
    TRIGGER_IS_NOT_A_TRIGGER: 'That trigger is no longer in the When list. Pick another one, or remove this check.',
    UNREACHABLE: 'This can never happen: none of the triggers can get here.',
    GROUP_DEPTH: 'Groups can only go three levels deep.',
    GROUP_EMPTY: 'Add a condition here, or remove it.',
    BRANCH_DEPTH: 'An If can sit inside one other If, not deeper.',
    IFS: 'An automation can have up to 5 If steps.',
    STEPS: 'Add at least one step here (up to 10).',
    TRY_TRIGGER_NOT_IN_AUTOMATION: 'That trigger is not in this automation any more. Pick one from the When list.',
    TRY_USER_NOT_MEMBER: 'That person is not a member of this server any more. Pick someone else.',
    TRY_AT: 'Pick a date and time, or leave it empty for now.',
    SCHEMA: 'This server does not understand several triggers or If steps yet. Keep it to one trigger and no If, or save again after the server is updated.',
    ACTIVITY_COUNTING_OFF: 'Activity counting is off, so this will not run until you turn it on.',
    NO_MOD_LOG_CHANNEL: 'Create or choose a mod-log channel first.',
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
    if (r?.status === 429) return { kind: 'rate', code: 'RATE', message: 'Slow down a little. Try again in a minute.' };
    if (r?.status === 404) return { kind: 'not_found', code: 'NOT_FOUND', message: 'That automation no longer exists. The list has been refreshed.' };
    if (r?.status === 403) return { kind: 'forbidden', code: code || 'FORBIDDEN', message: raw || 'You do not have permission to manage automations on this server.' };
    if (first?.message) return { kind: 'invalid', code: problemCode, message: first.message };
    if (r?.status === 400) return { kind: 'invalid', code: code || 'INVALID', message: raw && raw !== 'Invalid automation' ? raw : 'The server did not accept that automation.' };
    return { kind: 'other', code: code || 'OTHER', message: raw || fallback };
}
