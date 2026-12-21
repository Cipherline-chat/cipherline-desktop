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
import { peekRoster } from '../../utils/serverRosterCache';
import { MiniappError, type MiniappCardContent } from '../contract';

export interface CardSenderSession {
    token: string;
    userId: string;
    deviceId: string;
    /** Dashboard's handleChannelMessageSent: shows the sent card in this device's own view. */
    onSent: (msg: { id: string; content: unknown; sender_device_id: string; sender_user_id: string | null; timestamp: string; conversation_id: string }) => void;
}

let session: CardSenderSession | null = null;
export function registerMiniappCardSender(s: CardSenderSession | null): void { session = s; }

export async function sendCard(serverId: string, channelId: string, content: MiniappCardContent & { client_msg_id: string }): Promise<string> {
    const s = session;
    const encrypt = (globalThis as unknown as { electronAPI?: { encryptChannelMessage?: (json: string, ch: string, who: { user_id: string; device_id: string }) => Promise<{ epoch: number; nonce_b64: string; ciphertext_b64: string; signature_b64: string }> } }).electronAPI?.encryptChannelMessage;
    if (!s || !encrypt) throw new MiniappError('MINIAPP_OFFLINE', 'not signed in');
    // The visible words go through the server's rules like any message the member types.
    const me = peekRoster(serverId)?.members.find(m => m.user_id === s.userId);
    const author = { user_id: s.userId, ...(me ? { roles: [...me.role_ids] } : {}) };
    const r = await checkTextForSend(serverId, channelId, `${content.title}\n${content.body}`, undefined, author);
    if (r?.note) {
        // Rules still arriving / an engine too old are not a refusal of this card: say so, so the app can offer "try again".
        throw new MiniappError('MINIAPP_NOT_ALLOWED', r.note.kind === 'blocked' ? 'blocked by the server rules' : 'the server rules are not ready');
    }
    const franked = await frankForSend(JSON.stringify(content), { contextKind: 'channel', contextId: channelId, senderUserId: s.userId, senderDeviceId: s.deviceId });
    let enc: Awaited<ReturnType<NonNullable<typeof encrypt>>>;
    try { enc = await encrypt(franked.contentJson, channelId, { user_id: s.userId, device_id: s.deviceId }); }
    catch { throw new MiniappError('MINIAPP_OFFLINE', 'channel key not ready'); }
    const resp = await axios.post(
        apiUrl`/channels/${channelId}/messages`,
        markRulesChecked({ sender_device_id: s.deviceId, ...enc }, r?.version),
        { headers: { Authorization: `Bearer ${s.token}`, 'x-device-id': s.deviceId, ...frankingHeaders(franked) } },
    ).catch(() => { throw new MiniappError('MINIAPP_OFFLINE', 'could not post'); });
    const id = (resp.data?.id as string | undefined) ?? content.client_msg_id;
    s.onSent({ id, content, sender_device_id: s.deviceId, sender_user_id: resp.data?.sender_user_id ?? s.userId, timestamp: new Date().toISOString(), conversation_id: channelId });
    return id;
}
