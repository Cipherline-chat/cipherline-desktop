import { describe, it, expect, vi } from 'vitest';
import { downscaleStill, downscaleTargetType, pngIsAnimated, targetEdgeForDpr, type RasterDecoder } from './downscaleImage';

const u32 = (n: number) => [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];
const ascii = (s: string) => [...s].map(c => c.charCodeAt(0));
const chunk = (type: string, data: number[] = []) => [...u32(data.length), ...ascii(type), ...data, 0, 0, 0, 0];
const PNG_SIG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const png = (animated: boolean) => new Uint8Array([...PNG_SIG, ...chunk('IHDR', new Array(13).fill(0)), ...(animated ? chunk('acTL', [0, 0, 0, 2, 0, 0, 0, 0]) : []), ...chunk('IDAT', [1, 2, 3]), ...chunk('IEND')]);
const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
const gif = new Uint8Array([...ascii('GIF89a'), 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
const webp = (animated: boolean) => {
    const b = new Uint8Array(32);
    b.set(ascii('RIFF'), 0); b.set(ascii('WEBP'), 8); b.set(ascii('VP8X'), 12); b[20] = animated ? 0x02 : 0x10;
    return b;
};
const blobOf = (bytes: Uint8Array, type = '') => new Blob([bytes as BlobPart], { type });

const small = (type: 'image/png' | 'image/jpeg'): RasterDecoder => vi.fn(async (_b, _e, t) => ({ blob: new Blob(['x'], { type }), sourceWidth: 512, sourceHeight: 512, ...(t ? {} : {}) }));

describe('downscaleStill', () => {
    it('never touches an animated GIF, animated WebP, or APNG (decoder not even called)', async () => {
        for (const bytes of [gif, webp(true), png(true)]) {
            const decode = small('image/png');
            const b = blobOf(bytes);
            expect(await downscaleStill(b, 128, decode)).toBe(b);
            expect(decode).not.toHaveBeenCalled();
        }
    });

    it('keeps a PNG as PNG (transparency) and a JPEG as JPEG', async () => {
        const dp = vi.fn(async (_b: Blob, _e: number, t: 'image/png' | 'image/jpeg') => ({ blob: new Blob(['x'], { type: t }), sourceWidth: 512, sourceHeight: 512 }));
        expect((await downscaleStill(blobOf(png(false)), 128, dp)).type).toBe('image/png');
        expect((await downscaleStill(blobOf(jpeg), 128, dp)).type).toBe('image/jpeg');
        expect(dp.mock.calls.map(c => c[2])).toEqual(['image/png', 'image/jpeg']);
    });

    it('re-encodes a still WebP as PNG, never as image/webp', async () => {
        const dp = vi.fn(async (_b: Blob, _e: number, t: 'image/png' | 'image/jpeg') => ({ blob: new Blob(['x'], { type: t }), sourceWidth: 512, sourceHeight: 512 }));
        const out = await downscaleStill(blobOf(webp(false)), 128, dp);
        expect(out.type).toBe('image/png');
    });

    it('trusts the bytes, not the declared blob type', async () => {
        const decode = small('image/png');
        const b = blobOf(gif, 'image/png');
        expect(await downscaleStill(b, 128, decode)).toBe(b);
    });

    it('fails soft: a throwing or null decoder returns the original', async () => {
        const b = blobOf(png(false));
        expect(await downscaleStill(b, 128, async () => { throw new Error('boom'); })).toBe(b);
        expect(await downscaleStill(b, 128, async () => null)).toBe(b);
    });

    it('returns the original when the decoder says it is already small', async () => {
        const b = blobOf(jpeg);
        expect(await downscaleStill(b, 128, async (blob) => ({ blob, sourceWidth: 100, sourceHeight: 100 }))).toBe(b);
    });

    it('passes the edge through and leaves unknown bytes alone', async () => {
        const decode = small('image/png');
        const junk = blobOf(new Uint8Array(32));
        expect(await downscaleStill(junk, 256, decode)).toBe(junk);
        await downscaleStill(blobOf(png(false)), 256, decode);
        expect((decode as ReturnType<typeof vi.fn>).mock.calls[0][1]).toBe(256);
    });
});

describe('helpers', () => {
    it('pngIsAnimated finds acTL before IDAT only', () => {
        expect(pngIsAnimated(png(true))).toBe(true);
        expect(pngIsAnimated(png(false))).toBe(false);
    });
    it('downscaleTargetType', () => {
        expect(downscaleTargetType(jpeg, jpeg)).toBe('image/jpeg');
        expect(downscaleTargetType(gif, gif)).toBeNull();
        expect(downscaleTargetType(webp(true), webp(true))).toBeNull();
        expect(downscaleTargetType(webp(false), webp(false))).toBe('image/png');
    });
    it('targetEdgeForDpr covers a 124 px view at the screen density', () => {
        expect(targetEdgeForDpr(1)).toBe(128);
        expect(targetEdgeForDpr(1.5)).toBe(192);
        expect(targetEdgeForDpr(2)).toBe(256);
        expect(targetEdgeForDpr(10)).toBe(512);
        expect(targetEdgeForDpr(NaN)).toBe(128);
    });
});
