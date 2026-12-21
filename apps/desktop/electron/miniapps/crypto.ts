/**
 * Sealing and opening of app records (contract §7.3; security-review M3, M5).
 *
 *   K_app = HKDF-SHA256(ikm = channel epoch key, salt = UTF-8(channel_id),
 *                       info = "cipherline/miniapp/v1|" + install_id)
 *   AAD   = canonical JSON {d:"miniapp-event/v1", c, e, i, s, k, u, dv, x}
 *   ct    = AES-256-GCM(K_app, 12-byte random nonce, canonical JSON {type, body, h?}, AAD)   (ciphertext || 16-byte tag)
 *   sig   = Ed25519(device identity key, SHA-256(AAD || nonce || ct))
 *
 * The derived key plus the `d` domain in the AAD mean a sealed app record can never
 * open as a chat message and a chat message can never open as an app record: chat
 * decryption (e2ee-engine.ts) uses the raw epoch key and no AAD, this uses K_app and
 * an AAD, and neither path ever tries the other's key. Keys never leave this
 * process: the renderer asks main to seal and open.
 *
 * Pure of `electron` and of the key store: key lookup and signing are injected.
 */
import crypto from 'node:crypto';
import { canonicalJson } from './canonical';
import { MiniappHostError } from './errors';
import { importReleasePubkey } from './release';

export const APP_DOMAIN = 'miniapp-event/v1';
export type RecordKind = 'event' | 'snapshot' | 'file_meta' | 'notice';
const KINDS: ReadonlySet<string> = new Set(['event', 'snapshot', 'file_meta', 'notice']);
const MAX_PLAINTEXT_BYTES = 1024 * 1024; // snapshots are the largest record (≤ 1 MB sealed)

export interface RecordContext {
    channel_id: string;
    epoch: number;
    install_id: string;
    session_id: string;
    kind: RecordKind;
    author_user_id: string;
    author_device_id: string;
    client_event_id: string;
}

/**
 * What the host says in its own name inside the record (never the app): `a` = the author's own AppUserId, `n` = the last event number a
 * snapshot covers. The signature covers it, so the renderer can hold the server's word against the author's. Absent in older records.
 */
export interface HostFacts { a?: string; n?: number }
const APP_USER_ID_RE = /^[a-z2-7]{26}$/;

/** undefined = there are none; null = not something a host writes. Keys a later host may add are left out. */
export function hostFacts(v: unknown): HostFacts | null | undefined {
    if (v === undefined) return undefined;
    if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
    const { a, n } = v as Record<string, unknown>;
    if (a !== undefined && (typeof a !== 'string' || !APP_USER_ID_RE.test(a))) return null;
    if (n !== undefined && (!Number.isSafeInteger(n) || (n as number) < 1)) return null;
    return { ...(a !== undefined ? { a: a as string } : {}), ...(n !== undefined ? { n: n as number } : {}) };
}

export interface SealedRecord { nonce_b64: string; ciphertext_b64: string; signature_b64: string }

export interface CryptoDeps {
    /** The channel's epoch key from the existing key store, or null. */
    getChannelKey: (channelId: string, epoch: number) => Buffer | null;
    /** Sign bytes with this device's Ed25519 identity key (null = no identity yet). */
    signDigest: (digest: Buffer) => Buffer | null;
    /** Test seam only. */
    randomNonce?: () => Buffer;
}

const ID_RE = /^[A-Za-z0-9_.:-]{1,128}$/;
function checkCtx(c: RecordContext): void {
    const bad = (w: string): never => { throw new MiniappHostError('MINIAPP_BAD_INPUT', w); };
    for (const k of ['channel_id', 'install_id', 'session_id', 'author_user_id', 'author_device_id', 'client_event_id'] as const) {
        if (typeof c[k] !== 'string' || !ID_RE.test(c[k])) bad(k);
    }
    if (!Number.isInteger(c.epoch) || c.epoch < 0 || c.epoch > 1_000_000) bad('epoch');
    if (!KINDS.has(c.kind)) bad('kind');
}

export function deriveAppKey(channelKey: Buffer, channelId: string, installId: string): Buffer {
    return Buffer.from(crypto.hkdfSync('sha256', channelKey, Buffer.from(channelId, 'utf8'), Buffer.from(`cipherline/miniapp/v1|${installId}`, 'utf8'), 32));
}

export function buildAad(c: RecordContext): Buffer {
    return Buffer.from(canonicalJson({ d: APP_DOMAIN, c: c.channel_id, e: c.epoch, i: c.install_id, s: c.session_id, k: c.kind, u: c.author_user_id, dv: c.author_device_id, x: c.client_event_id }), 'utf8');
}

const digestOf = (aad: Buffer, nonce: Buffer, ct: Buffer): Buffer => crypto.createHash('sha256').update(aad).update(nonce).update(ct).digest();

export function sealRecord(deps: CryptoDeps, ctx: RecordContext, type: string, body: unknown, facts?: HostFacts): SealedRecord {
    checkCtx(ctx);
    const h = hostFacts(facts);
    if (h === null) throw new MiniappHostError('MINIAPP_BAD_INPUT', 'h');
    if (typeof type !== 'string' || type.length === 0 || type.length > 64) throw new MiniappHostError('MINIAPP_BAD_INPUT', 'type');
    const chKey = deps.getChannelKey(ctx.channel_id, ctx.epoch);
    if (!chKey) throw new MiniappHostError('MINIAPP_NO_KEY', `no key for channel ${ctx.channel_id} epoch ${ctx.epoch}`);
    const key = deriveAppKey(chKey, ctx.channel_id, ctx.install_id);
    try {
        const plaintext = Buffer.from(canonicalJson(h ? { type, body, h } : { type, body }), 'utf8');
        if (plaintext.length > MAX_PLAINTEXT_BYTES) throw new MiniappHostError('MINIAPP_TOO_LARGE', 'record');
        const aad = buildAad(ctx);
        const nonce = deps.randomNonce ? deps.randomNonce() : crypto.randomBytes(12);
        const c = crypto.createCipheriv('aes-256-gcm', key, nonce, { authTagLength: 16 });
        c.setAAD(aad);
        const ct = Buffer.concat([c.update(plaintext), c.final(), c.getAuthTag()]);
        const sig = deps.signDigest(digestOf(aad, nonce, ct));
        if (!sig) throw new MiniappHostError('MINIAPP_NO_KEY', 'no device identity to sign with');
        return { nonce_b64: nonce.toString('base64'), ciphertext_b64: ct.toString('base64'), signature_b64: sig.toString('base64') };
    } finally {
        key.fill(0);
        chKey.fill(0);
    }
}

/**
 * Open a sealed record. `ctx` comes from the SERVER ROW (what the server claims); the
 * signature check against `authorIdentityPubB64` (the declared author device's identity
 * key, looked up by the renderer through the same path messages use) proves the author
 * signed exactly those fields, so a row whose author, session, kind or epoch was altered
 * fails here. Throws on every failure; callers drop and log the record (M5).
 */
export function openRecord(deps: CryptoDeps, ctx: RecordContext, sealed: SealedRecord, authorIdentityPubB64: string): { type: string; body: unknown; h?: HostFacts } {
    checkCtx(ctx);
    const nonce = Buffer.from(sealed.nonce_b64, 'base64');
    const ct = Buffer.from(sealed.ciphertext_b64, 'base64');
    const sig = Buffer.from(sealed.signature_b64, 'base64');
    if (nonce.length !== 12) throw new MiniappHostError('MINIAPP_BAD_RECORD', 'nonce must be 12 bytes');
    if (ct.length < 16 || ct.length > MAX_PLAINTEXT_BYTES + 16) throw new MiniappHostError('MINIAPP_BAD_RECORD', 'ciphertext size');
    if (sig.length !== 64) throw new MiniappHostError('MINIAPP_BAD_RECORD', 'signature size');
    // Canonical base64 only: lenient decoding must not give two spellings of one record.
    if (nonce.toString('base64') !== sealed.nonce_b64 || ct.toString('base64') !== sealed.ciphertext_b64) throw new MiniappHostError('MINIAPP_BAD_RECORD', 'non-canonical base64');

    const aad = buildAad(ctx);
    let ok = false;
    try { ok = crypto.verify(null, digestOf(aad, nonce, ct), importReleasePubkey(authorIdentityPubB64), sig); } catch { ok = false; }
    if (!ok) throw new MiniappHostError('MINIAPP_BAD_RECORD', 'signature does not match the declared author and fields');

    const chKey = deps.getChannelKey(ctx.channel_id, ctx.epoch);
    if (!chKey) throw new MiniappHostError('MINIAPP_NO_KEY', `no key for channel ${ctx.channel_id} epoch ${ctx.epoch}`);
    const key = deriveAppKey(chKey, ctx.channel_id, ctx.install_id);
    try {
        const d = crypto.createDecipheriv('aes-256-gcm', key, nonce, { authTagLength: 16 });
        d.setAAD(aad);
        d.setAuthTag(ct.subarray(ct.length - 16));
        let plain: Buffer;
        try { plain = Buffer.concat([d.update(ct.subarray(0, ct.length - 16)), d.final()]); } catch { throw new MiniappHostError('MINIAPP_BAD_RECORD', 'authentication failed'); }
        const parsed = JSON.parse(plain.toString('utf8')) as { type?: unknown; body?: unknown; h?: unknown };
        if (typeof parsed.type !== 'string') throw new MiniappHostError('MINIAPP_BAD_RECORD', 'no type');
        const h = hostFacts(parsed.h);
        if (h === null) throw new MiniappHostError('MINIAPP_BAD_RECORD', 'bad host facts');
        return { type: parsed.type, body: parsed.body, ...(h ? { h } : {}) };
    } finally {
        key.fill(0);
        chKey.fill(0);
    }
}
