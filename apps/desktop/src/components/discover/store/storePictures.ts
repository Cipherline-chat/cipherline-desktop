/**
 * Banner and screenshots of a store app (`banner` / `screenshots` on the catalog row). The pictures are public; the app
 * fetches the bytes itself, checks them against the listed SHA-256 and shows them from a blob: URL, so the renderer's CSP
 * needs no new image host.
 */
import { useEffect, useState } from 'react';
import { API_BASE } from '../../../constants';

export interface StorePicture { url: string; sha256: string; width: number; height: number }
export interface StoreScreenshot extends StorePicture { caption: string }

const PATH_RE = /^\/store\/apps\/media\/[0-9a-f]{64}\.jpg$/;
const MAX_BYTES = 2 * 1024 * 1024;
export const MAX_SCREENSHOTS = 6;

/** One picture from the API, or null when it is not exactly what a picture may look like. */
export function toPicture(v: unknown): StorePicture | null {
    const p = v as Partial<StorePicture> | null | undefined;
    if (!p || typeof p.url !== 'string' || typeof p.sha256 !== 'string' || !PATH_RE.test(p.url) || !/^[0-9a-f]{64}$/.test(p.sha256)) return null;
    const side = (n: unknown) => (typeof n === 'number' && Number.isInteger(n) && n > 0 && n <= 4000 ? n : null);
    const width = side(p.width), height = side(p.height);
    return width && height ? { url: p.url, sha256: p.sha256, width, height } : null;
}

export function toScreenshots(v: unknown): StoreScreenshot[] {
    if (!Array.isArray(v)) return [];
    return v.slice(0, MAX_SCREENSHOTS).flatMap((x) => {
        const p = toPicture(x);
        const caption = (x as { caption?: unknown } | null)?.caption;
        return p ? [{ ...p, caption: typeof caption === 'string' ? caption.slice(0, 120) : '' }] : [];
    });
}

/** sha256 → blob: URL. A store lists a few dozen pictures, so they are kept for the life of the window. */
const cache = new Map<string, Promise<string>>();

export async function fetchPicture(p: StorePicture): Promise<string> {
    const res = await fetch(`${API_BASE.replace(/\/v1\/?$/, '')}${p.url}`, { credentials: 'omit', referrerPolicy: 'no-referrer' });
    if (!res.ok) throw new Error(`picture ${res.status}`);
    const bytes = await res.arrayBuffer();
    if (bytes.byteLength > MAX_BYTES) throw new Error('picture too large');
    const hash = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)), (b) => b.toString(16).padStart(2, '0')).join('');
    if (hash !== p.sha256) throw new Error('picture does not match its hash');
    return URL.createObjectURL(new Blob([bytes], { type: 'image/jpeg' }));
}

export function loadPicture(p: StorePicture): Promise<string> {
    let got = cache.get(p.sha256);
    if (!got) {
        got = fetchPicture(p);
        cache.set(p.sha256, got);
        got.catch(() => cache.delete(p.sha256));
    }
    return got;
}

/** `url` is null while loading; `failed` when it could not be loaded or was not the listed picture. */
export function useStorePicture(p: StorePicture | null): { url: string | null; failed: boolean } {
    const [state, setState] = useState<{ sha: string; url: string | null; failed: boolean } | null>(null);
    const sha = p?.sha256 ?? '';
    useEffect(() => {
        if (!p) return;
        let alive = true;
        loadPicture(p).then(
            (url) => { if (alive) setState({ sha: p.sha256, url, failed: false }); },
            () => { if (alive) setState({ sha: p.sha256, url: null, failed: true }); },
        );
        return () => { alive = false; };
        // eslint-disable-next-line react-hooks/exhaustive-deps -- the hash identifies the picture
    }, [sha]);
    return state && state.sha === sha ? { url: state.url, failed: state.failed } : { url: null, failed: false };
}
