/**
 * The private inbox (contract §16.3 to §16.5): the parts every host must agree on byte for byte, and the rules of
 * the reader certificate chain. Pure: the primitives (X25519, HKDF-SHA256, AES-256-GCM, Ed25519) come from each
 * host's own library and are checked against `vectors/inbox-v1.json`. Keys never reach the renderer or the frame.
 */
import { canonicalBytes, canonicalJson } from './canonical';
import { sha256, toHex, utf8 } from './sha256';

export const INBOX_AAD_DOMAIN = 'miniapp-inbox/v1';
export const INBOX_CERT_DOMAIN = 'miniapp-inbox-keys/v1';
export const INBOX_SHARE_DOMAIN = 'miniapp-inbox-share/v1';
export const INBOX_FILE_DOMAIN = 'miniapp-inbox-file/v1';
export const INBOX_REASON_DOMAIN = 'miniapp-inbox-reason/v1';
export const INBOX_WRAP_INFO = 'cipherline/miniapp-inbox/wrap/v1';
export const INBOX_SHARE_INFO = 'cipherline/miniapp-inbox/keyshare/v1';
/** ephemeral public key (32) || nonce (12) || AES-256-GCM of a 32-byte secret (48). */
export const INBOX_WRAP_BYTES = 92;
export const INBOX_PAD = 4096;
export const INBOX_REASON_PAD = 1024;
export const INBOX_MAX_PEOPLE = 50;
export const INBOX_MAX_DEVICES = 200;

export interface InboxDevice { id: string; ik: string /* base64 Ed25519 identity public key */ }
export interface InboxReader { u: string; d: InboxDevice[] }
export type InboxCertKind = 'genesis' | 'change' | 'reset';
export interface InboxCert {
    d: typeof INBOX_CERT_DOMAIN;
    c: string;
    i: string;
    kind: InboxCertKind;
    n: number;
    g: number;
    prev: string | null;
    /** base64 X25519 public key of generation `g`. */
    pub: string;
    readers: InboxReader[];
    by: string;
    dv: string;
    t: number;
}
/** As it travels: the exact signed text and the signature over SHA-256 of it. */
export interface SignedCert { cert: string; sig: string }

const byId = <T>(list: T[], id: (x: T) => string): T[] => [...list].sort((a, b) => (id(a) < id(b) ? -1 : id(a) > id(b) ? 1 : 0));
/** Lists in a certificate are sorted by id, so one set of readers has one spelling. */
export const sortReaders = (readers: InboxReader[]): InboxReader[] => byId(readers, (r) => r.u).map((r) => ({ u: r.u, d: byId(r.d, (x) => x.id) }));

export const certText = (cert: InboxCert): string => canonicalJson(cert);
export const certHash = (text: string): string => toHex(sha256(utf8(text)));
export const certDigest = (text: string): Uint8Array => sha256(utf8(text));
/** Hex SHA-256 of a generation's public key, as bound into submissions and shares. */
export const pubHash = (pubBytes: Uint8Array): string => toHex(sha256(pubBytes));

/** The short code a reader can read out: 20 digits from the certificate hash. */
export function keyCode(hash: string): string {
    const n = BigInt(`0x${hash.slice(0, 16)}`).toString().padStart(20, '0');
    return n.replace(/(.{4})(?=.)/g, '$1 ');
}

export const deviceOf = (cert: InboxCert, user: string, device: string): InboxDevice | undefined =>
    cert.readers.find((r) => r.u === user)?.d.find((x) => x.id === device);

export type InboxChainProblem = 'shape' | 'link' | 'signer' | 'signature' | 'rollback' | 'fork';
export class InboxChainError extends Error {
    readonly reason: InboxChainProblem;
    constructor(reason: InboxChainProblem, message: string) {
        super(message);
        this.name = 'InboxChainError';
        this.reason = reason;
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
    if (!keysAre(c, ['d', 'c', 'i', 'kind', 'n', 'g', 'prev', 'pub', 'readers', 'by', 'dv', 't']) || c.d !== INBOX_CERT_DOMAIN) return bad('shape', 'not a certificate');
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
    /** `n` of every reset in the chain. */
    resets: number[];
    /** Public key hash of each generation, for binding checks on old answers. */
    pubs: Map<number, string>;
}

/**
 * Verify a whole chain from its genesis, then compare it with what this device remembered. `verify` is the host's
 * Ed25519 check; `ctx` comes from the host's own state, never from the chain.
 */
export function verifyChain(
    chain: SignedCert[],
    ctx: { c: string; i: string },
    verify: (identityKeyB64: string, digest: Uint8Array, sigB64: string) => boolean,
    decodeB64: (b64: string) => Uint8Array,
    pin?: { n: number; hash: string } | null,
): VerifiedChain {
    if (!chain.length) return bad('shape', 'no certificate');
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
        pubs.set(cert.g, pubHash(decodeB64(cert.pub)));
        prev = { cert, hash };
    }
    if (pin && prev!.cert.n < pin.n) return bad('rollback', 'older than the one this device saw');
    return { latest: prev!.cert, hash: prev!.hash, resets, pubs };
}

// ---------------------------------------------------------------- what gets sealed

export interface SubmissionContext {
    channel_id: string;
    install_id: string;
    box: string;
    submission_id: string;
    author_user_id: string;
    author_device_id: string;
    generation: number;
    pub_hash: string;
    cert_hash: string;
    sent_at: number;
}
export const buildInboxAad = (x: SubmissionContext): Uint8Array => canonicalBytes({
    d: INBOX_AAD_DOMAIN, c: x.channel_id, i: x.install_id, b: x.box, s: x.submission_id, u: x.author_user_id,
    dv: x.author_device_id, g: x.generation, p: x.pub_hash, h: x.cert_hash, t: x.sent_at,
});

export interface ShareContext { install_id: string; generation: number; pub_hash: string; to_user_id: string; to_device_id: string; by_user_id: string; by_device_id: string }
export const buildShareAad = (x: ShareContext): Uint8Array => canonicalBytes({
    d: INBOX_SHARE_DOMAIN, i: x.install_id, g: x.generation, p: x.pub_hash, to_u: x.to_user_id, to_dv: x.to_device_id, by: x.by_user_id, dv: x.by_device_id,
});

export interface FileContext { install_id: string; box: string; file_id: string; author_user_id: string; author_device_id: string }
export const buildFileAad = (x: FileContext): Uint8Array => canonicalBytes({
    d: INBOX_FILE_DOMAIN, i: x.install_id, b: x.box, f: x.file_id, u: x.author_user_id, dv: x.author_device_id,
});

export interface ReasonContext { install_id: string; submission_id: string; rev: number; by_user_id: string; by_device_id: string }
export const buildReasonAad = (x: ReasonContext): Uint8Array => canonicalBytes({
    d: INBOX_REASON_DOMAIN, i: x.install_id, s: x.submission_id, rev: x.rev, by: x.by_user_id, dv: x.by_device_id,
});

/** What the author signs: SHA-256(AAD || nonce || ct || wrapped key). The wrap has a fixed length. */
export function inboxSigningDigest(aad: Uint8Array, nonce: Uint8Array, ct: Uint8Array, w: Uint8Array): Uint8Array {
    const buf = new Uint8Array(aad.length + nonce.length + ct.length + w.length);
    buf.set(aad, 0);
    buf.set(nonce, aad.length);
    buf.set(ct, aad.length + nonce.length);
    buf.set(w, aad.length + nonce.length + ct.length);
    return sha256(buf);
}

/** Canonical JSON of `value` plus a `pad` of spaces, so the whole is a multiple of `block` bytes. */
export function padded(value: Record<string, unknown>, block: number): Uint8Array {
    const bare = canonicalBytes({ ...value, pad: '' }).length;
    return canonicalBytes({ ...value, pad: ' '.repeat(Math.ceil(bare / block) * block - bare) });
}
