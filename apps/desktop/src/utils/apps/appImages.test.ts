import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('./appsApi', () => ({
    appsApi: { appImage: vi.fn(), appImageUpload: vi.fn(), setAppImage: vi.fn(), clearAppImage: vi.fn() },
    AppsApiError: class extends Error {},
}));
vi.mock('./appsClient', () => ({ appsSession: () => ({ token: 'jwt', userId: 'u', deviceId: 'd' }) }));

import { appsApi } from './appsApi';
import {
    AppImageError,
    createAppImageLoader,
    encryptAppImage,
    parseAppImage,
    pictureCheckFromClassifier,
    sha256Hex,
    verifyAndDecryptAppImage,
    APP_IMAGE_MAX_BYTES,
    type AppImage,
} from './appImageCore';
import { clearAppImages, loadAppImage } from './appImages';
import { desktopPictureCheck, encryptAndUploadAppImage } from './appImageUpload';

const api = appsApi as unknown as Record<string, ReturnType<typeof vi.fn>>;
const AID = '00000000-0000-4000-8000-000000000001';
const ATT = '00000000-0000-4000-8000-000000000002';
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 73, 72, 68, 82, 1, 2, 3, 4]);
const GIF = new Uint8Array([0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 1, 0, 1, 0, 0, 0]);
const pngFile = (bytes: Uint8Array = PNG, type = 'image/png') => new Blob([bytes as BlobPart], { type });

async function makeRef(plain: Uint8Array = PNG): Promise<{ ref: AppImage; cipher: Uint8Array }> {
    const enc = await encryptAppImage(new Blob([plain as BlobPart], { type: 'image/png' }));
    return { ref: { attachment_id: ATT, key_b64: enc.key_b64, nonce_b64: enc.nonce_b64, sha256: enc.sha256 }, cipher: enc.cipher };
}

const okScores = { Drawing: 0.9, Hentai: 0, Neutral: 0.1, Porn: 0, Sexy: 0 };
const badScores = { Drawing: 0, Hentai: 0.1, Neutral: 0, Porn: 0.9, Sexy: 0 };

afterEach(() => { vi.clearAllMocks(); clearAppImages(); });

describe('wire ref', () => {
    it('parses a well-formed ref and refuses malformed ones', async () => {
        const { ref } = await makeRef();
        expect(parseAppImage(ref)).toEqual(ref);
        expect(parseAppImage(null)).toBeNull();
        expect(parseAppImage('abc')).toBeNull();
        expect(parseAppImage({ ...ref, key_b64: 'AAAA' })).toBeNull();
        expect(parseAppImage({ ...ref, nonce_b64: ref.key_b64 })).toBeNull();
        expect(parseAppImage({ ...ref, sha256: 'zz' })).toBeNull();
        expect(parseAppImage({ ...ref, attachment_id: 'nope' })).toBeNull();
    });
});

describe('decrypt', () => {
    it('round-trips: encrypt, sha256 of the ciphertext, decrypt', async () => {
        const { ref, cipher } = await makeRef();
        expect(ref.sha256).toBe(await sha256Hex(cipher));
        expect(cipher.length).toBe(PNG.length + 16);
        const blob = await verifyAndDecryptAppImage(cipher, ref, 'image/png');
        expect(blob.type).toBe('image/png');
        expect(new Uint8Array(await blob.arrayBuffer())).toEqual(PNG);
    });

    it('refuses bytes whose sha256 is not the ref\'s', async () => {
        const { ref, cipher } = await makeRef();
        const tampered = cipher.slice();
        tampered[0] ^= 1;
        await expect(verifyAndDecryptAppImage(tampered, ref, 'image/png')).rejects.toThrow('app_image_sha_mismatch');
    });

    it('refuses a type that is not one of the four pictures', async () => {
        const { ref, cipher } = await makeRef();
        await expect(verifyAndDecryptAppImage(cipher, ref, 'text/html')).rejects.toThrow('app_image_mime');
        await expect(verifyAndDecryptAppImage(cipher, ref, 'image/svg+xml')).rejects.toThrow('app_image_mime');
    });
});

describe('loader', () => {
    it('loads once for many callers (in-flight dedupe) and serves the cache after', async () => {
        const { ref, cipher } = await makeRef();
        const getMeta = vi.fn(async () => ({ download_url: 'https://media/x', mime_type: 'image/png', sha256: ref.sha256 }));
        const fetchBytes = vi.fn(async () => cipher.buffer.slice(0) as ArrayBuffer);
        let n = 0;
        const l = createAppImageLoader({ getMeta, fetchBytes, toUrl: () => `blob:${++n}`, revokeUrl: () => undefined });
        const src = { kind: 'app' as const, appId: AID, which: 'icon' as const };
        const [a, b, c] = await Promise.all([l.load(ref, src), l.load(ref, src), l.load(ref, src)]);
        expect([a, b, c]).toEqual(['blob:1', 'blob:1', 'blob:1']);
        expect(await l.load(ref, src)).toBe('blob:1');
        expect(l.peek(ref)).toBe('blob:1');
        expect(getMeta).toHaveBeenCalledTimes(1);
        expect(fetchBytes).toHaveBeenCalledTimes(1);
    });

    it('a sha mismatch (server or bytes) resolves null, is remembered briefly, then retried', async () => {
        const { ref, cipher } = await makeRef();
        let t = 1000;
        const getMeta = vi.fn(async () => ({ download_url: 'https://media/x', mime_type: 'image/png', sha256: ref.sha256 }));
        const bad = cipher.slice(); bad[3] ^= 0xff;
        const fetchBytes = vi.fn(async () => bad.buffer.slice(0) as ArrayBuffer);
        const l = createAppImageLoader({ getMeta, fetchBytes, toUrl: () => 'blob:x', now: () => t, failTtlMs: 60_000 });
        const src = { kind: 'app' as const, appId: AID, which: 'icon' as const };
        expect(await l.load(ref, src)).toBeNull();
        expect(l.peek(ref)).toBeNull();
        expect(await l.load(ref, src)).toBeNull();
        expect(fetchBytes).toHaveBeenCalledTimes(1);
        t += 61_000;
        expect(l.peek(ref)).toBeUndefined();
        await l.load(ref, src);
        expect(fetchBytes).toHaveBeenCalledTimes(2);

        const l2 = createAppImageLoader({ getMeta: async () => ({ download_url: 'u', mime_type: 'image/png', sha256: 'f'.repeat(64) }), fetchBytes, toUrl: () => 'blob:y' });
        expect(await l2.load(ref, src)).toBeNull();
    });

    it('unset (404) or a malformed ref resolve null without throwing', async () => {
        const l = createAppImageLoader({ getMeta: async () => { throw new Error('404'); } });
        const { ref } = await makeRef();
        expect(await l.load(ref, { kind: 'app', appId: AID, which: 'banner' })).toBeNull();
        expect(await l.load(null, { kind: 'app', appId: AID, which: 'banner' })).toBeNull();
        expect(await l.load({ attachment_id: 'x' } as unknown as AppImage, { kind: 'app', appId: AID, which: 'banner' })).toBeNull();
    });

    it('desktop loadAppImage calls the app read route with the session token', async () => {
        const { ref } = await makeRef();
        api.appImage.mockRejectedValue(new Error('404'));
        expect(await loadAppImage(ref, { kind: 'app', appId: AID, which: 'icon' })).toBeNull();
        expect(api.appImage).toHaveBeenCalledWith('jwt', AID, 'icon');
        clearAppImages();
        expect(await loadAppImage(ref, { kind: 'app', appId: AID, which: 'banner' })).toBeNull();
        expect(api.appImage).toHaveBeenCalledWith('jwt', AID, 'banner');
    });
});

describe('upload', () => {
    const okCheck = async () => 'ok' as const;
    const ticket = { attachment_id: ATT, upload_url: 'https://media/put' };

    it('checks, encrypts, uploads the ciphertext and commits a ref that decrypts back', async () => {
        const initiate = vi.fn(async () => ticket);
        const put = vi.fn(async (_url: string, _body: Uint8Array, _mime: string) => undefined);
        const commit = vi.fn(async () => ({}));
        const ref = await encryptAndUploadAppImage(pngFile(), initiate, commit, { check: okCheck, put });
        const body = put.mock.calls[0][1];
        expect(initiate).toHaveBeenCalledWith({ size_bytes: PNG.length + 16, mime_type: 'image/png' });
        expect(put.mock.calls[0][0]).toBe(ticket.upload_url);
        expect(put.mock.calls[0][2]).toBe('image/png');
        expect(commit).toHaveBeenCalledWith(ref);
        expect(ref.attachment_id).toBe(ATT);
        expect(ref.sha256).toBe(await sha256Hex(body));
        expect(new Uint8Array(await (await verifyAndDecryptAppImage(body, ref, 'image/png')).arrayBuffer())).toEqual(PNG);
    });

    it('refuses an explicit picture before anything is uploaded', async () => {
        const initiate = vi.fn();
        const check = pictureCheckFromClassifier({ classifyFrames: async () => badScores });
        await expect(encryptAndUploadAppImage(pngFile(), initiate, vi.fn(), { check })).rejects.toMatchObject({ code: 'explicit' });
        expect(initiate).not.toHaveBeenCalled();
    });

    it('FAILS CLOSED when no verdict can be produced (null score, throw, timeout)', async () => {
        const initiate = vi.fn();
        for (const classifyFrames of [async () => null, async () => { throw new Error('model'); }, () => new Promise<null>(() => undefined)]) {
            const check = pictureCheckFromClassifier({ classifyFrames } as never, 20);
            await expect(encryptAndUploadAppImage(pngFile(), initiate, vi.fn(), { check })).rejects.toMatchObject({ code: 'check_unavailable' });
        }
        // The desktop's own check (sharedAssetLooksExplicit, which fails OPEN for members) is turned into a refusal too.
        const desk = desktopPictureCheck({ classifyFrames: async () => null }, 20);
        await expect(desk(pngFile())).resolves.toBe('unavailable');
        await expect(desktopPictureCheck({ classifyFrames: async () => badScores }, 20)(pngFile())).resolves.toBe('explicit');
        await expect(desktopPictureCheck({ classifyFrames: async () => okScores }, 20)(pngFile())).resolves.toBe('ok');
        await expect(encryptAndUploadAppImage(pngFile(), initiate, vi.fn(), { check: desk })).rejects.toMatchObject({ code: 'check_unavailable' });
        expect(initiate).not.toHaveBeenCalled();
    });

    it('a clean picture passes the classifier check', async () => {
        const check = pictureCheckFromClassifier({ classifyFrames: async () => okScores });
        const ref = await encryptAndUploadAppImage(pngFile(GIF, 'image/gif'), async () => ticket, async () => ({}), { check, put: async () => undefined });
        expect(ref.attachment_id).toBe(ATT);
    });

    it('refuses non-pictures, disguised files and anything over 10 MiB', async () => {
        const initiate = vi.fn();
        const check = vi.fn(okCheck);
        await expect(encryptAndUploadAppImage(new Blob(['<svg/>'], { type: 'image/svg+xml' }), initiate, vi.fn(), { check })).rejects.toMatchObject({ code: 'not_image' });
        await expect(encryptAndUploadAppImage(new Blob(['hello'], { type: 'image/png' }), initiate, vi.fn(), { check })).rejects.toMatchObject({ code: 'not_image' });
        await expect(encryptAndUploadAppImage(pngFile(PNG, 'image/gif'), initiate, vi.fn(), { check })).rejects.toMatchObject({ code: 'not_image' });
        await expect(encryptAndUploadAppImage(new Blob([]), initiate, vi.fn(), { check })).rejects.toMatchObject({ code: 'not_image' });
        const big = new Uint8Array(APP_IMAGE_MAX_BYTES + 1); big.set(PNG);
        await expect(encryptAndUploadAppImage(pngFile(big), initiate, vi.fn(), { check })).rejects.toMatchObject({ code: 'too_large' });
        expect(check).not.toHaveBeenCalled();
        expect(initiate).not.toHaveBeenCalled();
    });

    it('an upload failure is upload_failed and nothing is committed', async () => {
        const commit = vi.fn();
        const err = await encryptAndUploadAppImage(pngFile(), async () => ticket, commit, { check: okCheck, put: async () => { throw new Error('500'); } }).catch((e) => e);
        expect(err).toBeInstanceOf(AppImageError);
        expect(err.code).toBe('upload_failed');
        expect(commit).not.toHaveBeenCalled();
    });
});
