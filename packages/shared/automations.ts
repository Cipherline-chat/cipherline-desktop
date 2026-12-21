// Server Automations: the When / If / Then document that the SERVER runs (moderation suite, plan section 6).
//
// ONE schema for API and clients. The API validates every document with `validateAutomation` before it is stored and again
// before it is run; the desktop and phone builders use the same function so a document the UI offers is a document the API
// accepts. Pure TypeScript, no dependencies, safe in the website bundle.
//
// THE BOUNDARY (plan 6.1): an automation here runs on OUR server, so its trigger and its actions must be METADATA the server
// already has: joins, roles, warns, voice presence, counts, time. A trigger that needs message CONTENT (a keyword, a link, an
// auto-reply match) is a device-run rule in the signed rule set (`cipherline.ruleset/v1`, packages/shared/moderation/rules.ts):
// it is refused here with CONTENT_TRIGGER_NOT_SERVER_SIDE, never stored, never evaluated by the server.
//
// Backward compatibility: this file is purely ADDITIVE (new exports only). Nothing a shipped client already imports changed.

import { Permissions } from './permissions';
import { APP_BOX_RE, APP_CHECK_WHYS, APP_DOOR_RE, APP_EMAIL_LIMITS, appEmailNoteProblem, isAppTriggerKind, isBoxTriggerKind, type AppCheckWhy } from './app-automations';

export const AUTOMATION_SCHEMA = 'cipherline.automation/v1' as const;

// ------------------------------------------------------------------ caps (plan 6.5), one place

export const AUTOMATION_LIMITS = {
    /** Automations per server, all categories. */
    automations: 50,
    /** Schedule-triggered automations (inside the 50). */
    schedules: 20,
    /** Schedules fire at most once per this many seconds. */
    minScheduleIntervalS: 3600,
    /** Scheduled messages waiting to be released, per server. */
    pendingScheduledMessages: 100,
    /** A scheduled message may be at most this far ahead. */
    scheduledMaxAheadDays: 366,
    /** Pre-encrypted occurrences per create/refill call (a recurring series keeps 12 queued). */
    occurrencesPerCall: 12,
    roleMenus: 10,
    roleMenuOptions: 25,
    activityTiers: 20,
    onboardingQuestions: 5,
    onboardingOptionsPerQuestion: 10,
    /** Server-run actions per minute (Redis token bucket) and its burst. */
    actionsPerMinute: 60,
    actionsBurst: 120,
    /** Bulk role backfill: members per minute, as a job. */
    backfillPerMinute: 500,
    /** Delayed actions up to this long. */
    delayMaxDays: 28,
    /** Call pings: one per rule per channel per 15 minutes, 10 per hour per server. */
    callPingCooldownS: 900,
    callPingsPerHourPerServer: 10,
    /** Loop guard: an action caused by an automation carries a cause depth; depth 2 stops. */
    maxCauseDepth: 2,
    conditions: 5,
    actions: 5,
    nameChars: 60,
    /** Execution log retention. */
    runLogDays: 30,
    /** Done jobs are deleted after this. */
    jobRetentionDays: 7,
    /** Temporary roles: at most a year. */
    tempRoleMaxDays: 365,
} as const;

// ------------------------------------------------------------------ roles an automation may NEVER grant (decision 19)

/**
 * No automation may grant (or restore, or hand out through a menu) a role carrying ANY of these bits. The plan names
 * ADMINISTRATOR, MANAGE_SERVER, MANAGE_ROLES, MANAGE_CHANNELS, KICK_MEMBERS, BAN_MEMBERS, MANAGE_SAFETY and
 * MANAGE_AUTOMATIONS. The last two are bits 32 and 34, reserved by the plan and not yet defined in `Permissions`; they are
 * listed here as raw bits so the rule is already correct on the day they land (nobody holds them today, so it costs nothing).
 * Checked at save AND on every run, because a role's bits can change later.
 */
export const RESERVED_MANAGE_SAFETY_BIT = 1n << 32n;
export const RESERVED_VIEW_MOD_INBOX_BIT = 1n << 33n;
export const RESERVED_MANAGE_AUTOMATIONS_BIT = 1n << 34n;

export const AUTOMATION_FORBIDDEN_ROLE_BITS: bigint =
    Permissions.ADMINISTRATOR | Permissions.MANAGE_SERVER | Permissions.MANAGE_ROLES | Permissions.MANAGE_CHANNELS |
    Permissions.KICK_MEMBERS | Permissions.BAN_MEMBERS | RESERVED_MANAGE_SAFETY_BIT | RESERVED_MANAGE_AUTOMATIONS_BIT;

/** True when a role with these permission bits may NOT be granted by an automation, a menu, onboarding or sticky restore. */
export const roleIsDangerousForAutomation = (rolePerms: bigint): boolean => (rolePerms & AUTOMATION_FORBIDDEN_ROLE_BITS) !== 0n;

/**
 * Roles an automation, menu, welcome or onboarding answer MAY grant, but that carry moderator-like powers (owner, 2026-12-19: warn while
 * setting it up, never block). Everyone who gets such a role can act on other members, so the editors say so next to the pick.
 */
export const STAFF_LIKE_ROLE_BITS = {
    manage_messages: Permissions.MANAGE_MESSAGES,
    mute_members: Permissions.MUTE_MEMBERS,
    moderate_call_media: Permissions.MODERATE_CALL_MEDIA,
    manage_call_members: Permissions.MANAGE_CALL_MEMBERS,
    manage_nicknames: Permissions.MANAGE_NICKNAMES,
    view_audit_log: Permissions.VIEW_AUDIT_LOG,
    mention_everyone: Permissions.MENTION_EVERYONE,
    manage_emojis: Permissions.MANAGE_EMOJIS,
    view_mod_inbox: RESERVED_VIEW_MOD_INBOX_BIT,
} as const;
export type StaffPower = keyof typeof STAFF_LIKE_ROLE_BITS;

/** The moderator-like powers a role with these bits carries, in a fixed order (empty for an ordinary role). */
export function staffPowersOf(rolePerms: bigint): StaffPower[] {
    return (Object.keys(STAFF_LIKE_ROLE_BITS) as StaffPower[]).filter(k => (rolePerms & STAFF_LIKE_ROLE_BITS[k]) !== 0n);
}

// ------------------------------------------------------------------ the document

export const AUTOMATION_CATEGORIES = ['protect', 'welcome', 'roles', 'activity', 'schedule', 'notify', 'auto_replies'] as const;
export type AutomationCategory = (typeof AUTOMATION_CATEGORIES)[number];

/** Triggers the SERVER can evaluate (metadata only). */
export const SERVER_TRIGGER_KINDS = [
    'member_joined', 'member_verified', 'rules_accepted', 'role_added', 'role_removed', 'warn_count_reached',
    'voice_joined', 'call_started', 'schedule', 'report_filed', 'activity_threshold',
    // From an app (contract §17): only the API's inbox and verification services fire these, never an app.
    'app_submission', 'app_submission_approved', 'app_submission_rejected', 'app_verification_passed', 'app_verification_failed',
] as const;
export type ServerTriggerKind = (typeof SERVER_TRIGGER_KINDS)[number];

/** Triggers that need message CONTENT. They live in the signed rule set and run on devices: the server refuses them here. */
export const CONTENT_TRIGGER_KINDS = ['message_matches', 'keyword', 'regex', 'link', 'invite_link', 'caps', 'mention_spam', 'auto_reply', 'attachment_type'] as const;

export type AutomationTrigger =
    /** `include_returning`: also run for a member who is coming BACK (rejoined). Default (absent / false): new members only, the same rule as Welcome & roles. */
    | { kind: 'member_joined'; include_returning?: boolean }
    | { kind: 'member_verified'; include_returning?: boolean }
    | { kind: 'rules_accepted' }
    | { kind: 'role_added'; role_id: string }
    | { kind: 'role_removed'; role_id: string }
    | { kind: 'warn_count_reached'; count: number }
    | { kind: 'voice_joined'; channel_id?: string }
    | { kind: 'call_started'; channel_id?: string }
    /** Five-field cron (minute hour day-of-month month day-of-week), evaluated in `tz`. Minimum interval one hour. */
    | { kind: 'schedule'; cron: string; tz: string }
    | { kind: 'report_filed'; category?: string }
    | { kind: 'activity_threshold'; metric: 'messages' | 'voice_hours' | 'active_days'; at: number }
    /** Something was sent into an app's inbox box, or a reviewer approved / rejected it. The member is the one who sent it. */
    | { kind: 'app_submission' | 'app_submission_approved' | 'app_submission_rejected'; install_id: string; box: string }
    /**
     * A verification check the SERVER made. The member is the one who was checked. `door`: only this check of the app (absent: any).
     * `why`: absent = did not pass (too many tries, or staff said no); 'timeout' = no pass in time after joining; 'lost' = a pass ended.
     */
    | { kind: 'app_verification_passed'; install_id: string; door?: string }
    | { kind: 'app_verification_failed'; install_id: string; door?: string; why?: AppCheckWhy };

export type AutomationCondition =
    | { type: 'has_role'; role_id: string }
    | { type: 'lacks_role'; role_id: string }
    | { type: 'account_age_min_days'; days: number }
    | { type: 'member_age_min_days'; days: number }
    | { type: 'member_age_max_days'; days: number }
    /** The event happened in one of these channels (voice_joined, call_started). */
    | { type: 'channel_is'; channel_ids: string[] };

export const NOTICE_KINDS = ['welcome', 'role_added', 'level_up', 'call_ping', 'custom'] as const;
export type NoticeKind = (typeof NOTICE_KINDS)[number];

export type AutomationAction = (
    | {
        type: 'add_role'; role_id: string;
        /** Temporary role: removed by the scheduler after this many days. */
        expires_in_days?: number;
        /** Voice-linked role: given on voice join, taken back on leave. Only under `voice_joined`. */
        while_in_voice?: boolean;
    }
    | { type: 'remove_role'; role_id: string }
    /** `server:automation_notice` to the member. The server sends ids only; the CLIENT renders the text from its own template. */
    | { type: 'send_notice'; kind: NoticeKind; template_id?: string; channel_id?: string; /** Notify the holders of this role instead of the event's member (call pings). */ to_role_id?: string }
    /** Release one pre-encrypted scheduled message now (the author's device encrypted it; the server never sees the text). */
    | { type: 'post_scheduled_message'; scheduled_message_id: string }
    | { type: 'timeout'; seconds: number; reason?: string }
    | { type: 'kick'; reason?: string }
    | { type: 'ban'; reason?: string; duration_s?: number }
    | { type: 'alert_mods'; code?: string }
    | { type: 'lock_channel'; channel_id: string; duration_s?: number; reason?: string }
    | { type: 'unlock_channel'; channel_id: string }
    | { type: 'slowmode'; channel_id: string; seconds: number }
    /**
     * One email from Cipherline's mail service, only under app triggers. `subject`: the person the event is about, at their own
     * confirmed address, if they asked for mail from that app. `team`: managers who added themselves, and outside addresses that
     * confirmed. `body` is the admins' note (see `appEmailNoteProblem`); the email never carries answers or message content.
     */
    | { type: 'send_email'; to: 'subject'; body: string }
    | { type: 'send_email'; to: 'team'; body: string; members?: string[]; addresses?: string[] }
) & {
    /** Delayed action ("wait 10 minutes, then remove the role"): seconds, up to 28 days. */
    delay_s?: number;
};

export interface AutomationDoc {
    schema: typeof AUTOMATION_SCHEMA;
    name: string;
    category: AutomationCategory;
    enabled: boolean;
    /** `test` = dry run: the run log records what WOULD have happened and nothing is changed. */
    mode: 'on' | 'test';
    trigger: AutomationTrigger;
    conditions: AutomationCondition[];
    actions: AutomationAction[];
    /** Hide from the members' Rules panel (device-run Block rules can never be hidden; server-run ones may be). */
    hide_from_panel?: boolean;
}

// ------------------------------------------------------------------ validity table (what a trigger can do)

/** Triggers whose event carries ONE member the actions can act on. */
const MEMBER_TRIGGERS: ReadonlySet<ServerTriggerKind> = new Set([
    'member_joined', 'member_verified', 'rules_accepted', 'role_added', 'role_removed', 'warn_count_reached', 'voice_joined', 'call_started',
    'activity_threshold',
    'app_submission', 'app_submission_approved', 'app_submission_rejected', 'app_verification_passed', 'app_verification_failed',
]);
/** Actions that act ON the member the event is about. */
const MEMBER_ACTIONS: ReadonlySet<string> = new Set(['add_role', 'remove_role', 'send_notice', 'timeout', 'kick', 'ban', 'send_email']);
/** Conditions that read the event's member. */
const MEMBER_CONDITIONS: ReadonlySet<string> = new Set(['has_role', 'lacks_role', 'account_age_min_days', 'member_age_min_days', 'member_age_max_days']);

export const triggerHasMember = (kind: string): boolean => MEMBER_TRIGGERS.has(kind as ServerTriggerKind);

export interface AutomationIssue { path: string; code: string; message: string }
export type AutomationValidation = { ok: true; doc: AutomationDoc } | { ok: false; errors: AutomationIssue[] };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const isInt = (v: unknown, min: number, max: number): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= min && v <= max;
const isId = (v: unknown): v is string => typeof v === 'string' && UUID.test(v);

const KNOWN_KEYS: Record<string, readonly string[]> = {
    member_joined: ['include_returning'], member_verified: ['include_returning'], rules_accepted: [], role_added: ['role_id'], role_removed: ['role_id'], warn_count_reached: ['count'],
    voice_joined: ['channel_id'], call_started: ['channel_id'], schedule: ['cron', 'tz'], report_filed: ['category'], activity_threshold: ['metric', 'at'],
    app_submission: ['install_id', 'box'], app_submission_approved: ['install_id', 'box'], app_submission_rejected: ['install_id', 'box'],
    app_verification_passed: ['install_id', 'door'], app_verification_failed: ['install_id', 'door', 'why'],
};

/**
 * Validate a submitted document. Rejects unknown fields (never silently coerces), content triggers, and every impossible
 * combination with a reason a person can read. Does NOT check the server's data (does the role exist, is it dangerous): that
 * needs the database and is the API's job (`AutomationsService`), done at save and again on every run.
 */
export function validateAutomation(input: unknown): AutomationValidation {
    const errors: AutomationIssue[] = [];
    const bad = (path: string, code: string, message: string) => { errors.push({ path, code, message }); };
    if (!isObj(input)) return { ok: false, errors: [{ path: '', code: 'INVALID', message: 'An automation must be an object.' }] };
    const allowed = new Set(['schema', 'name', 'category', 'enabled', 'mode', 'trigger', 'conditions', 'actions', 'hide_from_panel']);
    for (const k of Object.keys(input)) if (!allowed.has(k)) bad(k, 'UNKNOWN_FIELD', `Unknown field "${k}".`);
    if (input.schema !== AUTOMATION_SCHEMA) bad('schema', 'SCHEMA', `schema must be "${AUTOMATION_SCHEMA}".`);
    if (typeof input.name !== 'string' || !input.name.trim() || input.name.length > AUTOMATION_LIMITS.nameChars) bad('name', 'NAME', `name must be 1 to ${AUTOMATION_LIMITS.nameChars} characters.`);
    if (!(AUTOMATION_CATEGORIES as readonly string[]).includes(input.category as string)) bad('category', 'CATEGORY', 'Unknown category.');
    if (typeof input.enabled !== 'boolean') bad('enabled', 'ENABLED', 'enabled must be true or false.');
    if (input.mode !== 'on' && input.mode !== 'test') bad('mode', 'MODE', 'mode must be "on" or "test".');
    if (input.hide_from_panel !== undefined && typeof input.hide_from_panel !== 'boolean') bad('hide_from_panel', 'HIDE', 'hide_from_panel must be true or false.');

    // ---- trigger
    const trig = input.trigger;
    const kind = checkTrigger(trig, 'trigger', bad);
    const hasMember = triggerHasMember(kind);

    // ---- conditions
    if (!Array.isArray(input.conditions) || input.conditions.length > AUTOMATION_LIMITS.conditions) {
        bad('conditions', 'CONDITIONS', `conditions must be a list of at most ${AUTOMATION_LIMITS.conditions}.`);
    } else {
        const ctx = { hasMember, voiceOrCallOnly: kind === 'voice_joined' || kind === 'call_started' };
        input.conditions.forEach((c, i) => checkCondition(c, `conditions[${i}]`, ctx, bad));
    }

    // ---- actions
    if (!Array.isArray(input.actions) || input.actions.length < 1 || input.actions.length > AUTOMATION_LIMITS.actions) {
        bad('actions', 'ACTIONS', `actions must be a list of 1 to ${AUTOMATION_LIMITS.actions}.`);
    } else {
        const ctx = { hasMember, voiceJoinedOnly: kind === 'voice_joined', appOnly: isAppTriggerKind(kind) };
        input.actions.forEach((a, i) => checkAction(a, `actions[${i}]`, ctx, bad));
        // A role is added and removed by the SAME automation: obvious nonsense.
        const added = new Set<string>(), removed = new Set<string>();
        for (const a of input.actions as Array<Record<string, unknown>>) {
            if (a?.type === 'add_role' && typeof a.role_id === 'string') added.add(a.role_id.toLowerCase());
            if (a?.type === 'remove_role' && typeof a.role_id === 'string') removed.add(a.role_id.toLowerCase());
        }
        for (const r of added) if (removed.has(r)) bad('actions', 'ADD_AND_REMOVE_SAME_ROLE', 'The same role is both given and taken away in one automation.');
        // A role trigger whose own action changes the same role loops on itself.
        if (isObj(trig) && (kind === 'role_added' || kind === 'role_removed') && typeof trig.role_id === 'string') {
            const tr = trig.role_id.toLowerCase();
            if ((kind === 'role_added' && added.has(tr)) || (kind === 'role_removed' && removed.has(tr))) bad('actions', 'SELF_LOOP', 'This automation would trigger itself.');
        }
    }

    // ---- category sanity: the gallery tab must fit what the automation does
    if (kind === 'schedule' && input.category !== undefined && !['schedule', 'notify', 'protect', 'roles', 'welcome'].includes(input.category as string)) bad('category', 'CATEGORY_MISMATCH', 'A schedule belongs under Schedule, Notify, Roles, Welcome or Protect.');
    if (kind === 'activity_threshold' && input.category !== undefined && input.category !== 'activity' && input.category !== 'roles') bad('category', 'CATEGORY_MISMATCH', 'An activity rule belongs under Activity & levels or Roles.');

    return errors.length ? { ok: false, errors } : { ok: true, doc: input as unknown as AutomationDoc };
}

// ------------------------------------------------------------------ per-item checks (shared by the v1 and v2 validators)

/** Report one problem: where (a dotted path), a stable code, and a sentence a person can read. */
export type AutomationIssueSink = (path: string, code: string, message: string) => void;

/**
 * Check one trigger at `path`. Returns its kind when it is a known server trigger ('' otherwise). Content triggers are refused with
 * CONTENT_TRIGGER_NOT_SERVER_SIDE: the server never reads messages.
 */
export function checkTrigger(trig: unknown, path: string, bad: AutomationIssueSink): ServerTriggerKind | '' {
    if (!isObj(trig) || typeof trig.kind !== 'string') {
        bad(path, 'TRIGGER', 'A trigger with a kind is required.');
        return '';
    }
    const kind = trig.kind;
    if ((CONTENT_TRIGGER_KINDS as readonly string[]).includes(kind)) {
        bad(`${path}.kind`, 'CONTENT_TRIGGER_NOT_SERVER_SIDE',
            'This rule needs to read messages, which only members\' devices can do. Add it to the server rules instead; Cipherline\'s servers never read content.');
        return '';
    }
    if (!(SERVER_TRIGGER_KINDS as readonly string[]).includes(kind)) {
        bad(`${path}.kind`, 'TRIGGER', `Unknown trigger "${kind}".`);
        return '';
    }
    for (const k of Object.keys(trig)) if (k !== 'kind' && !KNOWN_KEYS[kind].includes(k)) bad(`${path}.${k}`, 'UNKNOWN_FIELD', `Unknown field "${k}" on trigger ${kind}.`);
    if ((kind === 'member_joined' || kind === 'member_verified') && trig.include_returning !== undefined && typeof trig.include_returning !== 'boolean') bad(`${path}.include_returning`, 'INCLUDE_RETURNING', 'include_returning must be true or false.');
    if ((kind === 'role_added' || kind === 'role_removed') && !isId(trig.role_id)) bad(`${path}.role_id`, 'ROLE_ID', 'role_id must be a role id.');
    if (kind === 'warn_count_reached' && !isInt(trig.count, 1, 50)) bad(`${path}.count`, 'COUNT', 'count must be 1 to 50.');
    if ((kind === 'voice_joined' || kind === 'call_started') && trig.channel_id !== undefined && !isId(trig.channel_id)) bad(`${path}.channel_id`, 'CHANNEL_ID', 'channel_id must be a channel id.');
    if (kind === 'report_filed' && trig.category !== undefined && (typeof trig.category !== 'string' || trig.category.length > 40)) bad(`${path}.category`, 'CATEGORY', 'category must be short text.');
    if (kind === 'schedule') {
        const s = typeof trig.cron === 'string' && typeof trig.tz === 'string' ? scheduleProblem(trig.cron, trig.tz) : 'cron and tz are required.';
        if (s) bad(`${path}.cron`, 'SCHEDULE', s);
    }
    if (kind === 'activity_threshold') {
        if (trig.metric !== 'messages' && trig.metric !== 'voice_hours' && trig.metric !== 'active_days') bad(`${path}.metric`, 'METRIC', 'metric must be messages, voice_hours or active_days.');
        if (!isInt(trig.at, 1, 1_000_000)) bad(`${path}.at`, 'AT', 'at must be 1 to 1,000,000.');
    }
    if (isAppTriggerKind(kind)) {
        if (!isId(trig.install_id)) bad(`${path}.install_id`, 'INSTALL_ID', 'install_id must be the id of an app on this server.');
        if (isBoxTriggerKind(kind) && (typeof trig.box !== 'string' || !APP_BOX_RE.test(trig.box))) bad(`${path}.box`, 'BOX', 'box must be the name of one of the app\'s forms.');
        if (trig.door !== undefined && (typeof trig.door !== 'string' || !APP_DOOR_RE.test(trig.door))) bad(`${path}.door`, 'DOOR', 'door must be the id of one of the app\'s checks.');
        if (trig.why !== undefined && !(APP_CHECK_WHYS as readonly unknown[]).includes(trig.why)) bad(`${path}.why`, 'WHY', 'why must be timeout or lost.');
    }
    return kind as ServerTriggerKind;
}

/**
 * Check one v1 condition at `path`. `hasMember`: every trigger carries one member. `voiceOrCallOnly`: every trigger is a voice or
 * call trigger (a channel condition needs one). Returns false when the condition is not a v1 condition type at all, so a caller with
 * more condition types can try its own before reporting it unknown.
 */
export function checkCondition(
    c: unknown, p: string, ctx: { hasMember: boolean; voiceOrCallOnly: boolean }, bad: AutomationIssueSink, unknownIsError = true,
): boolean {
    if (!isObj(c) || typeof c.type !== 'string') { bad(p, 'CONDITION', 'A condition needs a type.'); return true; }
    if (MEMBER_CONDITIONS.has(c.type) && !ctx.hasMember) { bad(p, 'NO_MEMBER', 'This trigger has no single member, so a member condition cannot apply.'); return true; }
    switch (c.type) {
        case 'has_role': case 'lacks_role': if (!isId(c.role_id)) bad(`${p}.role_id`, 'ROLE_ID', 'role_id must be a role id.'); return true;
        case 'account_age_min_days': case 'member_age_min_days': case 'member_age_max_days':
            if (!isInt(c.days, 0, 36_500)) bad(`${p}.days`, 'DAYS', 'days must be 0 to 36500.'); return true;
        case 'channel_is':
            if (!ctx.voiceOrCallOnly) bad(p, 'CHANNEL_COND', 'A channel condition only applies to voice and call triggers.');
            if (!Array.isArray(c.channel_ids) || !c.channel_ids.length || c.channel_ids.length > 25 || !c.channel_ids.every(isId)) bad(`${p}.channel_ids`, 'CHANNEL_ID', 'channel_ids must be 1 to 25 channel ids.');
            return true;
        default:
            if (unknownIsError) bad(p, 'CONDITION', `Unknown condition "${c.type}".`);
            return false;
    }
}

/**
 * Check one action at `p`. `hasMember`: every trigger carries one member (member actions need one). `voiceJoinedOnly`: every trigger
 * is "someone joins voice" (a voice-linked role needs it). `appOnly`: every trigger that can reach this action comes from an app
 * (sending email needs it: the person's choice to get mail is per app).
 */
export function checkAction(a: unknown, p: string, ctx: { hasMember: boolean; voiceJoinedOnly: boolean; appOnly?: boolean }, bad: AutomationIssueSink): void {
    if (!isObj(a) || typeof a.type !== 'string') { bad(p, 'ACTION', 'An action needs a type.'); return; }
    if (MEMBER_ACTIONS.has(a.type) && !ctx.hasMember && !(a.type === 'send_notice' && a.to_role_id !== undefined)) { bad(p, 'NO_MEMBER', 'This trigger has no single member, so this action has nobody to act on.'); return; }
    if (a.delay_s !== undefined && !isInt(a.delay_s, 1, AUTOMATION_LIMITS.delayMaxDays * 86_400)) bad(`${p}.delay_s`, 'DELAY', `delay_s must be 1 to ${AUTOMATION_LIMITS.delayMaxDays * 86_400} seconds (28 days).`);
    const only = (keys: string[]) => { for (const k of Object.keys(a)) if (k !== 'type' && k !== 'delay_s' && !keys.includes(k)) bad(`${p}.${k}`, 'UNKNOWN_FIELD', `Unknown field "${k}" on action ${a.type}.`); };
    switch (a.type) {
        case 'add_role':
            only(['role_id', 'expires_in_days', 'while_in_voice']);
            if (!isId(a.role_id)) bad(`${p}.role_id`, 'ROLE_ID', 'role_id must be a role id.');
            if (a.expires_in_days !== undefined && !isInt(a.expires_in_days, 1, AUTOMATION_LIMITS.tempRoleMaxDays)) bad(`${p}.expires_in_days`, 'EXPIRES', `expires_in_days must be 1 to ${AUTOMATION_LIMITS.tempRoleMaxDays}.`);
            if (a.while_in_voice !== undefined && typeof a.while_in_voice !== 'boolean') bad(`${p}.while_in_voice`, 'WHILE_IN_VOICE', 'while_in_voice must be true or false.');
            if (a.while_in_voice === true && !ctx.voiceJoinedOnly) bad(`${p}.while_in_voice`, 'VOICE_LINKED_TRIGGER', 'A voice-linked role needs the "someone joins voice" trigger.');
            if (a.while_in_voice === true && a.expires_in_days !== undefined) bad(`${p}.expires_in_days`, 'VOICE_LINKED_EXPIRY', 'A voice-linked role is taken back when they leave voice; it cannot also expire by date.');
            if (a.while_in_voice === true && a.delay_s !== undefined) bad(`${p}.delay_s`, 'VOICE_LINKED_DELAY', 'A voice-linked role is given at once; it cannot be delayed.');
            break;
        case 'remove_role':
            only(['role_id']);
            if (!isId(a.role_id)) bad(`${p}.role_id`, 'ROLE_ID', 'role_id must be a role id.');
            break;
        case 'send_notice':
            only(['kind', 'template_id', 'channel_id', 'to_role_id']);
            if (a.to_role_id !== undefined && !isId(a.to_role_id)) bad(`${p}.to_role_id`, 'ROLE_ID', 'to_role_id must be a role id.');
            if (!(NOTICE_KINDS as readonly string[]).includes(a.kind as string)) bad(`${p}.kind`, 'NOTICE_KIND', 'Unknown notice kind.');
            if (a.template_id !== undefined && (typeof a.template_id !== 'string' || !/^[A-Za-z0-9_.-]{1,64}$/.test(a.template_id))) bad(`${p}.template_id`, 'TEMPLATE', 'template_id must be a short id. The text itself lives encrypted on devices, never here.');
            // Every kind but "custom" has a built-in wording on the device; a custom notice with no template has no words at all and would arrive blank.
            if (a.kind === 'custom' && a.template_id === undefined) bad(`${p}.template_id`, 'NOTICE_NO_TEXT', 'A custom notice needs a message. Write the wording first, or pick another kind.');
            if (a.channel_id !== undefined && !isId(a.channel_id)) bad(`${p}.channel_id`, 'CHANNEL_ID', 'channel_id must be a channel id.');
            break;
        case 'post_scheduled_message':
            only(['scheduled_message_id']);
            if (!isId(a.scheduled_message_id)) bad(`${p}.scheduled_message_id`, 'SCHEDULED_ID', 'scheduled_message_id must be an id.');
            break;
        case 'timeout':
            only(['seconds', 'reason']);
            if (!isInt(a.seconds, 60, 28 * 86_400)) bad(`${p}.seconds`, 'SECONDS', 'seconds must be 60 to 28 days.');
            if (a.reason !== undefined && (typeof a.reason !== 'string' || a.reason.length > 500)) bad(`${p}.reason`, 'REASON', 'reason is up to 500 characters.');
            break;
        case 'kick':
            only(['reason']);
            if (a.reason !== undefined && (typeof a.reason !== 'string' || a.reason.length > 500)) bad(`${p}.reason`, 'REASON', 'reason is up to 500 characters.');
            break;
        case 'ban':
            only(['reason', 'duration_s']);
            if (a.reason !== undefined && (typeof a.reason !== 'string' || a.reason.length > 500)) bad(`${p}.reason`, 'REASON', 'reason is up to 500 characters.');
            if (a.duration_s !== undefined && !isInt(a.duration_s, 60, 365 * 86_400)) bad(`${p}.duration_s`, 'DURATION', 'duration_s must be 60 seconds to a year.');
            break;
        case 'alert_mods':
            only(['code']);
            if (a.code !== undefined && (typeof a.code !== 'string' || !/^[a-z0-9_.-]{1,40}$/.test(a.code))) bad(`${p}.code`, 'CODE', 'code must be a short lowercase id.');
            break;
        case 'lock_channel':
            only(['channel_id', 'duration_s', 'reason']);
            if (!isId(a.channel_id)) bad(`${p}.channel_id`, 'CHANNEL_ID', 'channel_id must be a channel id.');
            if (a.duration_s !== undefined && !isInt(a.duration_s, 60, 7 * 86_400)) bad(`${p}.duration_s`, 'DURATION', 'duration_s must be 60 seconds to 7 days.');
            if (a.reason !== undefined && (typeof a.reason !== 'string' || a.reason.length > 500)) bad(`${p}.reason`, 'REASON', 'reason is up to 500 characters.');
            break;
        case 'unlock_channel':
            only(['channel_id']);
            if (!isId(a.channel_id)) bad(`${p}.channel_id`, 'CHANNEL_ID', 'channel_id must be a channel id.');
            break;
        case 'slowmode':
            only(['channel_id', 'seconds']);
            if (!isId(a.channel_id)) bad(`${p}.channel_id`, 'CHANNEL_ID', 'channel_id must be a channel id.');
            if (!isInt(a.seconds, 0, 21_600)) bad(`${p}.seconds`, 'SECONDS', 'seconds must be 0 (off) to 21600.');
            break;
        case 'send_email': {
            only(a.to === 'team' ? ['to', 'body', 'members', 'addresses'] : ['to', 'body']);
            if (!ctx.appOnly) bad(p, 'EMAIL_APP_ONLY', 'Email can only be sent when something happens in an app.');
            if (a.to !== 'subject' && a.to !== 'team') bad(`${p}.to`, 'EMAIL_TO', 'Choose who gets the email: the person, or your team.');
            const note = appEmailNoteProblem(a.body);
            if (note) bad(`${p}.body`, 'EMAIL_TEXT', note);
            if (a.to === 'team') {
                const list = (v: unknown, max: number) => v === undefined || (Array.isArray(v) && v.length <= max && v.every(isId) && new Set(v.map((x) => x.toLowerCase())).size === v.length);
                if (!list(a.members, APP_EMAIL_LIMITS.teamMembers)) bad(`${p}.members`, 'EMAIL_MEMBERS', `members must list at most ${APP_EMAIL_LIMITS.teamMembers} different people.`);
                if (!list(a.addresses, APP_EMAIL_LIMITS.teamAddresses)) bad(`${p}.addresses`, 'EMAIL_ADDRESSES', `addresses must list at most ${APP_EMAIL_LIMITS.teamAddresses} different addresses.`);
                if (list(a.members, APP_EMAIL_LIMITS.teamMembers) && list(a.addresses, APP_EMAIL_LIMITS.teamAddresses) && !(a.members as unknown[] | undefined)?.length && !(a.addresses as unknown[] | undefined)?.length) {
                    bad(p, 'EMAIL_NOBODY', 'Add yourself or a confirmed address to email.');
                }
            }
            break;
        }
        default: bad(p, 'ACTION', `Unknown action "${a.type}".`);
    }
}

/** Does this action need MANAGE_ROLES-style authority (it changes a member's roles)? */
export const actionChangesRoles = (a: { type: string }): boolean => a.type === 'add_role' || a.type === 'remove_role';

// ------------------------------------------------------------------ schedule: five-field cron in a time zone

interface CronFields { minute: Set<number>; hour: Set<number>; dom: Set<number>; month: Set<number>; dow: Set<number>; domStar: boolean; dowStar: boolean }

function parseField(src: string, min: number, max: number, names?: Record<string, number>): { set: Set<number>; star: boolean } | string {
    const out = new Set<number>();
    let star = false;
    for (const part of src.split(',')) {
        if (!part) return 'empty list item';
        const [rangePart, stepPart] = part.split('/');
        let step = 1;
        if (stepPart !== undefined) {
            if (!/^\d{1,3}$/.test(stepPart)) return `bad step "${stepPart}"`;
            step = Number(stepPart);
            if (step < 1) return 'step must be at least 1';
        }
        let lo: number, hi: number;
        if (rangePart === '*') { lo = min; hi = max; if (stepPart === undefined) star = true; }
        else {
            const m = /^([A-Za-z0-9]+)(?:-([A-Za-z0-9]+))?$/.exec(rangePart);
            if (!m) return `bad value "${rangePart}"`;
            const num = (s: string): number => (names && s.toLowerCase() in names ? names[s.toLowerCase()] : /^\d{1,2}$/.test(s) ? Number(s) : NaN);
            lo = num(m[1]); hi = m[2] === undefined ? (stepPart !== undefined ? max : lo) : num(m[2]);
            if (Number.isNaN(lo) || Number.isNaN(hi)) return `bad value "${rangePart}"`;
        }
        if (lo < min || hi > max || lo > hi) return `value out of range ${min}-${max}`;
        for (let v = lo; v <= hi; v += step) out.add(v);
    }
    return { set: out, star };
}

const MONTHS = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };
const DAYS = { sun: 0, mon: 1, tue: 2, wed: 3, thu: 4, fri: 5, sat: 6 };

export function parseCron(cron: string): CronFields | string {
    const f = cron.trim().split(/\s+/);
    if (f.length !== 5) return 'a schedule is five fields: minute hour day-of-month month day-of-week';
    const minute = parseField(f[0], 0, 59), hour = parseField(f[1], 0, 23), dom = parseField(f[2], 1, 31),
        month = parseField(f[3], 1, 12, MONTHS), dow = parseField(f[4], 0, 7, DAYS);
    for (const [name, v] of [['minute', minute], ['hour', hour], ['day-of-month', dom], ['month', month], ['day-of-week', dow]] as const) {
        if (typeof v === 'string') return `${name}: ${v}`;
    }
    const d = dow as { set: Set<number>; star: boolean };
    const dowSet = new Set<number>([...d.set].map((x) => (x === 7 ? 0 : x)));
    return {
        minute: (minute as { set: Set<number> }).set, hour: (hour as { set: Set<number> }).set, dom: (dom as { set: Set<number> }).set,
        month: (month as { set: Set<number> }).set, dow: dowSet, domStar: (dom as { star: boolean }).star, dowStar: d.star,
    };
}

/** Is `tz` an IANA zone this runtime knows? */
export function isValidTimeZone(tz: string): boolean {
    if (typeof tz !== 'string' || !tz || tz.length > 64) return false;
    try { new Intl.DateTimeFormat('en-US', { timeZone: tz }); return true; } catch { return false; }
}

/** Offset of `tz` from UTC at instant `t`, in minutes (positive east). */
function tzOffsetMinutes(tz: string, t: number): number {
    const p = new Intl.DateTimeFormat('en-US', {
        timeZone: tz, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric',
    }).formatToParts(new Date(t));
    const g = (type: string): number => Number(p.find((x) => x.type === type)?.value);
    const asUtc = Date.UTC(g('year'), g('month') - 1, g('day'), g('hour') === 24 ? 0 : g('hour'), g('minute'), g('second'));
    return Math.round((asUtc - Math.floor(t / 1000) * 1000) / 60_000);
}

/** The UTC instant whose wall-clock time in `tz` is the given local time (a nonexistent DST-gap time lands just after the gap). */
function localToUtc(tz: string, y: number, mo: number, d: number, h: number, mi: number): number {
    const naive = Date.UTC(y, mo - 1, d, h, mi);
    let t = naive - tzOffsetMinutes(tz, naive) * 60_000;
    t = naive - tzOffsetMinutes(tz, t) * 60_000;
    return t;
}

/** Wall-clock parts of instant `t` in `tz`. */
function localParts(tz: string, t: number): { y: number; mo: number; d: number; dow: number } {
    const shifted = new Date(t + tzOffsetMinutes(tz, t) * 60_000);
    return { y: shifted.getUTCFullYear(), mo: shifted.getUTCMonth() + 1, d: shifted.getUTCDate(), dow: shifted.getUTCDay() };
}

/**
 * The first run STRICTLY after `after` (a Date), in `tz`, or null when none within ~5 years. Day-by-day then hour/minute, so a DST change
 * cannot skip or double a run: 09:00 stays 09:00 local either side of the change.
 */
export function nextScheduleRun(cron: string, tz: string, after: Date): Date | null {
    const c = parseCron(cron);
    if (typeof c === 'string' || !isValidTimeZone(tz)) return null;
    const hours = [...c.hour].sort((a, b) => a - b), mins = [...c.minute].sort((a, b) => a - b);
    const afterMs = after.getTime();
    const start = localParts(tz, afterMs);
    let day = Date.UTC(start.y, start.mo - 1, start.d);
    for (let i = 0; i < 366 * 5; i++, day += 86_400_000) {
        const dt = new Date(day);
        const y = dt.getUTCFullYear(), mo = dt.getUTCMonth() + 1, d = dt.getUTCDate(), dow = dt.getUTCDay();
        if (!c.month.has(mo)) continue;
        const domOk = c.dom.has(d), dowOk = c.dow.has(dow);
        const dayOk = c.domStar && c.dowStar ? true : c.domStar ? dowOk : c.dowStar ? domOk : (domOk || dowOk);
        if (!dayOk) continue;
        for (const h of hours) for (const m of mins) {
            const t = localToUtc(tz, y, mo, d, h, m);
            if (t > afterMs) return new Date(t);
        }
    }
    return null;
}

/** A readable problem with a cron + time zone, or null. Also enforces the one-hour minimum interval (checked over the next 24 runs). */
export function scheduleProblem(cron: string, tz: string): string | null {
    if (!isValidTimeZone(tz)) return `"${tz}" is not a time zone I know (use a name like America/Chicago).`;
    const c = parseCron(cron);
    if (typeof c === 'string') return c;
    let prev: Date | null = null;
    let from = new Date(Date.UTC(2026, 0, 1));
    for (let i = 0; i < 24; i++) {
        const n = nextScheduleRun(cron, tz, from);
        if (!n) return i === 0 ? 'this schedule never runs' : null;
        if (prev && (n.getTime() - prev.getTime()) / 1000 < AUTOMATION_LIMITS.minScheduleIntervalS) return 'a schedule can run at most once an hour';
        prev = n; from = n;
    }
    return null;
}

/** The next `n` run times (for the builder's "next 5 runs" and the Simulate button). */
export function nextScheduleRuns(cron: string, tz: string, n: number, after: Date = new Date()): Date[] {
    const out: Date[] = [];
    let from = after;
    for (let i = 0; i < n; i++) {
        const r = nextScheduleRun(cron, tz, from);
        if (!r) break;
        out.push(r); from = r;
    }
    return out;
}
