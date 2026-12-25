// Server-run configuration that is NOT a When/If/Then automation (moderation suite, plan sections 6.4 and 12.4): activity counting,
// the welcome flow, onboarding questions, role menus, sticky roles, the mod-log copy switch, the pinned info card and the config
// blueprint. Same rules as automations.ts: pure TypeScript, additive only, server-READABLE metadata (ids and numbers, never text a
// member wrote). Text a moderator writes for members (welcome wording, notice templates) lives E2EE in the rule set's client part
// and is referenced here only by a short template id.

import { AUTOMATION_LIMITS } from './automations';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const isInt = (v: unknown, min: number, max: number): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= min && v <= max;
const isId = (v: unknown): v is string => typeof v === 'string' && UUID.test(v);
const idList = (v: unknown, max: number): v is string[] => Array.isArray(v) && v.length <= max && v.every(isId) && new Set(v.map((x) => x.toLowerCase())).size === v.length;
const templateId = (v: unknown): v is string => typeof v === 'string' && /^[A-Za-z0-9_.-]{1,64}$/.test(v);

export interface ConfigIssue { path: string; code: string; message: string }
export type ConfigValidation<T> = { ok: true; value: T } | { ok: false; errors: ConfigIssue[] };

function run<T>(input: unknown, f: (o: Record<string, unknown>, bad: (p: string, c: string, m: string) => void) => T): ConfigValidation<T> {
    const errors: ConfigIssue[] = [];
    const bad = (path: string, code: string, message: string) => { errors.push({ path, code, message }); };
    if (!isObj(input)) return { ok: false, errors: [{ path: '', code: 'INVALID', message: 'Expected an object.' }] };
    const value = f(input, bad);
    return errors.length ? { ok: false, errors } : { ok: true, value };
}
function noUnknown(o: Record<string, unknown>, allowed: string[], bad: (p: string, c: string, m: string) => void): void {
    for (const k of Object.keys(o)) if (!allowed.includes(k)) bad(k, 'UNKNOWN_FIELD', `Unknown field "${k}".`);
}

// ------------------------------------------------------------------ activity counting (decisions 13 and 18)

export interface ActivitySettings {
    /** OFF by default. Turning it on is the disclosure step (the UI shows it first; members get a one-time notice). */
    enabled: boolean;
    /** Leaderboards are OFF by default (decision 18). A member's "don't count me" is honoured everywhere. */
    leaderboard: boolean;
    /** Channels whose messages never count. Checked at count time, not stored per message. */
    excluded_channel_ids: string[];
    /** The server's time zone, for the "active day" boundary (midnight there). IANA name. */
    tz: string;
    /**
     * Server-kept: whether the leaderboard was ON when counting was switched off (switching counting off also switches the leaderboard off).
     * Switching counting back on restores the leaderboard to this. One flag, no totals. A client may echo it back; the server ignores what it sends.
     */
    leaderboard_was_on?: boolean;
    /**
     * Server-kept: true once the time zone was set on purpose (the owner's own zone sent at the first switch-on, or changed later). While it is
     * unset the app fills in the owner's zone at the first switch-on instead of leaving the UTC default. A client may echo it; the server ignores what it sends.
     */
    tz_chosen?: boolean;
}
export const DEFAULT_ACTIVITY_SETTINGS: ActivitySettings = { enabled: false, leaderboard: false, excluded_channel_ids: [], tz: 'UTC' };

export function validateActivitySettings(input: unknown): ConfigValidation<ActivitySettings> {
    return run(input, (o, bad) => {
        noUnknown(o, ['enabled', 'leaderboard', 'excluded_channel_ids', 'tz', 'leaderboard_was_on', 'tz_chosen'], bad);
        if (o.tz_chosen !== undefined && typeof o.tz_chosen !== 'boolean') bad('tz_chosen', 'TZ_CHOSEN', 'tz_chosen must be true or false.');
        if (o.leaderboard_was_on !== undefined && typeof o.leaderboard_was_on !== 'boolean') bad('leaderboard_was_on', 'LEADERBOARD_WAS_ON', 'leaderboard_was_on must be true or false.');
        if (typeof o.enabled !== 'boolean') bad('enabled', 'ENABLED', 'enabled must be true or false.');
        if (typeof o.leaderboard !== 'boolean') bad('leaderboard', 'LEADERBOARD', 'leaderboard must be true or false.');
        if (o.leaderboard === true && o.enabled !== true) bad('leaderboard', 'LEADERBOARD_NEEDS_COUNTING', 'A leaderboard needs activity counting to be on.');
        if (!idList(o.excluded_channel_ids ?? [], 50)) bad('excluded_channel_ids', 'CHANNELS', 'excluded_channel_ids must be up to 50 channel ids.');
        if (typeof o.tz !== 'string' || o.tz.length > 64) bad('tz', 'TZ', 'tz must be a time zone name.');
        return {
            enabled: o.enabled === true, leaderboard: o.leaderboard === true, excluded_channel_ids: (o.excluded_channel_ids as string[]) ?? [], tz: (o.tz as string) ?? 'UTC',
            ...(typeof o.leaderboard_was_on === 'boolean' ? { leaderboard_was_on: o.leaderboard_was_on } : {}),
            ...(typeof o.tz_chosen === 'boolean' ? { tz_chosen: o.tz_chosen } : {}),
        };
    });
}

// ------------------------------------------------------------------ welcome flow (plan 6.4.2)

export interface WelcomeSettings {
    enabled: boolean;
    /** When the welcome fires: on join, after the gates pass, or after the rules are accepted. */
    on: 'join' | 'verified' | 'rules_accepted';
    /** The channel the welcome row is written into (an ordinary `member_join` system row, rendered by clients with the template). */
    channel_id: string | null;
    /** Short id of the E2EE template in the rule set's client part. The wording never reaches the server. */
    template_id: string | null;
    /** Also send `server:automation_notice {kind:'welcome'}` to the joiner (the "welcome DM" card). */
    notice: boolean;
    /** Up to 5 alternative templates the clients rotate through (welcome variants). */
    variant_template_ids: string[];
    /** Roles given at that moment (auto-role). Never a dangerous role. */
    role_ids: string[];
}
export const DEFAULT_WELCOME_SETTINGS: WelcomeSettings = { enabled: false, on: 'join', channel_id: null, template_id: null, notice: true, variant_template_ids: [], role_ids: [] };

export function validateWelcomeSettings(input: unknown): ConfigValidation<WelcomeSettings> {
    return run(input, (o, bad) => {
        noUnknown(o, ['enabled', 'on', 'channel_id', 'template_id', 'notice', 'variant_template_ids', 'role_ids'], bad);
        if (typeof o.enabled !== 'boolean') bad('enabled', 'ENABLED', 'enabled must be true or false.');
        if (o.on !== 'join' && o.on !== 'verified' && o.on !== 'rules_accepted') bad('on', 'ON', 'on must be join, verified or rules_accepted.');
        if (o.channel_id !== null && o.channel_id !== undefined && !isId(o.channel_id)) bad('channel_id', 'CHANNEL_ID', 'channel_id must be a channel id or null.');
        if (o.template_id !== null && o.template_id !== undefined && !templateId(o.template_id)) bad('template_id', 'TEMPLATE', 'template_id must be a short id.');
        if (typeof o.notice !== 'boolean') bad('notice', 'NOTICE', 'notice must be true or false.');
        if (!Array.isArray(o.variant_template_ids ?? []) || (o.variant_template_ids as unknown[]).length > 5 || !(o.variant_template_ids as unknown[]).every(templateId)) bad('variant_template_ids', 'VARIANTS', 'Up to 5 template ids.');
        if (!idList(o.role_ids ?? [], 10)) bad('role_ids', 'ROLES', 'role_ids must be up to 10 role ids.');
        return {
            enabled: o.enabled === true, on: o.on as WelcomeSettings['on'], channel_id: (o.channel_id as string | null) ?? null,
            template_id: (o.template_id as string | null) ?? null, notice: o.notice === true,
            variant_template_ids: (o.variant_template_ids as string[]) ?? [], role_ids: (o.role_ids as string[]) ?? [],
        };
    });
}

// ------------------------------------------------------------------ sticky roles (plan 12.4)

export interface StickyRoleSettings {
    enabled: boolean;
    /** How long after a voluntary leave a rejoin still gets the roles back: 7 to 30 days. */
    window_days: number;
    /** Roles never restored, on top of the always-refused dangerous ones. */
    blocked_role_ids: string[];
    /** Also restore after a KICK (never after a ban). Off by default. */
    restore_after_kick: boolean;
}
export const DEFAULT_STICKY_SETTINGS: StickyRoleSettings = { enabled: false, window_days: 30, blocked_role_ids: [], restore_after_kick: false };

export function validateStickySettings(input: unknown): ConfigValidation<StickyRoleSettings> {
    return run(input, (o, bad) => {
        noUnknown(o, ['enabled', 'window_days', 'blocked_role_ids', 'restore_after_kick'], bad);
        if (typeof o.enabled !== 'boolean') bad('enabled', 'ENABLED', 'enabled must be true or false.');
        if (!isInt(o.window_days, 7, 30)) bad('window_days', 'WINDOW', 'window_days must be 7 to 30.');
        if (!idList(o.blocked_role_ids ?? [], 50)) bad('blocked_role_ids', 'ROLES', 'blocked_role_ids must be up to 50 role ids.');
        if (typeof o.restore_after_kick !== 'boolean') bad('restore_after_kick', 'KICK', 'restore_after_kick must be true or false.');
        return { enabled: o.enabled === true, window_days: (o.window_days as number) ?? 30, blocked_role_ids: (o.blocked_role_ids as string[]) ?? [], restore_after_kick: o.restore_after_kick === true };
    });
}

// ------------------------------------------------------------------ role menus (plan 6.4.3, 12.4)

/**
 *   multi        pick any: toggling each option on and off (up to `max_picks`)
 *   unique       pick one: choosing an option swaps out the menu's other roles
 *   add_only     picking only ever ADDS (the "verify" button)
 *   remove_only  picking only ever REMOVES
 *   permanent    pick one, forever: one binding per member; nothing in this menu can be removed or changed through it afterwards
 *   timed        like multi, but every grant expires after `timed_days`
 */
export const ROLE_MENU_MODES = ['multi', 'unique', 'add_only', 'remove_only', 'permanent', 'timed'] as const;
export type RoleMenuMode = (typeof ROLE_MENU_MODES)[number];

export interface RoleMenuOption { id: string; role_id: string; label: string; emoji?: string; /** Cap: at most this many members may hold the role through ANY menu of this server. */ limit?: number }
export interface RoleMenu {
    name: string;
    channel_id: string | null;
    mode: RoleMenuMode;
    /** multi / timed: the most options one member may hold from this menu. */
    max_picks?: number;
    /** Only members holding this role may use the menu. */
    required_role_id?: string;
    /** A member holding any of these roles cannot use the menu. */
    blocked_role_ids: string[];
    /** Picking from the menu also removes these roles ("replace my other self-assigned roles"). */
    also_remove_role_ids: string[];
    /** Linked menus: a pick in one clears the member's roles from the others with the same group id. */
    group_id?: string;
    /** After this instant the menu refuses picks (menu expiry). ISO 8601. */
    expires_at?: string;
    /** timed mode only. */
    timed_days?: number;
    paused: boolean;
    options: RoleMenuOption[];
}

export function validateRoleMenu(input: unknown): ConfigValidation<RoleMenu> {
    return run(input, (o, bad) => {
        noUnknown(o, ['name', 'channel_id', 'mode', 'max_picks', 'required_role_id', 'blocked_role_ids', 'also_remove_role_ids', 'group_id', 'expires_at', 'timed_days', 'paused', 'options'], bad);
        if (typeof o.name !== 'string' || !o.name.trim() || o.name.length > 60) bad('name', 'NAME', 'name must be 1 to 60 characters.');
        if (o.channel_id !== null && o.channel_id !== undefined && !isId(o.channel_id)) bad('channel_id', 'CHANNEL_ID', 'channel_id must be a channel id or null.');
        if (!(ROLE_MENU_MODES as readonly string[]).includes(o.mode as string)) bad('mode', 'MODE', 'Unknown menu mode.');
        if (o.max_picks !== undefined && !isInt(o.max_picks, 1, AUTOMATION_LIMITS.roleMenuOptions)) bad('max_picks', 'MAX_PICKS', 'max_picks must be 1 to 25.');
        if (o.required_role_id !== undefined && !isId(o.required_role_id)) bad('required_role_id', 'ROLE_ID', 'required_role_id must be a role id.');
        if (!idList(o.blocked_role_ids ?? [], 25)) bad('blocked_role_ids', 'ROLES', 'blocked_role_ids must be up to 25 role ids.');
        if (!idList(o.also_remove_role_ids ?? [], 25)) bad('also_remove_role_ids', 'ROLES', 'also_remove_role_ids must be up to 25 role ids.');
        if (o.group_id !== undefined && (typeof o.group_id !== 'string' || !/^[A-Za-z0-9_.-]{1,40}$/.test(o.group_id))) bad('group_id', 'GROUP', 'group_id must be a short id.');
        if (o.expires_at !== undefined && (typeof o.expires_at !== 'string' || Number.isNaN(Date.parse(o.expires_at)))) bad('expires_at', 'EXPIRES', 'expires_at must be an ISO date.');
        if (o.mode === 'timed' && !isInt(o.timed_days, 1, AUTOMATION_LIMITS.tempRoleMaxDays)) bad('timed_days', 'TIMED_DAYS', 'A timed menu needs timed_days (1 to 365).');
        if (o.mode !== 'timed' && o.timed_days !== undefined) bad('timed_days', 'TIMED_DAYS', 'timed_days only applies to a timed menu.');
        if (typeof o.paused !== 'boolean') bad('paused', 'PAUSED', 'paused must be true or false.');
        if (!Array.isArray(o.options) || o.options.length < 1 || o.options.length > AUTOMATION_LIMITS.roleMenuOptions) {
            bad('options', 'OPTIONS', `A menu needs 1 to ${AUTOMATION_LIMITS.roleMenuOptions} options.`);
        } else {
            const ids = new Set<string>(), roles = new Set<string>();
            (o.options as unknown[]).forEach((opt, i) => {
                const p = `options[${i}]`;
                if (!isObj(opt)) return bad(p, 'OPTION', 'An option must be an object.');
                noUnknown(opt, ['id', 'role_id', 'label', 'emoji', 'limit'], (k, c, m) => bad(`${p}.${k}`, c, m));
                if (typeof opt.id !== 'string' || !/^[A-Za-z0-9_.-]{1,40}$/.test(opt.id)) bad(`${p}.id`, 'OPTION_ID', 'Option id must be a short id.');
                else if (ids.has(opt.id)) bad(`${p}.id`, 'DUPLICATE', 'Duplicate option id.'); else ids.add(opt.id);
                if (!isId(opt.role_id)) bad(`${p}.role_id`, 'ROLE_ID', 'role_id must be a role id.');
                else if (roles.has(opt.role_id.toLowerCase())) bad(`${p}.role_id`, 'DUPLICATE_ROLE', 'A role can be offered only once per menu.'); else roles.add(opt.role_id.toLowerCase());
                if (typeof opt.label !== 'string' || !opt.label.trim() || opt.label.length > 40) bad(`${p}.label`, 'LABEL', 'label must be 1 to 40 characters.');
                if (opt.emoji !== undefined && (typeof opt.emoji !== 'string' || opt.emoji.length > 64)) bad(`${p}.emoji`, 'EMOJI', 'emoji must be short.');
                if (opt.limit !== undefined && !isInt(opt.limit, 1, 1_000_000)) bad(`${p}.limit`, 'LIMIT', 'limit must be 1 or more.');
            });
            if (o.mode === 'unique' || o.mode === 'permanent') {
                if ((o.options as unknown[]).length < 2) bad('options', 'OPTIONS', 'A pick-one menu needs at least two options.');
            }
            const alsoRemove = new Set(((o.also_remove_role_ids as string[]) ?? []).map((x) => x.toLowerCase()));
            for (const r of roles) if (alsoRemove.has(r)) bad('also_remove_role_ids', 'SELF_REMOVE', 'A menu cannot remove a role it also offers.');
        }
        // The two role lists may be left out by a writer (AI connector, template): every reader expects arrays.
        return withRoleMenuDefaults(o as unknown as RoleMenu);
    });
}

/** Fill the role lists a stored menu may lack (rows saved before the validator filled them). */
export function withRoleMenuDefaults(menu: RoleMenu): RoleMenu {
    return { ...menu, blocked_role_ids: menu.blocked_role_ids ?? [], also_remove_role_ids: menu.also_remove_role_ids ?? [] };
}

// ------------------------------------------------------------------ onboarding questions → roles (plan 6.4.2)

export interface OnboardingOption { id: string; label: string; role_ids: string[] }
export interface OnboardingQuestion { id: string; title: string; multiple: boolean; required: boolean; options: OnboardingOption[] }
export interface OnboardingConfig { enabled: boolean; /** Bumped by the server on every save; a member is asked again when it passes their `onboarding_version`. */ version?: number; questions: OnboardingQuestion[] }

export function validateOnboarding(input: unknown): ConfigValidation<OnboardingConfig> {
    return run(input, (o, bad) => {
        noUnknown(o, ['enabled', 'version', 'questions'], bad);
        if (typeof o.enabled !== 'boolean') bad('enabled', 'ENABLED', 'enabled must be true or false.');
        if (!Array.isArray(o.questions) || o.questions.length > AUTOMATION_LIMITS.onboardingQuestions) {
            bad('questions', 'QUESTIONS', `At most ${AUTOMATION_LIMITS.onboardingQuestions} questions.`);
        } else {
            const qids = new Set<string>();
            (o.questions as unknown[]).forEach((q, i) => {
                const p = `questions[${i}]`;
                if (!isObj(q)) return bad(p, 'QUESTION', 'A question must be an object.');
                noUnknown(q, ['id', 'title', 'multiple', 'required', 'options'], (k, c, m) => bad(`${p}.${k}`, c, m));
                if (typeof q.id !== 'string' || !/^[A-Za-z0-9_.-]{1,40}$/.test(q.id)) bad(`${p}.id`, 'ID', 'Question id must be a short id.');
                else if (qids.has(q.id)) bad(`${p}.id`, 'DUPLICATE', 'Duplicate question id.'); else qids.add(q.id);
                if (typeof q.title !== 'string' || !q.title.trim() || q.title.length > 120) bad(`${p}.title`, 'TITLE', 'title must be 1 to 120 characters.');
                if (typeof q.multiple !== 'boolean') bad(`${p}.multiple`, 'MULTIPLE', 'multiple must be true or false.');
                if (typeof q.required !== 'boolean') bad(`${p}.required`, 'REQUIRED', 'required must be true or false.');
                if (!Array.isArray(q.options) || q.options.length < 1 || q.options.length > AUTOMATION_LIMITS.onboardingOptionsPerQuestion) {
                    bad(`${p}.options`, 'OPTIONS', `Each question needs 1 to ${AUTOMATION_LIMITS.onboardingOptionsPerQuestion} options.`);
                } else {
                    const oids = new Set<string>();
                    (q.options as unknown[]).forEach((opt, j) => {
                        const pp = `${p}.options[${j}]`;
                        if (!isObj(opt)) return bad(pp, 'OPTION', 'An option must be an object.');
                        noUnknown(opt, ['id', 'label', 'role_ids'], (k, c, m) => bad(`${pp}.${k}`, c, m));
                        if (typeof opt.id !== 'string' || !/^[A-Za-z0-9_.-]{1,40}$/.test(opt.id)) bad(`${pp}.id`, 'ID', 'Option id must be a short id.');
                        else if (oids.has(opt.id)) bad(`${pp}.id`, 'DUPLICATE', 'Duplicate option id.'); else oids.add(opt.id);
                        if (typeof opt.label !== 'string' || !opt.label.trim() || opt.label.length > 80) bad(`${pp}.label`, 'LABEL', 'label must be 1 to 80 characters.');
                        if (!idList(opt.role_ids, 5)) bad(`${pp}.role_ids`, 'ROLES', 'role_ids must be up to 5 role ids.');
                    });
                }
            });
        }
        return o as unknown as OnboardingConfig;
    });
}

// ------------------------------------------------------------------ mod-log copy (decision 21, variant 2)

export interface ModLogCopySettings {
    /** Offered opt-in. When on, the MODERATOR'S client may post an encrypted copy of a message it just deleted into the mod-log channel. */
    enabled: boolean;
    /** Retention of those copies, in days: 7, 30 or 90. */
    retention_days: 7 | 30 | 90;
    /** Cover every PUBLIC text channel (one every member can see). Default true. Never direct messages, never the mod-log channel itself. */
    include_public: boolean;
    /** Channels the owner NAMED: the only way a private channel is ever covered. Up to 50. */
    channel_ids: string[];
}
export const DEFAULT_MOD_LOG_COPY: ModLogCopySettings = { enabled: false, retention_days: 30, include_public: true, channel_ids: [] };
export const MOD_LOG_COPY_MAX_CHANNELS = 50;

export function validateModLogCopy(input: unknown): ConfigValidation<ModLogCopySettings> {
    return run(input, (o, bad) => {
        noUnknown(o, ['enabled', 'retention_days', 'include_public', 'channel_ids'], bad);
        if (typeof o.enabled !== 'boolean') bad('enabled', 'ENABLED', 'enabled must be true or false.');
        if (o.retention_days !== 7 && o.retention_days !== 30 && o.retention_days !== 90) bad('retention_days', 'RETENTION', 'retention_days must be 7, 30 or 90.');
        if (o.include_public !== undefined && typeof o.include_public !== 'boolean') bad('include_public', 'INCLUDE_PUBLIC', 'include_public must be true or false.');
        if (!idList(o.channel_ids ?? [], MOD_LOG_COPY_MAX_CHANNELS)) bad('channel_ids', 'CHANNELS', `channel_ids must be up to ${MOD_LOG_COPY_MAX_CHANNELS} different channel ids.`);
        return {
            enabled: o.enabled === true, retention_days: (o.retention_days as 7 | 30 | 90) ?? 30,
            include_public: o.include_public !== false, channel_ids: [...((o.channel_ids as string[] | undefined) ?? [])],
        };
    });
}

// ------------------------------------------------------------------ pinned info card (a channel setting, plan 12.4)

/** Which message in a channel is shown as the channel's pinned info card. The card is an ordinary E2EE message the author posted (type 'card'); only its id is stored. */
export interface InfoCardPin { message_id: string; position: 'top' | 'bottom' }
export function validateInfoCardPin(input: unknown): ConfigValidation<InfoCardPin> {
    return run(input, (o, bad) => {
        noUnknown(o, ['message_id', 'position'], bad);
        if (!isId(o.message_id)) bad('message_id', 'MESSAGE_ID', 'message_id must be a message id.');
        if (o.position !== 'top' && o.position !== 'bottom') bad('position', 'POSITION', 'position must be top or bottom.');
        return { message_id: o.message_id as string, position: o.position as 'top' | 'bottom' };
    });
}
