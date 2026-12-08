/**
 * A channel's pinned info card, client side (docs/plans/mod-automations-api.md section 8): which message is the card (`GET servers/:sid/info-cards`, ids
 * only), reading that message (fetched by id and decrypted like any channel message, so the server never sees the words) and removing the pin.
 * The list is cached for a short while per server so switching channels does not ask every time; our own pin/unpin clears it.
 */
import axios from 'axios';
import { apiUrl } from './apiPath';
import { planCard } from '../components/messageCard/infoCardModel';
import { t } from '../i18n';

export interface InfoCardRef { channel_id: string; message_id: string; position: 'top' | 'bottom' }
export interface InfoCardList { pending_migration: boolean; cards: InfoCardRef[] }

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const INFO_CARD_TTL_MS = 30_000;

/** Wire -> refs. A row that is not two ids and a position is dropped (never trust the wire). */
export function parseInfoCards(data: unknown): InfoCardList {
    const d = (data ?? {}) as { pending_migration?: unknown; cards?: unknown };
    const cards: InfoCardRef[] = [];
    if (Array.isArray(d.cards)) {
        for (const c of d.cards) {
            const r = c as Partial<InfoCardRef> | null;
            if (!r || typeof r.channel_id !== 'string' || typeof r.message_id !== 'string' || !UUID.test(r.channel_id) || !UUID.test(r.message_id)) continue;
            cards.push({ channel_id: r.channel_id, message_id: r.message_id, position: r.position === 'bottom' ? 'bottom' : 'top' });
        }
    }
    return { pending_migration: d.pending_migration === true, cards };
}

const cache = new Map<string, { at: number; list: InfoCardList }>();
export const invalidateInfoCards = (serverId?: string): void => { if (serverId) cache.delete(serverId); else cache.clear(); };

export async function listInfoCards(serverId: string, token: string, opts: { force?: boolean; now?: number } = {}): Promise<InfoCardList> {
    const now = opts.now ?? Date.now();
    const hit = cache.get(serverId);
    if (!opts.force && hit && now - hit.at < INFO_CARD_TTL_MS) return hit.list;
    const r = await axios.get(apiUrl`/servers/${serverId}/info-cards`, { headers: { Authorization: `Bearer ${token}` } });
    const list = parseInfoCards(r.data);
    cache.set(serverId, { at: now, list });
    return list;
}

export async function removeInfoCard(serverId: string, channelId: string, token: string): Promise<void> {
    await axios.delete(apiUrl`/servers/${serverId}/channels/${channelId}/info-card`, { headers: { Authorization: `Bearer ${token}` } });
    invalidateInfoCards(serverId);
}

export interface CardRow { id: string; epoch: number; nonce_b64: string; ciphertext_b64: string; signature_b64: string; sender_identity_pub_b64?: string; sender_user_id?: string | null; sender_device_id: string; created_at?: string | null }
export interface CardDecrypt { (row: CardRow, channelId: string): Promise<string> }

export const defaultCardDecrypt: CardDecrypt = async (row, channelId) => {
    const api = typeof window !== 'undefined' ? window.electronAPI : undefined;
    if (!api?.decryptChannelMessage) throw new Error('Reading a card needs the desktop app.');
    return api.decryptChannelMessage({
        channel_id: channelId, epoch: row.epoch, nonce_b64: row.nonce_b64, ciphertext_b64: row.ciphertext_b64, signature_b64: row.signature_b64,
        sender_identity_pub_b64: row.sender_identity_pub_b64 ?? '', message_id: row.id, sender_user_id: row.sender_user_id ?? null, sender_device_id: row.sender_device_id, created_at: row.created_at ?? null,
    });
};

export type CardContentResult = { kind: 'ok'; content: Record<string, unknown> } | { kind: 'gone' } | { kind: 'locked' } | { kind: 'not_a_card' };

/**
 * Fetch the pinned message and decrypt it. `gone` = the message no longer exists; `locked` = it exists but this device cannot read it (no key yet, or it
 * failed to verify): retryable. Whatever decrypts must be a `card`; anything else is refused. Validity is checked again by the renderer (`planCard`).
 */
export async function loadInfoCardContent(channelId: string, messageId: string, token: string, decrypt: CardDecrypt = defaultCardDecrypt): Promise<CardContentResult> {
    const r = await axios.get(apiUrl`/channels/${channelId}/messages`, { headers: { Authorization: `Bearer ${token}` }, params: { ids: messageId, limit: 1 } });
    const rows = Array.isArray(r.data) ? (r.data as CardRow[]) : [];
    const row = rows.find(x => x?.id === messageId);
    if (!row) return { kind: 'gone' };
    let json: string;
    try { json = await decrypt(row, channelId); } catch { return { kind: 'locked' }; }
    try {
        const c = JSON.parse(json) as Record<string, unknown>;
        return c && c.type === 'card' ? { kind: 'ok', content: c } : { kind: 'not_a_card' };
    } catch { return { kind: 'not_a_card' }; }
}

/** The title for the collapsed strip. */
export const stripTitle = (content: unknown): string => { const p = planCard(content); return p.kind === 'card' ? p.card.title : t('Pinned card'); };
