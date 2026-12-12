/**
 * Shrink a decrypted STILL image to the size it is actually drawn at.
 *
 * An avatar is uploaded at up to 512 px but shown at 24-124 CSS px. The browser
 * decodes the whole 512x512 bitmap (1 MiB RGBA) for every distinct avatar it
 * paints and keeps it in its decode cache, so a member list of a few hundred
 * people pins hundreds of MiB of pixels nobody can see. `downscaleStill` makes
 * the small copy ONCE, right after decrypt; the caller keeps that in memory and
 * leaves the original wherever it already lives (the encrypted IndexedDB cache).
 *
 * Never lossy where it matters:
 *   - animated formats (GIF, animated WebP, APNG, AVIF) are returned untouched:
 *     flattening one into a still frame would silently break animated avatars;
 *   - PNG stays PNG and JPEG stays JPEG, so transparency survives (a JPEG has
 *     none to lose, and no background is ever painted onto a PNG);
 *   - a still WebP is re-encoded as PNG, because callers read `image/webp` as
 *     "may be animated" (see utils/imageCrop `croppedStillType`);
 *   - an image already near the target is not touched.
 * Anything unexpected returns the ORIGINAL blob: this is an optimisation and
 * must never be the reason a picture fails to show.
 *
 * Nothing leaves the process and nothing new is written to disk: input and
 * output are in-memory Blobs.
 */
import { sniffImageMime } from './imageSniff';
import { bytesAreAnimated } from './animatedImage';

/** Smallest edge cap ever used (CSS px of the largest avatar view, 124, rounded up). */
export const MIN_TARGET_PX = 128;
/** Never larger than the upload cap: there is nothing to gain above it. */
export const MAX_TARGET_PX = 512;
/** Skip when the image is at most this much bigger than the target. */
const SLACK = 1.25;
/** How far into a PNG to look for an `acTL` (APNG) chunk; it precedes the first IDAT. */
const PNG_SCAN_BYTES = 64 * 1024;

/** Edge cap for a display whose largest use is `MIN_TARGET_PX` CSS px. */
export function targetEdgeForDpr(dpr: number): number {
    const d = Number.isFinite(dpr) && dpr > 1 ? dpr : 1;
    return Math.min(MAX_TARGET_PX, Math.ceil((MIN_TARGET_PX * d) / 32) * 32);
}

/** Does this PNG carry an animation-control chunk (APNG)? */
export function pngIsAnimated(bytes: Uint8Array): boolean {
    // Chunks: 4-byte length, 4-byte type, data, 4-byte CRC. Walk them until IDAT.
    let o = 8;
    while (o + 8 <= bytes.length) {
        const len = ((bytes[o] << 24) | (bytes[o + 1] << 16) | (bytes[o + 2] << 8) | bytes[o + 3]) >>> 0;
        const type = String.fromCharCode(bytes[o + 4], bytes[o + 5], bytes[o + 6], bytes[o + 7]);
        if (type === 'acTL') return true;
        if (type === 'IDAT' || type === 'IEND') return false;
        o += 12 + len;
    }
    // Ran out of the scanned window before IDAT: unknown, treat as possibly animated.
    return bytes.length >= PNG_SCAN_BYTES;
}

/** The type the downscaled copy is written as, or null when this must not be touched. */
export function downscaleTargetType(head: Uint8Array, scan: Uint8Array): 'image/png' | 'image/jpeg' | null {
    const mime = sniffImageMime(head);
    if (mime === 'image/jpeg') return 'image/jpeg';
    if (mime === 'image/png') return pngIsAnimated(scan) ? null : 'image/png';
    if (mime === 'image/webp') return bytesAreAnimated(head, 'image/webp') ? null : 'image/png';
    return null; // GIF, AVIF, anything unknown
}

export interface RasterResult { blob: Blob; sourceWidth: number; sourceHeight: number }
/** Decodes `blob` and writes it at most `edge` px on the long side. Injectable for tests. */
export type RasterDecoder = (blob: Blob, edge: number, type: 'image/png' | 'image/jpeg') => Promise<RasterResult | null>;

/** Browser implementation: createImageBitmap + canvas. */
export const browserRasterDecoder: RasterDecoder = async (blob, edge, type) => {
    if (typeof createImageBitmap !== 'function') return null;
    const bmp = await createImageBitmap(blob); // honours EXIF orientation, like <img>
    try {
        const sw = bmp.width, sh = bmp.height;
        const scale = Math.min(1, edge / Math.max(sw, sh));
        if (scale >= 1 / SLACK) return { blob, sourceWidth: sw, sourceHeight: sh };
        const w = Math.max(1, Math.round(sw * scale)), h = Math.max(1, Math.round(sh * scale));
        const canvas = document.createElement('canvas');
        canvas.width = w; canvas.height = h;
        const ctx = canvas.getContext('2d');
        if (!ctx) return null;
        ctx.imageSmoothingEnabled = true;
        ctx.imageSmoothingQuality = 'high';
        ctx.drawImage(bmp, 0, 0, w, h);
        const out: Blob | null = await new Promise(res => canvas.toBlob(res, type, type === 'image/jpeg' ? 0.92 : undefined));
        if (!out || out.type !== type) return null;
        return { blob: out, sourceWidth: sw, sourceHeight: sh };
    } finally {
        bmp.close?.();
    }
};

/**
 * `blob` shrunk to at most `edge` px on the long side, or `blob` itself when it
 * is animated, already small, or anything goes wrong.
 */
export async function downscaleStill(blob: Blob, edge: number, decode: RasterDecoder = browserRasterDecoder): Promise<Blob> {
    try {
        const scan = new Uint8Array(await blob.slice(0, PNG_SCAN_BYTES).arrayBuffer());
        const type = downscaleTargetType(scan.subarray(0, 32), scan);
        if (!type) return blob;
        const r = await decode(blob, edge, type);
        if (!r || r.blob === blob) return blob;
        return r.blob;
    } catch {
        return blob;
    }
}
