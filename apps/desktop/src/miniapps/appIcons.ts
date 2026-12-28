/**
 * An app's own picture, as its tile. The one its maker set in the developer portal wins (asked from the API, encrypted
 * like a bot's picture, and asked again now and then so a new one appears without reinstalling). Without one, the icon
 * in the signed release: the bytes are checked against the file's
 * hash there, only flat pictures (PNG, JPEG, WebP) up to 1 MB, shown as an <img> and nowhere else. Cipherline's own
 * apps keep their drawn tiles. An app served by its maker has no bundle icon here (Cipherline holds no copy of its files).
 */
import { useEffect, useSyncExternalStore } from 'react';
import { createAppImageLoader, type AppImage } from '../utils/apps/appImageCore';

const MAX_BYTES = 1024 * 1024;
const TYPES: Record<string, string> = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp' };

export interface IconRelease {
    app_id: string; bundle_hash: string; host_url?: string | null;
    manifest?: { icon?: string };
    files?: Array<{ path: string; bytes: number; sha256: string }>;
}
export type IconFetch = (bundleHash: string, path: string) => Promise<Uint8Array>;

/** `GET /miniapps/apps/:appId/icon`. */
export interface AppIconAnswer {
    picture: (AppImage & { mime_type: string; download_url: string }) | null;
    /** The release to read when there is no picture, so its bundle icon can be used. */
    release_id: string | null;
}
export interface AppIconFeed {
    icon: (appId: string) => Promise<AppIconAnswer>;
    /** Loads a release (which ends in `noteRelease`). */
    release: (releaseId: string) => Promise<unknown>;
    /** Test seam: the picture's object URL. */
    open?: (picture: NonNullable<AppIconAnswer['picture']>, appId: string) => Promise<string | null>;
}
export const APP_ICON_TTL_MS = 5 * 60_000;

/** From the portal, by app id. */
const portal = new Map<string, string>();
const icons = new Map<string, string>();
/** When each app was last asked about. */
const asked = new Map<string, number>();
const releasesRead = new Set<string>();
/** App ids with a tile on screen, and how many. */
const shown = new Map<string, number>();
let feed: AppIconFeed | null = null;
let timer: ReturnType<typeof setInterval> | null = null;
/** Bundle hashes already fetched or being fetched. */
const seen = new Set<string>();
const listeners = new Set<() => void>();
const subscribe = (l: () => void) => { listeners.add(l); return () => { listeners.delete(l); }; };

const changed = () => { for (const l of [...listeners]) l(); };

export const appIcon = (appId: string): string | null => portal.get(appId) ?? icons.get(appId) ?? null;
export const useAppIcon = (appId: string): string | null => {
    const read = () => appIcon(appId);
    useEffect(() => {
        shown.set(appId, (shown.get(appId) ?? 0) + 1);
        timer ??= setInterval(() => { for (const id of shown.keys()) void refreshAppIcon(id); }, 60_000);
        void refreshAppIcon(appId);
        return () => {
            const n = (shown.get(appId) ?? 1) - 1;
            if (n > 0) shown.set(appId, n); else shown.delete(appId);
            if (!shown.size && timer) { clearInterval(timer); timer = null; }
        };
    }, [appId]);
    return useSyncExternalStore(subscribe, read, read);
};

/** Signed in (or out): how to ask. Tiles already on screen ask at once. */
export function setAppIconFeed(next: AppIconFeed | null): void {
    feed = next;
    asked.clear();
    releasesRead.clear();
    if (next) for (const id of shown.keys()) void refreshAppIcon(id);
}

const loader = createAppImageLoader({
    getMeta: async source => {
        const p = source.kind === 'app' ? waiting.get(source.appId) : null;
        return p ? { download_url: p.download_url, mime_type: p.mime_type, sha256: p.sha256 } : null;
    },
});
const waiting = new Map<string, NonNullable<AppIconAnswer['picture']>>();

export async function refreshAppIcon(appId: string, now = Date.now()): Promise<void> {
    const f = feed;
    if (!f || !appId || appId.startsWith('cl.')) return;
    if (now - (asked.get(appId) ?? -APP_ICON_TTL_MS) < APP_ICON_TTL_MS) return;
    asked.set(appId, now);
    try {
        const a = await f.icon(appId);
        if (a.picture) {
            waiting.set(appId, a.picture);
            const url = await (f.open ? f.open(a.picture, appId) : loader.load(a.picture, { kind: 'app', appId, which: 'icon' }));
            if (url && portal.get(appId) !== url) { portal.set(appId, url); changed(); }
            return;
        }
        if (portal.delete(appId)) changed();
        if (a.release_id && !icons.has(appId) && !releasesRead.has(a.release_id)) {
            releasesRead.add(a.release_id);
            await f.release(a.release_id);
        }
    } catch { /* an older API, or offline: the bundle icon or the letter; asked again later */ }
}

const hex = (b: ArrayBuffer) => [...new Uint8Array(b)].map(x => x.toString(16).padStart(2, '0')).join('');

export async function noteRelease(r: IconRelease, get: IconFetch): Promise<void> {
    const path = r?.manifest?.icon;
    if (!path || r.host_url || r.app_id.startsWith('cl.') || seen.has(r.bundle_hash + r.app_id)) return;
    const type = TYPES[path.slice(path.lastIndexOf('.') + 1).toLowerCase()];
    const file = r.files?.find(f => f.path === path);
    if (!type || !file || file.bytes > MAX_BYTES) return;
    seen.add(r.bundle_hash + r.app_id);
    try {
        const bytes = await get(r.bundle_hash, path);
        if (bytes.length > MAX_BYTES || hex(await crypto.subtle.digest('SHA-256', bytes as BufferSource)) !== file.sha256) return;
        let s = '';
        for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
        icons.set(r.app_id, `data:${type};base64,${btoa(s)}`);
        changed();
    } catch {
        seen.delete(r.bundle_hash + r.app_id);      // try again next time
    }
}
