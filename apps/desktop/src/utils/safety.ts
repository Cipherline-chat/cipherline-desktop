/**
 * Server safety (moderation suite Phase 2): the client-side half. Types for the API contract
 * (docs/plans/mod-phase2-api.md), the plain-language copy for every Protection level, the knob metadata
 * the "Advanced" disclosure renders, request builders and gateway-event parsers.
 *
 * UX ONLY. The server enforces every gate, budget and permission; nothing here is a security boundary and
 * the preset VALUES are never hard-coded here (the API sends them in `presets`), only their wording.
 */

import { t } from '../i18n';
export const PROTECTION_LEVELS = ['off', 'relaxed', 'balanced', 'strict'] as const;
export type ProtectionLevel = (typeof PROTECTION_LEVELS)[number];

export type JoinApproval = 'off' | 'lockdown_only' | 'failing_gate' | 'always';
export type RaidMode = 'off' | 'alert' | 'lockdown';
export type AntiNukeMode = 'alert' | 'freeze' | 'strip';
export type InvitePolicy = 'as_set' | 'mods_only' | 'paused';
export type LockdownJoinMode = 'queue' | 'pause';

export interface SafetySettings {
    /**
     * `require_verified_email` is RETIRED (2026-11-28): every account has to verify its email to use the app at all, so the API ignores it
     * and no screen offers it. It is still on the wire for older APIs and stored rows; never read it for a decision.
     */
    join: { min_account_age_hours: number; require_verified_email: boolean; pow_difficulty: number; approval: JoinApproval };
    raid: { mode: RaidMode; joins_per_minute: number; lockdown_minutes: number };
    antinuke: {
        mode: AntiNukeMode;
        budgets: { channel_delete: number; role_delete: number; kick: number; ban: number; purge: number; permission_grant: number };
    };
    invites: InvitePolicy;
    dm: { friend_request_min_days: number; pause_in_lockdown: boolean };
    lockdown: {
        join_mode: LockdownJoinMode; quarantine_recent: boolean; slowmode_seconds: number;
        /** The saved lockdown preset (absent on an API that predates the lockdown upgrade). See utils/lockdownPlan.ts. */
        scope?: 'both' | 'chat' | 'joins'; exempt_role_ids?: string[] | null; duration_minutes?: number | null; auto_on_raid?: boolean;
    };
    /** Ban sync between the moderators' own opted-in servers (absent on an older API). */
    ban_sync?: { enabled: boolean; share_reasons: boolean };
}

export interface SafetyRule { title: string; detail?: string }

export interface SafetyView {
    pending_migration: boolean;
    configured: boolean;
    level: ProtectionLevel;
    custom: boolean;
    overrides: Record<string, unknown>;
    settings: SafetySettings;
    presets: Record<ProtectionLevel | 'lockdown', SafetySettings>;
    limits: Record<string, number>;
    server_kind: 'friends' | 'community' | 'public' | null;
    rules: SafetyRule[];
    wizard_completed: boolean;
    owner_user_id: string;
    trusted_admins: Array<{ user_id: string; username: string | null; discriminator: string | null }>;
    lockdown: { active: boolean; until: string | null; auto: boolean; started_by: string | null; started_at: string | null; opts: Record<string, unknown> };
    raid: { joins_last_minute: number | null; threshold: number; member_count: number };
    pending_join_requests: number;
    /** The moderation document (docs/plans/mod-phase25-api.md section 3). Absent on an API that predates it. */
    mod?: ModDoc;
}

export type HoneypotAction = 'quarantine' | 'timeout' | 'kick' | 'ban';
export type JoinCheckHit = 'refuse' | 'queue' | 'alert';
export type GeneratedNameCheck = 'trailing_digits' | 'word_word_digits' | 'random_letters' | 'hex_run';
export interface ModJoinChecks {
    created_within_hours: number;
    created_between: { from: string | null; to: string | null } | null;
    name_patterns: string[];
    generated_name: { enabled: boolean; checks: GeneratedNameCheck[] };
    on_hit: JoinCheckHit;
}
export interface ModHoneypot { channel_id: string | null; action: HoneypotAction; duration_s: number; cleanup_window_s: number }
export interface ModLogs {
    mod_log_channel_id: string | null;
    /** `settings` = changes to safety and rule settings. Absent on an API that predates it (treated as off). */
    categories: { moderation: boolean; invites: boolean; safety: boolean; settings?: boolean };
    include_automated: boolean;
    /** Tier B (owner decision still open): a stored preference only. Nothing logs members' edits and deletes yet. */
    edits_deletes?: boolean;
}
export type SpamAction = 'alert' | 'timeout';
export interface SpamRuleBase { enabled: boolean; window_s: number; action: SpamAction; timeout_s: number; test_only: boolean }
export interface ModSpam {
    flood: SpamRuleBase & { messages: number };
    reaction_spam: SpamRuleBase & { reactions: number };
}
export type AiChanges = 'allowed' | 'blocked';
export interface ModConfigLite { join_checks: ModJoinChecks; honeypot: ModHoneypot; logs: ModLogs; spam: ModSpam; ai_changes: AiChanges }
export interface ModDoc { pending_migration: boolean; config: Partial<Omit<ModConfigLite, 'spam'>> & { spam?: { flood?: Partial<ModSpam['flood']>; reaction_spam?: Partial<ModSpam['reaction_spam']> } }; suggested_ladder?: unknown[]; warnings: string[];
    /** Built-in warning steps a switched-on automation takes over (same warning count): one result, not two. */
    ladder_notes?: Array<{ step: number; count: number; automation: string; action: string }> }

export interface JoinRequestRow {
    id: string; user_id: string; username: string | null; discriminator: string | number | null;
    reason: string; gate_results: { failed?: string[] }; status: string; created_at: string; decided_at: string | null;
    account_created_at: string; email_verified: boolean;
}

// ── Plain-language copy ─────────────────────────────────────────────────────────────────────────

export interface LevelCopy { label: string; tagline: string; bullets: string[] }

/** What each level does, in words an owner can read in five seconds. Pinned by safety.test.ts. */
export const LEVEL_COPY: Record<ProtectionLevel, LevelCopy> = {
    off: {
        get label() { return t('Off'); },
        get tagline() { return t('No automatic protection. Best for a tiny private group.'); },
        get bullets() { return [t('Anyone with a link can join'), t('Mass deletions are only reported to you, never blocked')]; },
    },
    relaxed: {
        get label() { return t('Relaxed'); },
        get tagline() { return t('Friendly: nothing gets in anyone’s way. You just get a heads-up.'); },
        get bullets() { return [t('Anyone with a link can join'), t('You are alerted if lots of people join at once'), t('Mass deletions are reported to you')]; },
    },
    balanced: {
        get label() { return t('Balanced'); },
        get tagline() { return t('Recommended. Stops throwaway accounts and rogue moderators.'); },
        get bullets() { return [t('Accounts must be at least a day old to join'), t('A sudden flood of joins locks the server down automatically'), t('A moderator who deletes too much is stopped and you are told')]; },
    },
    strict: {
        get label() { return t('Strict'); },
        get tagline() { return t('For big public communities. Newcomers wait for a moderator.'); },
        get bullets() { return [t('Accounts under a week old wait for a moderator to let them in'), t('New members solve a quick puzzle before joining'), t('Only moderators can create invites'), t('A moderator who deletes too much loses their powerful roles')]; },
    },
};

export const LOCKDOWN_COPY: LevelCopy = {
    get label() { return t('Lockdown'); },
    get tagline() { return t('Pause the server while you deal with a raid. Temporary, and ending it puts everything back.'); },
    get bullets() { return [t('New invites are paused'), t('New joins wait for approval (or are paused)'), t('People who just joined become read-only'), t('Slowmode in every text channel')]; },
};

export const LOCKDOWN_DURATIONS = [
    { id: '30', get label() { return t('30 minutes'); }, minutes: 30 },
    { id: '60', get label() { return t('1 hour'); }, minutes: 60 },
    { id: '360', get label() { return t('6 hours'); }, minutes: 360 },
    { id: 'open', get label() { return t('Until I end it'); }, minutes: null },
] as const;

export const SERVER_KINDS = [
    { id: 'friends' as const, get label() { return t('Friends & family'); }, get blurb() { return t('People you know. Keep it relaxed.'); }, level: 'relaxed' as ProtectionLevel },
    { id: 'community' as const, get label() { return t('Community'); }, get blurb() { return t('A group that is open to new people.'); }, level: 'balanced' as ProtectionLevel },
    { id: 'public' as const, get label() { return t('Public & large'); }, get blurb() { return t('Open to anyone. Expect trolls and raids.'); }, level: 'strict' as ProtectionLevel },
];

export const STARTER_RULES: SafetyRule[] = [
    { get title() { return t('Be kind and respectful'); } },
    { get title() { return t('No spam or advertising'); } },
    { get title() { return t('No NSFW content'); } },
    { get title() { return t('Stay on topic'); } },
    { get title() { return t('No self-promotion'); } },
    { get title() { return t('English only'); } },
];

export const RULES_MAX = 25;
export const RULE_TITLE_MAX = 120;
export const RULE_DETAIL_MAX = 300;

// ── Settings helpers ────────────────────────────────────────────────────────────────────────────

/** "Balanced", or "Custom (based on Balanced)" when the owner changed any knob. */
export function levelLabel(level: ProtectionLevel, custom: boolean): string {
    const base = LEVEL_COPY[level].label;
    return custom ? t('Custom (based on {base})', { base }) : base;
}

export function ageLabel(hours: number): string {
    if (hours <= 0) return t('No minimum');
    if (hours < 24) return t('{hours, plural, one {# hour} other {# hours}}', { hours });
    const d = hours / 24;
    if (d === 7) return t('1 week');
    if (d === 14) return t('2 weeks');
    return Number.isInteger(d) ? t('{d, plural, one {# day} other {# days}}', { d }) : t('{hours} hours', { hours });
}

/** The account-age gate as an owner reads it: "Any age", "At least 3 days old". Never a bare number with no unit or noun. */
export function accountAgeLabel(hours: number): string {
    return hours <= 0 ? t('Any age') : t('At least {ageLabel} old', { ageLabel: ageLabel(hours) });
}

export const ACCOUNT_AGE_OPTIONS = [0, 1, 24, 72, 168, 336, 720].map(h => ({ value: String(h), label: accountAgeLabel(h) }));
/** The options for a stored value that is not one of the presets (an API or blueprint can set any hour count). */
export const accountAgeOptions = (hours: number) => (ACCOUNT_AGE_OPTIONS.some(o => o.value === String(hours)) ? ACCOUNT_AGE_OPTIONS : [...ACCOUNT_AGE_OPTIONS, { value: String(hours), label: accountAgeLabel(hours) }]);
export const PUZZLE_OPTIONS = [
    { value: '0', get label() { return t('Off'); } }, { value: '10', get label() { return t('Quick (about a second)'); } }, { value: '14', get label() { return t('Standard (a few seconds)'); } }, { value: '16', get label() { return t('Hard (up to half a minute)'); } },
];
export const APPROVAL_OPTIONS: Array<{ value: JoinApproval; label: string }> = [
    { value: 'off', get label() { return t('Nobody (turn away people who do not meet the above)'); } },
    { value: 'lockdown_only', get label() { return t('Only during a lockdown'); } },
    { value: 'failing_gate', get label() { return t('Anyone who does not meet the above waits for approval'); } },
    { value: 'always', get label() { return t('Everyone waits for approval'); } },
];
export const RAID_MODE_OPTIONS: Array<{ value: RaidMode; label: string }> = [
    { value: 'off', get label() { return t('Do nothing'); } },
    { value: 'alert', get label() { return t('Alert the moderators'); } },
    { value: 'lockdown', get label() { return t('Start a lockdown automatically'); } },
];
export const ANTINUKE_MODE_OPTIONS: Array<{ value: AntiNukeMode; label: string }> = [
    { value: 'alert', get label() { return t('Only tell the owner'); } },
    { value: 'freeze', get label() { return t('Stop them and tell the owner'); } },
    { value: 'strip', get label() { return t('Stop them, remove their powerful roles, tell the owner'); } },
];
export const INVITE_POLICY_OPTIONS: Array<{ value: InvitePolicy; label: string }> = [
    { value: 'as_set', get label() { return t('Anyone with the permission'); } },
    { value: 'mods_only', get label() { return t('Moderators only'); } },
    { value: 'paused', get label() { return t('Nobody (paused)'); } },
];
export const BUDGET_LABELS: Record<keyof SafetySettings['antinuke']['budgets'], string> = {
    get channel_delete() { return t('Delete channels'); }, get role_delete() { return t('Delete roles'); }, get kick() { return t('Kick members'); }, get ban() { return t('Ban members'); },
    get purge() { return t('Bulk-delete messages'); }, get permission_grant() { return t('Hand out powerful permissions'); },
};

/** Which knob paths differ from the level's preset, for the "changed" dots in Advanced. */
export function changedFromPreset(settings: SafetySettings, preset: SafetySettings, path: string): boolean {
    const get = (o: unknown) => path.split('.').reduce<unknown>((a, k) => (a && typeof a === 'object' ? (a as Record<string, unknown>)[k] : undefined), o);
    return JSON.stringify(get(settings)) !== JSON.stringify(get(preset));
}

/** A one-line description of what the current settings do at the join door (the live summary). */
export function joinSummary(s: SafetySettings): string {
    const parts: string[] = [];
    if (s.join.approval === 'always') parts.push('every new member waits for approval');
    else {
        if (s.join.min_account_age_hours > 0) parts.push(`accounts must be at least ${ageLabel(s.join.min_account_age_hours)} old`);
        if (s.join.pow_difficulty > 0) parts.push('a quick puzzle is required');
        if (s.join.approval === 'failing_gate') parts.push('anyone who does not meet those waits for approval');
    }
    return parts.length ? parts.join(', ') : t('anyone with a link can join');
}

// ── Request builders ────────────────────────────────────────────────────────────────────────────

export interface LockdownChoices { durationId: string; joinMode: LockdownJoinMode; quarantine: boolean; slowmode: boolean; slowmodeSeconds: number; staffOnly?: boolean }

export function buildLockdownBody(c: LockdownChoices): Record<string, unknown> {
    const d = LOCKDOWN_DURATIONS.find(x => x.id === c.durationId) ?? LOCKDOWN_DURATIONS[1];
    return {
        duration_minutes: d.minutes,
        join_mode: c.joinMode,
        quarantine_recent: c.quarantine,
        slowmode_seconds: c.slowmode ? c.slowmodeSeconds : 0,
        // Only sent when on: an older API would reject an unknown key, and off is its default.
        ...(c.staffOnly ? { staff_only: true } : {}),
    };
}

export interface WizardAnswers {
    kind: 'friends' | 'community' | 'public' | null;
    level: ProtectionLevel | null;
    requireApproval: boolean | null;
    minAgeHours: number | null;
    rules: SafetyRule[];
}

/** The wizard's answers as the POST servers/:sid/safety/setup body. Unanswered = omitted = the level default. */
export function buildSetupBody(a: WizardAnswers): Record<string, unknown> {
    const body: Record<string, unknown> = {};
    if (a.kind) body.server_kind = a.kind;
    if (a.level) body.level = a.level;
    if (a.requireApproval !== null) body.require_approval = a.requireApproval;
    if (a.minAgeHours !== null) body.min_account_age_hours = a.minAgeHours;
    const rules = cleanRules(a.rules);
    if (rules.length) body.rules = rules;
    return body;
}

export function cleanRules(rules: SafetyRule[]): SafetyRule[] {
    return rules
        .map(r => ({ title: r.title.trim().slice(0, RULE_TITLE_MAX), ...(r.detail?.trim() ? { detail: r.detail.trim().slice(0, RULE_DETAIL_MAX) } : {}) }))
        .filter(r => r.title.length > 0)
        .slice(0, RULES_MAX);
}

// ── Join flow: errors and the puzzle ────────────────────────────────────────────────────────────

export type JoinOutcome =
    | { kind: 'joined'; data: Record<string, unknown> }
    | { kind: 'pending'; requestId: string; serverId: string; serverName: string | null }
    /** `data` = the refusal's own fields (`qualifies_at`, `banned_until`...), for the calm member-facing states (utils/modState/joinStates.ts). */
    | { kind: 'error'; code: string | null; message: string; data?: Record<string, unknown> };

type PostFn = (body: Record<string, unknown>) => Promise<{ data: Record<string, unknown> }>;

const errData = (e: unknown): { status?: number; data?: Record<string, unknown> } => {
    const r = (e as { response?: { status?: number; data?: Record<string, unknown> } })?.response;
    return { status: r?.status, data: r?.data };
};

/**
 * Accept an invite through the server's join gates. `post` sends POST invites/:code/accept with the given
 * body. A server that wants a puzzle answers 403 JOIN_POW_REQUIRED with a challenge; we solve it (in the
 * Electron main process, off the UI thread) and retry ONCE with the solution. A queued join answers 403
 * JOIN_PENDING_APPROVAL, which is a normal outcome (a waiting screen), not an error. Every other refusal
 * carries a plain sentence in `message` that is shown as-is.
 */
export async function acceptWithGates(post: PostFn, solvePow?: (token: string, difficulty: number) => Promise<string | null>): Promise<JoinOutcome> {
    const attempt = async (body: Record<string, unknown>): Promise<JoinOutcome | { retry: { token: string; difficulty: number } }> => {
        try {
            const res = await post(body);
            return { kind: 'joined', data: res.data ?? {} };
        } catch (e) {
            const { data } = errData(e);
            const code = typeof data?.code === 'string' ? data.code : null;
            if (code === 'JOIN_PENDING_APPROVAL') {
                return {
                    kind: 'pending',
                    requestId: String(data?.request_id ?? ''),
                    serverId: String(data?.server_id ?? ''),
                    serverName: typeof data?.server_name === 'string' ? data.server_name : null,
                };
            }
            if (code === 'JOIN_POW_REQUIRED' && typeof data?.challenge_token === 'string' && typeof data?.difficulty === 'number') {
                return { retry: { token: data.challenge_token, difficulty: data.difficulty } };
            }
            const message = typeof data?.message === 'string' ? data.message : (e instanceof Error ? t('Failed to join') : t('Failed to join'));
            return { kind: 'error', code, message, ...(data ? { data } : {}) };
        }
    };
    const first = await attempt({});
    if (!('retry' in first)) return first;
    if (!solvePow) return { kind: 'error', code: 'JOIN_POW_REQUIRED', message: t('This server asks new members to solve a puzzle, which needs the Cipherline desktop app.') };
    const nonce = await solvePow(first.retry.token, first.retry.difficulty).catch(() => null);
    if (!nonce) return { kind: 'error', code: 'JOIN_POW_REQUIRED', message: t('Could not solve the join puzzle. Try again.') };
    const second = await attempt({ challenge_token: first.retry.token, pow_solution: nonce });
    if ('retry' in second) return { kind: 'error', code: 'JOIN_POW_REQUIRED', message: t('The join puzzle was not accepted. Try again.') };
    return second;
}

// ── Gateway events ──────────────────────────────────────────────────────────────────────────────

export const LOCKDOWN_EVENT = 'cipherline:server_lockdown';
export const SAFETY_ALERT_EVENT = 'cipherline:safety_alert';
export const JOIN_DECISION_EVENT = 'cipherline:join_decision';
export const SAFETY_CHANGED_EVENT = 'cipherline:safety_changed';

const isUuidLike = (v: unknown): v is string => typeof v === 'string' && /^[0-9a-f-]{36}$/i.test(v);
const obj = (d: unknown): Record<string, unknown> | null => (d && typeof d === 'object' ? d as Record<string, unknown> : null);

/**
 * `server:lockdown`. `staff_only` / `slowmode_seconds` (added 2026-12-01) are the join side's extras every member may know: with them
 * the app shows "Only staff can chat" in place of the message box instead of letting a send be refused. Absent from an older API = off.
 */
export interface LockdownDetail {
    server_id: string; active: boolean; until: string | null;
    scope?: { joins: boolean; chat: boolean } | null;
    staff_only?: boolean;
    slowmode_seconds?: number;
}
export function parseLockdown(data: unknown): LockdownDetail | null {
    const d = obj(data);
    if (!d || !isUuidLike(d.server_id) || typeof d.active !== 'boolean') return null;
    const until = typeof d.until === 'string' && !Number.isNaN(Date.parse(d.until)) ? d.until : null;
    const sc = obj(d.scope);
    const slow = typeof d.slowmode_seconds === 'number' && Number.isFinite(d.slowmode_seconds) ? Math.max(0, Math.floor(d.slowmode_seconds)) : 0;
    return {
        server_id: d.server_id, active: d.active, until,
        ...(sc ? { scope: { joins: sc.joins === true, chat: sc.chat === true } } : {}),
        staff_only: d.active && d.staff_only === true,
        slowmode_seconds: d.active ? slow : 0,
    };
}

/**
 * A safety poke. `server_id` + `kind` are always there; the rest are the optional ids and numbers a given kind carries
 * (honeypot_trip: user_id, channel_id, action, applied; join_check: user_id, check; raid_detected: joins_last_minute;
 * automod_flag: message_id, flags; antinuke: action, blocked). Ids and numbers only, never text.
 */
export interface SafetyAlertDetail {
    server_id: string; kind: string; auto?: boolean;
    user_id?: string; channel_id?: string; message_id?: string;
    action?: string; check?: string; applied?: boolean; blocked?: boolean;
    flags?: number; joins_last_minute?: number;
    /** The stored row behind this poke (when the API could persist it): lets a reload find the same alert again. */
    item_id?: string;
    /** Flood / reaction spam: the rule was in Test only mode, and how many posts tripped it. */
    test?: boolean; count?: number;
}
export function parseSafetyAlert(data: unknown): SafetyAlertDetail | null {
    const d = obj(data);
    if (!d || !isUuidLike(d.server_id) || typeof d.kind !== 'string') return null;
    const out: SafetyAlertDetail = { server_id: d.server_id, kind: d.kind.slice(0, 32) };
    if (typeof d.auto === 'boolean') out.auto = d.auto;
    for (const k of ['user_id', 'channel_id', 'message_id', 'item_id'] as const) if (isUuidLike(d[k])) out[k] = d[k] as string;
    if (typeof d.test === 'boolean') out.test = d.test;
    for (const k of ['action', 'check'] as const) if (typeof d[k] === 'string' && d[k]) out[k] = (d[k] as string).slice(0, 32);
    for (const k of ['applied', 'blocked'] as const) if (typeof d[k] === 'boolean') out[k] = d[k] as boolean;
    for (const k of ['flags', 'joins_last_minute', 'count'] as const) if (typeof d[k] === 'number' && Number.isFinite(d[k])) out[k] = Math.max(0, Math.min(1_000_000, Math.trunc(d[k] as number)));
    return out;
}

export interface JoinDecisionDetail { server_id: string; request_id: string; decision: 'approved' | 'denied' }
export function parseJoinDecision(data: unknown): JoinDecisionDetail | null {
    const d = obj(data);
    if (!d || !isUuidLike(d.server_id) || typeof d.request_id !== 'string') return null;
    if (d.decision !== 'approved' && d.decision !== 'denied') return null;
    return { server_id: d.server_id, request_id: d.request_id, decision: d.decision };
}

/** Toast text for a safety alert poke (moderators only). */
export function alertText(a: SafetyAlertDetail, serverName?: string): string {
    const where = serverName ? ` in ${serverName}` : '';
    switch (a.kind) {
        case 'raid_detected': return serverName ? t('Lots of people are joining {server} at once.', { server: serverName }) : t('Lots of people are joining at once.');
        case 'lockdown_started': return a.auto
            ? (serverName ? t('Raid protection locked down {server}.', { server: serverName }) : t('Raid protection started a lockdown.'))
            : (serverName ? t('Another moderator locked down {server}.', { server: serverName }) : t('Another moderator started a lockdown.'));
        case 'join_request': return serverName ? t('Someone is waiting for approval to join {server}.', { server: serverName }) : t('Someone is waiting for approval to join.');
        default: return t('Safety alert{where}.', { where });
    }
}

/** "ends in 24 min", "until you end it", "ended". */
export function lockdownEnds(until: string | null, now = Date.now()): string {
    if (!until) return 'until a moderator ends it';
    const ms = Date.parse(until) - now;
    if (!(ms > 0)) return 'ending now';
    const m = Math.ceil(ms / 60_000);
    return m >= 90 ? `for about ${Math.round(m / 60)} more hours` : `for about ${m} more minute${m === 1 ? '' : 's'}`;
}
