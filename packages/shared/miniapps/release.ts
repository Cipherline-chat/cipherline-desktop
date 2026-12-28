/**
 * Releases (contract §3): canonical JSON, file and bundle hashes, release record validation, integrity checking.
 * Signature checking is injected (`verifyEd25519`) so this file stays free of Node and DOM crypto.
 */
import { HEX_SHA256_RE, OPAQUE_ID_RE, SEMVER_RE, isAppId } from './ids';
import { MiniappLimits } from './limits';
import { MiniappManifest, isBundlePath, validateManifest } from './manifest';
import { canonicalBytes, canonicalJson } from './canonical';
import { fromHex, sha256Hex } from './sha256';

/** File extensions a bundle may contain (contract §3.1). */
export const BUNDLE_EXTENSIONS = [
    'html', 'js', 'mjs', 'css', 'json', 'wasm', 'png', 'jpg', 'webp', 'avif', 'gif', 'svg', 'woff2', 'opus', 'ogg', 'mp3', 'webm', 'woff', 'ttf', 'otf', 'wav', 'flac', 'm4a', 'aac', 'mp4', 'glb', 'gltf', 'bin', 'ktx2', 'basis', 'hdr', 'exr', 'obj', 'mtl', 'stl', 'fbx', 'txt', 'csv', 'xml', 'atlas', 'fnt', 'glsl', 'wgsl', 'dat', 'ico', 'bmp',
] as const;

export interface ReleaseFile { path: string; sha256: string; bytes: number }
export interface MiniappRelease {
    release_id: string;
    app_id: string;
    version: string;
    bundle_hash: string;
    files: ReleaseFile[];
    manifest: MiniappManifest;
    signed_at: string;
    sig: string;
}

export { canonicalJson, canonicalBytes } from './canonical';

export const fileHash = (bytes: Uint8Array): string => sha256Hex(bytes);

/** bundle_hash = SHA-256( UTF-8( join("\n", sort(files).map(f => f.path + " " + hex(f.sha256))) ) ). Sort = code-unit order of path. */
export function bundleHash(files: ReadonlyArray<{ path: string; sha256: string }>): string {
    const lines = [...files]
        .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))
        .map((f) => `${f.path} ${f.sha256}`);
    return sha256Hex(lines.join('\n'));
}

/** Checks a bundle's file list against §3.1. Returns errors (empty = fine). */
export function validateBundleFiles(files: ReadonlyArray<{ path: string; sha256?: string; bytes: number }>): string[] {
    const errs: string[] = [];
    if (files.length === 0) errs.push('bundle has no files');
    if (files.length > MiniappLimits.BUNDLE_MAX_FILES) errs.push(`more than ${MiniappLimits.BUNDLE_MAX_FILES} files`);
    const seen = new Set<string>();
    const seenFolded = new Set<string>();
    let total = 0;
    for (const f of files) {
        if (!isBundlePath(f.path)) { errs.push(`bad path "${String(f.path).slice(0, 40)}"`); continue; }
        if (seen.has(f.path)) errs.push(`duplicate path "${f.path}"`);
        else if (seenFolded.has(f.path.toLowerCase())) errs.push(`paths differ only by case: "${f.path}"`);
        seen.add(f.path);
        seenFolded.add(f.path.toLowerCase());
        const ext = f.path.includes('.') ? f.path.slice(f.path.lastIndexOf('.') + 1).toLowerCase() : '';
        if (!(BUNDLE_EXTENSIONS as readonly string[]).includes(ext)) errs.push(`file type not allowed: "${f.path}"`);
        if (!Number.isInteger(f.bytes) || f.bytes < 0) errs.push(`bad size for "${f.path}"`);
        else total += f.bytes;
        if (f.sha256 !== undefined && !HEX_SHA256_RE.test(f.sha256)) errs.push(`bad hash for "${f.path}"`);
    }
    if (total > MiniappLimits.BUNDLE_MAX_BYTES) errs.push(`bundle larger than ${MiniappLimits.BUNDLE_MAX_BYTES} bytes`);
    return errs;
}

const RELEASE_FIELDS = ['release_id', 'app_id', 'version', 'bundle_hash', 'files', 'manifest', 'signed_at', 'sig'];

/** Shape and consistency of a release record. Does not check the signature or file bytes. */
export function validateReleaseRecord(input: unknown): { ok: true; release: MiniappRelease } | { ok: false; errors: string[] } {
    const errs: string[] = [];
    if (typeof input !== 'object' || input === null || Array.isArray(input)) return { ok: false, errors: ['release must be an object'] };
    const r = input as Record<string, unknown>;
    for (const k of Object.keys(r)) if (!RELEASE_FIELDS.includes(k)) errs.push(`unknown field "${k}"`);
    for (const k of RELEASE_FIELDS) if (r[k] === undefined) errs.push(`missing field "${k}"`);
    if (errs.length) return { ok: false, errors: errs };
    if (typeof r.release_id !== 'string' || !OPAQUE_ID_RE.test(r.release_id)) errs.push('release_id: bad id');
    if (!isAppId(r.app_id)) errs.push('app_id: bad id');
    if (typeof r.version !== 'string' || !SEMVER_RE.test(r.version)) errs.push('version: bad semver');
    if (typeof r.bundle_hash !== 'string' || !HEX_SHA256_RE.test(r.bundle_hash)) errs.push('bundle_hash: bad hex');
    if (typeof r.signed_at !== 'string' || Number.isNaN(Date.parse(r.signed_at)) || !/^\d{4}-\d\d-\d\dT/.test(r.signed_at)) errs.push('signed_at: not an ISO time');
    if (typeof r.sig !== 'string' || !/^[A-Za-z0-9+/]{86}==$/.test(r.sig)) errs.push('sig: expected base64 Ed25519 signature');
    const files = r.files;
    if (!Array.isArray(files)) errs.push('files: expected array');
    else {
        const bad = files.some((f) => typeof f !== 'object' || f === null || Object.keys(f).sort().join() !== 'bytes,path,sha256'
            || typeof (f as ReleaseFile).sha256 !== 'string' || typeof (f as ReleaseFile).bytes !== 'number');
        if (bad) errs.push('files: each entry is exactly {path, sha256, bytes}');
        else {
            const fl = files as ReleaseFile[];
            errs.push(...validateBundleFiles(fl).map((e) => `files: ${e}`));
            if (typeof r.bundle_hash === 'string' && HEX_SHA256_RE.test(r.bundle_hash) && errs.length === 0 && bundleHash(fl) !== r.bundle_hash) {
                errs.push('bundle_hash: does not match the file list');
            }
            if (!fl.some((f) => f.path === 'manifest.json')) errs.push('files: manifest.json missing');
        }
    }
    const mv = validateManifest(r.manifest);
    if (!mv.ok) errs.push(...mv.errors.map((e) => `manifest: ${e}`));
    else {
        const m = mv.manifest;
        if (m.id !== r.app_id) errs.push('manifest.id differs from app_id');
        if (m.version !== r.version) errs.push('manifest.version differs from version');
        if (Array.isArray(files)) {
            const paths = new Set((files as ReleaseFile[]).map((f) => f.path));
            for (const p of [m.entry, m.icon, m.banner]) if (p !== undefined && !paths.has(p)) errs.push(`manifest references a file not in the bundle: ${p}`);
        }
    }
    return errs.length ? { ok: false, errors: errs } : { ok: true, release: input as MiniappRelease };
}

/** The exact bytes a release signature covers: canonical JSON of every field except `sig` (contract §3.2). */
export function releaseSigningBytes(release: Omit<MiniappRelease, 'sig'> | MiniappRelease): Uint8Array {
    const { sig: _sig, ...rest } = release as MiniappRelease;
    return canonicalBytes(rest);
}

/** base64 (standard alphabet, with padding) to bytes. Browser- and Node-safe. */
export function base64ToBytes(b64: string): Uint8Array {
    const A = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
    const clean = b64.replace(/=+$/, '');
    const out: number[] = [];
    let acc = 0, bits = 0;
    for (const ch of clean) {
        const v = A.indexOf(ch);
        if (v < 0) throw new Error('bad base64');
        acc = (acc << 6) | v; bits += 6;
        if (bits >= 8) { bits -= 8; out.push((acc >> bits) & 0xff); }
    }
    return new Uint8Array(out);
}

export type VerifyEd25519 = (publicKey: Uint8Array, message: Uint8Array, signature: Uint8Array) => boolean;

/**
 * Full release check: record shape, signature against any of the trusted public keys (hex, 32 bytes), and, when the
 * bytes are supplied, every file's length and SHA-256 (M7). Returns errors (empty = the release may run).
 */
export function verifyRelease(
    input: unknown,
    opts: {
        trustedPublicKeysHex: readonly string[];
        verifyEd25519: VerifyEd25519;
        fileBytes?: (path: string) => Uint8Array | undefined;
        revoked?: boolean;
    },
): string[] {
    if (opts.revoked) return ['release is revoked'];
    const v = validateReleaseRecord(input);
    if (!v.ok) return v.errors;
    const rel = v.release;
    const msg = releaseSigningBytes(rel);
    let sigOk = false;
    try {
        const sig = base64ToBytes(rel.sig);
        sigOk = opts.trustedPublicKeysHex.some((k) => { try { return opts.verifyEd25519(fromHex(k), msg, sig); } catch { return false; } });
    } catch { sigOk = false; }
    if (!sigOk) return ['signature does not verify against a trusted release key'];
    const errs: string[] = [];
    if (opts.fileBytes) {
        for (const f of rel.files) {
            const b = opts.fileBytes(f.path);
            if (!b) errs.push(`file missing: ${f.path}`);
            else if (b.length !== f.bytes) errs.push(`size mismatch: ${f.path}`);
            else if (fileHash(b) !== f.sha256) errs.push(`hash mismatch: ${f.path}`);
        }
        const mb = opts.fileBytes('manifest.json');
        if (mb) {
            try {
                if (canonicalJson(JSON.parse(new TextDecoder().decode(mb))) !== canonicalJson(rel.manifest)) errs.push('manifest.json differs from the signed manifest');
            } catch { errs.push('manifest.json is not valid JSON'); }
        }
    }
    return errs;
}
