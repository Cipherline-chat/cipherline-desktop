/**
 * Moderation gateway events that reach the UI through the window event bus (the same
 * `cipherline:*` convention `cipherline:avatar_key_saved` uses), so the hook that owns the socket does not
 * need a new positional argument per consumer.
 *
 *  - `channel:messages_redacted` { server_id, channel_id, ids[] }: a moderator's ban clean-up or purge
 *    deleted these messages server-side. Ids only, never content. The same effect as a delete marker, for
 *    rows the client may not even be able to decrypt. Sent only to the channel's viewers.
 *  - `server:mod_report` { server_id, report_id, category }: a member reported something to this server's
 *    moderators. Sent ONLY to members who can read reports; a poke, the list is refetched.
 *  - `server:mod_inbox` { server_id, kind, item_id?, code?, target_user_id? }: something landed in the Mod inbox
 *    (today kind 'automation_alert', from an automation's "Tell mods"). Moderators only; ids and a code, never text.
 *  - `server:case` { server_id, case_number, action, status }: a moderation case was opened or changed. Moderators
 *    only; a poke, the case is fetched on demand (GET servers/:sid/cases/:n).
 */
export const MESSAGES_REDACTED_EVENT = 'cipherline:messages_redacted';
export const MOD_REPORT_EVENT = 'cipherline:mod_report';
export const MOD_INBOX_EVENT = 'cipherline:mod_inbox';
/** A person joined, left, was kicked/banned or edited on a server (`server:member_joined` / `server:members_changed`). Detail: `{ server_id }`. Lets an open Settings > Members list refetch. */
export const SERVER_ROSTER_EVENT = 'cipherline:server_roster';
export const MOD_CASE_EVENT = 'cipherline:mod_case';
/**
 * THIS device just changed what the Mod inbox holds (let someone in, turned them down, closed a report or an alert). Local
 * only, never from the gateway: the server sends no poke for a decision, so without it the badge kept the old number
 * while the list said "All clear" (moderation audit 2026-12-07). Detail: `{ server_id }`.
 */
export const MOD_INBOX_CHANGED_EVENT = 'cipherline:mod_inbox_changed';
export const announceInboxChanged = (serverId: string): void => {
    window.dispatchEvent(new CustomEvent(MOD_INBOX_CHANGED_EVENT, { detail: { server_id: serverId } }));
};

export interface MessagesRedactedDetail { server_id: string; channel_id: string; ids: string[] }
export interface ModReportDetail { server_id: string; report_id: string; category: string }

export interface ModInboxDetail { server_id: string; kind: string; item_id: string | null; code: string | null; target_user_id: string | null }
export interface ModCaseDetail { server_id: string; case_number: number; action: string; status: string }

const isUuidLike = (v: unknown): v is string => typeof v === 'string' && /^[0-9a-f-]{36}$/i.test(v);

/** A raw gateway payload -> a safe detail, or null when it is malformed (never trust the wire). */
export function parseMessagesRedacted(data: unknown): MessagesRedactedDetail | null {
    const d = data as Record<string, unknown> | null;
    if (!d || typeof d !== 'object') return null;
    if (!isUuidLike(d.server_id) || !isUuidLike(d.channel_id) || !Array.isArray(d.ids)) return null;
    const ids = d.ids.filter(isUuidLike).slice(0, 500);
    return ids.length ? { server_id: d.server_id, channel_id: d.channel_id, ids } : null;
}

export function parseModReport(data: unknown): ModReportDetail | null {
    const d = data as Record<string, unknown> | null;
    if (!d || typeof d !== 'object') return null;
    if (!isUuidLike(d.server_id) || typeof d.report_id !== 'string' || typeof d.category !== 'string') return null;
    return { server_id: d.server_id, report_id: d.report_id, category: d.category.slice(0, 32) };
}

export function parseModInbox(data: unknown): ModInboxDetail | null {
    const d = data as Record<string, unknown> | null;
    if (!d || typeof d !== 'object') return null;
    if (!isUuidLike(d.server_id) || typeof d.kind !== 'string' || !d.kind) return null;
    return {
        server_id: d.server_id,
        kind: d.kind.slice(0, 32),
        item_id: typeof d.item_id === 'string' ? d.item_id.slice(0, 64) : null,
        code: typeof d.code === 'string' ? d.code.slice(0, 64) : null,
        target_user_id: isUuidLike(d.target_user_id) ? d.target_user_id : null,
    };
}

export function parseModCase(data: unknown): ModCaseDetail | null {
    const d = data as Record<string, unknown> | null;
    if (!d || typeof d !== 'object') return null;
    if (!isUuidLike(d.server_id) || typeof d.action !== 'string' || typeof d.status !== 'string') return null;
    if (typeof d.case_number !== 'number' || !Number.isInteger(d.case_number) || d.case_number < 1) return null;
    return { server_id: d.server_id, case_number: d.case_number, action: d.action.slice(0, 16), status: d.status.slice(0, 16) };
}

/**
 * Remove redacted ids from one channel's message list. Returns the SAME array when nothing matched (so a
 * React state updater can bail out of a re-render).
 */
export function dropRedacted<T extends { id?: string }>(messages: T[], ids: readonly string[]): T[] {
    if (!messages.length || !ids.length) return messages;
    const gone = new Set(ids.map(i => i.toLowerCase()));
    const next = messages.filter(m => !(typeof m?.id === 'string' && gone.has(m.id.toLowerCase())));
    return next.length === messages.length ? messages : next;
}

// ── Server Automations events (docs/plans/mod-automations-api.md section 3): ids only, the words are rendered HERE from E2EE templates ──
export const AUTOMATION_NOTICE_EVENT = 'cipherline:automation_notice';
export const AUTOMATION_PAUSED_EVENT = 'cipherline:automation_paused';
export const SCHEDULE_REFILL_EVENT = 'cipherline:schedule_refill';

export interface AutomationNoticeDetail {
    server_id: string; kind: string; template_id: string | null; variant_template_ids: string[]; channel_id: string | null; automation_id: string | null; actor_user_id: string | null;
    /** The role the notice is about (for {role}): the role the automation gives, or the one the trigger was about. */
    role_id: string | null;
}
export interface AutomationPausedDetail { server_id: string; automation_key: string; reason: string; name: string }
export interface ScheduleRefillDetail { server_id: string; schedule_id: string; remaining: number }

const shortId = (v: unknown): v is string => typeof v === 'string' && /^[A-Za-z0-9_.-]{1,64}$/.test(v);

export function parseAutomationNotice(data: unknown): AutomationNoticeDetail | null {
    const d = data as Record<string, unknown> | null;
    if (!d || typeof d !== 'object') return null;
    if (!isUuidLike(d.server_id) || typeof d.kind !== 'string' || !d.kind) return null;
    return {
        server_id: d.server_id, kind: d.kind.slice(0, 24), template_id: shortId(d.template_id) ? d.template_id : null,
        variant_template_ids: Array.isArray(d.variant_template_ids) ? d.variant_template_ids.filter(shortId).slice(0, 5) : [],
        channel_id: isUuidLike(d.channel_id) ? d.channel_id : null, automation_id: isUuidLike(d.automation_id) ? d.automation_id : null,
        actor_user_id: isUuidLike(d.actor_user_id) ? d.actor_user_id : null,
        role_id: isUuidLike(d.role_id) ? d.role_id : null,
    };
}
export function parseAutomationPaused(data: unknown): AutomationPausedDetail | null {
    const d = data as Record<string, unknown> | null;
    if (!d || typeof d !== 'object' || !isUuidLike(d.server_id) || typeof d.automation_key !== 'string' || typeof d.reason !== 'string') return null;
    return { server_id: d.server_id, automation_key: d.automation_key.slice(0, 64), reason: d.reason.slice(0, 32), name: typeof d.name === 'string' ? d.name.slice(0, 80) : '' };
}
export function parseScheduleRefill(data: unknown): ScheduleRefillDetail | null {
    const d = data as Record<string, unknown> | null;
    if (!d || typeof d !== 'object' || !isUuidLike(d.server_id) || !isUuidLike(d.schedule_id) || typeof d.remaining !== 'number' || !Number.isFinite(d.remaining)) return null;
    return { server_id: d.server_id, schedule_id: d.schedule_id, remaining: Math.max(0, Math.floor(d.remaining)) };
}
