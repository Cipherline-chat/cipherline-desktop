/**
 * A bot DM shown as an ordinary DM: the Dashboard hands ChatPane and the right panel a chat of type 'dm' that carries
 * `botApp`, and the bot store's messages in the shape every DM message has. Text is drawn by ChatPane like any text;
 * a message with embeds or components, or one still sending / failed / unreadable, is type 'app_dm' (AppDmContent).
 */
import { renderDmBody, type AppDmMessage, type AppDmThread } from './appDms';
import type { AppImage } from './appImages';
import { t } from '../../i18n';

/** Why a bot DM can not be read or written, in words. */
export function appDmErrorText(code: string | null | undefined, name: string): string {
    switch (code) {
        case 'CANNOT_DM': return t('You can not message {bot} right now. It may have been removed from your servers, or one of you blocked the other.', { bot: name });
        case 'ROOT_CHANGED': return t('{bot} changed its security key. Nothing is sent to it until you check the warning.', { bot: name });
        case 'NO_DEVICES': return t('{bot} is not set up to receive messages yet.', { bot: name });
        case 'AGE_ADULT_REQUIRED': return t('Messaging bots is for adults.');
        case 'RATE_LIMITED': return t('Slow down a little, then try again.');
        case 'OFFLINE': return t('You are offline.');
        default: return t('Something went wrong. Try again.');
    }
}

export interface BotDmApp {
    appId: string;
    name: string;
    verified: boolean;
    botUserId: string;
    icon: AppImage | null;
    banner: AppImage | null;
    description: string | null;
    blocked: boolean;
    /** The DM is open and can be written to. */
    ready: boolean;
    /** Why it can not be written to (a code from the store). */
    error: string | null;
}

export interface BotChat {
    id: string;
    type: 'dm';
    title: string;
    other_user_id: string;
    avatar_url?: string;
    botApp: BotDmApp;
}

export function botChatOf(th: AppDmThread | null): BotChat | null {
    if (!th?.dmId) return null;
    // A profile that has not arrived yet: the app id stands in for the bot's account id (only used to tell sides apart).
    const botUserId = th.botUserId ?? th.appId;
    return {
        id: th.dmId,
        type: 'dm',
        title: th.name,
        other_user_id: botUserId,
        botApp: {
            appId: th.appId,
            name: th.name,
            verified: th.verified,
            botUserId,
            icon: th.icon ?? null,
            banner: th.banner ?? null,
            description: th.description ?? null,
            blocked: th.blocked === true,
            ready: !!th.dmId && th.blocked !== true && !th.loading && th.error !== 'CANNOT_DM' && th.error !== 'AGE_ADULT_REQUIRED',
            error: th.error,
        },
    };
}

export interface BotChatMessage {
    id: string;
    sender_user_id: string;
    sender_device_id: string;
    timestamp: string;
    created_at: string;
    sent_at_client: string;
    /** `card_style` is the bot's `cl_card_style`, drawn like a person's (anyone may style a DM; readers validate it). */
    content: ({ type: 'text'; text: string } | { type: 'app_dm'; text: string; appId: string; state: AppDmMessage['state']; error?: string }) & { card_style?: unknown };
}

/** The words of a bot message, for search, copy, pins and the link list. */
function wordsOf(m: AppDmMessage): string {
    if (m.text !== undefined) return m.text;
    const body = renderDmBody(m);
    if (!body) return '';
    const parts: string[] = [body.content ?? ''];
    for (const e of body.embeds ?? []) parts.push(e.title ?? '', e.url ?? '', e.description ?? '', ...(e.fields ?? []).flatMap((f) => [f.name, f.value]));
    return parts.filter(Boolean).join('\n');
}

/** A bot message that is only words is an ordinary text message. */
function isPlain(m: AppDmMessage): boolean {
    const body = renderDmBody(m);
    return !body || (!body.embeds.length && !body.components.length && !body.images.length && !body.files.length && !body.dropped);
}

const cache = new WeakMap<AppDmMessage, BotChatMessage>();

export function botChatMessages(th: AppDmThread, me: { userId: string; deviceId: string }): BotChatMessage[] {
    const botUserId = th.botUserId ?? th.appId;
    return th.messages.map((m) => {
        const hit = cache.get(m);
        if (hit && (m.mine || hit.sender_user_id === botUserId)) return hit;
        const text = wordsOf(m);
        const style = !m.mine && m.state === 'ok' ? renderDmBody(m)?.cardStyle : null;
        const card = style ? { card_style: style } : {};
        const out: BotChatMessage = {
            id: m.id,
            sender_user_id: m.mine ? me.userId : botUserId,
            sender_device_id: m.mine ? me.deviceId : `bot:${th.appId}`,
            timestamp: m.at,
            created_at: m.at,
            sent_at_client: m.at,
            content: m.state === 'ok' && isPlain(m) && text
                ? { type: 'text', text, ...card }
                : { type: 'app_dm', text, appId: th.appId, state: m.state, ...(m.error ? { error: m.error } : {}), ...card },
        };
        cache.set(m, out);
        return out;
    });
}

/** What the Shared · Media / Files / Links tiles read: the words (for links) and each picture as its own attachment row. */
export function botSharedMessages(th: AppDmThread, me: { userId: string; deviceId: string }): unknown[] {
    const rows = botChatMessages(th, me);
    return rows.flatMap((row, i) => {
        const m = th.messages[i];
        if (m.state !== 'ok') return [];
        const body = m.raw ? renderDmBody(m) : null;
        const pictures = body ? [...body.images, ...body.embeds.flatMap((e) => (e.image ? [e.image] : []))] : [];
        return [
            { ...row, content: { type: 'text', text: row.content.text } },
            ...pictures.map((p) => ({
                ...row,
                content: { type: 'attachment', attachment_id: p.attachment_id, file_key_b64: p.file_key_b64, file_nonce_b64: p.file_nonce_b64, mime: p.mime, filename: p.filename },
            })),
        ];
    });
}
