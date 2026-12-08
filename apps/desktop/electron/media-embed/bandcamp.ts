/**
 * Bandcamp's player needs the album's / track's numeric id, which a Bandcamp link does not carry
 * (2026-12-08, music embeds). The page names it in its player meta tags (`og:video` / `twitter:player`
 * = `https://bandcamp.com/EmbeddedPlayer/v=2/track=890894942/...`, measured live with the link-preview
 * UA). Main reads it ON PLAY only (the viewer pressed play on a Bandcamp card, so the next thing to reach
 * Bandcamp is its player anyway), from `<artist>.bandcamp.com` only, and hands the renderer two checked
 * values, never the page. The renderer builds the player URL itself (src/utils/linkEmbeds/musicLinks.ts).
 */
import { fetchTextPinned, EMBED_PREVIEW_UA, type FetchDeps } from './pinned-fetch';

export const BANDCAMP_PLAYER_CHANNEL = 'embed:bandcamp-player';

export interface BandcampPlayerId { kind: 'album' | 'track'; id: string }

const HOST_RE = /^([a-z0-9][a-z0-9-]{0,62})\.bandcamp\.com$/;
const SLUG_RE = /^[a-z0-9-]{1,200}$/i;
const PAGE_TIMEOUT_MS = 6000;
const PAGE_MAX_BYTES = 768 * 1024;
const CACHE_TTL_MS = 60 * 60_000;
const CACHE_MAX = 64;

/** `https://<artist>.bandcamp.com/<album|track>/<slug>` → its canonical URL, or null. */
export function bandcampPageUrl(raw: unknown): string | null {
    if (typeof raw !== 'string' || raw.length > 2048) return null;
    let u: URL;
    try { u = new URL(raw); } catch { return null; }
    if (u.protocol !== 'https:' || u.username || u.password || u.port) return null;
    const m = HOST_RE.exec(u.hostname.toLowerCase());
    if (!m || m[1] === 'www' || m[1] === 'daily' || m[1] === 'blog') return null;
    const s = u.pathname.split('/').filter(Boolean);
    if (s.length !== 2 || (s[0] !== 'track' && s[0] !== 'album') || !SLUG_RE.test(s[1])) return null;
    return `https://${m[1]}.bandcamp.com/${s[0]}/${s[1].toLowerCase()}`;
}

/**
 * The player id a Bandcamp page names, from its meta tags only (og:video, og:video:secure_url,
 * twitter:player); the kind must be the page's own (a track page names `track=`). Null otherwise.
 */
export function parseBandcampPlayerId(html: string, pageKind: 'album' | 'track'): BandcampPlayerId | null {
    const head = html.slice(0, 256 * 1024);
    const metas = head.match(/<meta\b[^>]{0,600}>/gi) ?? [];
    for (const tag of metas) {
        if (!/(?:property|name)\s*=\s*["'](?:og:video(?::secure_url|:url)?|twitter:player)["']/i.test(tag)) continue;
        const content = /content\s*=\s*["']([^"']{1,600})["']/i.exec(tag)?.[1];
        if (!content) continue;
        const m = /^https:\/\/bandcamp\.com\/EmbeddedPlayer\/(?:v=2\/)?(album|track)=(\d{1,15})\//.exec(content);
        if (m && m[1] === pageKind) return { kind: m[1], id: m[2] };
    }
    return null;
}

export function createBandcampResolver(deps: { fetchDeps?: FetchDeps; now?: () => number } = {}) {
    const cache = new Map<string, { at: number; value: BandcampPlayerId | null }>();
    const inflight = new Map<string, Promise<BandcampPlayerId | null>>();
    const now = deps.now ?? Date.now;
    return async (raw: unknown): Promise<BandcampPlayerId | null> => {
        const page = bandcampPageUrl(raw);
        if (!page) return null;
        const hit = cache.get(page);
        if (hit && now() - hit.at < CACHE_TTL_MS) return hit.value;
        const running = inflight.get(page);
        if (running) return running;
        const kind = page.includes('.bandcamp.com/track/') ? 'track' : 'album';
        const host = new URL(page).hostname;
        const run = (async () => {
            try {
                const { text } = await fetchTextPinned(page, {
                    accept: 'text/html',
                    allowedTypes: ['text/html'],
                    maxBytes: PAGE_MAX_BYTES,
                    timeoutMs: PAGE_TIMEOUT_MS,
                    maxRedirects: 2,
                    truncate: true,
                    // The artist's own subdomain only, on every hop (a custom-domain page is not read).
                    hostAllowed: (h) => h.toLowerCase() === host,
                    userAgent: EMBED_PREVIEW_UA,
                    htmlHead: true,
                }, deps.fetchDeps);
                const value = parseBandcampPlayerId(text, kind);
                if (value) {
                    if (cache.size >= CACHE_MAX) cache.delete(cache.keys().next().value as string);
                    cache.set(page, { at: now(), value });
                }
                return value;
            } catch {
                return null;
            } finally {
                inflight.delete(page);
            }
        })();
        inflight.set(page, run);
        return run;
    };
}
