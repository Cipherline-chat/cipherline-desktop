/**
 * Bot platform T8: how a bot / webhook post (`kind = 'app'` history row, or a live `channel:app_message`) sits in the
 * channel's message list. It becomes a SYSTEM-typed local row (`content.kind = 'app_row'`) carrying only the server's
 * row (ciphertext envelope + routing metadata, never plaintext), so every path that already treats system rows as
 * "not a member's message" (read receipts, mention scans, replies, edits, reactions, key waits) leaves it alone. The
 * opened, verified body lives only in memory in appsClient; ChatPane draws the row with AppMessageRow.
 */
import { appsUsable, ingestAppRows, parseAppRow, type AppRowRaw } from './appsClient';
import { resolveNotification, type NotifMode } from '../notificationDecision';

export const APP_ROW_KIND = 'app_row';

export interface AppRowContent { type: 'system'; kind: typeof APP_ROW_KIND; raw: AppRowRaw }
export interface AppRowMessage {
    id: string;
    content: AppRowContent;
    sender_device_id: '';
    sender_user_id: null;
    timestamp: string;
    conversation_id: string;
}

export function isRawAppRow(r: { kind?: unknown } | null | undefined): boolean {
    return !!r && r.kind === 'app';
}

export function isAppRowContent(c: unknown): c is AppRowContent {
    return !!c && typeof c === 'object' && (c as { type?: unknown }).type === 'system' && (c as { kind?: unknown }).kind === APP_ROW_KIND
        && !!(c as { raw?: unknown }).raw;
}

/**
 * Every bot / webhook row of a history read goes to the apps store, INCLUDING rows the message list already holds (those
 * are reused without a decrypt, so without this a re-read after a reconnect would never see an edit the live events
 * missed) and deleted ones (a tombstone). The store skips versions it already has.
 */
export function feedAppRows(channelId: string, raws: readonly { kind?: unknown }[]): void {
    if (!appsUsable()) return;
    const app = raws.filter(isRawAppRow);
    if (app.length) ingestAppRows(channelId, app);
}

/** A served app row → its local list row (null when malformed, deleted, or apps are off), and hand it to the opener. */
export function appRowMessage(channelId: string, raw: unknown): AppRowMessage | null {
    if (!appsUsable()) return null;
    const row = parseAppRow(raw);
    if (!row || row.channel_id !== channelId || row.deleted) return null;
    ingestAppRows(channelId, [raw]);
    return {
        id: row.message_id,
        content: { type: 'system', kind: APP_ROW_KIND, raw: row },
        sender_device_id: '',
        sender_user_id: null,
        timestamp: row.created_at,
        conversation_id: channelId,
    };
}

/**
 * Bot gap 12: a live bot / webhook post counts toward the channel's unread badge like a member's message, under the
 * same rules (utils/notificationDecision.resolveNotification): not when you are looking at it, not in a muted channel.
 * It is a MENTION (red badge) only when the bot's clear Declared block names you or says @everyone. Those ids are the
 * ones the server checked against the bot's permissions and that the opened body is reconciled against (a body that
 * disagrees is shown with its mentions dropped), so they cannot ping someone the post does not visibly mention.
 * Bot posts never sound or toast here (the phone wake already covers away-from-desk); that stays a member-message thing.
 */
export function decideAppRowUnread(input: {
    declared: Record<string, unknown> | null | undefined;
    userId: string | null | undefined;
    mode: NotifMode;
    windowFocused: boolean;
    isActiveConversation: boolean;
}): { countsUnread: boolean; countsMention: boolean } {
    const d = input.declared ?? {};
    const me = (input.userId ?? '').toLowerCase();
    const ids = Array.isArray(d.mention_user_ids) ? d.mention_user_ids.filter((x): x is string => typeof x === 'string') : [];
    const directMention = d.suppress_notifications !== true && (d.mentions_everyone === true || (!!me && ids.some((x) => x.toLowerCase() === me)));
    const r = resolveNotification({
        text: '',
        directMention,
        keywords: [],
        mode: input.mode,
        windowFocused: input.windowFocused,
        isActiveConversation: input.isActiveConversation,
        suppressWhenActiveConv: false,
        dndActive: false,
        dndLetMentionsThrough: false,
    });
    return { countsUnread: r.countsUnread, countsMention: r.countsMention };
}
