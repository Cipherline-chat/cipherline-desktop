/**
 * "Moderate member" dialog logic (docs/design/moderation-ux/SPEC.md 5.7): which actions a viewer may take, the
 * duration presets, what each action sends, the plain-words consequences, the server's moderation settings, the
 * warn ladder preview, the error codes and the history column's rows. Pure (no React, no I/O): unit-tested in
 * moderateModel.test.ts. The server re-checks every permission, limit and protected role; this is UX and a
 * request builder. Contract: docs/plans/mod-phase25-api.md (and mod-phase1-api.md for kick / ban / mute).
 */
import { Permissions, hasPermission } from '@cipherline/shared';
import {
    BAN_MAX_SECONDS, BAN_MIN_SECONDS, CANNED_REASONS, CLEANUP_OPTIONS, cleanReason, type DurationUnit,
} from '../../../utils/moderationOptions';
import { formatDateTime, formatFullDateTime } from '../../../utils/a11y/timeFormat';
import * as i18n from '../../../i18n';

export type ModAction = 'warn' | 'timeout' | 'kick' | 'ban';

export const ACTION_LABEL: Record<ModAction, string> = { get warn() { return i18n.t('Warn'); }, get timeout() { return i18n.t('Time out'); }, get kick() { return i18n.t('Kick'); }, get ban() { return i18n.t('Ban'); } };

const canDo = (perms: bigint, isOwner: boolean, bit: bigint) => isOwner || hasPermission(perms, Permissions.ADMINISTRATOR) || hasPermission(perms, bit);

/** Which actions THIS viewer may take. Warn is offered to every MUTE_MEMBERS holder (the server answers 503 MIGRATION_PENDING without its SQL). */
export function availableActions(perms: bigint, isOwner: boolean, _legacyCasesApi?: boolean): ModAction[] {
    const out: ModAction[] = [];
    if (canDo(perms, isOwner, Permissions.MUTE_MEMBERS)) out.push('warn', 'timeout');
    if (canDo(perms, isOwner, Permissions.KICK_MEMBERS)) out.push('kick');
    if (canDo(perms, isOwner, Permissions.BAN_MEMBERS)) out.push('ban');
    return out;
}

/** "Kick and delete their messages" is a softban: it needs BAN_MEMBERS on top of Kick. */
export const canSoftban = (perms: bigint, isOwner: boolean): boolean => canDo(perms, isOwner, Permissions.KICK_MEMBERS) && canDo(perms, isOwner, Permissions.BAN_MEMBERS);

// ── Durations ────────────────────────────────────────────────────────────────

export interface DurationPreset { id: string; label: string; seconds: number | null }
export const CUSTOM_ID = 'custom';

export const TIMEOUT_MIN_SECONDS = 60;
export const TIMEOUT_MAX_SECONDS = 28 * 86400;
export const TIMEOUT_PRESETS: DurationPreset[] = [
    { id: '60s', get label() { return i18n.t('60 seconds'); }, seconds: 60 }, { id: '5m', get label() { return i18n.t('5 minutes'); }, seconds: 300 }, { id: '10m', get label() { return i18n.t('10 minutes'); }, seconds: 600 },
    { id: '1h', get label() { return i18n.t('1 hour'); }, seconds: 3600 }, { id: '1d', get label() { return i18n.t('1 day'); }, seconds: 86400 }, { id: '1w', get label() { return i18n.t('1 week'); }, seconds: 7 * 86400 },
    { id: '28d', get label() { return i18n.t('28 days'); }, seconds: 28 * 86400 },
];
export const BAN_PRESETS: DurationPreset[] = [
    { id: '1h', get label() { return i18n.t('1 hour'); }, seconds: 3600 }, { id: '1d', get label() { return i18n.t('1 day'); }, seconds: 86400 }, { id: '3d', get label() { return i18n.t('3 days'); }, seconds: 3 * 86400 },
    { id: '7d', get label() { return i18n.t('7 days'); }, seconds: 7 * 86400 }, { id: '30d', get label() { return i18n.t('30 days'); }, seconds: 30 * 86400 }, { id: 'forever', get label() { return i18n.t('Forever'); }, seconds: null },
];
export const DEFAULT_TIMEOUT_ID = '1h';
export const DEFAULT_BAN_ID = 'forever';

const UNIT_SECONDS: Record<DurationUnit, number> = { minutes: 60, hours: 3600, days: 86400 };

export type Custom = { ok: true; seconds: number } | { ok: false; error: string };

/** A custom length typed as "<amount> <unit>", validated against the limits of THAT action. */
export function customSeconds(action: 'timeout' | 'ban', amount: string, unit: DurationUnit): Custom {
    const t = amount.trim();
    if (!/^\d{1,6}$/.test(t)) return { ok: false, error: i18n.t('Enter a whole number.') };
    const seconds = Number(t) * UNIT_SECONDS[unit];
    const [min, max] = action === 'timeout' ? [TIMEOUT_MIN_SECONDS, TIMEOUT_MAX_SECONDS] : [BAN_MIN_SECONDS, BAN_MAX_SECONDS];
    if (seconds < min) return { ok: false, error: i18n.t('At least 1 minute.') };
    if (seconds > max) return { ok: false, error: action === 'timeout' ? i18n.t('At most 28 days.') : i18n.t('At most 365 days. Choose Forever for longer.') };
    return { ok: true, seconds };
}

/** 3600 -> "1 hour", 604800 -> "7 days", 60 -> "60 seconds", 5400 -> "90 minutes". */
export function durationLabel(seconds: number): string {
    const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? '' : 's'}`;
    if (seconds % 86400 === 0) return plural(seconds / 86400, 'day');
    if (seconds % 3600 === 0) return plural(seconds / 3600, 'hour');
    if (seconds % 60 === 0 && seconds >= 120) return plural(seconds / 60, 'minute');
    return plural(seconds, 'second');
}

// ── The server's moderation settings (GET servers/:sid/mod-settings) ─────────

export interface ModReason { name: string; text: string }
export interface LadderStep { count: number; within_days: number; action: 'timeout' | 'kick' | 'ban'; duration_s?: number | null }
export interface ModLadder { enabled: boolean; warnExpiryDays: number | null; steps: LadderStep[] }
export interface ModSettings {
    pendingMigration: boolean;
    requireReason: boolean;
    /** 0 = the server does not ask about recent actions. */
    confirmRecentMinutes: number;
    defaultTimeoutS: number | null;
    banCleanupDefaultS: number | null;
    reasons: ModReason[];
    ladder: ModLadder;
}

export const DEFAULT_MOD_SETTINGS: ModSettings = {
    pendingMigration: false, requireReason: false, confirmRecentMinutes: 10, defaultTimeoutS: null, banCleanupDefaultS: null, reasons: [],
    ladder: { enabled: false, warnExpiryDays: null, steps: [] },
};

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const numOrNull = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);

/** A raw reply -> settings. Missing or malformed parts fall back to the defaults, never to a crash. */
export function parseModSettings(raw: unknown): ModSettings {
    const d = isObj(raw) ? raw : {};
    const lad = isObj(d.ladder) ? d.ladder : {};
    const steps: LadderStep[] = Array.isArray(lad.steps) ? lad.steps.flatMap((s): LadderStep[] => {
        if (!isObj(s)) return [];
        const count = numOrNull(s.count); const within = numOrNull(s.within_days);
        const action = s.action === 'timeout' || s.action === 'kick' || s.action === 'ban' ? s.action : null;
        return count && within && action ? [{ count, within_days: within, action, duration_s: numOrNull(s.duration_s) }] : [];
    }) : [];
    const reasons: ModReason[] = Array.isArray(d.reasons) ? d.reasons.flatMap((r): ModReason[] => (
        isObj(r) && typeof r.name === 'string' && typeof r.text === 'string' && r.text.trim() ? [{ name: r.name || r.text.slice(0, 32), text: r.text }] : []
    )) : [];
    return {
        pendingMigration: d.pending_migration === true,
        requireReason: d.require_reason === true,
        confirmRecentMinutes: numOrNull(d.confirm_recent_minutes) ?? DEFAULT_MOD_SETTINGS.confirmRecentMinutes,
        defaultTimeoutS: numOrNull(d.default_timeout_s),
        banCleanupDefaultS: numOrNull(d.ban_cleanup_default_s),
        reasons,
        ladder: { enabled: lad.enabled === true && steps.length > 0, warnExpiryDays: numOrNull(lad.warn_expiry_days), steps },
    };
}

export interface ReasonChip { label: string; text: string }
/** The server's canned reasons when it has any, else the built-in set. */
export function reasonChips(s: ModSettings | null): ReasonChip[] {
    return s && s.reasons.length ? s.reasons.map(r => ({ label: r.name, text: r.text })) : CANNED_REASONS.map(r => ({ label: i18n.tDynamic(r), text: i18n.tDynamic(r) }));
}

/** The server's default length as form fields: an exact preset, else Custom with the exact value; null when out of range. */
export function durationFormFor(action: 'timeout' | 'ban', seconds: number | null | undefined): Pick<ModForm, 'durationId' | 'customAmount' | 'customUnit'> | null {
    if (!seconds || seconds <= 0) return null;
    const preset = (action === 'timeout' ? TIMEOUT_PRESETS : BAN_PRESETS).find(p => p.seconds === seconds);
    if (preset) return { durationId: preset.id, customAmount: '1', customUnit: action === 'ban' ? 'days' : 'hours' };
    const unit: DurationUnit = seconds % 86400 === 0 ? 'days' : seconds % 3600 === 0 ? 'hours' : 'minutes';
    const amount = seconds / UNIT_SECONDS[unit];
    if (!Number.isInteger(amount) || !customSeconds(action, String(amount), unit).ok) return null;
    return { durationId: CUSTOM_ID, customAmount: String(amount), customUnit: unit };
}

export const cleanupIdFor = (seconds: number | null | undefined): string => CLEANUP_OPTIONS.find(o => o.seconds && o.seconds === seconds)?.id ?? 'none';
export const cleanupSeconds = (id: string): number | null => CLEANUP_OPTIONS.find(o => o.id === id)?.seconds ?? null;
export const CLEANUP_LABEL: Record<string, string> = { get none() { return i18n.t('Nothing'); }, get '1h'() { return i18n.t('Last hour'); }, get '1d'() { return i18n.t('Last day'); }, get '7d'() { return i18n.t('Last 7 days'); } };

// ── The form ─────────────────────────────────────────────────────────────────

export interface ModForm {
    action: ModAction;
    reason: string;
    durationId: string;
    customAmount: string;
    customUnit: DurationUnit;
    cleanupId: string;
    /** Warn only: 'default' (omit the field: the server's default, else never) or '7' | '30' | '90' days. */
    expiryId: string;
}

export const initialForm = (action: ModAction, settings: ModSettings | null = null): ModForm => {
    const base: ModForm = {
        action, reason: '', durationId: action === 'ban' ? DEFAULT_BAN_ID : DEFAULT_TIMEOUT_ID, customAmount: '1', customUnit: action === 'ban' ? 'days' : 'hours', cleanupId: 'none', expiryId: 'default',
    };
    if (!settings) return base;
    if (action === 'timeout') return { ...base, ...(durationFormFor('timeout', settings.defaultTimeoutS) ?? {}) };
    if (action === 'ban') return { ...base, cleanupId: cleanupIdFor(settings.banCleanupDefaultS) };
    return base;
};

/** Moving between Warn / Time out / Kick / Ban keeps what was typed and resets what no longer applies. */
export function switchAction(f: ModForm, action: ModAction, settings: ModSettings | null = null): ModForm {
    return { ...initialForm(action, settings), reason: f.reason };
}

// ── Warn expiry ──────────────────────────────────────────────────────────────

export interface ExpiryChoice { id: string; label: string }

/**
 * "Expires after": the first choice omits the field (the server's own default, else never). The API cannot say
 * "never" when the server has a default expiry, so "Never" is offered only when there is none.
 */
export function expiryChoices(s: ModSettings | null): ExpiryChoice[] {
    const def = s?.ladder.warnExpiryDays ?? null;
    const plural = (n: number) => i18n.t('{n, plural, one {# day} other {# days}}', { n });
    const out: ExpiryChoice[] = [{ id: 'default', label: def ? i18n.t('{def} (server default)', { def: plural(def) }) : i18n.t('Never') }];
    for (const d of [7, 30, 90]) if (d !== def) out.push({ id: String(d), label: plural(d) });
    return out;
}
export const expiresInDays = (f: ModForm): number | undefined => (f.expiryId === 'default' ? undefined : Number(f.expiryId));

// ── Derived values ───────────────────────────────────────────────────────────

/** The chosen length in seconds (null = forever / not applicable), or an error for a bad custom value. */
export function chosenSeconds(f: ModForm): { seconds: number | null; error: string | null } {
    if (f.action !== 'timeout' && f.action !== 'ban') return { seconds: null, error: null };
    if (f.durationId === CUSTOM_ID) {
        const c = customSeconds(f.action, f.customAmount, f.customUnit);
        return c.ok ? { seconds: c.seconds, error: null } : { seconds: null, error: c.error };
    }
    const preset = (f.action === 'timeout' ? TIMEOUT_PRESETS : BAN_PRESETS).find(p => p.id === f.durationId);
    return { seconds: preset?.seconds ?? null, error: null };
}

/** Kick + a clean-up window is a SOFTBAN (kick and delete their messages); a ban's clean-up is part of the ban. */
export const isSoftban = (f: ModForm): boolean => f.action === 'kick' && !!cleanupSeconds(f.cleanupId);

/** Why the primary button is disabled right now (plain words), or null when it can act. */
export function blockedReason(f: ModForm, requireReason: boolean): string | null {
    const d = chosenSeconds(f);
    if (d.error) return d.error;
    if (requireReason && !cleanReason(f.reason)) return i18n.t('Add a reason first. This server asks moderators to give one.');
    return null;
}

/** "Ban Wren for 7 days", "Time out Wren for 1 hour", "Kick Wren", "Kick Wren and delete messages", "Warn Wren". */
export function primaryLabel(f: ModForm, name: string): string {
    const d = chosenSeconds(f);
    switch (f.action) {
        case 'warn': return `Warn ${name}`;
        case 'kick': return isSoftban(f) ? `Kick ${name} and delete messages` : `Kick ${name}`;
        case 'timeout': return d.seconds ? `Time out ${name} for ${durationLabel(d.seconds)}` : `Time out ${name}`;
        case 'ban': return d.seconds ? `Ban ${name} for ${durationLabel(d.seconds)}` : `Ban ${name} forever`;
    }
}

/** Footer line on the left: the undo window, or the honest "cannot be brought back". */
export function footerHint(f: ModForm): string {
    if ((f.action === 'ban' || f.action === 'kick') && cleanupSeconds(f.cleanupId)) return i18n.t('Deleted messages can\'t be brought back.');
    if (f.action === 'kick') return i18n.t('They can rejoin with an invite link.');
    if (f.action === 'warn') return i18n.t('They get a notice with your reason.');
    return i18n.t('You can undo this for 10 seconds.');
}

/** What will happen, in plain words (the list under the options). */
export function consequences(f: ModForm, name: string, s: ModSettings | null = null): string[] {
    const d = chosenSeconds(f);
    switch (f.action) {
        case 'warn': {
            const choice = expiryChoices(s).find(c => c.id === f.expiryId);
            const ends = f.expiryId === 'default' && !s?.ladder.warnExpiryDays ? 'It does not expire by itself.' : `It stops counting after ${(choice?.label ?? '').replace(' (server default)', '')}.`;
            return [`${name} gets a notice with your reason.`, `It is saved as a case, so the next moderator sees it. ${ends}`];
        }
        case 'timeout': return [
            `${name} can read but cannot send messages, edit, react or speak${d.seconds ? ` for ${durationLabel(d.seconds)}` : ''}. They can still delete their own messages.`,
            'It ends by itself. You can end it sooner from Members or this dialog.',
        ];
        case 'kick': return isSoftban(f)
            ? [`${name} is removed and their messages from the ${CLEANUP_LABEL[f.cleanupId]?.toLowerCase()} are deleted.`, 'They can rejoin with a new invite link. This is not a ban.']
            : [`${name} is removed from the server and its channels.`, 'They can come back with an invite link. Their own invite links stop working.'];
        case 'ban': return [
            `${name} is removed and kept out, even with an invite link.`,
            d.seconds ? 'It lifts by itself when the time is up.' : 'It stays until a moderator lifts it.',
        ];
    }
}

// ── Requests ─────────────────────────────────────────────────────────────────

export interface ModRequest { path: 'warn' | 'mute' | 'kick' | 'ban' | 'softban'; body: Record<string, unknown> }
export interface ConfirmFlags { confirmRecent?: boolean; confirmDuplicate?: boolean }

/**
 * The one request the primary button sends. Optional fields are OMITTED, never null (the API rejects null for a string);
 * the confirm flags are sent ONLY when true, and `confirm_duplicate` only to routes that take it (ban, mute).
 */
export function buildRequest(f: ModForm, flags: ConfirmFlags = {}, extra: { reportId?: string } = {}): ModRequest {
    const reason = cleanReason(f.reason);
    const base: Record<string, unknown> = {};
    if (reason) base.reason = reason;
    const recent = (b: Record<string, unknown>) => { if (flags.confirmRecent) b.confirm_recent = true; return b; };
    const dup = (b: Record<string, unknown>) => { if (flags.confirmDuplicate) b.confirm_duplicate = true; return b; };
    const d = chosenSeconds(f);
    switch (f.action) {
        case 'warn': {
            const body = { ...base };
            const days = expiresInDays(f);
            if (days) body.expires_in_days = days;
            recent(body);
            if (extra.reportId) body.report_id = extra.reportId;
            return { path: 'warn', body };
        }
        case 'kick': {
            const clean = cleanupSeconds(f.cleanupId);
            if (clean) return { path: 'softban', body: recent({ ...base, delete_message_seconds: clean }) };
            return { path: 'kick', body: recent({ ...base }) };
        }
        case 'timeout': return { path: 'mute', body: dup(recent({ ...base, duration_seconds: d.seconds ?? 0 })) };
        case 'ban': {
            const body = { ...base };
            if (d.seconds) body.duration_seconds = Math.round(d.seconds);
            const clean = cleanupSeconds(f.cleanupId);
            if (clean) body.delete_message_seconds = clean;
            return { path: 'ban', body: dup(recent(body)) };
        }
    }
}

// ── End a timeout early ──────────────────────────────────────────────────────

/** Can this viewer end a timeout? Same bit as setting one (the server's `mute` route with a length of 0 needs MUTE_MEMBERS). */
export const canEndTimeout = (perms: bigint, isOwner: boolean): boolean => canDo(perms, isOwner, Permissions.MUTE_MEMBERS);

/**
 * When the member's timeout in force ends, or null when there is none. `knownUntil` (the roster's `muted_until`) wins; otherwise the newest
 * OPEN `timeout` case that has not run out (ending one closes its case, so a finished one is never open). Expired is not active.
 */
export function activeTimeoutUntil(
    knownUntil: string | null | undefined,
    cases: ReadonlyArray<{ action: string; status: string; expires_at: string | null }>,
    now: number = Date.now(),
): string | null {
    const live = (iso: string | null | undefined): string | null => {
        const t = iso ? Date.parse(iso) : NaN;
        return Number.isFinite(t) && t > now ? (iso as string) : null;
    };
    const direct = live(knownUntil);
    if (direct) return direct;
    let best: string | null = null;
    for (const c of cases) {
        if (c.action !== 'timeout' || c.status !== 'open') continue;
        const u = live(c.expires_at);
        if (u && (!best || Date.parse(u) > Date.parse(best))) best = u;
    }
    return best;
}

export const END_TIMEOUT_LABEL = i18n.msg('End timeout');
export const endTimeoutBanner = (name: string, until: string): string => `${name} is timed out until ${formatDateTime(Date.parse(until), undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}.`;
export const endTimeoutPrompt = (name: string): string => i18n.t('End {name}\'s timeout now? They will be told they can chat again. This is saved in the audit log.', { name });
export const endTimeoutDone = (name: string): string => `${name}'s timeout ended.`;
/** The server route that ends it (the same one Undo uses): clearing a timeout is never gated by reason, recent-action or duplicate checks. */
export const endTimeoutRequest = (): { path: 'mute'; body: { duration_seconds: 0 } } => ({ path: 'mute', body: { duration_seconds: 0 } });

/** Only these can be undone from the toast: a timeout (end it) and a ban that deleted no messages (unban). A softban has no undo. */
export function undoPath(f: ModForm): 'unmute' | 'unban' | null {
    if (f.action === 'timeout') return 'unmute';
    if (f.action === 'ban' && !cleanupSeconds(f.cleanupId)) return 'unban';
    return null;
}

export interface WarnLadderResult { step: number; action: string; duration_s: number | null; case_number?: number; applied: boolean; reason_skipped?: string }

const SKIP_WHY: Record<string, string> = { protected: 'they hold a protected role', not_member: 'they are no longer a member', failed: 'it failed' };

/** The warn ladder's outcome for the toast: "Also timed out for 1 hour." / "The automatic step was not applied (...)". */
export function ladderToast(l: WarnLadderResult | null | undefined): string | null {
    if (!l || typeof l.step !== 'number') return null;
    if (l.reason_skipped === 'automation') return 'An automation handles this warning count, so the built-in step did not run.';
    if (!l.applied) return `The automatic step was not applied${l.reason_skipped ? ` (${SKIP_WHY[l.reason_skipped] ?? l.reason_skipped})` : ''}.`;
    return `Also ${actionPhrase({ action: l.action, duration_s: l.duration_s })}.`;
}

export function successMessage(f: ModForm, name: string, caseNumber?: number | null, ladder?: WarnLadderResult | null): string {
    const d = chosenSeconds(f);
    const tail = caseNumber ? ` Case #${caseNumber}.` : '';
    switch (f.action) {
        case 'warn': { const l = ladderToast(ladder); return `${name} was warned.${tail}${l ? ` ${l}` : ''}`; }
        case 'kick': return isSoftban(f) ? `${name} was kicked and their messages from the ${CLEANUP_LABEL[f.cleanupId]?.toLowerCase()} were deleted.${tail}` : `${name} was kicked.${tail}`;
        case 'timeout': return `${name} is timed out${d.seconds ? ` for ${durationLabel(d.seconds)}` : ''}.${tail}`;
        case 'ban': return `${name} is banned${d.seconds ? ` for ${durationLabel(d.seconds)}` : ''}.${tail}`;
    }
}

// ── Errors (section 4 of the contract) ───────────────────────────────────────

export interface RecentInfo { case_number: number; action: string; minutes_ago: number }

export type ModError =
    | { kind: 'protected' | 'reason_required' | 'not_found' | 'rate' | 'pending' | 'forbidden' | 'already_banned' | 'other'; message: string }
    | { kind: 'recent'; message: string; recent: RecentInfo | null }
    | { kind: 'already_timed_out'; message: string; mutedUntil: string | null };

interface ErrShape { response?: { status?: number; data?: { message?: unknown; code?: unknown; recent?: unknown; muted_until?: unknown } } }

/** Axios error -> one of the cases a moderator action can answer. Branch on `code`, show `message`. */
export function classifyModError(e: unknown, fallback = 'That did not work. Check your connection and try again.'): ModError {
    const r = (e as ErrShape)?.response;
    const data = r?.data ?? {};
    const code = typeof data.code === 'string' ? data.code : '';
    const raw = typeof data.message === 'string' ? data.message : Array.isArray(data.message) ? String(data.message[0] ?? '') : '';
    const message = raw || fallback;
    if (code === 'PROTECTED_ROLE') return { kind: 'protected', message };
    if (code === 'REASON_REQUIRED') return { kind: 'reason_required', message };
    if (code === 'RECENT_ACTION') return { kind: 'recent', message, recent: parseRecent(data.recent) };
    if (code === 'ALREADY_BANNED') return { kind: 'already_banned', message };
    if (code === 'ALREADY_TIMED_OUT') return { kind: 'already_timed_out', message, mutedUntil: typeof data.muted_until === 'string' ? data.muted_until : null };
    if (code === 'MIGRATION_PENDING') return { kind: 'pending', message: i18n.t('This isn\'t available on this server yet.') };
    if (r?.status === 429) return { kind: 'rate', message: i18n.t('Slow down a little. Try again in a few seconds.') };
    if (r?.status === 404) return { kind: 'not_found', message: raw || i18n.t('That user was not found.') };
    if (r?.status === 403) return { kind: 'forbidden', message };
    return { kind: 'other', message };
}

/** The server sends `minutes_ago` as a decimal STRING ("2.0") although the doc says number; both are accepted. */
export function parseRecent(v: unknown): RecentInfo | null {
    if (!isObj(v)) return null;
    const n = Number(v.case_number); const mins = Number(v.minutes_ago);
    if (!Number.isInteger(n) || typeof v.action !== 'string') return null;
    return { case_number: n, action: v.action, minutes_ago: Number.isFinite(mins) ? mins : 0 };
}

const WORD: Record<string, string> = { warn: 'warn', timeout: 'timeout', get untimeout() { return i18n.t('timeout ended'); }, kick: 'kick', ban: 'ban', softban: 'softban', unban: 'unban' };

/** "Case #7 (warn) 2 minutes ago." */
export function recentText(r: RecentInfo): string {
    const m = Math.round(r.minutes_ago);
    const when = r.minutes_ago < 1 ? 'less than a minute ago' : `${m} minute${m === 1 ? '' : 's'} ago`;
    return i18n.t('Case #{case_number} ({value}) {when}.', { case_number: r.case_number, value: WORD[r.action] ?? r.action.replace(/_/g, ' '), when });
}

export interface ConfirmPrompt { flag: 'recent' | 'duplicate'; text: string }

/** An error the moderator can overrule: the question to ask and which flag the re-send carries. null = a plain refusal. */
export function confirmPromptFor(err: ModError, f: ModForm): ConfirmPrompt | null {
    if (err.kind === 'recent') return { flag: 'recent', text: i18n.t('{value} Do it anyway?', { value: err.recent ? recentText(err.recent) : 'They were actioned a moment ago.' }) };
    if (err.kind === 'already_banned' && f.action === 'ban') return { flag: 'duplicate', text: i18n.t('Already banned. Replace the reason and length?') };
    if (err.kind === 'already_timed_out') {
        const until = err.mutedUntil && Number.isFinite(Date.parse(err.mutedUntil)) ? ` until ${formatFullDateTime(new Date(err.mutedUntil))}` : '';
        return { flag: 'duplicate', text: i18n.t('Already timed out{until}. Replace the length?', { until }) };
    }
    return null;
}

/** The text shown for an error that cannot be overruled. */
export function refusalText(err: ModError, f: ModForm): string {
    if (err.kind === 'already_banned') return f.action === 'kick' ? i18n.t('Already banned. Unban them instead of kicking.') : err.message;
    if (err.kind === 'pending' && f.action === 'warn') return i18n.t('Warnings aren\'t available on this server yet.');
    // The server's sentence names the rule but not the way out (moderation audit 2026-12-07).
    if (err.kind === 'forbidden' && /equal or higher role/i.test(err.message)) {
        return i18n.t('They have a role as high as yours, so you can’t moderate them. The owner can move your role above theirs in Server settings → Roles.');
    }
    return err.message;
}

// ── Warn ladder preview ──────────────────────────────────────────────────────

export const ordinal = (n: number): string => {
    const r100 = n % 100; const r10 = n % 10;
    return `${n}${r100 >= 11 && r100 <= 13 ? 'th' : r10 === 1 ? 'st' : r10 === 2 ? 'nd' : r10 === 3 ? 'rd' : 'th'}`;
};
const daysWord = (n: number) => i18n.t('{n, plural, one {# day} other {# days}}', { n });

export function actionPhrase(s: { action: string; duration_s?: number | null }): string {
    switch (s.action) {
        case 'timeout': return s.duration_s ? `timed out for ${durationLabel(s.duration_s)}` : 'timed out';
        case 'kick': return 'kicked';
        case 'ban': return s.duration_s ? `banned for ${durationLabel(s.duration_s)}` : 'banned';
        default: return s.action.replace(/_/g, ' ');
    }
}

const SEVERITY: Record<string, number> = { timeout: 1, kick: 2, ban: 3 };
const harsher = (a: LadderStep, b: LadderStep): boolean => (SEVERITY[a.action] - SEVERITY[b.action]) > 0
    || (a.action === b.action && (a.duration_s ?? Infinity) > (b.duration_s ?? Infinity));

export interface WarnLike { status: string; created_at: string; expires_at: string | null }
export interface LadderPreview {
    /** Their open warnings, counting this one. */
    nth: number;
    fires: { step: LadderStep; index: number; n: number } | null;
    next: { step: LadderStep; remaining: number } | null;
    /** The sentence for the dialog, or null when the ladder is off. */
    text: string | null;
}

/**
 * Where the warn would land on the server's ladder. The ladder fires when a warn brings the member's open, unexpired
 * warns INSIDE a step's window to that step's count (a 4th warn does not re-fire the "3" step); the most severe step
 * wins. `warns` (their cases) makes the window exact; without it `openWarns` is used as is (an upper bound).
 */
export function ladderPreview(ladder: ModLadder, openWarns: number, warns: readonly WarnLike[] | null, now = Date.now()): LadderPreview {
    const nth = Math.max(0, openWarns) + 1;
    if (!ladder.enabled || ladder.steps.length === 0) return { nth, fires: null, next: null, text: null };
    const live = warns ? warns.filter(w => w.status === 'open' && (!w.expires_at || Date.parse(w.expires_at) > now)) : null;
    const countIn = (windowDays: number): number => (live
        ? live.filter(w => Date.parse(w.created_at) >= now - windowDays * 86_400_000).length + 1
        : nth);
    let fires: LadderPreview['fires'] = null;
    let next: LadderPreview['next'] = null;
    ladder.steps.forEach((step, index) => {
        const n = countIn(step.within_days);
        if (n === step.count) {
            if (!fires || harsher(step, fires.step)) fires = { step, index, n };
        } else if (n < step.count) {
            const remaining = step.count - n;
            const cur = next as LadderPreview['next'];
            if (!cur || remaining < cur.remaining || (remaining === cur.remaining && harsher(step, cur.step))) next = { step, remaining };
        }
    });
    const f = fires as LadderPreview['fires']; const nx = next as LadderPreview['next'];
    if (f) return { nth, fires: f, next: nx, text: i18n.t('This would be their {n} warning in {daysWord}, so they will also be {actionPhrase}.', { n: ordinal(f.n), daysWord: daysWord(f.step.within_days), actionPhrase: actionPhrase(f.step) }) };
    if (nx) {
        const more = nx.remaining === 1 ? 'One more' : `${nx.remaining} more`;
        return { nth, fires: null, next: nx, text: i18n.t('This would be their {nth} open warning. {more} within {daysWord} and they will be {actionPhrase}.', { nth: ordinal(nth), more, daysWord: daysWord(nx.step.within_days), actionPhrase: actionPhrase(nx.step) }) };
    }
    return { nth, fires: null, next: null, text: i18n.t('This would be their {nth} open warning.', { nth: ordinal(nth) }) };
}

// ── History column (GET servers/:sid/members/:uid/cases) ─────────────────────

export type CaseStatus = 'open' | 'closed' | 'revoked';

/** One case as the API sends it (docs/plans/mod-phase25-api.md section 7). */
export interface ModCase {
    case_number: number;
    action: string;
    status: CaseStatus | string;
    reason: string | null;
    duration_s: number | null;
    expires_at: string | null;
    created_at: string;
    ended_at: string | null;
    target_user_id: string | null;
    target_username: string | null;
    target_discriminator: number | string | null;
    actor_user_id: string | null;
    actor_username: string | null;
    actor_kind: 'user' | 'ladder' | 'honeypot' | string;
    actor_label: string | null;
    automatic: boolean;
    ladder_step: number | null;
    parent_case_number: number | null;
    report_id: string | null;
}

/** "Kenji", "Automatic", "Trap channel", "Former moderator #2", else "Someone". */
export const caseActor = (c: Pick<ModCase, 'actor_username' | 'actor_label'>): string => c.actor_username ?? c.actor_label ?? 'Someone';

export interface HistoryItem {
    id: string;
    caseNumber: number | null;
    kind: 'warn' | 'timeout' | 'untimeout' | 'kick' | 'ban' | 'softban' | 'unban' | 'other';
    /** "Timed out 1h" */
    label: string;
    by: string | null;
    at: string;
    reason: string | null;
    status: string;
    automatic: boolean;
    ladderStep: number | null;
    parentCaseNumber: number | null;
    expiresAt: string | null;
}

const short = (seconds: number) => durationLabel(seconds).replace(' seconds', 's').replace(' second', 's').replace(' minutes', 'm').replace(' minute', 'm')
    .replace(' hours', 'h').replace(' hour', 'h').replace(' days', 'd').replace(' day', 'd');
const KINDS = ['warn', 'timeout', 'untimeout', 'kick', 'ban', 'softban', 'unban'] as const;
const HIST_WORD: Record<string, string> = { get warn() { return i18n.t('Warned'); }, get timeout() { return i18n.t('Timed out'); }, get untimeout() { return i18n.t('Timeout ended'); }, get kick() { return i18n.t('Kicked'); }, get ban() { return i18n.t('Banned'); }, get softban() { return i18n.t('Softbanned'); }, get unban() { return i18n.t('Unbanned'); } };

/** The cases API's rows, newest first. An action this client does not know reads as itself and never crashes. */
export function historyFromCases(rows: readonly ModCase[]): HistoryItem[] {
    return rows.map(c => {
        const kind: HistoryItem['kind'] = (KINDS as readonly string[]).includes(c.action) ? c.action as HistoryItem['kind'] : 'other';
        const secs = typeof c.duration_s === 'number' && c.duration_s > 0 ? c.duration_s : null;
        const word = kind === 'other' ? c.action.replace(/_/g, ' ') : HIST_WORD[kind];
        return {
            id: `case-${c.case_number}`, caseNumber: c.case_number, kind, label: secs && (kind === 'timeout' || kind === 'ban') ? `${word} ${short(secs)}` : word,
            by: caseActor(c), at: c.created_at, reason: c.reason || null, status: c.status, automatic: !!c.automatic,
            ladderStep: c.ladder_step ?? null, parentCaseNumber: c.parent_case_number ?? null, expiresAt: c.expires_at ?? null,
        };
    });
}

const COUNTED: ReadonlyArray<HistoryItem['kind']> = ['warn', 'timeout', 'kick', 'ban', 'softban'];

/** The newest case inside the server's "confirm if recent" window (a revoked one does not count), or null. Informational: the 409 is authoritative. */
export function recentFromHistory(items: readonly HistoryItem[], minutes: number, now = Date.now()): RecentInfo | null {
    if (!(minutes > 0)) return null;
    for (const i of items) {
        if (!COUNTED.includes(i.kind) || i.status === 'revoked' || i.caseNumber === null) continue;
        const ago = (now - Date.parse(i.at)) / 60_000;
        if (ago >= 0 && ago < minutes) return { case_number: i.caseNumber, action: i.kind, minutes_ago: ago };
    }
    return null;
}
