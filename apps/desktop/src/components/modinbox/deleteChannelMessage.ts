import axios from 'axios';
import { apiUrl } from '../../utils/apiPath';
import { frankForSend, frankingHeaders } from '../../utils/franking';

/**
 * A moderator deletes someone's message for everyone, from the inbox. There is no server-side "delete this
 * message" route by design (the server never reads content): deleting is an encrypted `delete` action posted to
 * the channel like any other message, with `action_type` / `action_target_id` in the clear so the API can check
 * MANAGE_MESSAGES without reading the ciphertext (same path as ChatPane.dispatchAction). The server
 * re-checks the permission and writes the audit row.
 */
export interface DeleteDeps {
    token: string | null;
    deviceId: string | null;
    userId: string | null;
}

export async function deleteChannelMessage(channelId: string, messageId: string, d: DeleteDeps): Promise<void> {
    if (!d.token || !d.deviceId) throw new Error('Not signed in on this device.');
    const api = (typeof window !== 'undefined' ? window.electronAPI : undefined);
    if (!api?.encryptChannelMessage) throw new Error('Deleting needs the desktop app.');
    const content = { client_msg_id: crypto.randomUUID(), type: 'delete', target_id: messageId };
    const franked = await frankForSend(JSON.stringify(content), { contextKind: 'channel', contextId: channelId, senderUserId: d.userId ?? undefined, senderDeviceId: d.deviceId });
    const { epoch, nonce_b64, ciphertext_b64, signature_b64 } =
        await api.encryptChannelMessage(franked.contentJson, channelId, { user_id: d.userId ?? undefined, device_id: d.deviceId });
    await axios.post(apiUrl`/channels/${channelId}/messages`, {
        sender_device_id: d.deviceId, epoch, nonce_b64, ciphertext_b64, signature_b64,
        action_type: 'delete', action_target_id: messageId,
    }, { headers: { Authorization: `Bearer ${d.token}`, 'x-device-id': d.deviceId, ...frankingHeaders(franked) } });
}
