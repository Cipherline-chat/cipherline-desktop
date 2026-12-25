/**
 * Music facts for a music link's preview (2026-12-12, owner: music cards "fully wrapped" in our design, with
 * the SoundCloud waveform and the like). Read by the SENDER while it builds the preview, so the facts travel
 * inside the encrypted message (packages/shared LinkEmbedMusic) and a reader contacts no music service
 * before pressing play.
 *
 *   Spotify, Deezer   the head the preview already read: `music:duration`, `music:release_date`,
 *                     `music:song_count` (measured 2026-12-12, WhatsApp UA).
 *   SoundCloud        the page's `window.__sc_hydration` JSON (one extra read of the same page, the whole
 *                     body this time; ~100 KB), the `sound` or `playlist` entry only: length, plays, likes,
 *                     reposts, genre, release date, the first tracks; then the track's waveform JSON on
 *                     wave.sndcdn.com (exact host, ~7 KB), reduced to 96 values 0-100.
 *
 * Nothing else from those pages is kept (the hydration also carries a geo guess and ids: never read).
 * Pure parsing here; unfurl.ts does the requests. Mirrored by apps/desktop-host/src/embeds/music.rs.
 */
/** packages/shared LinkEmbedMusic (main does not import the shared package; the renderer's sanitizer checks it). */
export interface LinkEmbedMusic {
    duration_s?: number; plays?: number; likes?: number; reposts?: number; genre?: string; released?: string;
    album?: string; tracks?: number; wave?: number[]; list?: { title: string; duration_s?: number }[];
}

export type MusicService = 'spotify' | 'soundcloud' | 'deezer';

const SC_HOSTS = new Set(['soundcloud.com', 'www.soundcloud.com', 'm.soundcloud.com']);

/** The music service a page link belongs to, when it has facts worth reading. */
export function musicServiceOf(href: string): MusicService | null {
    let u: URL;
    try { u = new URL(href); } catch { return null; }
    if (u.protocol !== 'https:') return null;
    const h = u.hostname.toLowerCase();
    const segs = u.pathname.split('/').filter(Boolean);
    if (h === 'open.spotify.com') return 'spotify';
    if (h === 'deezer.com' || h === 'www.deezer.com') return 'deezer';
    if (SC_HOSTS.has(h) && segs.length >= 2) return 'soundcloud';
    return null;
}

export const WAVE_HOST = 'wave.sndcdn.com';
export const WAVE_BARS = 96;

const metaRe = (name: string) => new RegExp(`<meta\\s+[^>]*?(?:name|property)\\s*=\\s*["']${name.replace(/[\\^$.*+?()[\]{}|]/g, '\\$&')}["'][^>]*>`, 'i');
function metaContent(html: string, name: string): string | undefined {
    const tag = metaRe(name).exec(html)?.[0];
    const c = tag && /\bcontent\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(tag);
    return c ? (c[1] ?? c[2]) : undefined;
}
const int = (s: unknown, lo: number, hi: number): number | undefined => {
    const n = typeof s === 'number' ? s : typeof s === 'string' && /^\d{1,13}$/.test(s.trim()) ? Number(s.trim()) : NaN;
    return Number.isInteger(n) && n >= lo && n <= hi ? n : undefined;
};
const day = (s: unknown): string | undefined => {
    const m = typeof s === 'string' ? /^(\d{4})(?:-(\d{2}))?(?:-(\d{2}))?/.exec(s) : null;
    if (!m || m[1] < '1900') return undefined;
    return [m[1], m[2], m[3]].filter(Boolean).join('-');
};
const words = (s: unknown, max: number): string | undefined => {
    if (typeof s !== 'string') return undefined;
    // eslint-disable-next-line no-control-regex -- strips control and bidi characters from page text
    const t = s.replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, ' ').replace(/\s+/g, ' ').trim();
    return t ? t.slice(0, max) : undefined;
};
const tidy = (m: LinkEmbedMusic): LinkEmbedMusic | null => {
    for (const k of Object.keys(m) as (keyof LinkEmbedMusic)[]) if (m[k] === undefined) delete m[k];
    return Object.keys(m).length ? m : null;
};

/** Spotify / Deezer: the `music:*` tags of the head. */
export function musicFactsFromHead(html: string): LinkEmbedMusic | null {
    return tidy({
        duration_s: int(metaContent(html, 'music:duration'), 1, 100 * 3600),
        released: day(metaContent(html, 'music:release_date')),
        tracks: int(metaContent(html, 'music:song_count'), 1, 10000),
    });
}

/** SoundCloud: the `sound` / `playlist` entry of the page's hydration JSON; `waveUrl` to read next. */
export function soundCloudFacts(html: string): { music: LinkEmbedMusic; waveUrl?: string } | null {
    const at = html.indexOf('window.__sc_hydration');
    if (at < 0) return null;
    const start = html.indexOf('[', at);
    const end = html.indexOf('</script>', start);
    if (start < 0 || end < 0 || end - start > 2_000_000) return null;
    let arr: unknown;
    try { arr = JSON.parse(html.slice(start, end).replace(/;\s*$/, '')); } catch { return null; }
    if (!Array.isArray(arr)) return null;
    const entry = arr.find((h) => h && typeof h === 'object' && (h.hydratable === 'sound' || h.hydratable === 'playlist'));
    const d = entry?.data;
    if (!d || typeof d !== 'object') return null;
    const playlist = entry.hydratable === 'playlist';
    const music: LinkEmbedMusic = {
        duration_s: (() => { const ms = int(d.full_duration ?? d.duration, 1000, 100 * 3600 * 1000); return ms ? Math.round(ms / 1000) : undefined; })(),
        plays: playlist ? undefined : int(d.playback_count, 0, 1e12),
        likes: int(d.likes_count, 0, 1e12),
        reposts: int(d.reposts_count, 0, 1e12),
        genre: words(d.genre, 40),
        released: day(d.release_date) ?? day(d.display_date),
        tracks: playlist ? int(d.track_count, 1, 10000) : undefined,
    };
    if (playlist && Array.isArray(d.tracks)) {
        const list = d.tracks.slice(0, 5).map((t: Record<string, unknown>) => {
            const title = words(t?.title, 120);
            const ms = int(t?.full_duration ?? t?.duration, 1000, 100 * 3600 * 1000);
            return title ? { title, ...(ms ? { duration_s: Math.round(ms / 1000) } : {}) } : null;
        }).filter(Boolean) as { title: string; duration_s?: number }[];
        if (list.length) music.list = list;
    }
    let waveUrl: string | undefined;
    if (!playlist && typeof d.waveform_url === 'string') {
        try {
            const w = new URL(d.waveform_url);
            if (w.protocol === 'https:' && w.hostname === WAVE_HOST && /^\/[A-Za-z0-9_-]{4,64}_m\.json$/.test(w.pathname) && !w.search) waveUrl = w.href;
        } catch { /* no waveform */ }
    }
    const m = tidy(music);
    return m || waveUrl ? { music: m ?? {}, ...(waveUrl ? { waveUrl } : {}) } : null;
}

/** SoundCloud's waveform JSON (`{width, height, samples:[…]}`) → WAVE_BARS values 0-100 (each bar the mean of its slice). */
export function waveFromJson(text: string): number[] | null {
    let j: unknown;
    try { j = JSON.parse(text); } catch { return null; }
    const o = j as { height?: unknown; samples?: unknown };
    const height = int(o?.height, 1, 10000);
    const s = o?.samples;
    if (!height || !Array.isArray(s) || s.length < WAVE_BARS || s.length > 100_000 || !s.every((x) => typeof x === 'number' && Number.isFinite(x))) return null;
    const out: number[] = [];
    for (let i = 0; i < WAVE_BARS; i++) {
        const a = Math.floor((i * s.length) / WAVE_BARS), b = Math.floor(((i + 1) * s.length) / WAVE_BARS);
        let sum = 0;
        for (let k = a; k < b; k++) sum += s[k] as number;
        out.push(Math.max(0, Math.min(100, Math.round((sum / (b - a) / height) * 100))));
    }
    return out;
}
