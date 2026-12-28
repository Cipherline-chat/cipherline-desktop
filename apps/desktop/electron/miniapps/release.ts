/**
 * Release verification (contract §3.1, §3.2; security-review M7).
 *
 * Only a release signed by one of the compiled-in apps release keys runs, and only
 * files whose SHA-256 matches the signed list. This module never touches the
 * network or disk: it takes bytes in and says yes or throws.
 */
import crypto from 'node:crypto';
import { canonicalJson } from './canonical';
import { MiniappHostError } from './errors';
import { isValidDomainList } from './domains';

export interface ReleaseFile { path: string; sha256: string; bytes: number }
export interface MiniappRelease {
    release_id: string;
    app_id: string;
    version: string;
    bundle_hash: string;
    files: ReleaseFile[];
    /** Same bytes as manifest.json inside the bundle (contract §3.2). */
    manifest: Record<string, unknown> & { id: string; version: string; entry: string; kind: string; manifest_version: number };
    signed_at: string;
    sig: string;
}

export const MAX_BUNDLE_FILES = 2000;
export const MAX_BUNDLE_BYTES = 200 * 1024 * 1024;
const PATH_RE = /^[A-Za-z0-9._/-]{1,128}$/;
const APP_ID_RE = /^[a-z][a-z0-9]{1,15}(\.[a-z0-9][a-z0-9-]{1,31}){1,2}$/;
const HEX64 = /^[0-9a-f]{64}$/;
const ALLOWED_EXT = new Set(['html', 'js', 'mjs', 'css', 'json', 'wasm', 'png', 'jpg', 'webp', 'avif', 'gif', 'svg', 'woff2', 'opus', 'ogg', 'mp3', 'webm', 'woff', 'ttf', 'otf', 'wav', 'flac', 'm4a', 'aac', 'mp4', 'glb', 'gltf', 'bin', 'ktx2', 'basis', 'hdr', 'exr', 'obj', 'mtl', 'stl', 'fbx', 'txt', 'csv', 'xml', 'atlas', 'fnt', 'glsl', 'wgsl', 'dat', 'ico', 'bmp']);

/** Content types the `clapp:` scheme serves, by extension (nosniff is always set). */
export const EXT_CONTENT_TYPE: Readonly<Record<string, string>> = {
    html: 'text/html; charset=utf-8', js: 'text/javascript; charset=utf-8', mjs: 'text/javascript; charset=utf-8',
    css: 'text/css; charset=utf-8', json: 'application/json; charset=utf-8', wasm: 'application/wasm',
    png: 'image/png', jpg: 'image/jpeg', webp: 'image/webp', avif: 'image/avif', gif: 'image/gif',
    svg: 'image/svg+xml', woff2: 'font/woff2', opus: 'audio/ogg; codecs=opus', ogg: 'audio/ogg', mp3: 'audio/mpeg', webm: 'video/webm',
    woff: 'font/woff', ttf: 'font/ttf', otf: 'font/otf', wav: 'audio/wav', flac: 'audio/flac', m4a: 'audio/mp4', aac: 'audio/aac', mp4: 'video/mp4', glb: 'model/gltf-binary', gltf: 'model/gltf+json', bin: 'application/octet-stream', ktx2: 'image/ktx2', basis: 'application/octet-stream', hdr: 'application/octet-stream', exr: 'application/octet-stream', obj: 'text/plain; charset=utf-8', mtl: 'text/plain; charset=utf-8', stl: 'application/octet-stream', fbx: 'application/octet-stream', txt: 'text/plain; charset=utf-8', csv: 'text/csv; charset=utf-8', xml: 'text/plain; charset=utf-8', atlas: 'text/plain; charset=utf-8', fnt: 'text/plain; charset=utf-8', glsl: 'text/plain; charset=utf-8', wgsl: 'text/plain; charset=utf-8', dat: 'application/octet-stream', ico: 'image/x-icon', bmp: 'image/bmp',
};

export function extOf(p: string): string {
    const i = p.lastIndexOf('.');
    return i < 0 ? '' : p.slice(i + 1).toLowerCase();
}

export function isValidBundlePath(p: unknown): p is string {
    if (typeof p !== 'string' || !PATH_RE.test(p)) return false;
    if (p.startsWith('/') || p.endsWith('/')) return false;
    if (p.startsWith('__cl/')) return false; // reserved for host-supplied files (clapp-handler PRELUDE_PATH)
    const segs = p.split('/');
    // No "..", no empty segment, no dot-files or dot-directories.
    if (segs.some((s) => s === '' || s.startsWith('.'))) return false;
    return ALLOWED_EXT.has(extOf(p));
}

const sha256Hex = (b: Uint8Array | string): string => crypto.createHash('sha256').update(b).digest('hex');
export { sha256Hex };

/** bundle_hash = SHA-256( UTF-8( join("\n", sort(files).map(f => f.path + " " + f.file_hash)) ) ) */
export function computeBundleHash(files: ReadonlyArray<{ path: string; sha256: string }>): string {
    const lines = [...files].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0)).map((f) => `${f.path} ${f.sha256}`);
    return sha256Hex(lines.join('\n'));
}

/** First 32 hex of the bundle hash: the `clapp:` host name (contract §4.1). */
export const hostForBundle = (bundleHash: string): string => bundleHash.slice(0, 32);

// A raw 32-byte Ed25519 public key (base64) → SPKI DER, which node:crypto imports.
const SPKI_ED25519_PREFIX = Buffer.from('302a300506032b6570032100', 'hex');
export function importReleasePubkey(rawB64: string): crypto.KeyObject {
    const raw = Buffer.from(rawB64, 'base64');
    if (raw.length !== 32) throw new MiniappHostError('MINIAPP_UNKNOWN_KEY', 'release key must be 32 raw bytes');
    return crypto.createPublicKey({ key: Buffer.concat([SPKI_ED25519_PREFIX, raw]), format: 'der', type: 'spki' });
}

export function releaseSigningPayload(rec: MiniappRelease): Buffer {
    const { sig: _sig, ...rest } = rec;
    return Buffer.from(canonicalJson(rest), 'utf8');
}

export interface VerifyOptions {
    /**
     * Keys the signature may verify against (base64 raw Ed25519). Normally the compiled-in Cipherline keys (an array so
     * they can rotate). For an install of a "Not reviewed" app (apps-store S5) it is EXACTLY ONE key: the developer key
     * pinned for that install, and never the Cipherline keys too (ipc.ts builds it; see `pins.ts`).
     */
    pubkeys: readonly string[];
    /** Release ids the server's kill switch revoked (M7, M11). */
    revoked?: ReadonlySet<string>;
    /**
     * Signing window per store key (base64 key to ms range), from the key chain. A key listed here only counts for a release whose
     * `signed_at` is inside its window. Keys not listed (legacy compiled-in keys, a developer key pinned by S5) have no window.
     */
    windows?: ReadonlyMap<string, { from: number; to: number }>;
    /** Device clock (ms), for the "signed_at is not in the future" rule. Defaults to Date.now(). */
    now?: number;
}

/** A release may not claim to be signed more than a day ahead of the device clock (signing-chain.md section 3). */
export const MAX_SIGNED_AHEAD_MS = 24 * 3600_000;

/**
 * Structure + signature check for a release record. Does NOT check file bytes:
 * call `verifyFileBytes` for each file as it arrives.
 */
export function verifyReleaseRecord(rec: unknown, opts: VerifyOptions): MiniappRelease {
    const bad = (m: string): never => { throw new MiniappHostError('MINIAPP_BAD_RELEASE', m); };
    if (!rec || typeof rec !== 'object') return bad('not an object');
    const r = rec as MiniappRelease;
    if (typeof r.release_id !== 'string' || typeof r.app_id !== 'string' || !APP_ID_RE.test(r.app_id)) return bad('ids');
    if (typeof r.version !== 'string' || typeof r.signed_at !== 'string' || typeof r.sig !== 'string') return bad('fields');
    if (typeof r.bundle_hash !== 'string' || !HEX64.test(r.bundle_hash)) return bad('bundle_hash');
    if (!Array.isArray(r.files) || r.files.length === 0 || r.files.length > MAX_BUNDLE_FILES) return bad('file count');
    if (!r.manifest || typeof r.manifest !== 'object') return bad('manifest');

    // Signature first: nothing below is trusted until this passes.
    if (opts.revoked?.has(r.release_id)) throw new MiniappHostError('MINIAPP_REVOKED', 'release revoked');
    if (opts.pubkeys.length === 0) throw new MiniappHostError('MINIAPP_UNKNOWN_KEY', 'no release keys configured');
    const sig = Buffer.from(r.sig, 'base64');
    const payload = releaseSigningPayload(r);
    const signedAt = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d{1,3})?Z$/.test(r.signed_at) ? Date.parse(r.signed_at) : NaN;
    const now = opts.now ?? Date.now();
    let ok = false;
    for (const k of opts.pubkeys) {
        try {
            if (!crypto.verify(null, payload, importReleasePubkey(k), sig)) continue;
            const w = opts.windows?.get(k);
            if (Number.isNaN(signedAt) || signedAt > now + MAX_SIGNED_AHEAD_MS) continue;
            if (w && (signedAt < w.from || signedAt > w.to)) continue;
            ok = true; break;
        } catch { /* try the next key */ }
    }
    if (!ok) throw new MiniappHostError('MINIAPP_BAD_SIGNATURE', 'release signature does not verify');

    // Now the (signed) content must be self-consistent.
    let total = 0;
    const seen = new Set<string>();
    for (const f of r.files) {
        if (!f || !isValidBundlePath(f.path) || seen.has(f.path)) return bad(`file path ${String(f?.path)}`);
        if (typeof f.sha256 !== 'string' || !HEX64.test(f.sha256)) return bad(`file hash ${f.path}`);
        if (!Number.isInteger(f.bytes) || f.bytes < 0) return bad(`file size ${f.path}`);
        seen.add(f.path);
        total += f.bytes;
    }
    if (total > MAX_BUNDLE_BYTES) throw new MiniappHostError('MINIAPP_TOO_LARGE', `bundle ${total} bytes`);
    if (computeBundleHash(r.files) !== r.bundle_hash) return bad('bundle_hash does not match file list');
    const m = r.manifest;
    if (m.manifest_version !== 1) return bad('unknown manifest_version');
    if (m.id !== r.app_id || m.version !== r.version) return bad('manifest id/version differ from the release');
    // Connected apps (apps-store plan 5.1): a valid list of https hosts, signed with everything else. On-device apps list none.
    if (m.kind === 'connected') { if (!isValidDomainList(m.domains)) return bad('connected app domains'); }
    else if (m.kind !== 'on_device' || m.domains !== undefined) return bad('unknown app kind');
    if (typeof m.entry !== 'string' || !seen.has(m.entry)) return bad('entry not in file list');
    if (!seen.has('manifest.json')) return bad('manifest.json missing from file list');
    return r;
}

/** One file's bytes against the signed list. Throws on any difference. */
export function verifyFileBytes(rec: MiniappRelease, path: string, bytes: Uint8Array): void {
    const f = rec.files.find((x) => x.path === path);
    if (!f) throw new MiniappHostError('MINIAPP_HASH_MISMATCH', `${path} is not in the release`);
    if (bytes.byteLength !== f.bytes) throw new MiniappHostError('MINIAPP_HASH_MISMATCH', `${path} has the wrong size`);
    if (sha256Hex(bytes) !== f.sha256) throw new MiniappHostError('MINIAPP_HASH_MISMATCH', `${path} hash differs`);
    if (path === 'manifest.json') {
        let parsed: unknown;
        try { parsed = JSON.parse(Buffer.from(bytes).toString('utf8')); } catch { throw new MiniappHostError('MINIAPP_HASH_MISMATCH', 'manifest.json is not JSON'); }
        if (canonicalJson(parsed) !== canonicalJson(rec.manifest)) throw new MiniappHostError('MINIAPP_HASH_MISMATCH', 'manifest.json differs from the signed manifest');
    }
}
