/**
 * Sealing format, host side only (contract §7.3). This file holds the pure parts both hosts must agree on byte for
 * byte: key-derivation inputs, the AAD, the plaintext encoding and the signature digest. The crypto primitives
 * (HKDF-SHA256, AES-256-GCM, Ed25519) come from each host's own library and are checked against
 * `vectors/crypto-v1.json`. Renderer and frame never touch keys.
 */
import { canonicalBytes } from './canonical';
import { sha256, utf8 } from './sha256';

export const MINIAPP_AAD_DOMAIN = 'miniapp-event/v1';
export const MINIAPP_HKDF_INFO_PREFIX = 'cipherline/miniapp/v1|';
/** `notice` = one app notification (§17.1): `s` is the install id, `x` the sender's own id for it. */
export type SealKind = 'event' | 'snapshot' | 'file_meta' | 'notice';
export const SEAL_KINDS: readonly SealKind[] = ['event', 'snapshot', 'file_meta', 'notice'];

export interface SealContext {
    channel_id: string;
    epoch: number;
    install_id: string;
    session_id: string;
    kind: SealKind;
    author_user_id: string;
    author_device_id: string;
    client_event_id: string;
}

/** HKDF salt = UTF-8(channel_id). */
export const hkdfSalt = (channelId: string): Uint8Array => utf8(channelId);
/** HKDF info = "cipherline/miniapp/v1|" + install_id. */
export const hkdfInfo = (installId: string): Uint8Array => utf8(MINIAPP_HKDF_INFO_PREFIX + installId);

/** AAD = canonical JSON {d, c, e, i, s, k, u, dv, x}. */
export function buildAad(c: SealContext): Uint8Array {
    return canonicalBytes({
        d: MINIAPP_AAD_DOMAIN,
        c: c.channel_id,
        e: c.epoch,
        i: c.install_id,
        s: c.session_id,
        k: c.kind,
        u: c.author_user_id,
        dv: c.author_device_id,
        x: c.client_event_id,
    });
}

/**
 * What the HOST says in its own name inside the sealed text (never the app): `a` = the author's own AppUserId, `n` = the last event
 * number a snapshot covers. Signed with the rest, so the server can neither swap two people nor relabel a snapshot. Records written
 * before 2026-12-14 have no `h`.
 */
export interface HostFacts { a?: string; n?: number }

/** Plaintext = canonical JSON {type, body} or {type, body, h}. */
export const sealPlaintext = (type: string, body: unknown, h?: HostFacts): Uint8Array => canonicalBytes(h ? { type, body, h } : { type, body });

/** The digest the author device signs: SHA-256(AAD || nonce || ct). */
export function signingDigest(aad: Uint8Array, nonce: Uint8Array, ct: Uint8Array): Uint8Array {
    const buf = new Uint8Array(aad.length + nonce.length + ct.length);
    buf.set(aad, 0);
    buf.set(nonce, aad.length);
    buf.set(ct, aad.length + nonce.length);
    return sha256(buf);
}

/** What the API stores per sealed record (contract §11.1). */
export interface SealedRecord {
    epoch: number;
    nonce: string; // base64, 12 bytes
    ct: string;    // base64, ciphertext || 16-byte GCM tag
    sig: string;   // base64, 64 bytes
}

/** AAD fields the opener compares to the server row (M5): any difference drops the record. */
export function aadMatchesRow(aad: SealContext, row: Partial<SealContext>): boolean {
    return (Object.keys(row) as Array<keyof SealContext>).every((k) => row[k] === undefined || row[k] === aad[k]);
}
