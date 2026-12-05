import { useEffect, useState } from 'react';
import axios from 'axios';
import { apiUrl } from '../../../utils/apiPath';
import { SAFETY_CHANGED_EVENT } from '../../../utils/safety';
import { parseModSettings, type ModSettings } from './moderateModel';

/**
 * The server's moderation settings for a MODERATOR (`GET servers/:sid/mod-settings`, any case viewer): canned reasons,
 * "reason required", default lengths, the "confirm if recent" window and the warn ladder. One request, shared by every
 * dialog and hook for 60 s per server, dropped when a `safety changed` event for that server arrives.
 * A failure (403, network) is not an error for the dialog: it simply runs without server defaults.
 */
const TTL_MS = 60_000;
interface Entry { at: number; settings: ModSettings | null; promise: Promise<ModSettings | null> | null }
const cache = new Map<string, Entry>();

export const resetModSettingsCache = (serverId?: string) => { if (serverId) cache.delete(serverId); else cache.clear(); };

/** Cached read; resolves null when the server answered an error (nothing is cached for a failure). */
export function loadModSettings(serverId: string, token: string): Promise<ModSettings | null> {
    const hit = cache.get(serverId);
    if (hit?.settings && Date.now() - hit.at < TTL_MS) return Promise.resolve(hit.settings);
    if (hit?.promise) return hit.promise;
    const promise = axios.get(apiUrl`/servers/${serverId}/mod-settings`, { headers: { Authorization: `Bearer ${token}` } })
        .then(r => { const s = parseModSettings(r.data); cache.set(serverId, { at: Date.now(), settings: s, promise: null }); return s; })
        .catch(() => { cache.delete(serverId); return null; });
    cache.set(serverId, { at: hit?.at ?? 0, settings: null, promise });
    return promise;
}

export function useModSettings(serverId: string, token: string | null): { settings: ModSettings | null; loading: boolean } {
    const [settings, setSettings] = useState<ModSettings | null>(() => {
        const hit = cache.get(serverId);
        return hit?.settings && Date.now() - hit.at < TTL_MS ? hit.settings : null;
    });
    const [loading, setLoading] = useState(!settings);
    const [nonce, setNonce] = useState(0);

    useEffect(() => {
        const h = (ev: Event) => {
            const d = (ev as CustomEvent<{ server_id?: string }>).detail;
            if (!d?.server_id || d.server_id === serverId) { cache.delete(serverId); setNonce(n => n + 1); }
        };
        window.addEventListener(SAFETY_CHANGED_EVENT, h);
        return () => window.removeEventListener(SAFETY_CHANGED_EVENT, h);
    }, [serverId]);

    useEffect(() => {
        if (!token) return;
        let live = true;
        setLoading(true);
        void loadModSettings(serverId, token).then(s => { if (live) { setSettings(s); setLoading(false); } });
        return () => { live = false; };
    }, [serverId, token, nonce]);

    return { settings, loading };
}
