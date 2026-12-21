/**
 * Bot pictures (contract 9.5.e): the portable half, shared by the desktop app (appImages.ts) and the
 * website's developer portal (apps/website/src/developers/appPictures.ts imports this file directly).
 *
 * What a picture is: AES-256-GCM ciphertext in MinIO, encrypted by the uploader's client with a fresh key. The key
 * and nonce travel in clear on the bot's profile (`icon | banner | cl_avatar = {attachment_id, key_b64, nonce_b64,
 * sha256}`), because every member must be able to draw it: "encrypted at rest, key public with the profile", like a
 * server icon. (Webhook avatars are not here: they use the role-icon design, server/webhooks/WebhookAvatar.tsx.)
 * `sha256` is the lowercase hex SHA-256 of the CIPHERTEXT, so a viewer can refuse bytes that are not the
 * ones the profile names (a swapped object, a stale URL).
 *
 * Crypto: WebCrypto only (AES-GCM, 256-bit key, 12-byte nonce, ciphertext||tag, exactly the layout of
 * src/utils/crypto.ts encryptBlob/decryptBlob). No custom crypto. This file imports nothing desktop-only (no
 * Electron, no secure store, no axios) so the website can bundle it.
 *
 * Upload rule (owner): a bot's picture is seen by everyone, so it goes through the members' explicit-picture check
 * FIRST and is refused when explicit. Unlike a member's own avatar (which fails open), a bot's picture FAILS CLOSED:
 * when no verdict can be produced (model missing, worker crashed, too slow) the upload is refused.
 *
 * Privacy: nothing here logs a key, a URL or a score.
 */
import { isSharedAssetExplicit } from '../explicitBlur/sharedAssets';
import type { ExplicitScores } from '../explicitBlur/classifier';
import { t } from '../../i18n';

/** The wire object (API apps/app-images.ts). */
export interface AppImage {
    attachment_id: string;
    key_b64: string;
    nonce_b64: string;
    sha256: string;
}

export type AppImageWhich = 'icon' | 'banner';
export type AppImageSource = { kind: 'app'; appId: string; which: AppImageWhich };

/** Same cap and types as the API (PUBLIC_IMAGE_MAX_BYTES / PUBLIC_IMAGE_MIMES). */
export const APP_IMAGE_MAX_BYTES = 10 * 1024 * 1024;
export const APP_IMAGE_MAX_CIPHER_BYTES = APP_IMAGE_MAX_BYTES + 16;
export const APP_IMAGE_MIMES: readonly string[] = ['image/png', 'image/jpeg', 'image/webp', 'image/gif'];
/** A bot picture's check gets this long (the first one carries the cold model load). */
export const APP_IMAGE_CHECK_TIMEOUT_MS = 30_000;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SHA_RE = /^[0-9a-f]{64}$/;
const B64_RE = /^[A-Za-z0-9+/]+={0,2}$/;

function b64ToBytes(b64: string): Uint8Array {
    const bin = atob(b64);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
}

function bytesToB64(bytes: Uint8Array): string {
    let s = '';
    for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    return btoa(s);
}

function b64Len(v: unknown, bytes: number): boolean {
    if (typeof v !== 'string' || v.length > 64 || !B64_RE.test(v)) return false;
    try { return b64ToBytes(v).length === bytes; } catch { return false; }
}

/** Strict parse of a wire image ref; anything malformed is `null` (the caller shows the letter tile). Never coerces. */
export function parseAppImage(v: unknown): AppImage | null {
    if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
    const o = v as Record<string, unknown>;
    if (typeof o.attachment_id !== 'string' || !UUID_RE.test(o.attachment_id)) return null;
    if (!b64Len(o.key_b64, 32) || !b64Len(o.nonce_b64, 12)) return null;
    if (typeof o.sha256 !== 'string' || !SHA_RE.test(o.sha256.toLowerCase())) return null;
    return { attachment_id: o.attachment_id.toLowerCase(), key_b64: o.key_b64 as string, nonce_b64: o.nonce_b64 as string, sha256: o.sha256.toLowerCase() };
}

export async function sha256Hex(data: ArrayBuffer | Uint8Array): Promise<string> {
    const buf = data instanceof Uint8Array ? data : new Uint8Array(data);
    const d = new Uint8Array(await crypto.subtle.digest('SHA-256', buf as BufferSource));
    let s = '';
    for (const b of d) s += b.toString(16).padStart(2, '0');
    return s;
}

/** The four picture types by magic bytes (the declared type of a file is never trusted on its own). */
export function sniffImageMime(head: Uint8Array): string | null {
    const b = head;
    if (b.length >= 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47 && b[4] === 0x0d && b[5] === 0x0a && b[6] === 0x1a && b[7] === 0x0a) return 'image/png';
    if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg';
    if (b.length >= 6 && b[0] === 0x47 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x38 && (b[4] === 0x37 || b[4] === 0x39) && b[5] === 0x61) return 'image/gif';
    if (b.length >= 12 && b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x46 && b[8] === 0x57 && b[9] === 0x45 && b[10] === 0x42 && b[11] === 0x50) return 'image/webp';
    return null;
}

/** Thrown by the upload path; `code` picks the sentence the UI shows (appImageErrorText). */
export type AppImageErrorCode = 'not_image' | 'too_large' | 'explicit' | 'check_unavailable' | 'upload_failed';
export class AppImageError extends Error {
    readonly code: AppImageErrorCode;
    constructor(code: AppImageErrorCode, message?: string) {
        super(message ?? APP_IMAGE_ERROR_TEXT[code]);
        this.name = 'AppImageError';
        this.code = code;
    }
}

/** English sentences (the desktop passes them through t(); the website portal shows them as they are). */
export const APP_IMAGE_ERROR_TEXT: Record<AppImageErrorCode, string> = {
    get not_image() { return t('Choose a PNG, JPEG, WebP or GIF picture.'); },
    get too_large() { return t('That picture is too big. Bot pictures can be up to 10 MB.'); },
    get explicit() { return t('This picture can\'t be used. Everyone sees a bot\'s picture, so explicit images aren\'t allowed.'); },
    get check_unavailable() { return t('This picture could not be checked on this device, so it was not uploaded. Bot pictures are always checked first. Try again in a moment.'); },
    get upload_failed() { return t('The picture could not be uploaded. Try again.'); },
};

// ── decrypt / encrypt ───────────────────────────────────────────────────────

async function importKey(keyB64: string, usage: KeyUsage[]): Promise<CryptoKey> {
    return crypto.subtle.importKey('raw', b64ToBytes(keyB64) as BufferSource, { name: 'AES-GCM' }, false, usage);
}

/**
 * Verifies the ciphertext against the ref's sha256 (refused on mismatch) and decrypts it. `mime` must be one of the four
 * picture types; anything else is refused rather than rendered.
 */
export async function verifyAndDecryptAppImage(cipher: ArrayBuffer | Uint8Array, ref: AppImage, mime: string): Promise<Blob> {
    const bytes = cipher instanceof Uint8Array ? cipher : new Uint8Array(cipher);
    if (bytes.length < 17 || bytes.length > APP_IMAGE_MAX_CIPHER_BYTES) throw new Error('app_image_size');
    if ((await sha256Hex(bytes)) !== ref.sha256.toLowerCase()) throw new Error('app_image_sha_mismatch');
    const type = (mime || '').toLowerCase().split(';')[0].trim();
    if (!APP_IMAGE_MIMES.includes(type)) throw new Error('app_image_mime');
    const key = await importKey(ref.key_b64, ['decrypt']);
    const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: b64ToBytes(ref.nonce_b64) as BufferSource }, key, bytes as BufferSource);
    return new Blob([plain], { type });
}

/** A fresh 256-bit key and 12-byte nonce from WebCrypto; returns the ciphertext and the ref fields (minus attachment_id). */
export async function encryptAppImage(plain: Blob): Promise<{ cipher: Uint8Array; key_b64: string; nonce_b64: string; sha256: string }> {
    const key = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, true, ['encrypt']);
    const nonce = crypto.getRandomValues(new Uint8Array(12));
    const cipher = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv: nonce as BufferSource }, key, new Uint8Array(await plain.arrayBuffer()) as BufferSource));
    const raw = new Uint8Array(await crypto.subtle.exportKey('raw', key));
    return { cipher, key_b64: bytesToB64(raw), nonce_b64: bytesToB64(nonce), sha256: await sha256Hex(cipher) };
}

// ── the explicit check (fail closed) ────────────────────────────────────────

/** 'ok' | 'explicit' | 'unavailable' (no verdict). A bot picture is uploaded only on 'ok'. */
export type PictureVerdict = 'ok' | 'explicit' | 'unavailable';
export type PictureCheck = (blob: Blob) => Promise<PictureVerdict>;

/**
 * The members' identity-picture check (sharedAssetGate.ts: Standard bar, frames sampled for animations) as a verdict,
 * for a host that has a classifier but not the desktop's settings store (the website). Same threshold
 * (isSharedAssetExplicit). Timeout, a throw or a null score are 'unavailable'.
 */
export function pictureCheckFromClassifier(
    classify: { classifyFrames(blob: Blob): Promise<ExplicitScores | null> },
    timeoutMs: number = APP_IMAGE_CHECK_TIMEOUT_MS,
): PictureCheck {
    return async (blob) => {
        let timer: ReturnType<typeof setTimeout> | undefined;
        try {
            const scores = await Promise.race([
                classify.classifyFrames(blob).catch(() => null),
                new Promise<null>((resolve) => { timer = setTimeout(() => resolve(null), timeoutMs); }),
            ]);
            if (!scores) return 'unavailable';
            return isSharedAssetExplicit(scores) ? 'explicit' : 'ok';
        } catch {
            return 'unavailable';
        } finally {
            if (timer) clearTimeout(timer);
        }
    };
}

// ── upload ──────────────────────────────────────────────────────────────────

export interface UploadTicket { attachment_id: string; upload_url: string }
export interface UploadDeps {
    /** `POST …/uploads {size_bytes, mime_type}` → `{attachment_id, upload_url}`. */
    initiate: (req: { size_bytes: number; mime_type: string }) => Promise<UploadTicket>;
    /** `PUT …/images/:kind` with the finished ref. */
    commit: (ref: AppImage) => Promise<unknown>;
    /** The explicit check. REQUIRED: a host without one cannot upload a bot picture. */
    check: PictureCheck;
    /** PUT the ciphertext to the presigned URL (default: fetch, no credentials). */
    put?: (url: string, body: Uint8Array, mime: string) => Promise<void>;
}

async function defaultPut(url: string, body: Uint8Array, mime: string): Promise<void> {
    const r = await fetch(url, { method: 'PUT', body: body as BodyInit, headers: { 'Content-Type': mime }, credentials: 'omit' });
    if (!r.ok) throw new Error(`upload ${r.status}`);
}

/** Type + size checks (magic bytes, not the file name or declared type alone). Returns the picture's real type. */
export async function validateAppImageFile(file: Blob): Promise<string> {
    if (!file || typeof file.size !== 'number' || file.size === 0) throw new AppImageError('not_image');
    if (file.size > APP_IMAGE_MAX_BYTES) throw new AppImageError('too_large');
    const head = new Uint8Array(await file.slice(0, 16).arrayBuffer());
    const sniffed = sniffImageMime(head);
    if (!sniffed) throw new AppImageError('not_image');
    const declared = (file.type || '').toLowerCase();
    if (declared && declared !== sniffed && !(declared === 'image/jpg' && sniffed === 'image/jpeg')) throw new AppImageError('not_image');
    return sniffed;
}

/**
 * The whole set-a-picture flow: validate → explicit check (fail closed) → encrypt → upload ciphertext → commit.
 * Returns the committed ref. Every refusal is an AppImageError.
 */
export async function encryptAndUploadAppImage(file: Blob, deps: UploadDeps): Promise<AppImage> {
    const mime = await validateAppImageFile(file);
    if (typeof deps.check !== 'function') throw new AppImageError('check_unavailable');
    const plain = file.type === mime ? file : new Blob([file], { type: mime });
    let verdict: PictureVerdict;
    try { verdict = await deps.check(plain); } catch { verdict = 'unavailable'; }
    if (verdict === 'explicit') throw new AppImageError('explicit');
    if (verdict !== 'ok') throw new AppImageError('check_unavailable');
    const enc = await encryptAppImage(plain);
    let ticket: UploadTicket;
    try {
        ticket = await deps.initiate({ size_bytes: enc.cipher.length, mime_type: mime });
        await (deps.put ?? defaultPut)(ticket.upload_url, enc.cipher, mime);
    } catch (e) {
        if (e instanceof AppImageError) throw e;
        throw new AppImageError('upload_failed');
    }
    const ref: AppImage = { attachment_id: ticket.attachment_id, key_b64: enc.key_b64, nonce_b64: enc.nonce_b64, sha256: enc.sha256 };
    await deps.commit(ref);
    return ref;
}

// ── the viewer's loader (cache + in-flight dedupe) ──────────────────────────

export interface AppImageMeta { download_url: string; mime_type: string; sha256?: string | null }
export interface LoaderDeps {
    /** The read route for `source` → `{download_url, mime_type, sha256}`; null / throw when unset or refused. */
    getMeta: (source: AppImageSource) => Promise<AppImageMeta | null>;
    /** Fetch the presigned URL (no auth header). */
    fetchBytes?: (url: string) => Promise<ArrayBuffer>;
    toUrl?: (blob: Blob) => string;
    revokeUrl?: (url: string) => void;
    now?: () => number;
    /** How long a failure is remembered before it is tried again. */
    failTtlMs?: number;
    /** Most decrypted pictures kept (oldest object URL revoked past this). */
    maxEntries?: number;
}

export interface AppImageLoader {
    load(ref: AppImage | null | undefined, source: AppImageSource): Promise<string | null>;
    /** A finished result without starting work: a URL, null (recent failure), or undefined (not tried). */
    peek(ref: AppImage | null | undefined): string | null | undefined;
    clear(): void;
}

async function defaultFetchBytes(url: string): Promise<ArrayBuffer> {
    const r = await fetch(url, { credentials: 'omit' });
    if (!r.ok) throw new Error(`fetch ${r.status}`);
    const len = Number(r.headers.get('content-length') ?? '0');
    if (len > APP_IMAGE_MAX_CIPHER_BYTES) throw new Error('app_image_size');
    return r.arrayBuffer();
}

/**
 * The last icon ref seen for each bot (palette, rows, lists), so surfaces that only know the bot's id (the "is thinking"
 * and private-reply rows) can still draw its picture. In memory only.
 */
const knownIcons = new Map<string, AppImage>();
export function noteAppIcon(appId: string, ref: AppImage | null | undefined): void {
    const r = parseAppImage(ref);
    if (r) knownIcons.set(appId, r);
}
export const knownAppIcon = (appId: string): AppImage | null => knownIcons.get(appId) ?? null;

export const appImageCacheKey =(ref: AppImage): string => `${ref.attachment_id.toLowerCase()}:${ref.sha256.toLowerCase()}`;

export function createAppImageLoader(deps: LoaderDeps): AppImageLoader {
    const now = deps.now ?? (() => Date.now());
    const failTtl = deps.failTtlMs ?? 60_000;
    const max = deps.maxEntries ?? 300;
    const toUrl = deps.toUrl ?? ((b: Blob) => URL.createObjectURL(b));
    const revoke = deps.revokeUrl ?? ((u: string) => { try { URL.revokeObjectURL(u); } catch { /* gone */ } });
    const fetchBytes = deps.fetchBytes ?? defaultFetchBytes;
    const ok = new Map<string, string>();
    const failed = new Map<string, number>();
    const inflight = new Map<string, Promise<string | null>>();

    const remember = (k: string, url: string) => {
        ok.set(k, url);
        while (ok.size > max) {
            const first = ok.keys().next().value as string;
            const u = ok.get(first);
            ok.delete(first);
            if (u) revoke(u);
        }
    };

    return {
        peek(ref) {
            const r = parseAppImage(ref);
            if (!r) return null;
            const k = appImageCacheKey(r);
            const u = ok.get(k);
            if (u) return u;
            const f = failed.get(k);
            if (f !== undefined && now() - f < failTtl) return null;
            return undefined;
        },
        load(ref, source) {
            const r = parseAppImage(ref);
            if (!r) return Promise.resolve(null);
            const k = appImageCacheKey(r);
            const hit = ok.get(k);
            if (hit) return Promise.resolve(hit);
            const f = failed.get(k);
            if (f !== undefined && now() - f < failTtl) return Promise.resolve(null);
            const running = inflight.get(k);
            if (running) return running;
            const p = (async () => {
                try {
                    const meta = await deps.getMeta(source);
                    if (!meta || typeof meta.download_url !== 'string' || !meta.download_url) throw new Error('app_image_unset');
                    // The server names the bytes it serves; a different picture than the ref (changed since) cannot decrypt.
                    if (meta.sha256 && meta.sha256.toLowerCase() !== r.sha256) throw new Error('app_image_sha_mismatch');
                    const bytes = await fetchBytes(meta.download_url);
                    const blob = await verifyAndDecryptAppImage(bytes, r, meta.mime_type);
                    const url = toUrl(blob);
                    remember(k, url);
                    failed.delete(k);
                    return url;
                } catch {
                    failed.set(k, now());
                    return null;
                } finally {
                    inflight.delete(k);
                }
            })();
            inflight.set(k, p);
            return p;
        },
        clear() {
            for (const u of ok.values()) revoke(u);
            ok.clear(); failed.clear(); inflight.clear();
        },
    };
}
