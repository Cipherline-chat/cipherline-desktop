/**
 * The private inbox, the parts every host must agree on byte for byte (contract §16.4, §16.5): the reader certificate
 * chain, what each seal binds (AAD), padding, and the X25519 wrap. Copy of `packages/shared/miniapps/inbox.ts` (this
 * folder does not import the shared package, see domains.ts); `inbox-core.test.ts` runs the SHARED vectors, so the
 * copies cannot drift. No `electron` import, no state.
 */
import crypto from 'node:crypto';
import { canonicalJson } from './canonical';
import { MiniappHostError } from './errors';

export const INBOX_WRAP_INFO = 'cipherline/miniapp-inbox/wrap/v1';
export const INBOX_SHARE_INFO = 'cipherline/miniapp-inbox/keyshare/v1';
export const INBOX_WRAP_BYTES = 92;
export const INBOX_PAD = 4096;
export const INBOX_REASON_PAD = 1024;
export const INBOX_MAX_PEOPLE = 50;
export const INBOX_MAX_DEVICES = 200;
const CERT_DOMAIN = 'miniapp-inbox-keys/v1';

export interface InboxDevice { id: string; ik: string }
export interface InboxReader { u: string; d: InboxDevice[] }
export type InboxCertKind = 'genesis' | 'change' | 'reset';
export interface InboxCert {
    d: typeof CERT_DOMAIN; c: string; i: string; kind: InboxCertKind; n: number; g: number; prev: string | null;
    pub: string; readers: InboxReader[]; by: string; dv: string; t: number;
}
export interface SignedCert { cert: string; sig: string }

export const bytesOf = (value: unknown): Buffer => Buffer.from(canonicalJson(value), 'utf8');
export const sha256 = (...parts: Uint8Array[]): Buffer => { const h = crypto.createHash('sha256'); for (const p of parts) h.update(p); return h.digest(); };
export const sha256Hex = (...parts: Uint8Array[]): string => sha256(...parts).toString('hex');

const byId = <T>(list: T[], id: (x: T) => string): T[] => [...list].sort((a, b) => (id(a) < id(b) ? -1 : id(a) > id(b) ? 1 : 0));
export const sortReaders = (readers: InboxReader[]): InboxReader[] => byId(readers, (r) => r.u).map((r) => ({ u: r.u, d: byId(r.d, (x) => x.id).map((x) => ({ id: x.id, ik: x.ik })) }));

export const certText = (cert: InboxCert): string => canonicalJson(cert);
export const certHash = (text: string): string => sha256Hex(Buffer.from(text, 'utf8'));
export const certDigest = (text: string): Buffer => sha256(Buffer.from(text, 'utf8'));

/** The short code a reader can read out: 20 digits from the certificate hash. */
export function keyCode(hash: string): string {
    const n = BigInt(`0x${hash.slice(0, 16)}`).toString().padStart(20, '0');
    return n.replace(/(.{4})(?=.)/g, '$1 ');
}

export const deviceOf = (cert: InboxCert, user: string, device: string): InboxDevice | undefined =>
    cert.readers.find((r) => r.u === user)?.d.find((x) => x.id === device);

export type InboxChainProblem = 'shape' | 'link' | 'signer' | 'signature' | 'rollback' | 'fork';
export class InboxChainError extends MiniappHostError {
    constructor(readonly reason: InboxChainProblem, message: string) {
        super('MINIAPP_INBOX_CHAIN', `${reason}: ${message}`);
    }
}
const bad = (reason: InboxChainProblem, message: string): never => { throw new InboxChainError(reason, message); };

const UUIDISH = /^[A-Za-z0-9-]{8,64}$/;
const B64_32 = /^[A-Za-z0-9+/]{43}=$/;
const isStr = (v: unknown, re: RegExp): v is string => typeof v === 'string' && re.test(v);
const keysAre = (o: object, keys: string[]): boolean => Object.keys(o).sort().join(',') === [...keys].sort().join(',');

/** Parse the signed text. It must be the canonical spelling, so nothing can hide behind a second reading of it. */
export function parseCert(text: string): InboxCert {
    let v: unknown;
    try { v = JSON.parse(text); } catch { return bad('shape', 'not JSON'); }
    const c = v as InboxCert;
    if (!c || typeof c !== 'object' || canonicalJson(c) !== text) return bad('shape', 'not canonical');
    if (!keysAre(c, ['d', 'c', 'i', 'kind', 'n', 'g', 'prev', 'pub', 'readers', 'by', 'dv', 't']) || c.d !== CERT_DOMAIN) return bad('shape', 'not a certificate');
    if (!isStr(c.c, UUIDISH) || !isStr(c.i, UUIDISH) || !isStr(c.by, UUIDISH) || !isStr(c.dv, UUIDISH) || !isStr(c.pub, B64_32)) return bad('shape', 'bad field');
    if (!['genesis', 'change', 'reset'].includes(c.kind)) return bad('shape', 'bad kind');
    if (![c.n, c.g].every((x) => Number.isInteger(x) && x >= 1) || !Number.isInteger(c.t) || c.t < 0) return bad('shape', 'bad number');
    if (c.prev !== null && !isStr(c.prev, /^[0-9a-f]{64}$/)) return bad('shape', 'bad prev');
    if (!Array.isArray(c.readers) || c.readers.length < 1 || c.readers.length > INBOX_MAX_PEOPLE) return bad('shape', 'bad reader count');
    let devices = 0;
    const seen = new Set<string>();
    for (const r of c.readers) {
        if (!r || !keysAre(r, ['u', 'd']) || !isStr(r.u, UUIDISH) || !Array.isArray(r.d) || r.d.length < 1) return bad('shape', 'bad reader');
        for (const d of r.d) {
            if (!d || !keysAre(d, ['id', 'ik']) || !isStr(d.id, UUIDISH) || !isStr(d.ik, B64_32)) return bad('shape', 'bad device');
            if (seen.has(d.id)) return bad('shape', 'device listed twice');
            seen.add(d.id);
            devices++;
        }
    }
    if (devices > INBOX_MAX_DEVICES) return bad('shape', 'too many devices');
    if (canonicalJson(sortReaders(c.readers)) !== canonicalJson(c.readers) || new Set(c.readers.map((r) => r.u)).size !== c.readers.length) return bad('shape', 'readers not sorted or repeated');
    return c;
}

/**
 * The rule linking a certificate to the one before it. Returns the identity key its signature must be checked with:
 * from the PREVIOUS certificate for a change, from its own list for a genesis or a reset. Never from the directory.
 */
export function checkCertStep(prev: { cert: InboxCert; hash: string } | null, next: InboxCert): string {
    if (!prev) {
        if (next.kind !== 'genesis' || next.n !== 1 || next.g !== 1 || next.prev !== null) return bad('link', 'a chain starts with its genesis');
        return deviceOf(next, next.by, next.dv)?.ik ?? bad('signer', 'the signer is not listed');
    }
    const p = prev.cert;
    if (next.n !== p.n + 1 || next.prev !== prev.hash || next.c !== p.c || next.i !== p.i) return bad('link', 'does not follow the previous certificate');
    if (next.kind === 'change') {
        const samePub = next.pub === p.pub;
        if (!(next.g === p.g && samePub) && !(next.g === p.g + 1 && !samePub)) return bad('link', 'key and generation disagree');
        return deviceOf(p, next.by, next.dv)?.ik ?? bad('signer', 'signed by a device that was not a reader');
    }
    if (next.kind === 'reset') {
        if (next.g !== p.g + 1 || next.pub === p.pub) return bad('link', 'a reset needs a new key');
        return deviceOf(next, next.by, next.dv)?.ik ?? bad('signer', 'the signer is not listed');
    }
    return bad('link', 'a second genesis');
}

export interface VerifiedChain {
    latest: InboxCert;
    hash: string;
    resets: number[];
    /** Public key hash of each generation. */
    pubs: Map<number, string>;
}

export function verifyChain(
    chain: SignedCert[],
    ctx: { c: string; i: string },
    verify: (identityKeyB64: string, digest: Buffer, sigB64: string) => boolean,
    pin?: { n: number; hash: string } | null,
): VerifiedChain {
    if (!chain.length) return bad(pin ? 'rollback' : 'shape', 'no certificate');
    let prev: { cert: InboxCert; hash: string } | null = null;
    const resets: number[] = [];
    const pubs = new Map<number, string>();
    for (const link of chain) {
        const cert = parseCert(link.cert);
        if (cert.c !== ctx.c || cert.i !== ctx.i) return bad('link', 'a certificate of another app or channel');
        const ik = checkCertStep(prev, cert);
        if (!verify(ik, certDigest(link.cert), link.sig)) return bad('signature', `certificate ${cert.n}`);
        const hash = certHash(link.cert);
        if (pin && cert.n === pin.n && hash !== pin.hash) return bad('fork', 'differs from the one this device saw');
        if (cert.kind === 'reset') resets.push(cert.n);
        pubs.set(cert.g, sha256Hex(Buffer.from(cert.pub, 'base64')));
        prev = { cert, hash };
    }
    if (pin && prev!.cert.n < pin.n) return bad('rollback', 'older than the one this device saw');
    return { latest: prev!.cert, hash: prev!.hash, resets, pubs };
}

// ---------------------------------------------------------------- what gets sealed

export interface SubmissionContext {
    channel_id: string; install_id: string; box: string; submission_id: string; author_user_id: string; author_device_id: string;
    generation: number; pub_hash: string; cert_hash: string; sent_at: number;
}
export const buildInboxAad = (x: SubmissionContext): Buffer => bytesOf({
    d: 'miniapp-inbox/v1', c: x.channel_id, i: x.install_id, b: x.box, s: x.submission_id, u: x.author_user_id,
    dv: x.author_device_id, g: x.generation, p: x.pub_hash, h: x.cert_hash, t: x.sent_at,
});

export interface ShareContext { install_id: string; generation: number; pub_hash: string; to_user_id: string; to_device_id: string; by_user_id: string; by_device_id: string }
export const buildShareAad = (x: ShareContext): Buffer => bytesOf({
    d: 'miniapp-inbox-share/v1', i: x.install_id, g: x.generation, p: x.pub_hash, to_u: x.to_user_id, to_dv: x.to_device_id, by: x.by_user_id, dv: x.by_device_id,
});

export interface FileContext { install_id: string; box: string; file_id: string; author_user_id: string; author_device_id: string }
export const buildFileAad = (x: FileContext): Buffer => bytesOf({
    d: 'miniapp-inbox-file/v1', i: x.install_id, b: x.box, f: x.file_id, u: x.author_user_id, dv: x.author_device_id,
});

export interface ReasonContext { install_id: string; submission_id: string; rev: number; by_user_id: string; by_device_id: string }
export const buildReasonAad = (x: ReasonContext): Buffer => bytesOf({
    d: 'miniapp-inbox-reason/v1', i: x.install_id, s: x.submission_id, rev: x.rev, by: x.by_user_id, dv: x.by_device_id,
});

export const inboxSigningDigest = (aad: Uint8Array, nonce: Uint8Array, ct: Uint8Array, w: Uint8Array): Buffer => sha256(aad, nonce, ct, w);

/** Canonical JSON of `value` plus a `pad` of spaces, so the whole is a multiple of `block` bytes. */
export function padded(value: Record<string, unknown>, block: number): Buffer {
    const bare = bytesOf({ ...value, pad: '' }).length;
    return bytesOf({ ...value, pad: ' '.repeat(Math.ceil(bare / block) * block - bare) });
}

// ---------------------------------------------------------------- primitives

const PKCS8_X25519 = Buffer.from('302e020100300506032b656e04220420', 'hex');
const SPKI_X25519 = Buffer.from('302a300506032b656e032100', 'hex');
export const x25519Private = (raw: Buffer): crypto.KeyObject => crypto.createPrivateKey({ key: Buffer.concat([PKCS8_X25519, raw]), format: 'der', type: 'pkcs8' });
const x25519Public = (raw: Buffer): crypto.KeyObject => crypto.createPublicKey({ key: Buffer.concat([SPKI_X25519, raw]), format: 'der', type: 'spki' });
export const x25519PublicOf = (privateRaw: Buffer): Buffer => Buffer.from(crypto.createPublicKey(x25519Private(privateRaw)).export({ format: 'der', type: 'spki' }).subarray(-32));

/** AES-256-GCM, tag appended. */
export function gcmSeal(key: Buffer, nonce: Buffer, plain: Buffer, aad: Buffer): Buffer {
    const c = crypto.createCipheriv('aes-256-gcm', key, nonce, { authTagLength: 16 });
    c.setAAD(aad);
    return Buffer.concat([c.update(plain), c.final(), c.getAuthTag()]);
}
/** Null when it does not authenticate. */
export function gcmOpen(key: Buffer, nonce: Buffer, ct: Buffer, aad: Buffer): Buffer | null {
    if (nonce.length !== 12 || ct.length < 16) return null;
    try {
        const d = crypto.createDecipheriv('aes-256-gcm', key, nonce, { authTagLength: 16 });
        d.setAAD(aad);
        d.setAuthTag(ct.subarray(ct.length - 16));
        return Buffer.concat([d.update(ct.subarray(0, ct.length - 16)), d.final()]);
    } catch { return null; }
}

function wrapKey(ownPrivate: crypto.KeyObject, theirPublic: Buffer, ephPublic: Buffer, recipient: Buffer, info: string): Buffer | null {
    let ss: Buffer;
    try { ss = crypto.diffieHellman({ privateKey: ownPrivate, publicKey: x25519Public(theirPublic) }); } catch { return null; }
    // A low-order point gives an all-zero secret: refused.
    if (ss.every((b) => b === 0)) return null;
    const wk = Buffer.from(crypto.hkdfSync('sha256', ss, Buffer.concat([ephPublic, recipient]), Buffer.from(info, 'utf8'), 32));
    ss.fill(0);
    return wk;
}

export interface WrapRandom { ephemeral: () => Buffer; nonce: () => Buffer }
export const wrapRandom: WrapRandom = { ephemeral: () => crypto.randomBytes(32), nonce: () => crypto.randomBytes(12) };

/** eph_pub(32) || n(12) || AES-256-GCM(HKDF(X25519(eph, R), eph_pub || R, info), n, secret, aad). Null for a bad recipient key. */
export function wrapSecret(recipientPublic: Buffer, info: string, aad: Buffer, secret: Buffer, random: WrapRandom = wrapRandom): Buffer | null {
    if (recipientPublic.length !== 32) return null;
    const eph = random.ephemeral();
    const ephPublic = x25519PublicOf(eph);
    const wk = wrapKey(x25519Private(eph), recipientPublic, ephPublic, recipientPublic, info);
    eph.fill(0);
    if (!wk) return null;
    const nonce = random.nonce();
    const out = Buffer.concat([ephPublic, nonce, gcmSeal(wk, nonce, secret, aad)]);
    wk.fill(0);
    return out;
}
export function unwrapSecret(recipientPrivate: Buffer, info: string, aad: Buffer, wrapped: Buffer): Buffer | null {
    if (wrapped.length !== INBOX_WRAP_BYTES || recipientPrivate.length !== 32) return null;
    const ephPublic = wrapped.subarray(0, 32);
    const recipient = x25519PublicOf(recipientPrivate);
    const wk = wrapKey(x25519Private(recipientPrivate), ephPublic, ephPublic, recipient, info);
    if (!wk) return null;
    const out = gcmOpen(wk, wrapped.subarray(32, 44), wrapped.subarray(44), aad);
    wk.fill(0);
    return out;
}
