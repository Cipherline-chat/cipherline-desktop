/**
 * The appeals DROP BOX (docs/plans/mod-ux-build3c-api.md, "Exact drop-box crypto"): anyone can seal a message to the moderators of a server,
 * only a moderator can open it, and the server stores nothing but ciphertext.
 *
 * Primitives, and ONLY these (CLAUDE.md "never roll custom crypto"): X25519 ECDH (`@noble/curves`, the same curve and RFC 7748 function the
 * message engine uses through Node), HKDF-SHA256 and AES-256-GCM (WebCrypto). Every HKDF call carries its own domain-separated `info`
 * string, and every ciphertext is bound by AAD to the server, the case, the epoch and the appellant, so a sealed envelope cannot be re-filed
 * under another case or another user by whoever relays it.
 *
 *   ROOT KEY      K = the 32-byte epoch key of the hidden `mod_inbox` channel (held by moderators ONLY: the API grants that channel's key
 *                 to CASE_VIEW_BITS holders alone). It is NOT the policy channel's key, which every member holds.
 *   DROP BOX      inbox_sk  = HKDF-SHA256(ikm = K, salt = utf8(channel_id), info = "cipherline/mod-inbox/drop-box/v1/seed/" + epoch, L = 32)
 *                 inbox_pub = X25519(inbox_sk, 9)
 *   SEAL          eph_sk <- 32 random bytes; eph_pub = X25519(eph_sk, 9); shared = X25519(eph_sk, inbox_pub)  (all-zero shared secret: reject)
 *                 key = HKDF-SHA256(ikm = shared, salt = eph_pub || inbox_pub, info = "cipherline/mod-inbox/drop-box/v1/seal", L = 32)
 *                 nonce <- 12 random bytes; ct = AES-256-GCM(key, nonce, plaintext, aad = APPEAL_AAD)
 *   OPEN          shared = X25519(inbox_sk, eph_pub); same key; AES-256-GCM decrypt with the same AAD.
 *   REPLY         the appellant puts a fresh 32-byte `reply_key` INSIDE the sealed appeal; the moderator answers under
 *                 rkey = HKDF-SHA256(ikm = reply_key, salt = utf8(server_id), info = "cipherline/mod-inbox/drop-box/v1/reply", L = 32),
 *                 AES-256-GCM with a random 12-byte nonce and aad = REPLY_AAD. The server never learns reply_key.
 */
import { x25519 } from '@noble/curves/ed25519';

export const DROP_BOX_VERSION = 1;
const LABEL = 'cipherline/mod-inbox/drop-box/v1';
export const INFO_SEED = (epoch: number): string => `${LABEL}/seed/${epoch}`;
export const INFO_SEAL = `${LABEL}/seal`;
export const INFO_REPLY = `${LABEL}/reply`;
const AAD_APPEAL = `${LABEL}/appeal`;
const AAD_REPLY = `${LABEL}/reply-text`;

export const APPEAL_TEXT_MAX = 2000;
export const REPLY_TEXT_MAX = 1000;

const enc = new TextEncoder();
const dec = new TextDecoder();

export type DropBoxCode = 'BAD_KEY' | 'BAD_ENVELOPE' | 'AUTH_FAILED' | 'BAD_PAYLOAD' | 'TOO_LONG';
export class DropBoxError extends Error {
    code: DropBoxCode;
    constructor(code: DropBoxCode, message: string) { super(message); this.name = 'DropBoxError'; this.code = code; }
}

// ---- small helpers ------------------------------------------------------------------------------------------------------------------

export function b64(bytes: Uint8Array): string {
    let s = '';
    for (let i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]);
    return btoa(s);
}
export function unb64(s: string): Uint8Array {
    const bin = atob(s);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
}
const concat = (...parts: Uint8Array[]): Uint8Array => {
    const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
    let o = 0;
    for (const p of parts) { out.set(p, o); o += p.length; }
    return out;
};
const rand = (n: number): Uint8Array => globalThis.crypto.getRandomValues(new Uint8Array(n));
const allZero = (b: Uint8Array): boolean => b.every((x) => x === 0);
/** WebCrypto wants an ArrayBuffer-backed view; copy so a subarray's offset can never leak in. */
const ab = (u: Uint8Array): ArrayBuffer => u.buffer.slice(u.byteOffset, u.byteOffset + u.byteLength) as ArrayBuffer;

async function hkdf(ikm: Uint8Array, salt: Uint8Array, info: string, length = 32): Promise<Uint8Array> {
    const k = await globalThis.crypto.subtle.importKey('raw', ab(ikm), 'HKDF', false, ['deriveBits']);
    const bits = await globalThis.crypto.subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt: ab(salt), info: ab(enc.encode(info)) }, k, length * 8);
    return new Uint8Array(bits);
}
async function aesKey(raw: Uint8Array, usage: 'encrypt' | 'decrypt'): Promise<CryptoKey> {
    return globalThis.crypto.subtle.importKey('raw', ab(raw), { name: 'AES-GCM' }, false, [usage]);
}

// ---- the binding (AAD) --------------------------------------------------------------------------------------------------------------

export interface AppealBinding { serverId: string; caseNumber: number; epoch: number; targetUserId: string }

/** AAD of a sealed appeal: ties the ciphertext to the server, the case, the key epoch and the appellant (all ids lower-cased). */
export function appealAad(b: AppealBinding): Uint8Array {
    return enc.encode([AAD_APPEAL, b.serverId.toLowerCase(), String(b.caseNumber), String(b.epoch), b.targetUserId.toLowerCase()].join('\u0000'));
}
/** AAD of a reply: ties it to the appeal it answers (the appeal's ephemeral public key is unique per appeal). */
export function replyAad(serverId: string, caseNumber: number, appealEphPubB64: string): Uint8Array {
    return enc.encode([AAD_REPLY, serverId.toLowerCase(), String(caseNumber), appealEphPubB64].join('\u0000'));
}

// ---- the drop box (moderator side derivation) --------------------------------------------------------------------------------------

export interface DropBoxKeys { inboxSk: Uint8Array; inboxPub: Uint8Array }

/** Derive the drop box of one epoch from the mod-inbox channel's epoch key. Deterministic: every moderator derives the same pair. */
export async function deriveDropBox(channelKey: Uint8Array, channelId: string, epoch: number): Promise<DropBoxKeys> {
    if (channelKey.length !== 32) throw new DropBoxError('BAD_KEY', 'epoch key must be 32 bytes');
    if (!Number.isInteger(epoch) || epoch < 1) throw new DropBoxError('BAD_KEY', 'epoch must be a positive integer');
    const inboxSk = await hkdf(channelKey, enc.encode(channelId.toLowerCase()), INFO_SEED(epoch), 32);
    return { inboxSk, inboxPub: x25519.getPublicKey(inboxSk) };
}

// ---- sealing (anyone) ---------------------------------------------------------------------------------------------------------------

export interface SealedEnvelope { eph_pub_b64: string; nonce_b64: string; ciphertext_b64: string }

async function sealKey(shared: Uint8Array, ephPub: Uint8Array, inboxPub: Uint8Array): Promise<Uint8Array> {
    return hkdf(shared, concat(ephPub, inboxPub), INFO_SEAL, 32);
}

/** Seal `plaintext` to a drop-box public key. A fresh ephemeral key and nonce every call. */
export async function sealToDropBox(inboxPubB64: string, plaintext: Uint8Array, aad: Uint8Array): Promise<SealedEnvelope> {
    const inboxPub = unb64(inboxPubB64);
    if (inboxPub.length !== 32) throw new DropBoxError('BAD_KEY', 'drop-box key must be 32 bytes');
    const ephSk = rand(32);
    const ephPub = x25519.getPublicKey(ephSk);
    let shared: Uint8Array;
    try { shared = x25519.getSharedSecret(ephSk, inboxPub); } catch { throw new DropBoxError('BAD_KEY', 'drop-box key is not a valid point'); }
    if (allZero(shared)) throw new DropBoxError('BAD_KEY', 'drop-box key is a low-order point');
    const key = await aesKey(await sealKey(shared, ephPub, inboxPub), 'encrypt');
    const nonce = rand(12);
    const ct = new Uint8Array(await globalThis.crypto.subtle.encrypt({ name: 'AES-GCM', iv: ab(nonce), additionalData: ab(aad) }, key, ab(plaintext)));
    ephSk.fill(0); shared.fill(0);
    return { eph_pub_b64: b64(ephPub), nonce_b64: b64(nonce), ciphertext_b64: b64(ct) };
}

/** Open an envelope with the drop-box secret. Any change to the ciphertext, nonce, ephemeral key or AAD fails closed. */
export async function openFromDropBox(inboxSk: Uint8Array, env: SealedEnvelope, aad: Uint8Array): Promise<Uint8Array> {
    let ephPub: Uint8Array, nonce: Uint8Array, ct: Uint8Array;
    try { ephPub = unb64(env.eph_pub_b64); nonce = unb64(env.nonce_b64); ct = unb64(env.ciphertext_b64); } catch { throw new DropBoxError('BAD_ENVELOPE', 'not base64'); }
    if (ephPub.length !== 32 || nonce.length !== 12 || ct.length < 16) throw new DropBoxError('BAD_ENVELOPE', 'wrong envelope sizes');
    const inboxPub = x25519.getPublicKey(inboxSk);
    let shared: Uint8Array;
    try { shared = x25519.getSharedSecret(inboxSk, ephPub); } catch { throw new DropBoxError('BAD_ENVELOPE', 'bad ephemeral key'); }
    if (allZero(shared)) throw new DropBoxError('BAD_ENVELOPE', 'low-order ephemeral key');
    const key = await aesKey(await sealKey(shared, ephPub, inboxPub), 'decrypt');
    try {
        return new Uint8Array(await globalThis.crypto.subtle.decrypt({ name: 'AES-GCM', iv: ab(nonce), additionalData: ab(aad) }, key, ab(ct)));
    } catch { throw new DropBoxError('AUTH_FAILED', 'could not open (wrong key, wrong binding, or tampered)'); }
    finally { shared.fill(0); }
}

// ---- the appeal and the reply (typed payloads) -------------------------------------------------------------------------------------

export interface AppealPayload { v: 1; text: string; reply_key_b64: string; sent_at: string }

/** Seal a text appeal. Returns the envelope the API stores AND the reply key the appellant must keep to read the answer. */
export async function sealAppeal(inboxPubB64: string, bind: AppealBinding, text: string, now: Date = new Date()): Promise<{ envelope: SealedEnvelope; replyKeyB64: string }> {
    const trimmed = text.trim();
    if (!trimmed) throw new DropBoxError('BAD_PAYLOAD', 'an appeal needs some text');
    if ([...trimmed].length > APPEAL_TEXT_MAX) throw new DropBoxError('TOO_LONG', `an appeal is at most ${APPEAL_TEXT_MAX} characters`);
    const replyKey = rand(32);
    const payload: AppealPayload = { v: 1, text: trimmed, reply_key_b64: b64(replyKey), sent_at: now.toISOString() };
    const envelope = await sealToDropBox(inboxPubB64, enc.encode(JSON.stringify(payload)), appealAad(bind));
    return { envelope, replyKeyB64: payload.reply_key_b64 };
}

export async function openAppeal(inboxSk: Uint8Array, env: SealedEnvelope, bind: AppealBinding): Promise<AppealPayload> {
    const raw = await openFromDropBox(inboxSk, env, appealAad(bind));
    let p: unknown;
    try { p = JSON.parse(dec.decode(raw)); } catch { throw new DropBoxError('BAD_PAYLOAD', 'not JSON'); }
    const o = p as Partial<AppealPayload> | null;
    if (!o || o.v !== 1 || typeof o.text !== 'string' || typeof o.reply_key_b64 !== 'string' || typeof o.sent_at !== 'string') throw new DropBoxError('BAD_PAYLOAD', 'unexpected shape');
    try { if (unb64(o.reply_key_b64).length !== 32) throw new Error('len'); } catch { throw new DropBoxError('BAD_PAYLOAD', 'bad reply key'); }
    return { v: 1, text: o.text.slice(0, APPEAL_TEXT_MAX * 2), reply_key_b64: o.reply_key_b64, sent_at: o.sent_at };
}

export interface SealedReply { nonce_b64: string; ct_b64: string }

async function replyKey(replyKeyB64: string, serverId: string, usage: 'encrypt' | 'decrypt'): Promise<CryptoKey> {
    const rk = unb64(replyKeyB64);
    if (rk.length !== 32) throw new DropBoxError('BAD_KEY', 'reply key must be 32 bytes');
    return aesKey(await hkdf(rk, enc.encode(serverId.toLowerCase()), INFO_REPLY, 32), usage);
}

/** A moderator's answer, sealed under the appellant's reply key. */
export async function sealReply(replyKeyB64: string, serverId: string, caseNumber: number, appealEphPubB64: string, text: string): Promise<SealedReply> {
    const trimmed = text.trim();
    if ([...trimmed].length > REPLY_TEXT_MAX) throw new DropBoxError('TOO_LONG', `a reply is at most ${REPLY_TEXT_MAX} characters`);
    const nonce = rand(12);
    const key = await replyKey(replyKeyB64, serverId, 'encrypt');
    const body = enc.encode(JSON.stringify({ v: 1, text: trimmed }));
    const ct = new Uint8Array(await globalThis.crypto.subtle.encrypt({ name: 'AES-GCM', iv: ab(nonce), additionalData: ab(replyAad(serverId, caseNumber, appealEphPubB64)) }, key, ab(body)));
    return { nonce_b64: b64(nonce), ct_b64: b64(ct) };
}

export async function openReply(replyKeyB64: string, serverId: string, caseNumber: number, appealEphPubB64: string, reply: SealedReply): Promise<string> {
    let nonce: Uint8Array, ct: Uint8Array;
    try { nonce = unb64(reply.nonce_b64); ct = unb64(reply.ct_b64); } catch { throw new DropBoxError('BAD_ENVELOPE', 'not base64'); }
    if (nonce.length !== 12 || ct.length < 16) throw new DropBoxError('BAD_ENVELOPE', 'wrong reply sizes');
    const key = await replyKey(replyKeyB64, serverId, 'decrypt');
    let raw: Uint8Array;
    try {
        raw = new Uint8Array(await globalThis.crypto.subtle.decrypt({ name: 'AES-GCM', iv: ab(nonce), additionalData: ab(replyAad(serverId, caseNumber, appealEphPubB64)) }, key, ab(ct)));
    } catch { throw new DropBoxError('AUTH_FAILED', 'could not open the reply'); }
    try {
        const o = JSON.parse(dec.decode(raw)) as { v?: number; text?: unknown };
        if (o.v !== 1 || typeof o.text !== 'string') throw new Error('shape');
        return o.text.slice(0, REPLY_TEXT_MAX * 2);
    } catch { throw new DropBoxError('BAD_PAYLOAD', 'unexpected reply shape'); }
}

/** Does the published drop-box key equal what THIS moderator derives from the epoch key? A mismatch means the server (or a rogue publisher) swapped it. */
export function dropBoxMatches(publishedPubB64: string, derived: DropBoxKeys): boolean {
    try {
        const p = unb64(publishedPubB64);
        return p.length === 32 && p.every((x, i) => x === derived.inboxPub[i]);
    } catch { return false; }
}
