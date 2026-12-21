/**
 * Bot protocol v1 for the desktop main process (task T9). Spec: docs/specs/bot-protocol-v1.md (revision 2,
 * frozen). Reference implementation: packages/bot-protocol (pure TypeScript on @noble).
 *
 * This file is a line-for-line port of the reference library onto Node's `crypto` (OpenSSL), the same
 * primitives `e2ee-engine.ts` uses, as spec section 18 allows. It introduces no construction: every byte layout,
 * check and error code follows the library, and `app-crypto.vectors.test.ts` proves it against all 13 golden
 * vector files (every positive vector, all 51 negative cases) plus a differential test against the library on
 * random inputs. Why a port and not an import: `tsconfig.electron.json` pins `rootDir: ./electron` (see the
 * "Electron rootDir trap"), and making the library a packaged desktop dependency would add a build step to every
 * release and dev:windows run. Same pattern as `pow-challenge.ts`, which mirrors `apps/api`.
 *
 * Pure: imports only `crypto` and the test-only fixed-randomness hook. No Electron, no SecureStore; the IPC
 * layer (`app-crypto-ipc.ts`) supplies keys. Errors are `AppCryptoError` whose `code` is the library's
 * `BotProtocolError` code, with the same `[BOTP:<code>]` message prefix so the renderer can branch on it.
 *
 * Any change here that alters a byte is protocol v2, never a silent edit.
 */
import * as crypto from 'crypto';
import { fixedRandomness } from './app-crypto-fixed';

// ── Errors ──────────────────────────────────────────────────────────────

export type AppCryptoErrorCode =
    | 'MALFORMED' | 'UNSUPPORTED' | 'LOW_ORDER' | 'AUTH_FAILED' | 'BAD_SIGNATURE'
    | 'CONTEXT_MISMATCH' | 'STALE' | 'TOO_LARGE' | 'INBOX_MISMATCH';

export class AppCryptoError extends Error {
    readonly code: AppCryptoErrorCode;
    constructor(code: AppCryptoErrorCode, message: string) {
        super(`[BOTP:${code}] ${message}`);
        this.code = code;
        this.name = 'AppCryptoError';
    }
}

const fail = (code: AppCryptoErrorCode, msg: string): never => {
    throw new AppCryptoError(code, msg);
};

// ── Wire types (mirror packages/bot-protocol/src/types.ts) ───────────────

export const ALG = {
    toBot: 'x25519-hkdf-sha256-aes256gcm',
    toSelf: 'x25519-hkdf-sha256-aes256gcm-self',
    reply: 'aes256gcm-replykey',
    post: 'x25519-hkdf-sha256-aes256gcm-inbox',
} as const;

export type InboxScope = 'server' | 'channel';
export type ReplyKind = 'message' | 'update' | 'modal' | 'autocomplete';

export interface SealedToBot { v: 1; alg: typeof ALG.toBot; to_device_id: string; epk_b64: string; nonce_b64: string; ct_b64: string; sender_user_id: string; sender_device_id: string; sig_b64: string }
export interface SealedSelf { v: 1; alg: typeof ALG.toSelf; to_device_id: string; epk_b64: string; nonce_b64: string; ct_b64: string; sender_device_id: string; sig_b64: string }
export interface SealedReply { v: 1; alg: typeof ALG.reply; interaction_id: string; nonce_b64: string; ct_b64: string; bot_device_id: string; sig_b64: string }
export interface PostSigner { kind: 'app' | 'webhook'; id: string; device_id?: string }
export interface SealedPost { v: 1; alg: typeof ALG.post; scope: InboxScope; epoch: number; epk_b64: string; nonce_b64: string; ct_b64: string; signer: PostSigner; sig_b64: string }
export interface InboxKey { channel_id: string; scope: InboxScope; epoch: number; inbox_pub_b64: string; key_hash: string }
export interface DeviceBundle { device_id: string; identity_pub_b64: string; prekey_pub_b64: string; prekey_sig_b64: string }
export interface BotDeviceBundle extends DeviceBundle { cert_created_at: number; cert_b64: string }
export interface BotDeviceRegistration extends BotDeviceBundle { proof_b64: string; proof_ts: number }
export interface Declared {
    mentions_everyone?: boolean; mention_user_ids?: string[]; mention_role_ids?: string[]; styled?: boolean;
    suppress_notifications?: boolean; has_components?: boolean; reply_to_message_id?: string;
}
export interface Binding { iat: number; jti: string; sp?: string; edit_of?: string; fk?: { kf_b64: string; ts: number } }

export const SEALED_LIMITS = { postBytes: 64 * 1024, toBotBytes: 16 * 1024, maxBotDevices: 8 } as const;
export const DEFAULT_MAX_AGE_MS = 15 * 60 * 1000;
export const DEFAULT_MAX_SKEW_MS = 5 * 60 * 1000;
export const INVOCATION_LEDGER_TTL_MS = 20 * 60 * 1000;

// ── Encoding (spec section 2) ────────────────────────────────────────────

/** Strict base64: one byte string has exactly one accepted spelling (re-encode must give the input back). */
export function b64encode(b: Uint8Array): string {
    return Buffer.from(b.buffer, b.byteOffset, b.byteLength).toString('base64');
}

export function b64decode(s: string, len?: number, what = 'base64'): Buffer {
    if (typeof s !== 'string') fail('MALFORMED', `${what}: not a string`);
    const out = Buffer.from(s, 'base64');
    if (out.toString('base64') !== s) fail('MALFORMED', `${what}: non-canonical base64`);
    if (len !== undefined && out.length !== len) fail('MALFORMED', `${what}: expected ${len} bytes, got ${out.length}`);
    return out;
}

export function b64urlEncode(b: Uint8Array): string {
    return Buffer.from(b.buffer, b.byteOffset, b.byteLength).toString('base64url');
}

export function b64urlDecode(s: string, len?: number, what = 'base64url'): Buffer {
    if (typeof s !== 'string') fail('MALFORMED', `${what}: not a string`);
    const out = Buffer.from(s, 'base64url');
    if (out.toString('base64url') !== s) fail('MALFORMED', `${what}: non-canonical base64url`);
    if (len !== undefined && out.length !== len) fail('MALFORMED', `${what}: expected ${len} bytes, got ${out.length}`);
    return out;
}

function hexDecodeStrict(s: string, len: number): Buffer {
    if (typeof s !== 'string' || !/^(?:[0-9a-f]{2})*$/.test(s)) fail('MALFORMED', 'hex: not lower-case hex');
    const out = Buffer.from(s, 'hex');
    if (out.length !== len) fail('MALFORMED', `hex: expected ${len} bytes`);
    return out;
}

const LONE_SURROGATE = /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/;

/** UTF-8 encode; lone surrogates are refused (they cannot round-trip), as in the library. */
export function utf8Encode(s: string): Buffer {
    if (LONE_SURROGATE.test(s)) fail('MALFORMED', 'utf8: lone surrogate');
    return Buffer.from(s, 'utf8');
}

// fatal: refuse overlong forms, surrogates, truncation. ignoreBOM: keep a leading U+FEFF (the library does).
const UTF8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
export function utf8Decode(b: Uint8Array): string {
    try {
        return UTF8.decode(b);
    } catch {
        return fail('MALFORMED', 'utf8: invalid');
    }
}

/** lp(x) = u32be(len(x)) || x. Strings are UTF-8 first. */
export function lp(x: string | Uint8Array): Buffer {
    const b = typeof x === 'string' ? utf8Encode(x) : Buffer.from(x.buffer, x.byteOffset, x.byteLength);
    const len = Buffer.alloc(4);
    len.writeUInt32BE(b.length, 0);
    return Buffer.concat([len, b]);
}

const cat = (...parts: Uint8Array[]): Buffer => Buffer.concat(parts);

function bytesEqual(a: Uint8Array, b: Uint8Array): boolean {
    return a.length === b.length && crypto.timingSafeEqual(a, b);
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
export function isUuid(s: unknown): s is string {
    return typeof s === 'string' && UUID_RE.test(s.toLowerCase());
}
export function normId(s: string, what: string): string {
    if (!isUuid(s)) fail('MALFORMED', `${what} is not a UUID`);
    return s.toLowerCase();
}
function normOptId(s: string | null | undefined, what: string): string {
    if (s === undefined || s === null || s === '') return '';
    return normId(s, what);
}

/** Keys sorted by UTF-16 code units, no whitespace, undefined members dropped, non-finite numbers refused. */
export function canonicalJson(v: unknown): string {
    if (v === null) return 'null';
    if (typeof v === 'number') {
        if (!Number.isFinite(v)) fail('MALFORMED', 'canonicalJson: non-finite number');
        return JSON.stringify(v);
    }
    if (typeof v === 'string' || typeof v === 'boolean') return JSON.stringify(v);
    if (Array.isArray(v)) return '[' + v.map((x) => (x === undefined ? 'null' : canonicalJson(x))).join(',') + ']';
    if (typeof v === 'object') {
        const o = v as Record<string, unknown>;
        const keys = Object.keys(o).filter((k) => o[k] !== undefined).sort();
        return '{' + keys.map((k) => JSON.stringify(k) + ':' + canonicalJson(o[k])).join(',') + '}';
    }
    return fail('MALFORMED', `canonicalJson: unsupported type ${typeof v}`);
}

/** JSON.parse of UTF-8 bytes that refuses duplicate object keys at any depth (review L3). */
export function parseJsonStrict(bytes: Uint8Array): unknown {
    const text = utf8Decode(bytes);
    let value: unknown;
    try {
        value = JSON.parse(text);
    } catch {
        fail('MALFORMED', 'plaintext is not JSON');
    }
    const stack: { obj: boolean; keys: Set<string>; expectKey: boolean }[] = [];
    for (let i = 0; i < text.length; i++) {
        const c = text[i];
        if (c === '"') {
            let j = i + 1;
            while (text[j] !== '"') j += text[j] === '\\' ? 2 : 1;
            const top = stack[stack.length - 1];
            if (top?.obj && top.expectKey) {
                const key = JSON.parse(text.slice(i, j + 1)) as string;
                if (top.keys.has(key)) fail('MALFORMED', `duplicate JSON key "${key}"`);
                top.keys.add(key);
                top.expectKey = false;
            }
            i = j;
        } else if (c === '{') stack.push({ obj: true, keys: new Set(), expectKey: true });
        else if (c === '[') stack.push({ obj: false, keys: new Set(), expectKey: false });
        else if (c === '}' || c === ']') stack.pop();
        else if (c === ',') {
            const top = stack[stack.length - 1];
            if (top?.obj) top.expectKey = true;
        }
    }
    return value;
}

// ── Primitives on Node crypto (X25519, Ed25519, HKDF-SHA256, HMAC-SHA256, SHA-256, AES-256-GCM) ──

const PKCS8_X25519 = Buffer.from('302e020100300506032b656e04220420', 'hex');
const SPKI_X25519 = Buffer.from('302a300506032b656e032100', 'hex');
const PKCS8_ED25519 = Buffer.from('302e020100300506032b657004220420', 'hex');
const SPKI_ED25519 = Buffer.from('302a300506032b6570032100', 'hex');
const EMPTY = Buffer.alloc(0);

function randomBytes(n: number): Buffer {
    return crypto.randomBytes(n);
}

function sha256(b: Uint8Array): Buffer {
    return crypto.createHash('sha256').update(b).digest();
}

function hmacSha256(key: Uint8Array, msg: Uint8Array): Buffer {
    return crypto.createHmac('sha256', key).update(msg).digest();
}

/** Empty salt = RFC 5869 "not provided" (HMAC pads it to 32 zero bytes), as e2ee-engine's hkdfSync(…, '', …). */
export function hkdf32(ikm: Uint8Array, salt: Uint8Array, info: Uint8Array): Buffer {
    return Buffer.from(crypto.hkdfSync('sha256', ikm, salt, info, 32));
}

function x25519PrivKey(secret: Uint8Array): crypto.KeyObject {
    if (secret.length !== 32) fail('MALFORMED', 'X25519 secret must be 32 bytes');
    return crypto.createPrivateKey({ key: cat(PKCS8_X25519, secret), format: 'der', type: 'pkcs8' });
}

export function x25519Public(secret: Uint8Array): Buffer {
    const pub = crypto.createPublicKey(x25519PrivKey(secret)).export({ format: 'der', type: 'spki' });
    return Buffer.from(pub.subarray(pub.length - 32));
}

/** X25519 with the all-zero check (engine MED-11). OpenSSL refuses a zero result itself; same code either way. */
export function x25519Shared(secret: Uint8Array, pub: Uint8Array): Buffer {
    if (pub.length !== 32) fail('MALFORMED', 'X25519 public key must be 32 bytes');
    const priv = x25519PrivKey(secret);
    let ss: Buffer;
    try {
        ss = crypto.diffieHellman({ privateKey: priv, publicKey: crypto.createPublicKey({ key: cat(SPKI_X25519, pub), format: 'der', type: 'spki' }) });
    } catch {
        return fail('LOW_ORDER', 'all-zero X25519 shared secret');
    }
    let acc = 0;
    for (const b of ss) acc |= b;
    if (acc === 0) fail('LOW_ORDER', 'all-zero X25519 shared secret');
    return ss;
}

function ed25519PrivKey(seed: Uint8Array): crypto.KeyObject {
    if (seed.length !== 32) fail('MALFORMED', 'Ed25519 seed must be 32 bytes');
    return crypto.createPrivateKey({ key: cat(PKCS8_ED25519, seed), format: 'der', type: 'pkcs8' });
}

export function ed25519Public(seed: Uint8Array): Buffer {
    const pub = crypto.createPublicKey(ed25519PrivKey(seed)).export({ format: 'der', type: 'spki' });
    return Buffer.from(pub.subarray(pub.length - 32));
}

function ed25519Sign(seed: Uint8Array, msg: Uint8Array): Buffer {
    return crypto.sign(null, msg, ed25519PrivKey(seed));
}

/** Strict RFC 8032 verification (OpenSSL), the verifier e2ee-engine uses. */
function ed25519Verify(pub: Uint8Array, msg: Uint8Array, sig: Uint8Array): boolean {
    if (pub.length !== 32 || sig.length !== 64) return false;
    try {
        return crypto.verify(null, msg, crypto.createPublicKey({ key: cat(SPKI_ED25519, pub), format: 'der', type: 'spki' }), sig);
    } catch {
        return false;
    }
}

function aesGcmSeal(key: Uint8Array, nonce: Uint8Array, aad: Uint8Array, pt: Uint8Array): Buffer {
    if (key.length !== 32 || nonce.length !== 12) fail('MALFORMED', 'AES-GCM key/nonce length');
    const c = crypto.createCipheriv('aes-256-gcm', key, nonce, { authTagLength: 16 });
    c.setAAD(aad);
    return Buffer.concat([c.update(pt), c.final(), c.getAuthTag()]);
}

function aesGcmOpen(key: Uint8Array, nonce: Uint8Array, aad: Uint8Array, ctAndTag: Uint8Array): Buffer {
    if (key.length !== 32 || nonce.length !== 12) fail('MALFORMED', 'AES-GCM key/nonce length');
    if (ctAndTag.length < 16) fail('MALFORMED', 'ciphertext shorter than the GCM tag');
    const body = ctAndTag.subarray(0, ctAndTag.length - 16);
    const tag = ctAndTag.subarray(ctAndTag.length - 16);
    try {
        const d = crypto.createDecipheriv('aes-256-gcm', key, nonce, { authTagLength: 16 });
        d.setAAD(aad);
        d.setAuthTag(tag);
        return Buffer.concat([d.update(body), d.final()]);
    } catch {
        return fail('AUTH_FAILED', 'AES-GCM authentication failed');
    }
}

function wipe(...bufs: Uint8Array[]): void {
    for (const b of bufs) b.fill(0);
}

// ── Transcripts (spec section 3) ─────────────────────────────────────────

const LABEL_PREFIX = 'cipherline/bot-protocol/v1/';
type Purpose = 'to-bot' | 'to-self' | 'reply' | 'post';

function label(kind: 'key' | 'aad' | 'sig', purpose?: Purpose): Buffer {
    return lp(LABEL_PREFIX + kind + (purpose ? '/' + purpose : ''));
}
function eciesInfo(purpose: Purpose, epk: Uint8Array, recipientPub: Uint8Array): Buffer {
    return cat(label('key', purpose), lp(epk), lp(recipientPub));
}
function aad(purpose: Purpose, fields: (string | Uint8Array)[]): Buffer {
    return cat(label('aad', purpose), ...fields.map((f) => lp(f)));
}
function sigMessage(aadBytes: Uint8Array, nonce: Uint8Array, ct: Uint8Array): Buffer {
    return cat(label('sig'), aadBytes, lp(nonce), lp(ct));
}

// ── Binding block _bp (spec 2.1) ─────────────────────────────────────────

function isPlainObject(v: unknown): v is Record<string, unknown> {
    return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function newBinding(extra: Partial<Binding> = {}): Binding {
    const fixed = fixedRandomness();
    const iat = fixed?.iatMs ?? Date.now();
    if (!Number.isSafeInteger(iat) || iat < 0) fail('MALFORMED', 'iat must be a non-negative integer');
    return { iat, jti: b64encode(fixed?.jti ?? randomBytes(16)), ...extra };
}

function normalisePayload(payload: unknown): Record<string, unknown> {
    if (!isPlainObject(payload)) fail('MALFORMED', 'sealed payload must be a JSON object');
    const { _bp: _ignored, ...rest } = JSON.parse(JSON.stringify(payload)) as Record<string, unknown>;
    void _ignored;
    return rest;
}

function encodePlain(payload: unknown, binding: Binding): Buffer {
    return utf8Encode(JSON.stringify({ ...normalisePayload(payload), _bp: binding }));
}

function decodePlain(pt: Uint8Array): { payload: Record<string, unknown>; binding: Binding } {
    const parsed = parseJsonStrict(pt);
    if (!isPlainObject(parsed)) fail('MALFORMED', 'plaintext is not a JSON object');
    const { _bp, ...payload } = parsed as Record<string, unknown>;
    if (!isPlainObject(_bp)) fail('MALFORMED', 'missing _bp binding');
    const b = _bp as Record<string, unknown>;
    if (typeof b.iat !== 'number' || !Number.isSafeInteger(b.iat) || b.iat < 0) fail('MALFORMED', '_bp.iat');
    if (typeof b.jti !== 'string') fail('MALFORMED', '_bp.jti');
    b64decode(b.jti as string, 16, '_bp.jti');
    const binding: Binding = { iat: b.iat as number, jti: b.jti as string };
    if (b.sp !== undefined) {
        if (typeof b.sp !== 'string') fail('MALFORMED', '_bp.sp');
        b64decode(b.sp as string, 32, '_bp.sp');
        binding.sp = b.sp as string;
    }
    if (b.edit_of !== undefined) {
        if (typeof b.edit_of !== 'string') fail('MALFORMED', '_bp.edit_of');
        binding.edit_of = normId(b.edit_of as string, '_bp.edit_of');
    }
    if (b.fk !== undefined) {
        const fk = b.fk as Record<string, unknown>;
        if (!isPlainObject(fk) || typeof fk.kf_b64 !== 'string' || typeof fk.ts !== 'number' || !Number.isSafeInteger(fk.ts) || fk.ts < 0) {
            fail('MALFORMED', '_bp.fk');
        }
        b64decode(fk.kf_b64 as string, 32, '_bp.fk.kf_b64');
        binding.fk = { kf_b64: fk.kf_b64 as string, ts: fk.ts as number };
    }
    return { payload, binding };
}

export function checkFresh(binding: Binding, now: number, maxAgeMs = DEFAULT_MAX_AGE_MS, maxSkewMs = DEFAULT_MAX_SKEW_MS): void {
    if (binding.iat < now - maxAgeMs) fail('STALE', 'iat too old');
    if (binding.iat > now + maxSkewMs) fail('STALE', 'iat in the future');
}

// ── ECIES-1 (spec section 4) ─────────────────────────────────────────────

function eciesSeal(args: { purpose: Purpose; recipientPub: Uint8Array; aad: (epk: Uint8Array) => Uint8Array; plaintext: Uint8Array; signerSeed: Uint8Array }) {
    const fixed = fixedRandomness();
    const e = fixed?.ephemeralSecret ? Buffer.from(fixed.ephemeralSecret) : randomBytes(32);
    const epk = x25519Public(e);
    const ss = x25519Shared(e, args.recipientPub);
    const key = hkdf32(ss, EMPTY, eciesInfo(args.purpose, epk, args.recipientPub));
    const nonce = fixed?.nonce ? Buffer.from(fixed.nonce) : randomBytes(12);
    const aadBytes = args.aad(epk);
    const ct = aesGcmSeal(key, nonce, aadBytes, args.plaintext);
    const sig = ed25519Sign(args.signerSeed, sigMessage(aadBytes, nonce, ct));
    wipe(e, ss, key);
    return { epk, nonce, ct, sig };
}

function eciesOpen(args: { purpose: Purpose; recipientSecret: Uint8Array; recipientPub: Uint8Array; epk: Uint8Array; nonce: Uint8Array; ct: Uint8Array; aad: Uint8Array }): Buffer {
    const ss = x25519Shared(args.recipientSecret, args.epk);
    const key = hkdf32(ss, EMPTY, eciesInfo(args.purpose, args.epk, args.recipientPub));
    try {
        return aesGcmOpen(key, args.nonce, args.aad, args.ct);
    } finally {
        wipe(ss, key);
    }
}

function verifySig(signerPub: Uint8Array, aadBytes: Uint8Array, nonce: Uint8Array, ct: Uint8Array, sig: Uint8Array): void {
    if (!ed25519Verify(signerPub, sigMessage(aadBytes, nonce, ct), sig)) fail('BAD_SIGNATURE', 'envelope signature does not verify');
}

// ── Device certificates and registration (spec section 14) ───────────────

export const BOT_DEVICE_PROOF_PREFIX = 'cipherline-bot-device-register:v1';
const BOT_DEVICE_PROOF_WINDOW_S = 300;

/** What the Apps page and install screen show: first 32 hex digits of SHA-256(root_pub), groups of 4. */
export function appRootFingerprint(rootPubB64: string): string {
    const h = sha256(b64decode(rootPubB64, 32, 'root_pub_b64')).toString('hex').slice(0, 32);
    return h.match(/.{4}/g)!.join(' ');
}

function deviceCertMessage(appId: string, d: DeviceBundle, createdAt: number): Buffer {
    if (!Number.isSafeInteger(createdAt) || createdAt < 0) fail('MALFORMED', 'cert_created_at');
    return cat(
        lp(LABEL_PREFIX + 'cert/device'),
        lp(normId(appId, 'app_id')),
        lp(normId(d.device_id, 'device_id')),
        lp(b64decode(d.identity_pub_b64, 32, 'identity_pub_b64')),
        lp(b64decode(d.prekey_pub_b64, 32, 'prekey_pub_b64')),
        lp(String(createdAt)),
    );
}

/** Usable only if the PINNED app root key certified it and its prekey carries a valid identity signature. */
export function verifyBotDevice(appId: string, rootPubB64: string, d: BotDeviceBundle): { identityPub: Buffer; prekeyPub: Buffer } {
    const root = b64decode(rootPubB64, 32, 'root_pub_b64');
    if (typeof d.cert_b64 !== 'string') fail('BAD_SIGNATURE', `device ${d.device_id} has no certificate`);
    const cert = b64decode(d.cert_b64, 64, 'cert_b64');
    if (!ed25519Verify(root, deviceCertMessage(appId, d, d.cert_created_at), cert)) {
        fail('BAD_SIGNATURE', `device ${d.device_id} is not certified by the app root key`);
    }
    const identityPub = b64decode(d.identity_pub_b64, 32, 'identity_pub_b64');
    const prekeyPub = b64decode(d.prekey_pub_b64, 32, 'prekey_pub_b64');
    if (!ed25519Verify(identityPub, prekeyPub, b64decode(d.prekey_sig_b64, 64, 'prekey_sig_b64'))) {
        fail('BAD_SIGNATURE', `prekey signature invalid for device ${d.device_id}`);
    }
    return { identityPub, prekeyPub };
}

/** Identity keys of an app's CERTIFIED devices, for reply and post signatures. Uncertified devices are reported. */
export function certifiedDeviceKeys(appId: string, rootPubB64: string, devices: BotDeviceBundle[]): { keys: Record<string, string>; rejected: string[] } {
    const keys: Record<string, string> = {};
    const rejected: string[] = [];
    for (const d of devices) {
        try {
            verifyBotDevice(appId, rootPubB64, d);
            keys[normId(d.device_id, 'device_id')] = d.identity_pub_b64;
        } catch {
            rejected.push(d.device_id);
        }
    }
    return { keys, rejected };
}

function botDeviceProofMessage(appId: string, deviceId: string, identityPubB64: string, prekeyPubB64: string, proofTs: number): Buffer {
    if (!Number.isSafeInteger(proofTs) || proofTs < 0) fail('MALFORMED', 'proof_ts');
    return utf8Encode(`${BOT_DEVICE_PROOF_PREFIX}:${normId(appId, 'app_id')}:${normId(deviceId, 'device_id')}:${identityPubB64}:${prekeyPubB64}:${proofTs}`);
}

/** API-side check, ported so the desktop passes every vector (members never rely on it). */
export function verifyBotDeviceRegistration(appId: string, rootPubB64: string, r: BotDeviceRegistration, nowSec: number): boolean {
    try {
        if (Math.abs(nowSec - r.proof_ts) > BOT_DEVICE_PROOF_WINDOW_S) return false;
        verifyBotDevice(appId, rootPubB64, r);
        const identityPub = b64decode(r.identity_pub_b64, 32);
        return ed25519Verify(identityPub, botDeviceProofMessage(appId, r.device_id, r.identity_pub_b64, r.prekey_pub_b64, r.proof_ts), b64decode(r.proof_b64, 64));
    } catch {
        return false;
    }
}

// ── SealedToBot / SealedSelf (spec sections 5, 6) ────────────────────────

export interface InvocationContext {
    application_id: string;
    guild_id?: string | null;
    channel_id: string;
    /** 1-5 (slash command kinds), 'message', or 'voice_key' (spec 20.4: ONLY `sealVoiceSendKey` may use it). */
    kind: number | 'message' | 'voice_key';
    message_id?: string | null;
}

export interface SenderIdentity {
    user_id: string;
    device_id: string;
    identitySeed: Uint8Array;
}

export interface OpenedInvocation {
    payload: Record<string, unknown>;
    binding: Binding;
    sender_user_id: string;
    sender_device_id: string;
    sender_identity_pub_b64: string;
}

function kindString(kind: number | 'message' | 'voice_key'): string {
    if (kind === 'message' || kind === 'voice_key') return kind;
    if (!Number.isInteger(kind) || kind < 1 || kind > 5) fail('MALFORMED', 'kind must be 1-5, "message" or "voice_key"');
    return String(kind);
}

function checkCtx(ctx: InvocationContext): void {
    if (ctx.kind === 3 && !ctx.message_id) fail('MALFORMED', 'a component interaction (kind 3) needs message_id');
}

function invocationAad(alg: string, purpose: 'to-bot' | 'to-self', ctx: InvocationContext, toDeviceId: string, senderUserId: string, senderDeviceId: string, epk: Uint8Array): Buffer {
    return aad(purpose, [
        alg,
        normId(ctx.application_id, 'application_id'),
        normOptId(ctx.guild_id, 'guild_id'),
        normId(ctx.channel_id, 'channel_id'),
        kindString(ctx.kind),
        normOptId(ctx.message_id, 'message_id'),
        normId(toDeviceId, 'to_device_id'),
        normId(senderUserId, 'sender_user_id'),
        normId(senderDeviceId, 'sender_device_id'),
        epk,
    ]);
}

/** A member device bundle: its X25519 prekey must be signed by its identity key (engine CRIT-7). */
export function verifyDeviceBundle(d: DeviceBundle): { identityPub: Buffer; prekeyPub: Buffer } {
    normId(d.device_id, 'device_id');
    const identityPub = b64decode(d.identity_pub_b64, 32, 'identity_pub_b64');
    const prekeyPub = b64decode(d.prekey_pub_b64, 32, 'prekey_pub_b64');
    const sig = b64decode(d.prekey_sig_b64, 64, 'prekey_sig_b64');
    if (!ed25519Verify(identityPub, prekeyPub, sig)) fail('BAD_SIGNATURE', `prekey signature invalid for device ${d.device_id}`);
    return { identityPub, prekeyPub };
}

function sealInvocation(purpose: 'to-bot' | 'to-self', plain: unknown, ctx: InvocationContext, device: DeviceBundle, prekeyPub: Uint8Array, sender: SenderIdentity, binding: Binding) {
    checkCtx(ctx);
    const alg = purpose === 'to-bot' ? ALG.toBot : ALG.toSelf;
    const sealed = eciesSeal({
        purpose,
        recipientPub: prekeyPub,
        aad: (epk) => invocationAad(alg, purpose, ctx, device.device_id, sender.user_id, sender.device_id, epk),
        plaintext: encodePlain(plain, binding),
        signerSeed: sender.identitySeed,
    });
    return {
        to_device_id: normId(device.device_id, 'to_device_id'),
        epk_b64: b64encode(sealed.epk),
        nonce_b64: b64encode(sealed.nonce),
        ct_b64: b64encode(sealed.ct),
        sender_device_id: normId(sender.device_id, 'sender_device_id'),
        sig_b64: b64encode(sealed.sig),
    };
}

function senderBinding(sender: SenderIdentity): Binding {
    return newBinding({ sp: b64encode(ed25519Public(sender.identitySeed)) });
}

export function sealToBot(args: { plain: unknown; ctx: InvocationContext; device: BotDeviceBundle; appRootPub_b64: string; sender: SenderIdentity; binding?: Binding }): SealedToBot {
    const { prekeyPub } = verifyBotDevice(args.ctx.application_id, args.appRootPub_b64, args.device);
    const binding = args.binding ?? senderBinding(args.sender);
    const s = sealInvocation('to-bot', args.plain, args.ctx, args.device, prekeyPub, args.sender, binding);
    const env: SealedToBot = {
        v: 1,
        alg: ALG.toBot,
        to_device_id: s.to_device_id,
        epk_b64: s.epk_b64,
        nonce_b64: s.nonce_b64,
        ct_b64: s.ct_b64,
        sender_user_id: normId(args.sender.user_id, 'sender_user_id'),
        sender_device_id: s.sender_device_id,
        sig_b64: s.sig_b64,
    };
    if (utf8Encode(JSON.stringify(env)).length > SEALED_LIMITS.toBotBytes) fail('TOO_LARGE', 'SealedToBot over 16 KiB');
    return env;
}

/** Seal to every certified bot device (≤ 8), one shared binding; uncertified devices are skipped and reported. */
export function sealToBotDevices(args: { plain: unknown; ctx: InvocationContext; devices: BotDeviceBundle[]; appRootPub_b64: string; sender: SenderIdentity }): { sealed: SealedToBot[]; skipped: string[]; binding: Binding } {
    if (args.devices.length > SEALED_LIMITS.maxBotDevices) fail('TOO_LARGE', 'more than 8 bot devices');
    const binding = senderBinding(args.sender);
    const sealed: SealedToBot[] = [];
    const skipped: string[] = [];
    for (const device of args.devices) {
        try {
            sealed.push(sealToBot({ plain: args.plain, ctx: args.ctx, device, appRootPub_b64: args.appRootPub_b64, sender: args.sender, binding }));
        } catch (e) {
            if (e instanceof AppCryptoError && (e.code === 'BAD_SIGNATURE' || e.code === 'MALFORMED' || e.code === 'LOW_ORDER')) {
                skipped.push(device.device_id);
                continue;
            }
            throw e;
        }
    }
    if (sealed.length === 0) fail('MALFORMED', 'no bot device could be sealed to');
    return { sealed, skipped, binding };
}

function openInvocation(
    purpose: 'to-bot' | 'to-self',
    env: { v: unknown; alg: unknown; to_device_id: string; epk_b64: string; nonce_b64: string; ct_b64: string; sender_device_id: string; sig_b64: string },
    senderUserId: string,
    ctx: InvocationContext,
    me: { device_id: string; prekeySecret: Uint8Array },
    now: number,
    maxAgeMs: number,
): OpenedInvocation {
    checkCtx(ctx);
    const alg = purpose === 'to-bot' ? ALG.toBot : ALG.toSelf;
    if (env.v !== 1) fail('UNSUPPORTED', 'unsupported envelope version');
    if (env.alg !== alg) fail('UNSUPPORTED', 'unexpected alg');
    if (normId(env.to_device_id, 'to_device_id') !== normId(me.device_id, 'my device_id')) fail('CONTEXT_MISMATCH', 'envelope is addressed to another device');
    const epk = b64decode(env.epk_b64, 32, 'epk_b64');
    const nonce = b64decode(env.nonce_b64, 12, 'nonce_b64');
    const ct = b64decode(env.ct_b64, undefined, 'ct_b64');
    const sig = b64decode(env.sig_b64, 64, 'sig_b64');
    const aadBytes = invocationAad(alg, purpose, ctx, env.to_device_id, senderUserId, env.sender_device_id, epk);
    const pt = eciesOpen({ purpose, recipientSecret: me.prekeySecret, recipientPub: x25519Public(me.prekeySecret), epk, nonce, ct, aad: aadBytes });
    const { payload, binding } = decodePlain(pt);
    if (!binding.sp) fail('MALFORMED', 'missing sender identity in _bp.sp');
    verifySig(b64decode(binding.sp as string, 32, '_bp.sp'), aadBytes, nonce, ct, sig);
    checkFresh(binding, now, maxAgeMs);
    return {
        payload,
        binding,
        sender_user_id: normId(senderUserId, 'sender_user_id'),
        sender_device_id: normId(env.sender_device_id, 'sender_device_id'),
        sender_identity_pub_b64: binding.sp as string,
    };
}

/** Bot side; ported so the desktop passes every vector. Members do not call it. */
export function openToBot(args: { envelope: SealedToBot; ctx: InvocationContext; me: { device_id: string; prekeySecret: Uint8Array }; nowMs: number; maxAgeMs?: number }): OpenedInvocation {
    return openInvocation('to-bot', args.envelope, args.envelope.sender_user_id, args.ctx, args.me, args.nowMs, args.maxAgeMs ?? DEFAULT_MAX_AGE_MS);
}

export function sealToSelf(args: { plain: unknown; ctx: InvocationContext; device: DeviceBundle; sender: SenderIdentity; binding?: Binding }): SealedSelf {
    const { prekeyPub } = verifyDeviceBundle(args.device);
    const binding = args.binding ?? senderBinding(args.sender);
    const s = sealInvocation('to-self', args.plain, args.ctx, args.device, prekeyPub, args.sender, binding);
    return { v: 1, alg: ALG.toSelf, ...s };
}

/** On another device of the same user; the sibling's identity key must be the one this device pinned (review L4). */
export function openFromSelf(args: { envelope: SealedSelf; userId: string; ctx: InvocationContext; me: { device_id: string; prekeySecret: Uint8Array }; expectedSenderIdentityPub_b64: string; nowMs: number; maxAgeMs?: number }): OpenedInvocation {
    const r = openInvocation('to-self', args.envelope, args.userId, args.ctx, args.me, args.nowMs, args.maxAgeMs ?? DEFAULT_MAX_AGE_MS);
    if (r.sender_identity_pub_b64 !== args.expectedSenderIdentityPub_b64) fail('BAD_SIGNATURE', 'sibling device identity key differs from the pinned one');
    return r;
}

// ── SealedReply (spec section 7) ─────────────────────────────────────────

const REPLY_KINDS: ReplyKind[] = ['message', 'update', 'modal', 'autocomplete'];

function replyKey(replyKeyBytes: Uint8Array, interactionId: string): Buffer {
    if (replyKeyBytes.length !== 32) fail('MALFORMED', 'reply_key must be 32 bytes');
    return hkdf32(replyKeyBytes, EMPTY, cat(label('key', 'reply'), lp(normId(interactionId, 'interaction_id'))));
}

function replyAad(interactionId: string, botDeviceId: string, kind: ReplyKind): Buffer {
    if (!REPLY_KINDS.includes(kind)) fail('MALFORMED', 'unknown reply kind');
    return aad('reply', [ALG.reply, normId(interactionId, 'interaction_id'), normId(botDeviceId, 'bot_device_id'), kind]);
}

export function newReplyKeyB64(): string {
    return b64encode(randomBytes(32));
}

/** Bot side; ported for the vectors and the differential test. */
export function sealReply(args: { body: unknown; interaction_id: string; kind: ReplyKind; reply_key_b64: string; bot: { device_id: string; identitySeed: Uint8Array } }): SealedReply {
    const k = replyKey(b64decode(args.reply_key_b64, 32, 'reply_key_b64'), args.interaction_id);
    const fixedNonce = fixedRandomness()?.nonce;
    const nonce = fixedNonce ? Buffer.from(fixedNonce) : randomBytes(12);
    const aadBytes = replyAad(args.interaction_id, args.bot.device_id, args.kind);
    const ct = aesGcmSeal(k, nonce, aadBytes, encodePlain(args.body, newBinding()));
    wipe(k);
    const sig = ed25519Sign(args.bot.identitySeed, sigMessage(aadBytes, nonce, ct));
    return {
        v: 1,
        alg: ALG.reply,
        interaction_id: normId(args.interaction_id, 'interaction_id'),
        nonce_b64: b64encode(nonce),
        ct_b64: b64encode(ct),
        bot_device_id: normId(args.bot.device_id, 'bot_device_id'),
        sig_b64: b64encode(sig),
    };
}

/** Invoker side. `botDeviceKeys` must come from certifiedDeviceKeys under the PINNED root. */
export function openReply(args: { envelope: SealedReply; interaction_id: string; kind: ReplyKind; reply_key_b64: string; botDeviceKeys: Record<string, string>; nowMs: number; maxAgeMs?: number }): { body: Record<string, unknown>; binding: Binding } {
    const env = args.envelope;
    if (env.v !== 1) fail('UNSUPPORTED', 'unsupported envelope version');
    if (env.alg !== ALG.reply) fail('UNSUPPORTED', 'unexpected alg');
    if (normId(env.interaction_id, 'interaction_id') !== normId(args.interaction_id, 'expected interaction_id')) fail('CONTEXT_MISMATCH', 'reply is for another interaction');
    const deviceId = normId(env.bot_device_id, 'bot_device_id');
    const pubB64 = Object.entries(args.botDeviceKeys).find(([id]) => id.toLowerCase() === deviceId)?.[1];
    if (!pubB64) fail('BAD_SIGNATURE', 'reply from a device that is not a pinned device of this app');
    const nonce = b64decode(env.nonce_b64, 12, 'nonce_b64');
    const ct = b64decode(env.ct_b64, undefined, 'ct_b64');
    const sig = b64decode(env.sig_b64, 64, 'sig_b64');
    const aadBytes = replyAad(args.interaction_id, deviceId, args.kind);
    verifySig(b64decode(pubB64 as string, 32, 'bot identity key'), aadBytes, nonce, ct, sig);
    const k = replyKey(b64decode(args.reply_key_b64, 32, 'reply_key_b64'), args.interaction_id);
    let pt: Buffer;
    try {
        pt = aesGcmOpen(k, nonce, aadBytes, ct);
    } finally {
        wipe(k);
    }
    const { payload, binding } = decodePlain(pt);
    checkFresh(binding, args.nowMs, args.maxAgeMs ?? DEFAULT_MAX_AGE_MS);
    return { body: payload, binding };
}

// ── Drop box (spec section 8) ────────────────────────────────────────────

export const INBOX_INFO_PREFIX = 'cipherline/channel-inbox/v1/';

function checkScopeEpoch(scope: InboxScope, epoch: number): void {
    if (scope !== 'server' && scope !== 'channel') fail('MALFORMED', 'scope must be "server" or "channel"');
    if (!Number.isSafeInteger(epoch) || epoch < 0) fail('MALFORMED', 'epoch must be a non-negative integer');
}

export function deriveInbox(channelKey: Uint8Array, channelId: string, scope: InboxScope, epoch: number): { secret: Buffer; pub: Buffer } {
    if (channelKey.length !== 32) fail('MALFORMED', 'channel key must be 32 bytes');
    checkScopeEpoch(scope, epoch);
    const secret = hkdf32(channelKey, utf8Encode(normId(channelId, 'channel_id')), utf8Encode(`${INBOX_INFO_PREFIX}${scope}/${epoch}`));
    return { secret, pub: x25519Public(secret) };
}

/** base64(SHA-256(K)): the epoch's existing key_hash (desktop `fingerprint_b64`). */
export function keyHash(channelKey: Uint8Array): string {
    return b64encode(sha256(channelKey));
}

export function makeInboxKey(channelKey: Uint8Array, channelId: string, scope: InboxScope, epoch: number): InboxKey {
    const { secret, pub } = deriveInbox(channelKey, channelId, scope, epoch);
    secret.fill(0);
    return { channel_id: normId(channelId, 'channel_id'), scope, epoch, inbox_pub_b64: b64encode(pub), key_hash: keyHash(channelKey) };
}

export function verifyInboxKey(channelKey: Uint8Array, published: InboxKey): boolean {
    try {
        const mine = makeInboxKey(channelKey, published.channel_id, published.scope, published.epoch);
        return bytesEqual(b64decode(mine.inbox_pub_b64, 32), b64decode(published.inbox_pub_b64, 32)) && mine.key_hash === published.key_hash;
    } catch {
        return false;
    }
}

// ── Declared (review M1) ─────────────────────────────────────────────────

const DECLARED_FIELDS = ['mentions_everyone', 'mention_user_ids', 'mention_role_ids', 'styled', 'suppress_notifications', 'has_components', 'reply_to_message_id'];

export function normaliseDeclared(d: Declared | null | undefined): Declared {
    const out: Declared = {};
    if (!d) return out;
    if (typeof d !== 'object' || Array.isArray(d)) fail('MALFORMED', 'declared must be an object');
    const ids = (a: unknown, what: string) => {
        if (a === undefined) return undefined;
        if (!Array.isArray(a)) fail('MALFORMED', `${what} must be an array`);
        const s = [...new Set((a as unknown[]).map((x) => normId(String(x), what)))].sort();
        return s.length ? s : undefined;
    };
    const bool = (b: unknown, what: string) => {
        if (b === undefined) return undefined;
        if (typeof b !== 'boolean') fail('MALFORMED', `${what} must be boolean`);
        return (b as boolean) || undefined;
    };
    const set = <K extends keyof Declared>(k: K, v: Declared[K] | undefined) => {
        if (v !== undefined) out[k] = v;
    };
    set('mentions_everyone', bool(d.mentions_everyone, 'mentions_everyone'));
    set('mention_user_ids', ids(d.mention_user_ids, 'mention_user_ids'));
    set('mention_role_ids', ids(d.mention_role_ids, 'mention_role_ids'));
    set('styled', bool(d.styled, 'styled'));
    set('suppress_notifications', bool(d.suppress_notifications, 'suppress_notifications'));
    set('has_components', bool(d.has_components, 'has_components'));
    if (d.reply_to_message_id !== undefined) set('reply_to_message_id', normId(d.reply_to_message_id, 'reply_to_message_id'));
    for (const k of Object.keys(d)) if (!DECLARED_FIELDS.includes(k)) fail('MALFORMED', `unknown declared field ${k}`);
    return out;
}

export function declaredHash(d: Declared | null | undefined): Buffer {
    return sha256(utf8Encode(canonicalJson(normaliseDeclared(d))));
}

const USER_MENTION = /<@!?([0-9a-fA-F-]{36})>/g;
const ROLE_MENTION = /<@&([0-9a-fA-F-]{36})>/g;

export interface ReconciledPost {
    notify_user_ids: string[];
    notify_role_ids: string[];
    mentions_everyone: boolean;
    render_card_style: boolean;
    reply_to_message_id?: string;
    suppress_notifications: boolean;
    mismatches: string[];
}

/** Receivers act only on body ∩ Declared (review M1); only `content` mentions count (review N4). */
export function reconcileDeclared(body: Record<string, unknown>, declaredRaw: Declared | null | undefined): ReconciledPost {
    const d = normaliseDeclared(declaredRaw);
    const content = typeof body.content === 'string' ? body.content : '';
    const bodyUsers = new Set([...content.matchAll(USER_MENTION)].map((m) => m[1]!.toLowerCase()));
    const bodyRoles = new Set([...content.matchAll(ROLE_MENTION)].map((m) => m[1]!.toLowerCase()));
    const bodyEveryone = /@(everyone|here)\b/.test(content);
    const mismatches: string[] = [];
    const declUsers = new Set(d.mention_user_ids ?? []);
    const declRoles = new Set(d.mention_role_ids ?? []);
    if ([...bodyUsers].some((u) => !declUsers.has(u))) mismatches.push('mention_user_ids');
    if ([...bodyRoles].some((r) => !declRoles.has(r))) mismatches.push('mention_role_ids');
    if (bodyEveryone && !d.mentions_everyone) mismatches.push('mentions_everyone');
    const hasStyle = body.cl_card_style !== undefined && body.cl_card_style !== null;
    if (hasStyle && !d.styled) mismatches.push('styled');
    const ref = body.message_reference as { message_id?: unknown } | undefined;
    const bodyReply = ref && typeof ref.message_id === 'string' ? ref.message_id.toLowerCase() : undefined;
    if (bodyReply !== d.reply_to_message_id) mismatches.push('reply_to_message_id');
    const flags = typeof body.flags === 'number' ? body.flags : 0;
    const bodySuppress = (flags & (1 << 12)) !== 0;
    if (bodySuppress !== !!d.suppress_notifications) mismatches.push('suppress_notifications');
    const out: ReconciledPost = {
        notify_user_ids: [...bodyUsers].filter((u) => declUsers.has(u)).sort(),
        notify_role_ids: [...bodyRoles].filter((r) => declRoles.has(r)).sort(),
        mentions_everyone: bodyEveryone && !!d.mentions_everyone,
        render_card_style: hasStyle && !!d.styled,
        suppress_notifications: bodySuppress || !!d.suppress_notifications,
        mismatches,
    };
    if (bodyReply && bodyReply === d.reply_to_message_id) out.reply_to_message_id = bodyReply;
    return out;
}

// ── Franking for kind='app' (spec section 10) ────────────────────────────

export function appCanonMessage(i: { body: unknown; signer: PostSigner; channel_id: string; clientTsMs: number }): Buffer {
    if (!Number.isSafeInteger(i.clientTsMs) || i.clientTsMs < 0) fail('MALFORMED', 'clientTsMs');
    const senderUserId = normId(i.signer.id, 'signer.id');
    const senderDeviceId = i.signer.device_id ? normId(i.signer.device_id, 'signer.device_id') : senderUserId;
    return cat(Buffer.from('CLFRANK1', 'ascii'), lp('app'), lp(canonicalJson(i.body)), lp(senderUserId), lp(senderDeviceId), lp('channel'), lp(normId(i.channel_id, 'channel_id')), lp(String(i.clientTsMs)));
}

export function appFrankCommit(kf: Uint8Array, i: { body: unknown; signer: PostSigner; channel_id: string; clientTsMs: number }): Buffer {
    if (kf.length !== 32) fail('MALFORMED', 'kf must be 32 bytes');
    return hmacSha256(kf, appCanonMessage(i));
}

// ── SealedPost (spec section 9) ──────────────────────────────────────────

function normSigner(s: PostSigner): PostSigner {
    if (!s || typeof s !== 'object') fail('MALFORMED', 'signer');
    if (s.kind === 'app') {
        if (!s.device_id) fail('MALFORMED', 'app signer needs device_id');
        return { kind: 'app', id: normId(s.id, 'signer.id'), device_id: normId(s.device_id as string, 'signer.device_id') };
    }
    if (s.kind === 'webhook') {
        if (s.device_id !== undefined) fail('MALFORMED', 'webhook signer has no device_id');
        return { kind: 'webhook', id: normId(s.id, 'signer.id') };
    }
    return fail('MALFORMED', 'signer.kind');
}

function postAad(channelId: string, scope: InboxScope, epoch: number, signer: PostSigner, declared: Declared | null | undefined, epk: Uint8Array): Buffer {
    return aad('post', [ALG.post, normId(channelId, 'channel_id'), scope, String(epoch), signer.kind, signer.id, signer.device_id ?? '', declaredHash(declared), epk]);
}

/** Bot / webhook side; ported for the vectors and the differential test. */
export function sealPost(args: { body: unknown; channel_id: string; inbox: InboxKey; declared: Declared; signer: PostSigner; signerSeed: Uint8Array; edit_of?: string; frank?: boolean }): { sealed_post: SealedPost; franking_commitment_b64?: string } {
    const signer = normSigner(args.signer);
    const channelId = normId(args.channel_id, 'channel_id');
    if (normId(args.inbox.channel_id, 'inbox.channel_id') !== channelId) fail('CONTEXT_MISMATCH', 'inbox key is for another channel');
    const { scope, epoch } = args.inbox;
    if ((scope !== 'server' && scope !== 'channel') || !Number.isSafeInteger(epoch) || epoch < 0) fail('MALFORMED', 'inbox scope/epoch');
    const extra: Partial<Binding> = {};
    if (args.edit_of) extra.edit_of = normId(args.edit_of, 'edit_of');
    const payload = normalisePayload(args.body);
    let commitment: Buffer | undefined;
    const binding = newBinding(extra);
    if (args.frank !== false) {
        const fixedKf = fixedRandomness()?.kf;
        const kf = fixedKf ? Buffer.from(fixedKf) : randomBytes(32);
        binding.fk = { kf_b64: b64encode(kf), ts: binding.iat };
        commitment = appFrankCommit(kf, { body: payload, signer, channel_id: channelId, clientTsMs: binding.iat });
        wipe(kf);
    }
    const sealed = eciesSeal({
        purpose: 'post',
        recipientPub: b64decode(args.inbox.inbox_pub_b64, 32, 'inbox_pub_b64'),
        aad: (epk) => postAad(channelId, scope, epoch, signer, args.declared, epk),
        plaintext: encodePlain(payload, binding),
        signerSeed: args.signerSeed,
    });
    const sealed_post: SealedPost = { v: 1, alg: ALG.post, scope, epoch, epk_b64: b64encode(sealed.epk), nonce_b64: b64encode(sealed.nonce), ct_b64: b64encode(sealed.ct), signer, sig_b64: b64encode(sealed.sig) };
    if (utf8Encode(JSON.stringify(sealed_post)).length > SEALED_LIMITS.postBytes) fail('TOO_LARGE', 'SealedPost over 64 KiB');
    return commitment ? { sealed_post, franking_commitment_b64: b64encode(commitment) } : { sealed_post };
}

export type FrankingStatus = 'ok' | 'mismatch' | 'absent';
export interface OpenedPost { body: Record<string, unknown>; binding: Binding; signer: PostSigner; franking: FrankingStatus }

/** Member side. Every argument is required on purpose (see the library's openPost). */
export function openPost(args: {
    envelope: SealedPost; channel_id: string; expectedScope: InboxScope; minEpoch: number; channelKey: Uint8Array;
    signerPub_b64: string; declared: Declared | null; editOf: string | null; delivered_commitment_b64: string | null;
}): OpenedPost {
    const env = args.envelope;
    if (env.v !== 1) fail('UNSUPPORTED', 'unsupported envelope version');
    if (env.alg !== ALG.post) fail('UNSUPPORTED', 'unexpected alg');
    if (env.scope !== args.expectedScope) fail('CONTEXT_MISMATCH', 'scope differs from the channel');
    if (!Number.isSafeInteger(env.epoch) || env.epoch < 0) fail('MALFORMED', 'epoch');
    if (env.epoch < args.minEpoch) fail('STALE', 'post sealed to an epoch older than the channel allows');
    const signer = normSigner(env.signer);
    const epk = b64decode(env.epk_b64, 32, 'epk_b64');
    const nonce = b64decode(env.nonce_b64, 12, 'nonce_b64');
    const ct = b64decode(env.ct_b64, undefined, 'ct_b64');
    const sig = b64decode(env.sig_b64, 64, 'sig_b64');
    const aadBytes = postAad(args.channel_id, env.scope, env.epoch, signer, args.declared, epk);
    verifySig(b64decode(args.signerPub_b64, 32, 'signer key'), aadBytes, nonce, ct, sig);
    const inbox = deriveInbox(args.channelKey, args.channel_id, env.scope, env.epoch);
    let pt: Buffer;
    try {
        pt = eciesOpen({ purpose: 'post', recipientSecret: inbox.secret, recipientPub: inbox.pub, epk, nonce, ct, aad: aadBytes });
    } catch (e) {
        if (e instanceof AppCryptoError && e.code === 'AUTH_FAILED') fail('INBOX_MISMATCH', 'signed by the sender but not sealed to this channel key\'s box');
        throw e;
    } finally {
        wipe(inbox.secret);
    }
    const { payload, binding } = decodePlain(pt);
    const editOf = args.editOf === null ? undefined : normId(args.editOf, 'editOf');
    if (binding.edit_of !== editOf) fail('CONTEXT_MISMATCH', editOf ? 'edit row does not name the message it edits' : 'non-edit row carries edit_of');
    let franking: FrankingStatus = 'absent';
    if (binding.fk) {
        const c = appFrankCommit(b64decode(binding.fk.kf_b64, 32), { body: payload, signer, channel_id: args.channel_id, clientTsMs: binding.fk.ts });
        let delivered: Buffer | undefined;
        try {
            delivered = args.delivered_commitment_b64 ? b64decode(args.delivered_commitment_b64, 32) : undefined;
        } catch {
            delivered = undefined;
        }
        franking = delivered && bytesEqual(c, delivered) ? 'ok' : 'mismatch';
    } else if (args.delivered_commitment_b64) {
        franking = 'mismatch';
    }
    return { body: payload, binding, signer, franking };
}

// ── Sealed webhook key (spec section 12) ─────────────────────────────────

export function createSealedWebhookKey(): { seed: Buffer; signing_pub_b64: string; fragment: string } {
    const s = randomBytes(32);
    return { seed: s, signing_pub_b64: b64encode(ed25519Public(s)), fragment: '#sk=' + b64urlEncode(s) };
}

const WEBHOOK_URL_RE = /^(https:\/\/[^/?#\s:@]+(?::\d{1,5})?|http:\/\/(?:localhost|127\.0\.0\.1)(?::\d{1,5})?)(\/api\/webhooks|\/v1\/hooks)\/([0-9a-fA-F-]{36})\/([A-Za-z0-9_-]{1,128})(?:\/sealed)?#sk=([A-Za-z0-9_-]{43})$/;

export function parseSealedWebhookUrl(url: string): { webhook_id: string; token: string; execute_url: string; seed: Buffer; signing_pub_b64: string } {
    const m = WEBHOOK_URL_RE.exec(typeof url === 'string' ? url.trim() : '');
    if (!m || !isUuid(m[3])) fail('MALFORMED', 'not a Cipherline Sealed webhook URL (…/{id}/{token}#sk=…)');
    const seed = b64urlDecode(m![5]!, 32, 'sk');
    return {
        webhook_id: m![3]!.toLowerCase(),
        token: m![4]!,
        execute_url: `${m![1]}${m![2]}/${m![3]!.toLowerCase()}/${m![4]}/sealed`,
        seed,
        signing_pub_b64: b64encode(ed25519Public(seed)),
    };
}

// ── #k= stripping (spec section 13, invariant I9) ────────────────────────

const FRAGMENT_RE = /#[^\s#"'<>()[\]{}`]*/g;
const ENCODED_FRAGMENT_RE = /%23[^\s#"'<>()[\]{}`]*/gi;
const SECRET_PARAMS = new Set(['k', 'sk']);

function isSecretFragment(frag: string): boolean {
    return frag.slice(1).split(/[&;]/).some((p) => {
        const eq = p.indexOf('=');
        return eq >= 0 && SECRET_PARAMS.has(p.slice(0, eq).toLowerCase());
    });
}

function safeDecode(s: string): string {
    try {
        return decodeURIComponent(s);
    } catch {
        return s.replace(/%3d/gi, '=').replace(/%26/gi, '&').replace(/%3b/gi, ';').replace(/%23/gi, '#');
    }
}

export function stripKeyFragmentsFromString(s: string): { value: string; removed: number } {
    let removed = 0;
    let value = s.replace(FRAGMENT_RE, (frag) => {
        if (isSecretFragment(frag)) {
            removed++;
            return '';
        }
        return frag;
    });
    value = value.replace(ENCODED_FRAGMENT_RE, (enc) => {
        const decoded = safeDecode(enc);
        if (decoded.startsWith('#') && isSecretFragment('#' + decoded.slice(1).split(/[\s#]/)[0])) {
            removed++;
            return '';
        }
        return enc;
    });
    return { value, removed };
}

/** Deep copy with secret fragments removed from every string value and object key; `removed` counts them. */
export function stripKeyFragments<T>(v: T): { value: T; removed: number } {
    let removed = 0;
    const walk = (x: unknown): unknown => {
        if (typeof x === 'string') {
            const r = stripKeyFragmentsFromString(x);
            removed += r.removed;
            return r.value;
        }
        if (Array.isArray(x)) return x.map(walk);
        if (x !== null && typeof x === 'object') {
            const out: Record<string, unknown> = {};
            for (const [k, val] of Object.entries(x as Record<string, unknown>)) {
                const rk = stripKeyFragmentsFromString(k);
                removed += rk.removed;
                // defineProperty, not assignment: a "__proto__" key must stay a property (review N1).
                Object.defineProperty(out, rk.value, { value: walk(val), enumerable: true, writable: true, configurable: true });
            }
            return out;
        }
        return x;
    };
    return { value: walk(v) as T, removed };
}

// ── Outgoing request signatures (spec section 15) ────────────────────────

export const REQUEST_SIGNATURE_WINDOW_S = 300;

/** API→bot check, ported so the desktop passes every vector. */
export function verifyRequest(verifyKeyHex: string, signatureHex: string, timestamp: string, body: string | Uint8Array, nowSec: number, windowS = REQUEST_SIGNATURE_WINDOW_S): boolean {
    if (!/^\d{1,12}$/.test(timestamp) || Math.abs(nowSec - Number(timestamp)) > windowS) return false;
    try {
        const b = typeof body === 'string' ? utf8Encode(body) : body;
        return ed25519Verify(hexDecodeStrict(verifyKeyHex.toLowerCase(), 32), cat(utf8Encode(timestamp), b), hexDecodeStrict(signatureHex.toLowerCase(), 64));
    } catch {
        return false;
    }
}

// ── Replay ledger (review M6, L1) ────────────────────────────────────────

/** In-memory ledger with expiry; a member device is one process, so one ledger per process is enough. */
export class MemoryReplayLedger {
    private seen = new Map<string, number>();
    constructor(private readonly now: () => number = () => Date.now()) {}

    /** Record `key`; false if it was already recorded and has not expired (a replay). */
    checkAndRecord(key: string, expiresAtMs: number): boolean {
        const t = this.now();
        if (this.seen.size > 10000) for (const [k, exp] of this.seen) if (exp <= t) this.seen.delete(k);
        const exp = this.seen.get(key);
        if (exp !== undefined && exp > t) return false;
        this.seen.set(key, expiresAtMs);
        return true;
    }
}

// ── Voice send key (spec section 20, speak-only voice bots) ──────────────
//
// Mirror of packages/bot-protocol/src/voice.ts on Node crypto. Members derive the bot's send key B one-way from the
// Calls-channel room key G, so B opens only the bot's own outgoing audio; G never leaves this device.

export const VOICE_KEY_INFO_PREFIX = 'cipherline/voice-key/v1/';
export const VOICE_BOT_SEND_INFO_PREFIX = 'cipherline/voice-bot-send/v1/';
export const VOICE_KEY_CHECK_LABEL = 'cipherline/voice-bot-send/v1/check';
export const VOICE_SEND_KEY_TYPE = 'voice_send_key' as const;

function voiceEpoch(epoch: number): number {
    if (typeof epoch !== 'number' || !Number.isSafeInteger(epoch) || epoch < 1) fail('MALFORMED', 'voice epoch must be a positive integer');
    return epoch;
}

/** G for a Calls channel: HKDF(channel sender key K, "cipherline/voice-key/v1/<channel>/<epoch>"), as utils/voiceChannelKey.ts. */
export function deriveCallsRoomKey(channelKey: Uint8Array, channelId: string, epoch: number): Buffer {
    if (!(channelKey instanceof Uint8Array) || channelKey.length !== 32) fail('MALFORMED', 'channel key must be 32 bytes');
    return hkdf32(channelKey, Buffer.alloc(0), utf8Encode(`${VOICE_KEY_INFO_PREFIX}${normId(channelId, 'channel_id')}/${voiceEpoch(epoch)}`));
}

export function voiceBotSendInfo(channelId: string, epoch: number, botUserId: string): string {
    return `${VOICE_BOT_SEND_INFO_PREFIX}ch:${normId(channelId, 'channel_id')}/${voiceEpoch(epoch)}/${normId(botUserId, 'bot_user_id')}`;
}

/** B = HKDF-SHA256(G, salt = empty, info = voiceBotSendInfo). */
export function deriveBotSendKey(roomKey: Uint8Array, channelId: string, epoch: number, botUserId: string): Buffer {
    if (!(roomKey instanceof Uint8Array) || roomKey.length !== 32) fail('MALFORMED', 'room key must be 32 bytes');
    return hkdf32(roomKey, Buffer.alloc(0), utf8Encode(voiceBotSendInfo(channelId, epoch, botUserId)));
}

/** base64(SHA-256(label || B)) — public; what the bot ACKs. */
export function voiceKeyCheck(sendKey: Uint8Array): string {
    if (sendKey.length !== 32) fail('MALFORMED', 'send key must be 32 bytes');
    return b64encode(sha256(cat(utf8Encode(VOICE_KEY_CHECK_LABEL), sendKey)));
}

/**
 * Seal B for (channel, epoch, bot) to every certified device of the bot, invocation kind 'voice_key'. The ONLY path
 * that puts key material into a SealedToBot: the plaintext is built here from a key derived here.
 */
export function sealVoiceSendKey(args: {
    roomKey: Uint8Array;
    channelId: string;
    epoch: number;
    botUserId: string;
    ctx: { application_id: string; guild_id?: string | null; channel_id: string };
    devices: BotDeviceBundle[];
    appRootPub_b64: string;
    sender: SenderIdentity;
}): { sealed: SealedToBot[]; skipped: string[]; key_check_b64: string } {
    if (normId(args.channelId, 'channel_id') !== normId(args.ctx.channel_id, 'ctx.channel_id')) fail('CONTEXT_MISMATCH', 'channel scope must match the envelope channel');
    const key = deriveBotSendKey(args.roomKey, args.channelId, args.epoch, args.botUserId);
    try {
        const plain = {
            v: 1, type: VOICE_SEND_KEY_TYPE, scope: `ch:${normId(args.channelId, 'channel_id')}`, epoch: args.epoch,
            bot_user_id: normId(args.botUserId, 'bot_user_id'), key_b64: b64encode(key),
        };
        const ctx: InvocationContext = { application_id: args.ctx.application_id, guild_id: args.ctx.guild_id ?? null, channel_id: args.ctx.channel_id, kind: 'voice_key' };
        const r = sealToBotDevices({ plain, ctx, devices: args.devices, appRootPub_b64: args.appRootPub_b64, sender: args.sender });
        return { sealed: r.sealed, skipped: r.skipped, key_check_b64: voiceKeyCheck(key) };
    } finally {
        key.fill(0);
    }
}
