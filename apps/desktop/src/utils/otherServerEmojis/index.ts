/**
 * Custom emojis from EVERY server this person is in, for the emoji picker's
 * "Other servers" sections (owner 2026-12-12: use any server's emojis
 * anywhere - other servers, DMs, groups).
 *
 * The lists land in the same session cache as the open server's list
 * (emojiListCache), so a server that is open AND listed here is one list.
 *
 * One read: GET /v1/emojis (every server, grouped; its own small bucket on the
 * API, like GET /v1/stickers). An API that predates that route answers 404;
 * then each server's own list (GET /v1/servers/:id/emojis) is fetched instead,
 * a few at a time, once per session - the same reads a person opening each
 * server makes anyway.
 *
 * Loaded once shortly after launch, when the app is idle
 * (usePrefetchOtherServerEmojis), and again on picker open when stale: never
 * on a timer. `server:emojis_updated` marks it stale (useRealtime).
 */
import axios from 'axios';
import { apiUrl } from '../apiPath';
import { emojiListCache } from '../emojiListCache';
import { prefetchServerEmojis } from '../serverEmojiLoader';
import { hiddenEmojiServers } from './hidden';
import { refreshServerEmojis, type ServerEmoji } from '../../hooks/useServerEmojis';

/** Refetch on open once older than this, even with no update event. */
export const OTHER_SERVER_EMOJIS_TTL_MS = 10 * 60_000;
const FALLBACK_CONCURRENCY = 3;

let loadedAt = 0;
let inflight: Promise<void> | null = null;
/** false once the API answered 404: this API has no index, use per-server reads. */
let indexRoute = true;

export function markOtherServerEmojisStale(): void { loadedAt = 0; }
export function resetOtherServerEmojis(): void { loadedAt = 0; inflight = null; indexRoute = true; }
export const otherServerEmojisLoadedAt = () => loadedAt;

function validRow(e: unknown): e is ServerEmoji {
    if (!e || typeof e !== 'object') return false;
    const r = e as Record<string, unknown>;
    return typeof r.emoji_id === 'string' && typeof r.server_id === 'string' && typeof r.name === 'string'
        && typeof r.attachment_id === 'string' && typeof r.key_b64 === 'string' && typeof r.nonce_b64 === 'string';
}

/** Pure: GET /v1/emojis's body -> server id -> its rows (malformed entries dropped). */
export function parseEmojiIndex(body: unknown): Map<string, ServerEmoji[]> {
    const out = new Map<string, ServerEmoji[]>();
    const servers = (body as { servers?: unknown } | null)?.servers;
    if (!Array.isArray(servers)) return out;
    for (const s of servers) {
        if (!s || typeof s !== 'object') continue;
        const { server_id, emojis } = s as { server_id?: unknown; emojis?: unknown };
        if (typeof server_id !== 'string' || !Array.isArray(emojis)) continue;
        out.set(server_id, emojis.filter(validRow).filter(e => e.server_id === server_id));
    }
    return out;
}

async function loadAll(token: string, serverIds: readonly string[]): Promise<void> {
    if (indexRoute) {
        try {
            const res = await axios.get(apiUrl`/emojis`, { headers: { Authorization: `Bearer ${token}` } });
            const byServer = parseEmojiIndex(res.data);
            // A server we are in that came back without emojis has none (or none left).
            for (const id of serverIds) if (!byServer.has(id)) byServer.set(id, []);
            const hidden = new Set(hiddenEmojiServers());
            for (const [id, list] of byServer) {
                emojiListCache.set(id, list);
                // Images too, in the background, so the picker has them when it
                // opens (disk-cached ones cost no request; hidden servers none).
                if (!hidden.has(id)) prefetchServerEmojis(id, list, token);
            }
            return;
        } catch (err) {
            if (!(axios.isAxiosError(err) && err.response?.status === 404)) throw err;
            indexRoute = false;
        }
    }
    // Older API: one list per server we do not hold yet, a few at a time.
    const todo = serverIds.filter(id => !emojiListCache.has(id));
    let next = 0;
    const worker = async () => {
        while (next < todo.length) {
            const id = todo[next++];
            try { await refreshServerEmojis(id, token); } catch { /* that server stays unlisted this round */ }
        }
    };
    await Promise.all(Array.from({ length: Math.min(FALLBACK_CONCURRENCY, todo.length) }, worker));
}

/**
 * Make sure every listed server's emoji list is in the cache. Resolves when
 * done (never rejects); concurrent callers share one load.
 */
export function ensureOtherServerEmojis(token: string | null, serverIds: readonly string[], now = Date.now()): Promise<void> {
    if (!token || serverIds.length === 0) return Promise.resolve();
    if (loadedAt && now - loadedAt < OTHER_SERVER_EMOJIS_TTL_MS && serverIds.every(id => emojiListCache.has(id))) return Promise.resolve();
    if (inflight) return inflight;
    inflight = loadAll(token, serverIds)
        .then(() => { loadedAt = Date.now(); })
        .catch(() => { /* network blip: what the cache holds stays; the next open asks again */ })
        .finally(() => { inflight = null; });
    return inflight;
}
