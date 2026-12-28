/**
 * Bot platform T8: how a bot / webhook post (`kind = 'app'` history row, or a live `channel:app_message`) sits in the
 * channel's message list. It becomes a SYSTEM-typed local row (`content.kind = 'app_row'`) carrying only the server's
 * row (ciphertext envelope + routing metadata, never plaintext), so every path that already treats system rows as
 * "not a member's message" (read receipts, mention scans, replies, edits, reactions, key waits) leaves it alone. The
 * opened, verified body lives only in memory in appsClient; ChatPane draws the row with AppMessageRow.
 */
import { appRow, appsUsable, ingestAppRows, parseAppRow, subscribeApps, type AppRowRaw } from './appsClient';
import { resolveNotification, type NotifDecision, type NotifMode } from '../notificationDecision';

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
 * A bot or webhook post is treated exactly like a member's message (owner, 2026-12-27: "bots are just another user"):
 * the same unread badge, mention badge, sound and pop-up, under the same rules (decideChannelMessage /
 * resolveNotification). Who it pings comes from the clear Declared block: the server checked those ids against the
 * bot's permissions and the opened body is reconciled against them, so they cannot ping someone the post does not
 * visibly mention. A silent post (suppress_notifications) makes no sound or pop-up, as a silent message does.
 */
export function decideAppRowUnread(input: {
    declared: Record<string, unknown> | null | undefined;
    userId: string | null | undefined;
    mode: NotifMode;
    windowFocused: boolean;
    isActiveConversation: boolean;
    /** The opened post's words, for the user's keywords. */
    text?: string;
    myRoleIds?: ReadonlySet<string>;
    /** Channel, category or server mute: only your own @name still counts. */
    muted?: boolean;
    keywords?: string[];
    suppressWhenActiveConv?: boolean;
    dndActive?: boolean;
    dndLetMentionsThrough?: boolean;
}): NotifDecision {
    const d = input.declared ?? {};
    const me = (input.userId ?? '').toLowerCase();
    const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);
    const silent = d.suppress_notifications === true;
    const own = !silent && !!me && strings(d.mention_user_ids).some((x) => x.toLowerCase() === me);
    const group = !silent && !input.muted && (d.mentions_everyone === true
        || strings(d.mention_role_ids).some((r) => input.myRoleIds?.has(r.toLowerCase()) || input.myRoleIds?.has(r)));
    const r = resolveNotification({
        text: input.text ?? '',
        directMention: own || group,
        groupPingOnly: group && !own,
        keywords: input.muted ? [] : (input.keywords ?? []),
        mode: input.muted ? 'none' : input.mode,
        windowFocused: input.windowFocused,
        isActiveConversation: input.isActiveConversation,
        suppressWhenActiveConv: input.suppressWhenActiveConv ?? false,
        dndActive: input.dndActive ?? false,
        dndLetMentionsThrough: input.dndLetMentionsThrough ?? false,
    });
    return silent ? { ...r, playsSound: false, showsToast: false } : r;
}

/**
 * The words of a live post once this device has opened it, for the pop-up and the keyword check: its content, else its
 * first card's title or description. '' when it cannot be opened in time (the alert then carries no words).
 * A bare `<@id>` / `<@&id>` is shown as "@…", never as a raw id.
 */
export function openedAppRowText(channelId: string, rowId: string, timeoutMs = 4000): Promise<string> {
    const read = (): string | null => {
        const view = appRow(channelId, rowId);
        if (!view || view.state === 'opening') return null;
        const b = view.body;
        const card = b?.embeds[0];
        return (b?.content || card?.title || card?.description || '').replace(/<@[&!]?[0-9a-f-]{8,}>/gi, '@…').slice(0, 500);
    };
    const now = read();
    if (now !== null) return Promise.resolve(now);
    return new Promise((resolve) => {
        const done = (text: string) => { clearTimeout(timer); off(); resolve(text); };
        const off = subscribeApps(() => { const t = read(); if (t !== null) done(t); });
        const timer = setTimeout(() => done(''), timeoutMs);
    });
}
