/**
 * Small preview pictures of YouTube videos for an app (contract §24, `media.youtube.thumbs`). The app's frame has no internet, so
 * the host fetches them the way a chat link's preview is fetched (through the main process, no cookies, no referrer), makes them
 * small and hands over bytes. The member's yes to YouTube is checked by the caller; their own "no pictures from links" settings
 * here. Kept in memory only.
 */
import { loadRemoteImage, releaseRemoteImage } from '../../utils/remoteImageCache';
import { acquireAutoLoadSlot } from '../../utils/autoLoadLimiter';
import { youTubeThumbUrls } from '../../utils/youtubeLink';
import { linkPicturesEnabled } from '../../utils/linkPictures';

export interface Thumb { id: string; mime: 'image/jpeg'; bytes: ArrayBuffer }

export const THUMB_W = 320;
export const THUMB_H = 180;
export const THUMB_MAX_BYTES = 40 * 1024;
const CACHE_MAX = 200;
const RETRY_MS = 5 * 60_000;
/** An app cannot make this device ask YouTube for more than this many new pictures a minute. */
export const FETCHES_PER_MIN = 60;

export interface ThumbDeps {
    allowed(): boolean;
    /** One video's picture, already small; null when there is none. */
    fetch(id: string): Promise<ArrayBuffer | null>;
    now(): number;
}

async function shrink(blob: Blob): Promise<ArrayBuffer | null> {
    const img = await createImageBitmap(blob);
    try {
        if (!img.width || !img.height) return null;
        const canvas = new OffscreenCanvas(THUMB_W, THUMB_H);
        const ctx = canvas.getContext('2d');
        if (!ctx) return null;
        ctx.imageSmoothingQuality = 'high';
        const k = Math.max(THUMB_W / img.width, THUMB_H / img.height); // fill 16:9: the 4:3 ones carry black bars
        ctx.drawImage(img, (THUMB_W - img.width * k) / 2, (THUMB_H - img.height * k) / 2, img.width * k, img.height * k);
        for (const quality of [0.82, 0.6, 0.4]) {
            const out = await canvas.convertToBlob({ type: 'image/jpeg', quality });
            if (out.size <= THUMB_MAX_BYTES) return out.arrayBuffer();
        }
        return null;
    } finally { img.close(); }
}

async function fetchSmall(id: string): Promise<ArrayBuffer | null> {
    const fetchBinary = typeof window !== 'undefined' ? window.electronAPI?.fetchBinary : undefined;
    if (!fetchBinary) return null;
    const release = await acquireAutoLoadSlot();
    try {
        // The 16:9 one first (320 x 180); the other is what every video has.
        for (const url of youTubeThumbUrls(id).reverse()) {
            try {
                const e = await loadRemoteImage(url, (u) => fetchBinary(u));
                try { return await shrink(e.blob ?? await (await fetch(e.url)).blob()); } finally { releaseRemoteImage(url); }
            } catch { /* next candidate */ }
        }
        return null;
    } finally { release(); }
}

export function createThumbLoader(deps: ThumbDeps): (ids: string[]) => Promise<Thumb[]> {
    const cache = new Map<string, ArrayBuffer>();
    const failed = new Map<string, number>();
    const inflight = new Map<string, Promise<ArrayBuffer | null>>();
    let asked: number[] = [];
    const one = (id: string): Promise<ArrayBuffer | null> => {
        const hit = cache.get(id);
        if (hit) { cache.delete(id); cache.set(id, hit); return Promise.resolve(hit); }
        const joined = inflight.get(id);
        if (joined) return joined;
        const t = deps.now();
        if (t - (failed.get(id) ?? -Infinity) < RETRY_MS) return Promise.resolve(null);
        asked = asked.filter((x) => t - x < 60_000);
        if (asked.length >= FETCHES_PER_MIN) return Promise.resolve(null);
        asked.push(t);
        const p = deps.fetch(id).catch(() => null).then((bytes) => {
            inflight.delete(id);
            if (bytes) {
                cache.set(id, bytes);
                while (cache.size > CACHE_MAX) cache.delete(cache.keys().next().value as string);
            } else {
                failed.set(id, deps.now());
                while (failed.size > CACHE_MAX) failed.delete(failed.keys().next().value as string);
            }
            return bytes;
        });
        inflight.set(id, p);
        return p;
    };
    return async (ids) => {
        if (!deps.allowed()) return [];
        const got = await Promise.all(ids.map(async (id) => ({ id, bytes: await one(id) })));
        // A copy each: what goes to the frame may be handed over, and ours stays.
        return got.flatMap(({ id, bytes }) => (bytes ? [{ id, mime: 'image/jpeg' as const, bytes: bytes.slice(0) }] : []));
    };
}

export const loadThumbs = createThumbLoader({ allowed: linkPicturesEnabled, fetch: fetchSmall, now: () => Date.now() });
