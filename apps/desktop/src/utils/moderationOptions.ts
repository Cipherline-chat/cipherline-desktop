/**
 * Moderation dialogs: the choices a moderator makes (reason, temporary-ban duration, "delete their
 * messages") and how they become the request body. Pure (no React, no I/O) so the rules are unit-tested
 * (moderationOptions.test.ts). The server enforces every limit again; this is UX and a request builder.
 *
 * Contract: docs/plans/mod-phase1-api.md.
 */

/** Longest reason the dialogs accept (the API takes up to 500; shorter keeps audit rows and the Bans list readable). */
import * as i18n from '../i18n';
export const MOD_REASON_MAX = 300;

/** One-click reasons. Tapping one fills the field; the moderator can still edit it. */
export const CANNED_REASONS = [i18n.msg('Spam'), i18n.msg('Harassment'), i18n.msg('Raid / sock puppet'), i18n.msg('Breaking the rules'), i18n.msg('Scam or phishing')] as const;

/** Shortest and longest temporary ban the API accepts (seconds). */
export const BAN_MIN_SECONDS = 60;
export const BAN_MAX_SECONDS = 365 * 24 * 60 * 60;

export interface BanDurationPreset { id: string; label: string; seconds: number | null }
export const BAN_DURATION_PRESETS: BanDurationPreset[] = [
    { id: 'perm', get label() { return i18n.t('Permanent'); }, seconds: null },
    { id: '1h', get label() { return i18n.t('1 hour'); }, seconds: 3600 },
    { id: '1d', get label() { return i18n.t('1 day'); }, seconds: 86400 },
    { id: '7d', get label() { return i18n.t('7 days'); }, seconds: 7 * 86400 },
    { id: '30d', get label() { return i18n.t('30 days'); }, seconds: 30 * 86400 },
];
export const CUSTOM_DURATION_ID = 'custom';

/** "Delete their messages from the last ..." — exactly the windows the API accepts. */
export interface CleanupOption { id: string; label: string; seconds: number | null }
export const CLEANUP_OPTIONS: CleanupOption[] = [
    { id: 'none', get label() { return i18n.t('Don\'t delete any'); }, seconds: null },
    { id: '1h', get label() { return i18n.t('Previous hour'); }, seconds: 3600 },
    { id: '1d', get label() { return i18n.t('Previous 24 hours'); }, seconds: 86400 },
    { id: '7d', get label() { return i18n.t('Previous 7 days'); }, seconds: 604800 },
];

export type DurationUnit = 'minutes' | 'hours' | 'days';
const UNIT_SECONDS: Record<DurationUnit, number> = { minutes: 60, hours: 3600, days: 86400 };

export type CustomDuration = { ok: true; seconds: number } | { ok: false; error: string };

/** A custom duration typed as "<amount> <unit>" -> seconds, or the reason it is not allowed. */
export function customDurationSeconds(amountText: string, unit: DurationUnit): CustomDuration {
    const t = amountText.trim();
    if (!/^\d{1,6}$/.test(t)) return { ok: false, error: i18n.t('Enter a whole number.') };
    const seconds = Number(t) * UNIT_SECONDS[unit];
    if (seconds < BAN_MIN_SECONDS) return { ok: false, error: i18n.t('At least 1 minute.') };
    if (seconds > BAN_MAX_SECONDS) return { ok: false, error: i18n.t('At most 365 days. Leave it permanent for longer.') };
    return { ok: true, seconds };
}

export function cleanReason(raw: string | undefined | null): string | undefined {
    const t = (raw ?? '').trim().slice(0, MOD_REASON_MAX);
    return t.length ? t : undefined;
}

export interface ModOptions {
    reason?: string;
    /** Temporary ban length; undefined = permanent. */
    durationSeconds?: number;
    /** Also delete the target's messages from the last N seconds. */
    deleteMessageSeconds?: number;
}

/** POST …/members/:uid/kick body. Optional fields are OMITTED, never sent as null (the API rejects null for a string). */
export function buildKickBody(o: ModOptions): { reason?: string } {
    const reason = cleanReason(o.reason);
    return reason ? { reason } : {};
}

/** POST …/members/:uid/ban body. */
export function buildBanBody(o: ModOptions): { reason?: string; duration_seconds?: number; delete_message_seconds?: number } {
    const body: { reason?: string; duration_seconds?: number; delete_message_seconds?: number } = {};
    const reason = cleanReason(o.reason);
    if (reason) body.reason = reason;
    if (typeof o.durationSeconds === 'number' && o.durationSeconds >= BAN_MIN_SECONDS && o.durationSeconds <= BAN_MAX_SECONDS) {
        body.duration_seconds = Math.round(o.durationSeconds);
    }
    if (o.deleteMessageSeconds && CLEANUP_OPTIONS.some(c => c.seconds === o.deleteMessageSeconds)) {
        body.delete_message_seconds = o.deleteMessageSeconds;
    }
    return body;
}

/** The Bans list's "how long" cell: "Permanent", "Expires in 3 days", "Expires in 40 minutes". */
export function formatBanExpiry(bannedUntil: string | null | undefined, now = Date.now()): string {
    if (!bannedUntil) return i18n.t('Permanent');
    const t = Date.parse(bannedUntil);
    if (!Number.isFinite(t)) return i18n.t('Permanent');
    const ms = t - now;
    if (ms <= 0) return i18n.t('Expiring now');
    const mins = Math.ceil(ms / 60_000);
    if (mins < 60) return i18n.t('{mins, plural, one {Expires in # minute} other {Expires in # minutes}}', { mins });
    const hours = Math.ceil(mins / 60);
    if (hours < 48) return i18n.t('{hours, plural, one {Expires in # hour} other {Expires in # hours}}', { hours });
    const days = Math.ceil(hours / 24);
    return i18n.t('Expires in {days} days', { days });
}

// ── Bulk ban: paste user ids ────────────────────────────────────────────────

export const BULK_BAN_MAX = 200;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface ParsedIdList { ids: string[]; invalid: string[]; overLimit: boolean }

/** Split pasted text on whitespace / commas / semicolons; lower-case, de-duplicate, flag what is not a uuid. */
export function parseUserIdList(text: string): ParsedIdList {
    const seen = new Set<string>();
    const ids: string[] = [];
    const invalid: string[] = [];
    for (const raw of text.split(/[\s,;]+/)) {
        const t = raw.trim();
        if (!t) continue;
        if (!UUID_RE.test(t)) { if (!invalid.includes(t)) invalid.push(t); continue; }
        const id = t.toLowerCase();
        if (!seen.has(id)) { seen.add(id); ids.push(id); }
    }
    return { ids: ids.slice(0, BULK_BAN_MAX), invalid, overLimit: ids.length > BULK_BAN_MAX };
}

export function buildBulkBanBody(ids: string[], o: ModOptions) {
    return { user_ids: ids.slice(0, BULK_BAN_MAX), ...buildBanBody(o) };
}

// ── Purge ───────────────────────────────────────────────────────────────────

export const PURGE_MAX = 500;

/** Purge count typed by the moderator -> 1..500, or an error. */
export function parsePurgeCount(text: string): { ok: true; count: number } | { ok: false; error: string } {
    const t = text.trim();
    if (!/^\d{1,4}$/.test(t)) return { ok: false, error: i18n.t('Enter a whole number.') };
    const n = Number(t);
    if (n < 1) return { ok: false, error: i18n.t('At least 1 message.') };
    if (n > PURGE_MAX) return { ok: false, error: i18n.t('At most {PURGE_MAX} messages at a time.', { PURGE_MAX }) };
    return { ok: true, count: n };
}

export function buildPurgeBody(count: number, fromUserId?: string | null): { count: number; from_user_id?: string } {
    return fromUserId ? { count, from_user_id: fromUserId } : { count };
}
