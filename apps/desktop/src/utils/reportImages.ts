/**
 * Pictures on "Report a problem" and "Make a suggestion".
 *
 * Contract: docs/plans/report-images-api.md (API: apps/api/src/report-images/). The report or
 * suggestion is stored FIRST; each picture then goes up on its own request
 * (POST /v1/report-images/:kind/:id, raw bytes). Pictures are chosen one by one by the user and are
 * never attached automatically. The picture is shrunk here (longest side 1920 px, WebP/JPEG) which
 * also drops EXIF/GPS; the server re-encodes and strips again, so this is not a trust boundary.
 */
import axios from 'axios';
import { apiUrl } from './apiPath';

export type ReportImageKind = 'diagnostic' | 'suggestion';

export const REPORT_IMAGE_LIMITS = {
    maxPerParent: 4,
    /** What a user may pick (before we shrink it). */
    maxPickBytes: 25 * 1024 * 1024,
    maxSidePx: 1920,
} as const;

export const REPORT_IMAGE_ACCEPT = 'image/png,image/jpeg,image/webp,image/gif';
const OK_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif']);

export type PickProblem = 'type' | 'size' | 'limit' | 'unreadable';

export interface PickedImage {
    id: string;
    blob: Blob;
    /** Object URL for the thumbnail; revoke with `releasePicked`. */
    url: string;
    name: string;
}

export function checkPick(file: { type: string; size: number }, already: number): PickProblem | null {
    if (already >= REPORT_IMAGE_LIMITS.maxPerParent) return 'limit';
    if (!OK_TYPES.has(file.type)) return 'type';
    if (file.size > REPORT_IMAGE_LIMITS.maxPickBytes) return 'size';
    return null;
}

/** Scale a width/height so the longest side is at most `max` (never enlarges). */
export function fitWithin(w: number, h: number, max: number): { width: number; height: number } {
    const longest = Math.max(w, h);
    if (longest <= max) return { width: w, height: h };
    const k = max / longest;
    return { width: Math.max(1, Math.round(w * k)), height: Math.max(1, Math.round(h * k)) };
}

/** Decode, shrink and re-encode a picked file. A GIF keeps its first frame. Throws if it cannot be read. */
export async function shrinkImage(file: Blob): Promise<Blob> {
    const bmp = await createImageBitmap(file);
    try {
        const { width, height } = fitWithin(bmp.width, bmp.height, REPORT_IMAGE_LIMITS.maxSidePx);
        const canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext('2d');
        if (!ctx) throw new Error('no canvas');
        ctx.drawImage(bmp, 0, 0, width, height);
        const toBlob = (type: string, q: number) =>
            new Promise<Blob | null>(res => canvas.toBlob(res, type, q));
        const out = (await toBlob('image/webp', 0.85)) ?? (await toBlob('image/jpeg', 0.85));
        if (!out) throw new Error('encode failed');
        return out;
    } finally {
        bmp.close?.();
    }
}

export function releasePicked(imgs: PickedImage[]): void {
    for (const i of imgs) URL.revokeObjectURL(i.url);
}

export interface UploadOutcome { sent: number; failed: number; message: string | null }

/** Upload pictures one after another. Stops early when the server says no more will be accepted. */
export async function uploadReportImages(
    kind: ReportImageKind,
    parentId: string,
    images: Array<{ blob: Blob }>,
    token: string,
): Promise<UploadOutcome> {
    let sent = 0;
    let message: string | null = null;
    for (let i = 0; i < images.length; i++) {
        try {
            await axios.post(apiUrl`/report-images/${kind}/${parentId}`, images[i].blob, {
                headers: { Authorization: `Bearer ${token}`, 'Content-Type': images[i].blob.type || 'application/octet-stream' },
                timeout: 60_000,
                maxBodyLength: Infinity,
            });
            sent++;
        } catch (err) {
            const status = (err as { response?: { status?: number } })?.response?.status;
            message = status === 429 ? 'rate_limited' : status === 503 ? 'unavailable' : status === 403 ? 'window' : 'failed';
            // The same answer would repeat for every remaining picture: stop here.
            return { sent, failed: images.length - sent, message };
        }
    }
    return { sent, failed: 0, message };
}
