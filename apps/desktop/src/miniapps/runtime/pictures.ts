/**
 * Members' pictures as an app gets them (contract §20.3): 96 px, re-encoded here, never the original file and never a
 * moving one. The avatar is fetched and opened by the loader the rest of the client uses (hooks/useEncryptedAvatar:
 * same caches, same key lookup, same rate gate); this only makes it small and keeps the small one in memory.
 *
 * WHOSE picture may be asked for is the caller's rule (yourself, friends, people in the same room).
 */
import { loadAvatarToCache } from '../../hooks/useEncryptedAvatar';
import { getAvatarBlob } from '../../utils/attachmentCache';

export const PICTURE_PX = 96;
const CACHE_MAX = 200;
/** A picture that could not be loaded is left alone for a while. */
const RETRY_MS = 5 * 60_000;

export interface Picture { mime: 'image/webp' | 'image/png'; bytes: ArrayBuffer }
export type PictureLoader = (attachmentId: string, token: string) => Promise<Picture | null>;

/** A square, centre-cropped still. `createImageBitmap` of an animated picture is its first frame. */
async function shrink(blob: Blob): Promise<Picture | null> {
    const img = await createImageBitmap(blob);
    try {
        const side = Math.min(img.width, img.height);
        if (!side) return null;
        const canvas = new OffscreenCanvas(PICTURE_PX, PICTURE_PX);
        const ctx = canvas.getContext('2d');
        if (!ctx) return null;
        ctx.imageSmoothingQuality = 'high';
        ctx.drawImage(img, (img.width - side) / 2, (img.height - side) / 2, side, side, 0, 0, PICTURE_PX, PICTURE_PX);
        const out = await canvas.convertToBlob({ type: 'image/webp', quality: 0.85 });
        // An engine that cannot write WebP answers PNG; the app is told which it got.
        return { mime: out.type === 'image/webp' ? 'image/webp' : 'image/png', bytes: await out.arrayBuffer() };
    } finally { img.close(); }
}

const defaultLoader: PictureLoader = async (attachmentId, token) => {
    const url = await loadAvatarToCache(attachmentId, token, null, { netPriority: 'warm' });
    if (!url) return null;
    const blob = (await getAvatarBlob(attachmentId).catch(() => null)) ?? await (await fetch(url)).blob();
    return shrink(blob);
};

let loader: PictureLoader = defaultLoader;
/** Tests and the UI harness (node has no canvas). */
export function setPictureLoaderForTests(l: PictureLoader | null): void { loader = l ?? defaultLoader; }

/** Least recently used first: a Map keeps insertion order, and a hit is moved to the end. */
const cache = new Map<string, Picture>();
const failed = new Map<string, number>();
const inflight = new Map<string, Promise<boolean>>();
export function _resetPicturesForTests(): void { cache.clear(); failed.clear(); inflight.clear(); loader = defaultLoader; }

export function peekPicture(attachmentId: string): Picture | null {
    const hit = cache.get(attachmentId);
    if (!hit) return null;
    cache.delete(attachmentId);
    cache.set(attachmentId, hit);
    return hit;
}
export const pictureFailed = (attachmentId: string): boolean => Date.now() - (failed.get(attachmentId) ?? -Infinity) < RETRY_MS;

/** Loads one into the cache; true when it is there now. Never throws. */
export function loadPicture(attachmentId: string, token: string): Promise<boolean> {
    if (cache.has(attachmentId)) return Promise.resolve(true);
    let p = inflight.get(attachmentId);
    if (!p) {
        p = loader(attachmentId, token).catch(() => null).then(pic => {
            inflight.delete(attachmentId);
            if (!pic || pic.bytes.byteLength > 256 * 1024) { failed.set(attachmentId, Date.now()); return false; }
            if (cache.size >= CACHE_MAX) cache.delete(cache.keys().next().value!);
            cache.set(attachmentId, pic);
            return true;
        });
        inflight.set(attachmentId, p);
    }
    return p;
}
