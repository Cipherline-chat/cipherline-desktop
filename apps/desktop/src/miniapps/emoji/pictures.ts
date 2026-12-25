/**
 * Server emojis as an app gets them (`emoji.get`, contract §21): 64 px stills, re-encoded on this device, never the
 * original file, its key or an address. The image is fetched and opened by the loader chat uses (utils/serverEmojiLoader:
 * same caches, same batched download); this only makes it small and keeps the small one in memory.
 *
 * Only ids on the app's OWN server list are answered; that is the caller's rule.
 */
import type { ServerEmoji } from '../../hooks/useServerEmojis';
import { getAvatarBlob } from '../../utils/attachmentCache';
import { loadEmojiUrl } from '../../utils/serverEmojiLoader';

export const EMOJI_PX = 64;
const CACHE_MAX = 500;
/** A picture that could not be loaded is left alone for a while. */
const RETRY_MS = 60_000;
const MAX_BYTES = 256 * 1024;

export interface Still { mime: 'image/webp' | 'image/png'; bytes: ArrayBuffer }
export type StillLoader = (emoji: ServerEmoji, token: string) => Promise<Still | null>;

/** Whole picture, centred. `createImageBitmap` of an animated picture is its first frame. */
async function shrink(blob: Blob): Promise<Still | null> {
    const img = await createImageBitmap(blob);
    try {
        const side = Math.max(img.width, img.height);
        if (!side) return null;
        const canvas = new OffscreenCanvas(EMOJI_PX, EMOJI_PX);
        const ctx = canvas.getContext('2d');
        if (!ctx) return null;
        ctx.imageSmoothingQuality = 'high';
        const w = (img.width / side) * EMOJI_PX;
        const h = (img.height / side) * EMOJI_PX;
        ctx.drawImage(img, (EMOJI_PX - w) / 2, (EMOJI_PX - h) / 2, w, h);
        const out = await canvas.convertToBlob({ type: 'image/webp', quality: 0.9 });
        return { mime: out.type === 'image/webp' ? 'image/webp' : 'image/png', bytes: await out.arrayBuffer() };
    } finally { img.close(); }
}

const defaultLoader: StillLoader = async (e, token) => {
    const url = await loadEmojiUrl({ serverId: e.server_id, attachmentId: e.attachment_id, keyB64: e.key_b64, nonceB64: e.nonce_b64 }, token);
    if (!url) return null;
    const blob = (await getAvatarBlob(e.attachment_id).catch(() => null)) ?? await (await fetch(url)).blob();
    return shrink(blob);
};

let loader: StillLoader = defaultLoader;
/** Tests and the UI harness (node has no canvas). */
export function setEmojiStillLoaderForTests(l: StillLoader | null): void { loader = l ?? defaultLoader; }

/** Least recently used first. Keyed by attachment: a replaced picture is a new one. */
const cache = new Map<string, Still>();
const failed = new Map<string, number>();
const inflight = new Map<string, Promise<Still | null>>();
export function _resetEmojiStillsForTests(): void { cache.clear(); failed.clear(); inflight.clear(); loader = defaultLoader; }

/** Never throws; null when this device cannot show it now. */
export function emojiStill(e: ServerEmoji, token: string): Promise<Still | null> {
    const key = e.attachment_id;
    const hit = cache.get(key);
    if (hit) { cache.delete(key); cache.set(key, hit); return Promise.resolve(hit); }
    if (Date.now() - (failed.get(key) ?? -Infinity) < RETRY_MS) return Promise.resolve(null);
    let p = inflight.get(key);
    if (!p) {
        p = loader(e, token).catch(() => null).then(still => {
            inflight.delete(key);
            if (!still || still.bytes.byteLength > MAX_BYTES) { failed.set(key, Date.now()); return null; }
            if (cache.size >= CACHE_MAX) cache.delete(cache.keys().next().value!);
            cache.set(key, still);
            return still;
        });
        inflight.set(key, p);
    }
    return p;
}
