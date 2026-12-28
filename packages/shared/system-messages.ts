/**
 * Persistent system messages in a server channel (member joined / left / was
 * kicked / was banned).
 *
 * These are REAL rows in the channel's history (`channel_messages` with
 * `kind = 'system'`), not an ephemeral push: they are returned by
 * `GET /v1/channels/:cid/messages` in the same order as any other row, so a
 * member who was offline, a member who reloads, and the joiner themself all see
 * them. Docs: docs/system-messages.md.
 *
 * The server stores NO plaintext and NO names for them. A row carries only the
 * event and the user ids (metadata the server already holds in `server_members`
 * and the moderation audit log). When it SERVES a row it also attaches those
 * users' CURRENT display identity (`SystemMessageUser`, read live, never
 * stored), so a client can name someone who has since left. A deleted account's
 * id arrives as null (the FK is ON DELETE SET NULL) and reads `DELETED_USER_NAME`;
 * an id the client still cannot resolve reads `FORMER_MEMBER_NAME`.
 *
 * Additive: nothing here changes an existing type.
 */

export const SYSTEM_MESSAGE_EVENTS = [
    'member_join', 'member_leave', 'member_kick', 'member_ban',
    // Someone boosted the server. subject = the booster.
    'server_boost',
    // Moderator-log feed (moderation Phase 2.5): server-generated METADATA rows written into the one private channel an owner
    // picks as the mod log. subject = the member acted on (null for a purge of everyone), actor = the moderator (null =
    // "Automatic"). Never any message text. Older clients do not know these and drop them.
    'mod_warn', 'mod_timeout', 'mod_kick', 'mod_ban', 'mod_softban', 'mod_unban', 'mod_pardon', 'mod_purge', 'mod_honeypot',
    'mod_invite_create', 'mod_invite_use', 'mod_invite_revoke', 'mod_lockdown_start', 'mod_lockdown_end',
    'mod_flood', 'mod_reaction_spam', 'mod_lockdown_extend', 'mod_settings_change',
] as const;
export type SystemMessageEvent = (typeof SYSTEM_MESSAGE_EVENTS)[number];

/** Shown in place of a name the client cannot resolve (an id it has no identity for). */
export const FORMER_MEMBER_NAME = 'A former member';
/** Shown for a row whose user id is null: the account was deleted (the FK is ON DELETE SET NULL). */
export const DELETED_USER_NAME = 'Deleted user';

/**
 * Who a system row is about (or who acted), as the server serves it ALONGSIDE
 * the ids since 2026-12 (`system_subject` / `system_actor`): the user's CURRENT
 * display identity, read from `users` when the row is served and never stored
 * on the row (apps/api/src/servers/system-row-identity.ts). Null when the
 * account is deleted or the read failed. An older server omits both fields;
 * clients then resolve the name themselves, as before.
 */
export interface SystemMessageUser {
    user_id: string;
    username: string;
    discriminator: number | null;
    /** Avatar attachment id (an encrypted blob, same as everywhere else). */
    avatar_url: string | null;
    avatar_decoration: string | null;
    profile_theme: { primary: string; accent: string } | null;
    cosmetic_options: Record<string, unknown> | null;
}
/** Shown in place of a moderator the client cannot resolve. */
export const A_MODERATOR_NAME = 'a moderator';
/** Shown for the actor of an automatic action (warn ladder, trap channel, raid protection) in the moderator log. */
export const AUTOMATIC_ACTOR_NAME = 'Automatic';

export function isSystemMessageEvent(v: unknown): v is SystemMessageEvent {
    return typeof v === 'string' && (SYSTEM_MESSAGE_EVENTS as readonly string[]).includes(v);
}

/**
 * The system-row variant of a channel history row, as returned by
 * `GET /v1/channels/:cid/messages?include_system=1`. The encrypted-payload
 * fields are null on these rows (and ONLY on these rows — a CHECK constraint
 * enforces `kind = 'system'` <=> payload null AND `system_event` non-null).
 * Regular rows carry `kind: 'message'` (older servers omit the field; treat a
 * missing `kind` as `'message'`).
 */
export interface SystemChannelHistoryRow {
    id: string;
    channel_id: string;
    kind: 'system';
    system_event: SystemMessageEvent;
    /** The user the event is about. Null once that account is deleted. */
    system_subject_user_id: string | null;
    /** The moderator who acted (kick / ban only). Null for join / leave, or once deleted. */
    system_actor_user_id: string | null;
    created_at: string;
    expires_at: string | null;
    /** The subject's / actor's current display identity (see `SystemMessageUser`). Absent from older servers. */
    system_subject?: SystemMessageUser | null;
    system_actor?: SystemMessageUser | null;
    sender_device_id: null;
    sender_user_id: null;
    sender_identity_pub_b64: '';
    epoch: null;
    nonce_b64: null;
    ciphertext_b64: null;
    signature_b64: null;
    reply_to_id: null;
    mentions_everyone: false;
    deleted: false;
}

/**
 * WebSocket `channel:system_message` payload — the live twin of the history row
 * above (same ids, same meaning). Sent to members who can VIEW_CHANNEL the
 * system channel. A client that is offline gets the row from history instead;
 * the two are de-duplicated by `message_id` === history `id`.
 */
export interface ChannelSystemMessageEvent {
    channel_id: string;
    server_id: string;
    message_id: string;
    kind: 'system';
    system_event: SystemMessageEvent;
    system_subject_user_id: string | null;
    system_actor_user_id: string | null;
    created_at: string;
    /** Same as the history row's (see `SystemMessageUser`). Absent from older servers. */
    system_subject?: SystemMessageUser | null;
    system_actor?: SystemMessageUser | null;
}

/** Display text for a system row. Pass already-resolved names; a missing name
 *  falls back (`FORMER_MEMBER_NAME` for the subject, `A_MODERATOR_NAME` for the actor). */
export function systemMessageText(
    event: SystemMessageEvent,
    subjectName?: string | null,
    actorName?: string | null,
): string {
    const subject = subjectName && subjectName.trim() ? subjectName : FORMER_MEMBER_NAME;
    const actor = actorName && actorName.trim() ? actorName : A_MODERATOR_NAME;
    // A moderator-log row with no actor was done by the server itself (warn ladder, trap channel, raid protection).
    const auto = actorName && actorName.trim() ? actorName : AUTOMATIC_ACTOR_NAME;
    switch (event) {
        case 'member_join':  return `${subject} joined the server.`;
        case 'member_leave': return `${subject} left the server.`;
        case 'member_kick':  return `${subject} was kicked by ${actor}.`;
        case 'member_ban':   return `${subject} was banned by ${actor}.`;
        case 'server_boost': return `${subject} boosted the server!`;
        case 'mod_warn':     return `${auto} warned ${subject}.`;
        case 'mod_timeout':  return `${auto} timed out ${subject}.`;
        case 'mod_kick':     return `${auto} kicked ${subject}.`;
        case 'mod_ban':      return `${auto} banned ${subject}.`;
        case 'mod_softban':  return `${auto} soft-banned ${subject} (banned, messages deleted, unbanned).`;
        case 'mod_unban':    return `${auto} unbanned ${subject}.`;
        case 'mod_pardon':   return `${auto} pardoned a warning for ${subject}.`;
        case 'mod_purge':    return `${auto} deleted messages in a channel.`;
        case 'mod_honeypot': return `${subject} posted in the trap channel.`;
        case 'mod_invite_create': return `${auto} created an invite.`;
        case 'mod_invite_use':    return `${subject} joined with an invite from ${auto}.`;
        case 'mod_invite_revoke': return `${auto} revoked an invite.`;
        case 'mod_lockdown_start': return `${auto} started a lockdown.`;
        case 'mod_lockdown_end':   return `${auto} ended the lockdown.`;
        case 'mod_flood':          return `${subject} was caught sending messages too fast.`;
        case 'mod_reaction_spam':  return `${subject} was caught reacting too fast.`;
        case 'mod_lockdown_extend': return `${auto} extended the lockdown.`;
        case 'mod_settings_change': return `${auto} changed a safety setting.`;
    }
}
