/**
 * Seal a message for a server channel the way a normal send does (the channel's sender key at the current epoch, AES-256-GCM, signed by THIS
 * device; message franking for the kinds it covers) WITHOUT posting it, and post one that is already sealed. Used by "post this card now", "pin as
 * info card" and scheduled messages (the author's device encrypts now, the server releases the ciphertext later: docs/plans/moderation-suite.md 6.4.4).
 * The server only ever sees the envelope. Injected `deps` keep the logic testable; `defaultSealDeps()` binds the Electron bridge.
 */
import axios from 'axios';
import { apiUrl } from './apiPath';
import { frankForSend, frankingHeaders } from './franking';

export interface SealedEnvelope { epoch: number; nonce_b64: string; ciphertext_b64: string; signature_b64: string; commitment_b64?: string }
export interface SealContext { userId: string; deviceId: string }

export interface SealDeps {
    encrypt(contentJson: string, channelId: string, ctx: SealContext): Promise<{ epoch: number; nonce_b64: string; ciphertext_b64: string; signature_b64: string }>;
    frank(contentJson: string, channelId: string, ctx: SealContext): Promise<{ contentJson: string; commitment_b64?: string }>;
}

export function defaultSealDeps(): SealDeps {
    return {
        async encrypt(contentJson, channelId, ctx) {
            const api = typeof window !== 'undefined' ? window.electronAPI : undefined;
            if (!api?.encryptChannelMessage) throw new Error('Sealing a message needs the desktop app.');
            return api.encryptChannelMessage(contentJson, channelId, { user_id: ctx.userId, device_id: ctx.deviceId });
        },
        async frank(contentJson, channelId, ctx) {
            const f = await frankForSend(contentJson, { contextKind: 'channel', contextId: channelId, senderUserId: ctx.userId, senderDeviceId: ctx.deviceId });
            return { contentJson: f.contentJson, commitment_b64: f.commitment_b64 };
        },
    };
}

export async function sealChannelContent(content: unknown, channelId: string, ctx: SealContext, deps: SealDeps = defaultSealDeps()): Promise<SealedEnvelope> {
    const franked = await deps.frank(JSON.stringify(content), channelId, ctx);
    const enc = await deps.encrypt(franked.contentJson, channelId, ctx);
    return { ...enc, ...(franked.commitment_b64 ? { commitment_b64: franked.commitment_b64 } : {}) };
}

/** Post a sealed message now; resolves to the new message id. */
export async function postSealed(channelId: string, env: SealedEnvelope, token: string, ctx: SealContext): Promise<string> {
    const { commitment_b64, ...enc } = env;
    const r = await axios.post(apiUrl`/channels/${channelId}/messages`,
        { sender_device_id: ctx.deviceId, ...enc },
        { headers: { Authorization: `Bearer ${token}`, 'x-device-id': ctx.deviceId, ...frankingHeaders({ commitment_b64 }) } });
    return String(r.data?.id ?? '');
}

/** Post a card (or any content) now. */
export async function postContentNow(content: unknown, channelId: string, token: string, ctx: SealContext, deps?: SealDeps): Promise<string> {
    return postSealed(channelId, await sealChannelContent(content, channelId, ctx, deps), token, ctx);
}

/** Server-save + pin a message (pinning also saves it, so a card outlives the 30-day relay), then make it the channel's info card. */
export async function pinAsInfoCard(serverId: string, channelId: string, messageId: string, position: 'top' | 'bottom', token: string, attachmentIds: readonly string[] = []): Promise<void> {
    const headers = { Authorization: `Bearer ${token}` };
    // A card's picture is an attachment of the message: it is listed here so it is saved with the card and outlives the relay's retention (the server
    // keeps only ids it can confirm belong to this channel or to the saver).
    await axios.post(apiUrl`/channels/${channelId}/pins/${messageId}`, { attachment_ids: [...attachmentIds] }, { headers });
    await axios.put(apiUrl`/servers/${serverId}/channels/${channelId}/info-card`, { message_id: messageId, position }, { headers });
}
