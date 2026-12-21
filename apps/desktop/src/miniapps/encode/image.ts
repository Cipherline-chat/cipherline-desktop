/**
 * Image upload → fresh WebP (contract §8.2 step 3): at most 2048 px on the long side, EXIF/ICC/XMP and anything appended
 * gone because the pixels are redrawn into a new file. Animated GIF/WebP keep their first frame only (v1).
 * Same code in Electron and WebView2 (OffscreenCanvas.convertToBlob with image/webp is Chromium in both).
 */
import { EncodeError } from './errors';
import { sniff } from './sniff';

export const MAX_IMAGE_EDGE = 2048;
export const WEBP_QUALITY = 0.86;
export const MAX_IMAGE_INPUT_BYTES = 25 * 1024 * 1024;
/** Refuse decompression bombs before drawing them. */
export const MAX_IMAGE_PIXELS = 50_000_000;

export interface EncodedImage { bytes: Uint8Array; mime: 'image/webp'; width: number; height: number }

export async function encodeImage(bytes: ArrayBuffer, sourceMime: string): Promise<EncodedImage> {
    if (bytes.byteLength > MAX_IMAGE_INPUT_BYTES) throw new EncodeError('input_too_big');
    if (typeof createImageBitmap === 'undefined' || typeof OffscreenCanvas === 'undefined') throw new EncodeError('encoder_unavailable', 'canvas');
    let bmp: ImageBitmap;
    try {
        bmp = await createImageBitmap(new Blob([bytes], { type: sourceMime }), { imageOrientation: 'from-image' });
    } catch (e) {
        throw new EncodeError('decode_failed', e instanceof Error ? e.name : undefined);
    }
    try {
        if (bmp.width === 0 || bmp.height === 0) throw new EncodeError('empty');
        if (bmp.width * bmp.height > MAX_IMAGE_PIXELS) throw new EncodeError('input_too_big', 'pixels');
        const scale = Math.min(1, MAX_IMAGE_EDGE / Math.max(bmp.width, bmp.height));
        const w = Math.max(1, Math.round(bmp.width * scale));
        const h = Math.max(1, Math.round(bmp.height * scale));
        const canvas = new OffscreenCanvas(w, h);
        const g = canvas.getContext('2d');
        if (!g) throw new EncodeError('encoder_unavailable', '2d');
        g.imageSmoothingQuality = 'high';
        g.drawImage(bmp, 0, 0, w, h);
        const blob = await canvas.convertToBlob({ type: 'image/webp', quality: WEBP_QUALITY });
        const out = new Uint8Array(await blob.arrayBuffer());
        // An engine without a WebP encoder silently returns PNG: refuse rather than store the wrong type.
        const s = sniff(out);
        if (s.kind !== 'image' || s.format !== 'webp') throw new EncodeError('encoder_unavailable', 'webp');
        return { bytes: out, mime: 'image/webp', width: w, height: h };
    } finally {
        bmp.close();
    }
}
