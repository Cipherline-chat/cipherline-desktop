/**
 * CROSS-CHANNEL REPLIES (docs/plans/cross-channel-reply.md) — the pure rules the composer, the reply quote and the
 * jump share. Pick Reply on a message in one channel, open another channel of the SAME server, and the reply goes
 * there; the quote in the new message names where the original lives and clicking it jumps back.
 *
 * What travels: exactly what a same-channel reply sends — `reply_to_id` inside the encrypted content — plus, in the
 * POST body only, `reply_to_channel_id` (a statement of intent the server checks; it already knows the answer from
 * reply_to_id). Never the quoted text or its author: every reader resolves the quote from the source channel
 * themselves, which they can only do if they could read that channel anyway.
 *
 * What comes back per reader (server-filtered, cross-channel-reply.ts in the API):
 *   - `reply_to_channel_id`  the reader may read the source: resolve the quote there, jump on click;
 *   - `reply_unavailable`    the reader may not: "Replying to a message you can't see" — no channel, no content, no fetch;
 *   - neither                an ordinary same-channel reply (unchanged).
 */
import { channelLabel } from './appChatRules';
import { Permissions } from '@cipherline/shared';
import { msg, t, tDynamic } from '../i18n';

/** channelHistoryMerge's "couldn't decrypt" placeholder test, inlined (importing it would close a module cycle through
 *  pendingSend, which imports this file). */
const isUndecryptablePlaceholder = (m: { content?: unknown } | null | undefined): boolean => {
    const c = m?.content as { type?: string; kind?: string } | undefined;
    return c?.type === 'system' && c?.kind === 'encrypted';
};

/** The API's refusal codes (apps/api/src/servers/cross-channel-reply.ts — keep in lockstep). */
export const CROSS_REPLY_CODES = {
    NOT_FOUND: 'REPLY_TARGET_NOT_FOUND',
    DELETED: 'REPLY_TARGET_DELETED',
    NOT_REPLYABLE: 'REPLY_TARGET_NOT_REPLYABLE',
    SOURCE_FORBIDDEN: 'REPLY_SOURCE_FORBIDDEN',
    CHANNEL_NOT_ALLOWED: 'REPLY_CHANNEL_NOT_ALLOWED',
} as const;

/**
 * The reply the user picked, held ABOVE the chat pane so it follows them from channel to channel inside one server.
 * `authorName` / `snippet` are what the composer chip shows, captured when Reply was picked (the source channel was
 * open then); they are local UI state and are never sent.
 */
export interface PendingReply {
    serverId: string;
    channelId: string;
    messageId: string;
    authorName: string | null;
    snippet: string;
}

export type ReplyMode =
    | { kind: 'none' }
    /** The source channel itself: today's reply, unchanged. */
    | { kind: 'same'; messageId: string }
    /** Another channel of the same server: the reply follows. */
    | { kind: 'cross'; reply: PendingReply };

/** How the pending reply applies to the channel on screen. A reply from another server never applies (it is cancelled). */
export function replyModeFor(pending: PendingReply | null | undefined, here: { serverId?: string | null; channelId?: string | null }): ReplyMode {
    if (!pending || !here.channelId) return { kind: 'none' };
    if (pending.channelId === here.channelId) return { kind: 'same', messageId: pending.messageId };
    if (here.serverId && pending.serverId === here.serverId) return { kind: 'cross', reply: pending };
    return { kind: 'none' };
}

/**
 * Does the pending reply survive what is on screen now? Only while the user stays inside the server it came from:
 * another server, a DM / group, Home or any other tab cancels it. A channel of the same server (any kind, even one
 * without a composer) keeps it.
 */
export function shouldKeepPendingReply(
    pending: PendingReply | null | undefined,
    view: { tab: string; serverId: string | null | undefined; channelServerId?: string | null; dmOpen: boolean },
): boolean {
    if (!pending) return false;
    if (view.tab !== 'servers' || view.dmOpen) return false;
    const here = view.channelServerId ?? view.serverId ?? null;
    return here === pending.serverId;
}

/** Where a stored row's reply points, as the server told THIS reader. */
export type ReplySource = { kind: 'same' } | { kind: 'cross'; channelId: string } | { kind: 'hidden' };

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * The two reply fields of a history row / live event, validated at the boundary: a UUID or nothing, `true` or
 * nothing. Spread into the stored row (`...replyWireFields(row)`); anything malformed is dropped (the reply then
 * reads as an ordinary one whose original is not here — never a crash).
 */
export function replyWireFields(raw: { reply_to_channel_id?: unknown; reply_unavailable?: unknown } | null | undefined): { reply_to_channel_id?: string; reply_unavailable?: true } {
    if (!raw) return {};
    if (raw.reply_unavailable === true) return { reply_unavailable: true };
    if (typeof raw.reply_to_channel_id === 'string' && UUID_RE.test(raw.reply_to_channel_id)) return { reply_to_channel_id: raw.reply_to_channel_id };
    return {};
}

export function replySourceOf(msg: { reply_to_channel_id?: unknown; reply_unavailable?: unknown } | null | undefined, currentChannelId: string | null | undefined): ReplySource {
    const f = replyWireFields(msg);
    if (f.reply_unavailable) return { kind: 'hidden' };
    if (f.reply_to_channel_id && f.reply_to_channel_id !== currentChannelId) return { kind: 'cross', channelId: f.reply_to_channel_id };
    return { kind: 'same' };
}

/** Resolution of one cross-channel original, as the reader's client sees it. */
export type CrossReplyStatus = 'idle' | 'loading' | 'found' | 'deleted' | 'forbidden' | 'error';

const statusOf = (err: unknown): number | undefined => (err as { response?: { status?: number } } | null)?.response?.status;

/**
 * Classify a by-id fetch of the original from its channel (`GET /channels/:src/messages?ids=<id>`): a tombstone or no
 * row = deleted (the 30-day sweep, or a delete); 403 / 404 = the reader can no longer read that channel (or it is
 * gone); anything else failing = a retryable error.
 */
export function classifyOriginalFetch(outcome: { rows?: ReadonlyArray<{ id?: unknown; deleted?: unknown }>; error?: unknown }, messageId: string): CrossReplyStatus {
    if (outcome.error !== undefined) {
        const s = statusOf(outcome.error);
        if (s === 403 || s === 404) return 'forbidden';
        return 'error';
    }
    const row = (outcome.rows ?? []).find(r => r?.id === messageId);
    if (!row || row.deleted === true) return 'deleted';
    return 'found';
}

/** The send-failure line for a refused cross-channel reply, or null when the error is not one of ours. */
export function crossReplySendError(err: unknown): string | null {
    const data = (err as { response?: { data?: { code?: unknown; message?: unknown } } } | null)?.response?.data;
    switch (data?.code) {
        case CROSS_REPLY_CODES.DELETED: return 'The message you replied to was deleted';
        case CROSS_REPLY_CODES.NOT_FOUND: return 'The message you replied to no longer exists';
        case CROSS_REPLY_CODES.SOURCE_FORBIDDEN: return "You no longer have access to the message you replied to";
        case CROSS_REPLY_CODES.NOT_REPLYABLE: return "That message can't be replied to";
        case CROSS_REPLY_CODES.CHANNEL_NOT_ALLOWED: return "You can't reply to that message here";
    }
    // An API from before cross-channel replies refuses the unknown field outright (whitelist validation).
    const msg = data?.message;
    const text = Array.isArray(msg) ? msg.join(' ') : typeof msg === 'string' ? msg : '';
    if (statusOf(err) === 400 && text.includes('reply_to_channel_id')) return 'Replying across channels needs a server update';
    return null;
}

const hasBit = (perms: string | undefined, bit: bigint): boolean | undefined => {
    if (perms === undefined) return undefined;
    try { return (BigInt(perms) & bit) === bit; } catch { return undefined; }
};

/**
 * Is there another text channel in this server the user may post in? Decides whether Reply is offered in a channel
 * where they cannot write (an announcements channel): the reply has somewhere to go. Unknown permissions count as
 * "may post" (the composer is equally permissive; the server has the last word).
 */
export function canReplyElsewhere(
    channels: ReadonlyArray<{ channel_id: string; kind: string; my_permissions?: string }> | null | undefined,
    currentChannelId: string | null | undefined,
): boolean {
    return (channels ?? []).some(c => c.kind === 'text' && c.channel_id !== currentChannelId && hasBit(c.my_permissions, Permissions.SEND_MESSAGES) !== false);
}

/** What the reader may do in the source channel per the channel list they hold (VIEW + READ_MESSAGE_HISTORY). */
export function canReadChannel(channel: { my_permissions?: string } | null | undefined): boolean {
    if (!channel) return false;
    const bits = Permissions.VIEW_CHANNEL | Permissions.READ_MESSAGE_HISTORY;
    return hasBit(channel.my_permissions, bits) !== false;
}

/** The quote of a cross-channel (or hidden) reply, ready to draw. */
export interface CrossQuoteView {
    state: 'resolved' | 'locked' | 'loading' | 'opening' | 'deleted' | 'forbidden' | 'hidden' | 'error';
    /** "#announcements" — only for a reader who may read it; never in the hidden state. */
    channelName: string | null;
    author: string | null;
    line: string;
    /** Click opens the source and jumps (resolved / locked / loading); retries (error); nothing otherwise. */
    action: 'open' | 'retry' | null;
    aria: string;
}

export const HIDDEN_REPLY_LINE = msg("Replying to a message you can't see");

/**
 * Build the quote. `channel` is the source as found in the reader's OWN channel list (null = not in it: they lost
 * access since the row was annotated). `target` is the original if this device holds it.
 */
export function crossQuoteView(input: {
    source: ReplySource;
    channel: { name: string; my_permissions?: string } | null;
    status: CrossReplyStatus;
    opening?: boolean;
    target?: { content?: unknown } | null;
    author?: string | null;
    lineOf: (content: unknown) => string;
}): CrossQuoteView | null {
    const { source } = input;
    if (source.kind === 'same') return null;
    if (source.kind === 'hidden') {
        return { state: 'hidden', channelName: null, author: null, line: tDynamic(HIDDEN_REPLY_LINE), action: null, aria: tDynamic(HIDDEN_REPLY_LINE) };
    }
    if (!input.channel || !canReadChannel(input.channel) || input.status === 'forbidden') {
        const line = t('You no longer have access to this message');
        return { state: 'forbidden', channelName: null, author: null, line, action: null, aria: t('Reply. {line}', { line }) };
    }
    const channelName = channelLabel(input.channel);
    if (input.status === 'deleted') {
        const line = t('Original message was deleted');
        return { state: 'deleted', channelName, author: null, line, action: null, aria: t('Reply to a message in {channelName}. {line}', { channelName, line }) };
    }
    if (input.target) {
        const author = input.author ?? null;
        if (isUndecryptablePlaceholder(input.target)) {
            const line = t('Waiting for this channel\'s key');
            return { state: input.opening ? 'opening' : 'locked', channelName, author, line, action: 'open', aria: t('Reply to {value} in {channelName}. {line}. Open the original', { value: author ?? 'a message', channelName, line }) };
        }
        const line = input.lineOf(input.target.content);
        return { state: input.opening ? 'opening' : 'resolved', channelName, author, line, action: 'open', aria: t('Reply to {value} in {channelName}: {line}. Open the original', { value: author ?? 'a message', channelName, line }) };
    }
    if (input.status === 'error') {
        const line = t('Couldn\'t load the original. Retry');
        return { state: 'error', channelName, author: null, line, action: 'retry', aria: t('Reply to a message in {channelName}. {line}', { channelName, line }) };
    }
    const line = t('Loading the original…');
    return { state: input.opening ? 'opening' : 'loading', channelName, author: null, line, action: 'open', aria: t('Reply to a message in {channelName}. Loading. Open the original', { channelName }) };
}

/** The toast for a jump that could not land. */
export function crossJumpFailureToast(result: 'deleted' | 'forbidden' | 'error'): { title: string; message: string } {
    if (result === 'deleted') return { title: t('Message deleted'), message: t('The message this replies to was deleted.') };
    if (result === 'forbidden') return { title: t('No access'), message: t('You no longer have access to the channel that message is in.') };
    return { title: t('Couldn\'t open that message'), message: t('Check your connection and try again.') };
}
