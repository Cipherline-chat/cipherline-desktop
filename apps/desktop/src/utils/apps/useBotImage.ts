/**
 * Loads a bot's icon or banner for the bot directory and decrypts it here.
 *
 * The blob is encrypted at rest; the directory hands us its key and nonce with
 * the listing (Bots.BotDirectoryImage), and only for a picture a reviewer
 * approved. The encrypted bytes come from GET /v1/applications/:aid/images/:kind
 * (any signed-in member; owned by the bot-parity branch), which answers like
 * the attachment download route: `{ download_url, mime_type }`.
 *
 * Cached per sha256 for the session, so reopening a bot page costs nothing.
 * Any failure gives `null` and the caller draws its fallback.
 */
import { useEffect, useState } from 'react';
import axios from 'axios';
import type { Bots } from '@cipherline/shared';
import { apiUrl } from '../apiPath';
import { decryptBlob, importKeyFromBase64 } from '../crypto';
import { safeImageSrc } from '../safeMediaUrl';

export type BotImageKind = 'icon' | 'banner';
type Loader = (appId: string, kind: BotImageKind, image: Bots.BotDirectoryImage, token: string) => Promise<Blob | null>;

const cache = new Map<string, Promise<string | null>>();

const defaultLoader: Loader = async (appId, kind, image, token) => {
    const res = await axios.get<{ download_url?: string; mime_type?: string }>(
        apiUrl`/applications/${appId}/images/${kind}`,
        { headers: { Authorization: `Bearer ${token}` } },
    );
    const { download_url, mime_type } = res.data ?? {};
    if (typeof download_url !== 'string' || typeof mime_type !== 'string' || !/^image\/(png|jpeg|webp|gif)$/.test(mime_type)) return null;
    const enc = await axios.get<Blob>(download_url, { responseType: 'blob' });
    return decryptBlob(enc.data, await importKeyFromBase64(image.key_b64), image.nonce_b64, mime_type);
};

let loader: Loader = defaultLoader;

/** Test and harness seam: swap how the bytes are fetched. */
export function setBotImageLoader(l: Loader | null): void {
    loader = l ?? defaultLoader;
    cache.clear();
}

export function useBotImage(appId: string, kind: BotImageKind, image: Bots.BotDirectoryImage | null, token: string | null): string | null {
    const [url, setUrl] = useState<string | null>(null);
    const sha = image?.sha256 ?? null;
    useEffect(() => {
        setUrl(null);
        if (!image || !token) return;
        let live = true;
        const k = `${kind}:${image.sha256}`;
        let p = cache.get(k);
        if (!p) {
            p = loader(appId, kind, image, token)
                .then((blob) => (blob ? URL.createObjectURL(blob) : null))
                .catch(() => null);
            p.then((u) => { if (!u) cache.delete(k); });
            cache.set(k, p);
        }
        p.then((u) => { if (live) setUrl(safeImageSrc(u) ?? null); });
        return () => { live = false; };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [appId, kind, sha, token]);
    return url;
}
