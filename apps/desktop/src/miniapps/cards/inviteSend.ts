/**
 * Sends one invite from the dialog on the ordinary E2EE paths: a channel card through `sendCard` (rules, franking,
 * sender key), a DM or group card through the same send a message uses. A card that leaves the app's server names it
 * and carries a server invite when the sender may make one; somebody who is not in that server and cannot be invited
 * is not sent a card they could do nothing with.
 */
import { sanitizeEmbedImage, type EmbedImage } from '@cipherline/shared';
import { API_BASE } from '../../constants';
import { createThumbUploader } from '../../utils/linkEmbeds/uploadThumb';
import type { ThumbUploader } from '../../utils/linkEmbeds/prepare';
import { peekRoster } from '../../utils/serverRosterCache';
import { t } from '../../i18n';
import type { MentionsLinks } from '../mentions/host';
import { CardSendError, miniappsSessionToken, sendCard, sendWords } from './sendCard';
import type { CardDialog } from './postDialogState';
import type { InviteTarget } from './inviteTargets';
import { oneAtATime } from './inviteTargets';

export interface InviteContext {
    links: MentionsLinks | null;
    /** The server invite for the app's server, made once per dialog and only when a card leaves it. */
    invite: () => Promise<string | null>;
    newId: () => string;
    /** §27: uploads a page's picture, sealed, for one place. */
    upload: (place: { channelId: string } | { conversationId: string }, picture: Blob) => ReturnType<ThumbUploader>;
}

export class InviteError extends Error {}

const uploadPicture: InviteContext['upload'] = (place, picture) => {
    const token = miniappsSessionToken();
    if (!token) return Promise.reject(new Error('not signed in'));
    return createThumbUploader({ token, apiBase: API_BASE, ...place })(picture);
};

export function inviteContext(links: MentionsLinks | null, serverId: string, newId: () => string = () => crypto.randomUUID(), upload: InviteContext['upload'] = uploadPicture): InviteContext {
    let made: Promise<string | null> | null = null;
    return {
        links, newId, upload,
        invite: () => (made ??= Promise.resolve(links?.makeInvite?.(serverId) ?? null).catch(() => null)),
    };
}

const failText = (e: unknown): string => {
    if (e instanceof InviteError) return e.message;
    const why = e instanceof CardSendError ? e.why : 'failed';
    // A rule's refusal already says which rule, in the composer's words (sendCard).
    if (why === 'rules_blocked') return (e as CardSendError).message;
    return {
        rules_pending: t('This server\'s rules are still loading.'),
        no_key: t('This channel\'s key hasn\'t arrived yet.'),
        offline: t('You are offline.'),
        not_allowed: t('You can\'t post there.'),
        rate_limited: t('Too many messages just now. Wait a moment.'),
        failed: t('It did not send.'),
    }[why];
};
export { failText as inviteFailText };

/** What the member wrote with it. `sent`: the places that have the words already, so trying a card again does not repeat them. */
export interface InviteNote { text: string; sent: Set<string> }

/** §27: a page's picture, ready to go with the card. */
export type CardShot = { bytes: Uint8Array; width: number; height: number };

/** The card with its picture uploaded for this one place. A picture that will not upload is left out: the card still goes. */
async function withPicture<T extends object>(ctx: InviteContext, card: T, shot: CardShot | null, place: Parameters<InviteContext['upload']>[0]): Promise<T & { picture?: EmbedImage }> {
    if (!shot) return card;
    try {
        const ref = await ctx.upload(place, new Blob([shot.bytes as BlobPart], { type: 'image/jpeg' }));
        const picture = sanitizeEmbedImage({ mime: 'image/jpeg', width: shot.width, height: shot.height, ...ref, byte_size: ref.byte_size ?? shot.bytes.length });
        return picture ? { ...card, picture } : card;
    } catch { return card; }
}

export async function sendInvite(ctx: InviteContext, open: CardDialog, to: InviteTarget, note?: InviteNote, shot: CardShot | null = null): Promise<void> {
    const card = { ...open.card, ...(open.page ? { site: open.page.site } : {}), client_msg_id: ctx.newId() };
    // The words go first, as one would type them. Refused words stop the card too.
    const words = async (go: (text: string, id: string) => Promise<unknown>) => {
        const text = note?.text.trim();
        if (!note || !text || note.sent.has(to.key) || oneAtATime(ctx.links, to)) return;
        await go(text, ctx.newId());
        note.sent.add(to.key);
    };
    if ((to.kind === 'channel' || to.kind === 'app') && to.serverId === open.serverId) {
        await words((text, id) => sendWords(to.serverId, to.channelId, text, id));
        await sendCard(to.serverId, to.channelId, await withPicture(ctx, card, shot, { channelId: to.channelId }));
        return;
    }
    const invite = await ctx.invite();
    const away = { ...card, server_id: open.serverId, ...(invite ? { invite } : {}) };
    if (to.kind === 'channel' || to.kind === 'app') {
        await words((text, id) => sendWords(to.serverId, to.channelId, text, id));
        await sendCard(to.serverId, to.channelId, await withPicture(ctx, away, shot, { channelId: to.channelId }));
        return;
    }
    let conversationId = to.conversationId;
    if (to.kind === 'person' && to.userId && !invite) {
        const roster = peekRoster(open.serverId);
        if (roster && !roster.members.some(m => m.user_id === to.userId)) {
            const server = ctx.links?.servers?.().find(s => s.serverId === open.serverId)?.name;
            throw new InviteError(server
                ? t('They are not in {server}, and you can\'t invite people to it.', { server })
                : t('They are not in this server, and you can\'t invite people to it.'));
        }
    }
    if (!conversationId && to.kind === 'person' && to.userId) conversationId = (await ctx.links?.ensureDm?.(to.userId)) ?? null;
    if (!conversationId) throw new InviteError(t('It did not send.'));
    const say = async (content: Parameters<NonNullable<MentionsLinks['sendToConversation']>>[1]) => {
        if (!(await ctx.links?.sendToConversation?.(conversationId, content))) throw new InviteError(t('It did not send.'));
    };
    await words((text, id) => say({ type: 'text', text, client_msg_id: id }));
    await say(await withPicture(ctx, away, shot, { conversationId }));
}
