/**
 * Posts an app card into a channel as the member (contract §9.5): the same encrypt-then-send pipeline as a quick
 * reply in a channel (Dashboard `sendQuickReply`, channel branch): the server's rules check the visible text first,
 * the message is franked, sealed under the channel's sender key in main (`encryptChannelMessage`), POSTed, and
 * appended locally (there is no self fan-out).
 *
 * Dashboard registers the session (token, ids, the local-append callback) once; the frame runtime calls `sendCard`.
 */
import axios from 'axios';
import { apiUrl } from '../../utils/apiPath';
import { frankForSend, frankingHeaders } from '../../utils/franking';
import { checkTextForSend, markRulesChecked } from '../../utils/rules/rulesRegistry';
import { ownRulesAuthor } from '../../utils/rules/ownAuthor';
import { MiniappError, type MiniappCardContent } from '../contract';
import { askForAppKey } from '../runtime/records';

export interface CardSenderSession {
    token: string;
    userId: string;
    deviceId: string;
    /** Dashboard's handleChannelMessageSent: shows the sent card in this device's own view. */
    onSent: (msg: { id: string; content: unknown; sender_device_id: string; sender_user_id: string | null; timestamp: string; conversation_id: string }) => void;
}

let session: CardSenderSession | null = null;
export function registerMiniappCardSender(s: CardSenderSession | null): void { session = s; }
/** The signed-in session's token, for what is drawn in chat (a live room card has no token of its own). */
export const miniappsSessionToken = (): string | null => session?.token ?? null;

/** Why a card did not go, so the invite dialog can say it in plain words. */
export type SendWhy = 'rules_blocked' | 'rules_pending' | 'no_key' | 'offline' | 'not_allowed' | 'rate_limited' | 'failed';
export class CardSendError extends MiniappError {
    readonly why: SendWhy;
    constructor(code: ConstructorParameters<typeof MiniappError>[0], message: string, why: SendWhy) { super(code, message); this.why = why; }
}

export const sendCard = (serverId: string, channelId: string, content: MiniappCardContent & { client_msg_id: string }): Promise<string> =>
    send(serverId, channelId, content, `${content.title}\n${content.body}`);
/** The words a member puts with a card: an ordinary message of theirs, so every client shows it and every rule applies to it. */
export const sendWords = (serverId: string, channelId: string, text: string, clientMsgId: string): Promise<string> =>
    send(serverId, channelId, { type: 'text', text, client_msg_id: clientMsgId }, text);

async function send(serverId: string, channelId: string, content: (MiniappCardContent | { type: 'text'; text: string }) & { client_msg_id: string }, words: string): Promise<string> {
    const s = session;
    const encrypt = (globalThis as unknown as { electronAPI?: { encryptChannelMessage?: (json: string, ch: string, who: { user_id: string; device_id: string }) => Promise<{ epoch: number; nonce_b64: string; ciphertext_b64: string; signature_b64: string }> } }).electronAPI?.encryptChannelMessage;
    if (!s || !encrypt) throw new CardSendError('MINIAPP_INTERNAL', 'not signed in', 'failed');
    // The visible words go through the server's rules like any message the member types.
    const author = await ownRulesAuthor(serverId, s.userId, s.token);
    const r = await checkTextForSend(serverId, channelId, words, undefined, author);
    if (r?.note) {
        // Rules still arriving / an engine too old are not a refusal of this card: say so, so the app can offer "try again".
        const blocked = r.note.kind === 'blocked';
        // The composer's own sentence for the rule that stopped it (with the server's explanation), so the person knows what to change.
        throw new CardSendError('MINIAPP_NOT_ALLOWED', r.note.text, blocked ? 'rules_blocked' : 'rules_pending');
    }
    const franked = await frankForSend(JSON.stringify(content), { contextKind: 'channel', contextId: channelId, senderUserId: s.userId, senderDeviceId: s.deviceId });
    let enc: Awaited<ReturnType<NonNullable<typeof encrypt>>>;
    const seal = () => encrypt(franked.contentJson, channelId, { user_id: s.userId, device_id: s.deviceId });
    try { enc = await seal(); }
    catch {
        // A channel this device never opened holds no key yet (an invite into another server): ask for it once.
        try { await askForAppKey(channelId); enc = await seal(); }
        catch { throw new CardSendError('MINIAPP_OFFLINE', 'this channel\'s key has not arrived yet', 'no_key'); }
    }
    const resp = await axios.post(
        apiUrl`/channels/${channelId}/messages`,
        markRulesChecked({ sender_device_id: s.deviceId, ...enc }, r?.version),
        { headers: { Authorization: `Bearer ${s.token}`, 'x-device-id': s.deviceId, ...frankingHeaders(franked) } },
    ).catch((e: unknown) => {
        const status = (e as { response?: { status?: number } })?.response?.status;
        if (status === undefined) throw new CardSendError('MINIAPP_OFFLINE', 'could not post', 'offline');
        if (status === 429) throw new CardSendError('MINIAPP_RATE_LIMITED', 'slow down', 'rate_limited');
        if (status === 403 || status === 404) throw new CardSendError('MINIAPP_NOT_ALLOWED', 'you can not post there', 'not_allowed');
        throw new CardSendError('MINIAPP_INTERNAL', 'could not post', 'failed');
    });
    const id = (resp.data?.id as string | undefined) ?? content.client_msg_id;
    s.onSent({ id, content, sender_device_id: s.deviceId, sender_user_id: resp.data?.sender_user_id ?? s.userId, timestamp: new Date().toISOString(), conversation_id: channelId });
    return id;
}
