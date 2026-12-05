/**
 * The encrypted custom word lists (moderation decision 3, docs/plans/mod-phase3-engine.md section 5).
 *
 * ALL of a server's custom lists live in ONE message of the hidden `policy` channel (a keyed channel every member can VIEW,
 * only a rules manager can post to), encrypted exactly like any channel message: the channel's sender key at the current
 * epoch, AES-256-GCM, signed by the editing device (`electronAPI.encryptChannelMessage`). The server stores ciphertext; it can
 * never read a word. Members hold the channel key like any other, so every member's app can decrypt and enforce.
 *
 * The signed rule-set manifest binds the message two ways, so a server cannot swap in different lists under a valid signature:
 *   client_part = { channel_id, message_id, epoch, hash }   hash = sha256 hex over canonical(lists object)
 *   ListDecl.content_hash = engine.listHash(entries)         (the ENGINE re-checks this and treats a mismatch as unavailable)
 *
 * PURE + injected I/O (crypto bridge, http), so the tests exercise the real binding with fakes for the network only.
 */
import type { RuleClientPartPlaintext, RuleClientPartRef } from '@cipherline/shared';
import { canonicalJson } from './canonical';
import type { ListsFetch } from './rulesRuntime';

export const LISTS_SCHEMA = 'cipherline.ruleset.lists/v1' as const;

export interface PolicyRow {
    id: string;
    epoch: number;
    nonce_b64: string;
    ciphertext_b64: string;
    signature_b64: string;
    sender_identity_pub_b64?: string;
    sender_user_id?: string | null;
    sender_device_id?: string;
    created_at?: string;
    deleted?: boolean;
}

export interface PolicyCrypto {
    /** Encrypt a JSON string for the policy channel's CURRENT epoch (this device's own ids are bound in). */
    encrypt(contentJson: string, channelId: string): Promise<{ epoch: number; nonce_b64: string; ciphertext_b64: string; signature_b64: string }>;
    /** Decrypt a policy-channel row. Rejects when the key for its epoch is not held yet. */
    decrypt(row: PolicyRow, channelId: string): Promise<string>;
}

export async function sha256Hex(text: string): Promise<string> {
    const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
    return Array.from(new Uint8Array(d)).map(b => b.toString(16).padStart(2, '0')).join('');
}

/** The hash the manifest's `client_part.hash` carries. */
export const listsObjectHash = (lists: Record<string, string[]>): Promise<string> => sha256Hex(canonicalJson(lists));

export function plaintextFor(serverId: string, version: number, lists: Record<string, string[]>): RuleClientPartPlaintext {
    return { schema: LISTS_SCHEMA, server_id: serverId, version, lists };
}

/**
 * Encrypt the lists for a new version. The caller POSTs the result to the policy channel and records the returned message id in
 * the manifest's `client_part`.
 */
export async function encryptLists(crypto_: PolicyCrypto, channelId: string, serverId: string, version: number, lists: Record<string, string[]>) {
    const enc = await crypto_.encrypt(JSON.stringify(plaintextFor(serverId, version, lists)), channelId);
    return { ...enc, hash: await listsObjectHash(lists) };
}

/**
 * Read and verify the lists a manifest points at. `unavailable` = try again later (keys still syncing / network);
 * `mismatch` = decrypted fine but it is not what the signed manifest bound (never used).
 */
export async function readLists(args: {
    crypto: PolicyCrypto;
    channelId: string;
    ref: RuleClientPartRef;
    serverId: string;
    fetchRow: (messageId: string) => Promise<PolicyRow | null>;
}): Promise<ListsFetch> {
    let row: PolicyRow | null;
    try { row = await args.fetchRow(args.ref.message_id); } catch { return { kind: 'unavailable' }; }
    if (!row || row.deleted || !row.ciphertext_b64) return { kind: 'unavailable' };
    if (row.epoch !== args.ref.epoch) return { kind: 'mismatch' };
    let plain: string;
    try { plain = await args.crypto.decrypt(row, args.channelId); } catch { return { kind: 'unavailable' }; }
    let parsed: Partial<RuleClientPartPlaintext>;
    try { parsed = JSON.parse(plain) as Partial<RuleClientPartPlaintext>; } catch { return { kind: 'mismatch' }; }
    if (parsed.schema !== LISTS_SCHEMA || parsed.server_id !== args.serverId || !parsed.lists || typeof parsed.lists !== 'object') return { kind: 'mismatch' };
    const lists: Record<string, string[]> = {};
    for (const [id, entries] of Object.entries(parsed.lists)) {
        if (!Array.isArray(entries) || entries.some(e => typeof e !== 'string')) return { kind: 'mismatch' };
        lists[id] = entries;
    }
    let h: string;
    try { h = await listsObjectHash(lists); } catch { return { kind: 'mismatch' }; }
    if (h !== args.ref.hash) return { kind: 'mismatch' };
    return { kind: 'ok', lists };
}

/**
 * The body of the policy-channel message. `encryptLists()` hands back `{ epoch, nonce_b64, ciphertext_b64, signature_b64, hash }`
 * (the hash belongs in the signed manifest's `client_part`, not on the wire), and the API validates this DTO with
 * `forbidNonWhitelisted`, so spreading the whole object made every custom word-list save a 400
 * ("property hash should not exist"). Send exactly the four fields the route takes.
 */
export function policyMessageBody(
    senderDeviceId: string | undefined,
    enc: { epoch: number; nonce_b64: string; ciphertext_b64: string; signature_b64: string },
): { sender_device_id: string | undefined; epoch: number; nonce_b64: string; ciphertext_b64: string; signature_b64: string } {
    return { sender_device_id: senderDeviceId, epoch: enc.epoch, nonce_b64: enc.nonce_b64, ciphertext_b64: enc.ciphertext_b64, signature_b64: enc.signature_b64 };
}
