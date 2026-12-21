/**
 * Apps signing chain, Electron side (docs/plans/apps/signing-chain.md). Same rules as packages/shared/miniapps/chain.ts and
 * desktop-host/src/miniapps/chain.rs; all three pass packages/shared/miniapps/vectors/chain-v1.json (chain.test.ts).
 * No network, no disk: a chain file in, trusted keys out.
 */
import crypto from 'node:crypto';
import { canonicalJson } from './canonical';
import { importReleasePubkey } from './release';

const utf8 = (s: string): Uint8Array => new TextEncoder().encode(s);
const sha256Hex = (b: Uint8Array): string => crypto.createHash('sha256').update(b).digest('hex');
const base64ToBytes = (b64: string): Uint8Array => new Uint8Array(Buffer.from(b64, 'base64'));
const canonicalBytes = (v: unknown): Uint8Array => utf8(canonicalJson(v));
type VerifyEd25519 = (publicKey: Uint8Array, message: Uint8Array, signature: Uint8Array) => boolean;
/** node:crypto Ed25519 check over a raw 32-byte key. */
export const nodeVerifyEd25519: VerifyEd25519 = (pub, msg, sig) => crypto.verify(null, msg, importReleasePubkey(Buffer.from(pub).toString('base64')), sig);

export const STORE_CERT_PREFIX = 'cipherline-store-cert-v1\n';
export const REVOCATION_PREFIX = 'cipherline-revocation-v1\n';
/** A store certificate may cover at most this many days (the ceremony issues 90). */
export const MAX_CERT_DAYS = 100;
/** A certificate expired for longer than this cannot authorise a DOWNLOAD of a release that is not cached yet. */
export const STALE_CERT_DAYS = 30;
/** `signed_at` may be at most this far ahead of the device clock. */
export const MAX_SIGNED_AHEAD_MS = 24 * 3600_000;
const DAY_MS = 24 * 3600_000;

export interface StoreCert {
    v: 1;
    kind: 'store-cert';
    key_id: string;
    pubkey: string;
    serial: number;
    not_before: string;
    not_after: string;
    sig: string;
}
export interface RevocationList {
    v: 1;
    kind: 'revocation';
    seq: number;
    issued_at: string;
    revoked_key_ids: string[];
    revoked_releases: string[];
    sig: string;
}
export interface KeyChain {
    v: 1;
    certs: StoreCert[];
    revocation: RevocationList | null;
}

export interface TrustedKey {
    /** base64 raw Ed25519 public key */
    pubkey: string;
    key_id: string;
    /** ms since epoch; null for a legacy compiled-in key (no window) */
    window: { from: number; to: number } | null;
}
export interface Trust {
    keys: TrustedKey[];
    revoked_releases: string[];
    revocation_seq: number;
    rejected: string[];
}

const ISO_RE = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d{1,3})?Z$/;
const B64_SIG_RE = /^[A-Za-z0-9+/]{86}==$/;
const B64_KEY_RE = /^[A-Za-z0-9+/]{43}=$/;
const KEY_ID_RE = /^[0-9a-f]{16}$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const CERT_FIELDS = ['v', 'kind', 'key_id', 'pubkey', 'serial', 'not_before', 'not_after', 'sig'];
const REVOCATION_FIELDS = ['v', 'kind', 'seq', 'issued_at', 'revoked_key_ids', 'revoked_releases', 'sig'];
const CHAIN_FIELDS = ['v', 'certs', 'revocation'];

const isoMs = (s: unknown): number => (typeof s === 'string' && ISO_RE.test(s) ? Date.parse(s) : NaN);
const sameKeys = (o: Record<string, unknown>, fields: string[]): boolean => {
    const k = Object.keys(o);
    return k.length === fields.length && fields.every((f) => k.includes(f));
};
const isObj = (x: unknown): x is Record<string, unknown> => typeof x === 'object' && x !== null && !Array.isArray(x);

/** First 16 hex of SHA-256 of the raw 32-byte public key. */
export function keyIdOf(pubkeyB64: string): string {
    return sha256Hex(base64ToBytes(pubkeyB64)).slice(0, 16);
}

const withPrefix = (prefix: string, value: unknown): Uint8Array => {
    const body = canonicalBytes(value);
    const p = utf8(prefix);
    const out = new Uint8Array(p.length + body.length);
    out.set(p, 0);
    out.set(body, p.length);
    return out;
};
/** Bytes the root signs for a certificate: prefix + canonical JSON without `sig`. */
export function certSigningBytes(cert: Omit<StoreCert, 'sig'> | StoreCert): Uint8Array {
    const { sig: _s, ...rest } = cert as StoreCert;
    return withPrefix(STORE_CERT_PREFIX, rest);
}
export function revocationSigningBytes(list: Omit<RevocationList, 'sig'> | RevocationList): Uint8Array {
    const { sig: _s, ...rest } = list as RevocationList;
    return withPrefix(REVOCATION_PREFIX, rest);
}

/** Shape check only (not the signature). Returns errors; empty = fine. */
export function validateCert(input: unknown): string[] {
    if (!isObj(input)) return ['cert must be an object'];
    if (!sameKeys(input, CERT_FIELDS)) return ['cert has missing or unknown fields'];
    const errs: string[] = [];
    if (input.v !== 1) errs.push('v: must be 1');
    if (input.kind !== 'store-cert') errs.push('kind: must be store-cert');
    if (typeof input.pubkey !== 'string' || !B64_KEY_RE.test(input.pubkey)) errs.push('pubkey: expected base64 of 32 bytes');
    if (typeof input.key_id !== 'string' || !KEY_ID_RE.test(input.key_id)) errs.push('key_id: expected 16 hex');
    else if (typeof input.pubkey === 'string' && B64_KEY_RE.test(input.pubkey) && keyIdOf(input.pubkey) !== input.key_id) errs.push('key_id: does not match pubkey');
    if (!Number.isInteger(input.serial) || (input.serial as number) < 1) errs.push('serial: positive integer');
    const nb = isoMs(input.not_before);
    const na = isoMs(input.not_after);
    if (Number.isNaN(nb)) errs.push('not_before: not an ISO time');
    if (Number.isNaN(na)) errs.push('not_after: not an ISO time');
    if (!Number.isNaN(nb) && !Number.isNaN(na)) {
        if (na <= nb) errs.push('not_after must be after not_before');
        else if (na - nb > MAX_CERT_DAYS * DAY_MS) errs.push(`certificate longer than ${MAX_CERT_DAYS} days`);
    }
    if (typeof input.sig !== 'string' || !B64_SIG_RE.test(input.sig)) errs.push('sig: expected base64 Ed25519 signature');
    return errs;
}

export function validateRevocation(input: unknown): string[] {
    if (!isObj(input)) return ['revocation must be an object'];
    if (!sameKeys(input, REVOCATION_FIELDS)) return ['revocation has missing or unknown fields'];
    const errs: string[] = [];
    if (input.v !== 1) errs.push('v: must be 1');
    if (input.kind !== 'revocation') errs.push('kind: must be revocation');
    if (!Number.isInteger(input.seq) || (input.seq as number) < 1) errs.push('seq: positive integer');
    if (Number.isNaN(isoMs(input.issued_at))) errs.push('issued_at: not an ISO time');
    const ids = input.revoked_key_ids;
    if (!Array.isArray(ids) || ids.length > 1000 || ids.some((i) => typeof i !== 'string' || !KEY_ID_RE.test(i))) errs.push('revoked_key_ids: up to 1000 x 16 hex');
    const rel = input.revoked_releases;
    if (!Array.isArray(rel) || rel.length > 5000 || rel.some((i) => typeof i !== 'string' || !UUID_RE.test(i))) errs.push('revoked_releases: up to 5000 uuids');
    if (typeof input.sig !== 'string' || !B64_SIG_RE.test(input.sig)) errs.push('sig: expected base64 Ed25519 signature');
    return errs;
}

const sigOk = (roots: readonly string[], msg: Uint8Array, sigB64: string, verify: VerifyEd25519): boolean => {
    let sig: Uint8Array;
    try { sig = base64ToBytes(sigB64); } catch { return false; }
    return roots.some((r) => { try { return verify(base64ToBytes(r), msg, sig); } catch { return false; } });
};

export const verifyCert = (cert: unknown, roots: readonly string[], verify: VerifyEd25519 = nodeVerifyEd25519): string[] => {
    const e = validateCert(cert);
    if (e.length) return e;
    const c = cert as StoreCert;
    return sigOk(roots, certSigningBytes(c), c.sig, verify) ? [] : ['certificate is not signed by a trusted root'];
};
export const verifyRevocation = (list: unknown, roots: readonly string[], verify: VerifyEd25519): string[] => {
    const e = validateRevocation(list);
    if (e.length) return e;
    const l = list as RevocationList;
    return sigOk(roots, revocationSigningBytes(l), l.sig, verify) ? [] : ['revocation list is not signed by a trusted root'];
};

/** A chain file from disk or the network: shape only. Returns null when it is not usable as a whole. */
export function parseChain(input: unknown): KeyChain | null {
    if (!isObj(input) || !sameKeys(input, CHAIN_FIELDS) || input.v !== 1) return null;
    if (!Array.isArray(input.certs) || input.certs.length > 64) return null;
    if (input.revocation !== null && !isObj(input.revocation)) return null;
    return input as unknown as KeyChain;
}

/**
 * Which keys may sign releases right now. `legacy` = today's compiled-in release keys (no window), to be emptied after the first
 * ceremony. A bad certificate is skipped and named in `rejected`; it never makes the others fail.
 */
export function resolveTrust(o: {
    roots: readonly string[];
    legacy: readonly string[];
    chain: unknown;
    now: number;
    /** true when the release is being downloaded (not re-opened from the cache) */
    fresh: boolean;
    verify: VerifyEd25519;
}): Trust {
    const out: Trust = { keys: [], revoked_releases: [], revocation_seq: 0, rejected: [] };
    for (const k of o.legacy) out.keys.push({ pubkey: k, key_id: keyIdOf(k), window: null });
    const chain = parseChain(o.chain);
    if (!chain || o.roots.length === 0) return out;

    const revokedIds = new Set<string>();
    if (chain.revocation) {
        const errs = verifyRevocation(chain.revocation, o.roots, o.verify);
        if (errs.length) out.rejected.push(`revocation: ${errs[0]}`);
        else {
            for (const i of chain.revocation.revoked_key_ids) revokedIds.add(i);
            out.revoked_releases = [...chain.revocation.revoked_releases];
            out.revocation_seq = chain.revocation.seq;
        }
    }
    for (const c of chain.certs) {
        const errs = verifyCert(c, o.roots, o.verify);
        if (errs.length) { out.rejected.push(`cert: ${errs[0]}`); continue; }
        if (revokedIds.has(c.key_id)) { out.rejected.push(`cert ${c.key_id}: revoked`); continue; }
        const from = Date.parse(c.not_before);
        const to = Date.parse(c.not_after);
        if (o.fresh && o.now > to + STALE_CERT_DAYS * DAY_MS) { out.rejected.push(`cert ${c.key_id}: expired too long ago for a new download`); continue; }
        out.keys.push({ pubkey: c.pubkey, key_id: c.key_id, window: { from, to } });
    }
    // A revoked key id also removes a legacy key with that id.
    out.keys = out.keys.filter((k) => !revokedIds.has(k.key_id));
    return out;
}

/** Whether `key` may have signed a release with this `signed_at` (ISO). Legacy keys have no window but still get the future check. */
export function windowAllows(key: TrustedKey, signedAt: string, now: number): boolean {
    const t = isoMs(signedAt);
    if (Number.isNaN(t)) return false;
    if (t > now + MAX_SIGNED_AHEAD_MS) return false;
    return key.window === null || (t >= key.window.from && t <= key.window.to);
}

/**
 * Merge a freshly received chain into the one kept on disk. Only certificates and revocation lists that verify are kept;
 * a revocation list with a lower `seq` than the kept one is ignored (no rollback); certificates are kept by key_id (newer serial
 * wins) so older windows stay usable. Returns the chain to store, or null when nothing changed.
 */
export function mergeChain(kept: unknown, incoming: unknown, roots: readonly string[], verify: VerifyEd25519): KeyChain | null {
    const inc = parseChain(incoming);
    if (!inc || roots.length === 0) return null;
    const cur = parseChain(kept) ?? { v: 1 as const, certs: [], revocation: null };
    const certs = new Map<string, StoreCert>();
    for (const c of cur.certs) if (verifyCert(c, roots, verify).length === 0) certs.set(c.key_id, c);
    for (const c of inc.certs) {
        if (verifyCert(c, roots, verify).length) continue;
        const have = certs.get(c.key_id);
        if (!have || c.serial > have.serial) certs.set(c.key_id, c);
    }
    let revocation = cur.revocation && verifyRevocation(cur.revocation, roots, verify).length === 0 ? cur.revocation : null;
    if (inc.revocation && verifyRevocation(inc.revocation, roots, verify).length === 0 && (!revocation || inc.revocation.seq > revocation.seq)) revocation = inc.revocation;
    const next: KeyChain = { v: 1, certs: [...certs.values()].sort((a, b) => a.serial - b.serial), revocation };
    return JSON.stringify(next) === JSON.stringify(cur) ? null : next;
}
