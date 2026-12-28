/**
 * Music links (2026-12-08, owner: "embeds for spotify and soundcloud maybe youtube music and any of the other
 * audio platforms so you can listen to a song within cipherline or at the very least preview it").
 *
 * Pure; never fetches. Like Instagram (players.ts), a music player is built by the READER from the visible
 * link alone: nothing in the message names it, so there is no `packages/shared` change, an older reader keeps
 * the sender's plain picture card, and messages sent before this change get the player too.
 *
 * Each provider's OFFICIAL embed player is framed on its exact origin (MUSIC_FRAME_ORIGINS, mirrored by the
 * CSP frame-src in electron/main.ts; musicLinks.test.ts checks both). The frame is mounted only when the
 * viewer presses play (MusicEmbed.tsx): before that nothing reaches the provider.
 *
 * YouTube Music links (music.youtube.com/watch?v=…) are already YouTube's player (utils/youtubeLink.ts).
 *
 * Bandcamp is the one provider whose player needs an id the link does not carry (the numeric album / track
 * id): main reads it from the page on play (electron/media-embed/bandcamp.ts, `embed:bandcamp-player`).
 *
 * What plays (measured 2026-12-08 in a fresh Chromium profile, no provider sign-in): SoundCloud and Bandcamp
 * play whole tracks; Spotify, Apple Music, Deezer and TIDAL play 30-second previews (a viewer signed in to
 * that service inside the player may get more; the app never shares a session with the frame).
 */

export type MusicProvider = 'spotify' | 'soundcloud' | 'applemusic' | 'bandcamp' | 'deezer' | 'tidal' | 'youtubemusic';

/** What the link points at, as the provider names it. */
export type MusicKind = 'track' | 'album' | 'playlist' | 'artist' | 'episode' | 'show' | 'profile';

export interface MusicRef {
    provider: MusicProvider;
    kind: MusicKind;
    /**
     * The provider's own id / path, validated per provider:
     *   spotify     22-char base62 id
     *   soundcloud  `<user>/<track>[/<s-secret>]`, `<user>/sets/<set>[/<s-secret>]` or `<user>`
     *   applemusic  `<storefront>/<album|playlist|song>/<slug>/<id>[?i=<song id>]` (the embed path)
     *   bandcamp    `<artist>.bandcamp.com/<track|album>/<slug>` (the page; id resolved on play)
     *   deezer      digits
     *   tidal       digits, or a playlist uuid
     *   youtubemusic the 11-char video id (music.youtube.com/watch?v=…; 2026-12-12)
     */
    id: string;
}

/** The only origins a music player frame may have. Mirrors the CSP frame-src (electron/main.ts). */
export const MUSIC_FRAME_ORIGINS: Record<MusicProvider, readonly string[]> = {
    spotify: ['https://open.spotify.com'],
    soundcloud: ['https://w.soundcloud.com'],
    applemusic: ['https://embed.music.apple.com'],
    bandcamp: ['https://bandcamp.com'],
    deezer: ['https://widget.deezer.com'],
    tidal: ['https://embed.tidal.com'],
    // YouTube's own player, as for every YouTube link (utils/youtubeLink.ts youTubeEmbedSrc).
    youtubemusic: ['https://www.youtube-nocookie.com'],
};

export const MUSIC_SITE: Record<MusicProvider, { site: string; host: string; color: string }> = {
    spotify: { site: 'Spotify', host: 'open.spotify.com', color: '#1ed760' },
    soundcloud: { site: 'SoundCloud', host: 'soundcloud.com', color: '#ff5500' },
    applemusic: { site: 'Apple Music', host: 'music.apple.com', color: '#fa2d48' },
    bandcamp: { site: 'Bandcamp', host: 'bandcamp.com', color: '#1da0c3' },
    deezer: { site: 'Deezer', host: 'deezer.com', color: '#a238ff' },
    tidal: { site: 'TIDAL', host: 'tidal.com', color: '#33ffee' },
    youtubemusic: { site: 'YouTube Music', host: 'music.youtube.com', color: '#ff0033' },
};

function parseHttps(raw: unknown): URL | null {
    if (typeof raw !== 'string' || raw.length === 0 || raw.length > 2048) return null;
    let u: URL;
    try { u = new URL(raw); } catch { return null; }
    if (u.protocol !== 'https:' || u.username || u.password || u.port) return null;
    return u;
}
const segsOf = (u: URL) => u.pathname.split('/').filter(Boolean);

const SPOTIFY_ID_RE = /^[A-Za-z0-9]{22}$/;
const SPOTIFY_KINDS = new Set(['track', 'album', 'playlist', 'artist', 'episode', 'show']);

function spotifyRef(u: URL): MusicRef | null {
    if (u.hostname.toLowerCase() !== 'open.spotify.com') return null;
    let s = segsOf(u);
    // `/intl-de/track/<id>` (a localised share link) and `/embed/track/<id>`.
    if (s[0] && /^intl-[a-z]{2}(?:-[a-z]{2})?$/i.test(s[0])) s = s.slice(1);
    if (s[0] === 'embed') s = s.slice(1);
    if (s.length !== 2 || !SPOTIFY_KINDS.has(s[0]) || !SPOTIFY_ID_RE.test(s[1])) return null;
    return { provider: 'spotify', kind: s[0] as MusicKind, id: s[1] };
}

const SC_HOSTS = new Set(['soundcloud.com', 'www.soundcloud.com', 'm.soundcloud.com']);
const SC_NAME_RE = /^[a-z0-9_-]{1,100}$/i;
const SC_SECRET_RE = /^s-[A-Za-z0-9]{4,40}$/;
/** First path segments on soundcloud.com that are app pages, never a user. */
const SC_RESERVED = new Set([
    'discover', 'stream', 'you', 'search', 'upload', 'charts', 'pages', 'terms-of-use', 'settings', 'messages',
    'notifications', 'people', 'tags', 'popular', 'mobile', 'imprint', 'jobs', 'press', 'creators', 'go', 'next',
    'feed', 'logout', 'signin', 'connect', 'premium', 'artists', 'home', 'stations', 'playlists', 'tracks',
    'community-guidelines', 'help', 'apps', 'for', 'business', 'start', 'getstarted', 'gifts',
]);
/** A user's own subpages that are not a track (`/<user>/likes`…). */
const SC_USER_PAGES = new Set(['likes', 'reposts', 'tracks', 'albums', 'popular-tracks', 'followers', 'following', 'comments', 'sets', 'spotlight']);

function soundCloudRef(u: URL): MusicRef | null {
    if (!SC_HOSTS.has(u.hostname.toLowerCase())) return null;
    const s = segsOf(u);
    if (!s[0] || !SC_NAME_RE.test(s[0]) || SC_RESERVED.has(s[0].toLowerCase())) return null;
    const user = s[0].toLowerCase();
    if (s.length === 1) return { provider: 'soundcloud', kind: 'profile', id: user };
    if (s[1] === 'sets') {
        if (!s[2] || !SC_NAME_RE.test(s[2])) return null;
        if (s.length === 3) return { provider: 'soundcloud', kind: 'playlist', id: `${user}/sets/${s[2]}` };
        if (s.length === 4 && SC_SECRET_RE.test(s[3])) return { provider: 'soundcloud', kind: 'playlist', id: `${user}/sets/${s[2]}/${s[3]}` };
        return null;
    }
    if (SC_USER_PAGES.has(s[1].toLowerCase()) || !SC_NAME_RE.test(s[1])) return null;
    if (s.length === 2) return { provider: 'soundcloud', kind: 'track', id: `${user}/${s[1]}` };
    if (s.length === 3 && SC_SECRET_RE.test(s[2])) return { provider: 'soundcloud', kind: 'track', id: `${user}/${s[1]}/${s[2]}` };
    return null;
}

const APPLE_HOSTS = new Set(['music.apple.com', 'embed.music.apple.com', 'geo.music.apple.com']);
const APPLE_SLUG_RE = /^[\p{L}\p{N}%._~-]{1,200}$/u;

function appleRef(u: URL): MusicRef | null {
    if (!APPLE_HOSTS.has(u.hostname.toLowerCase())) return null;
    const s = segsOf(u);
    if (!s[0] || !/^[a-z]{2}$/i.test(s[0])) return null;
    const cc = s[0].toLowerCase();
    const type = s[1];
    // `/<cc>/<type>/<slug>/<id>`; Apple also shares `/<cc>/<type>/<id>` without the slug.
    const [slug, id] = s.length === 4 ? [s[2], s[3]] : s.length === 3 ? ['_', s[2]] : [null, null];
    if (!slug || !id || !APPLE_SLUG_RE.test(slug)) return null;
    let kind: MusicKind;
    if (type === 'album' || type === 'song') {
        if (!/^\d{1,15}$/.test(id)) return null;
        kind = type === 'song' ? 'track' : 'album';
    } else if (type === 'playlist') {
        if (!/^pl\.[A-Za-z0-9-]{6,64}$/.test(id)) return null;
        kind = 'playlist';
    } else return null;
    // An album link with `?i=<song id>` is that song.
    const i = type === 'album' ? u.searchParams.get('i') : null;
    if (i !== null && !/^\d{1,15}$/.test(i)) return null;
    return { provider: 'applemusic', kind: i ? 'track' : kind, id: `${cc}/${type}/${slug}/${id}${i ? `?i=${i}` : ''}` };
}

const BANDCAMP_HOST_RE = /^([a-z0-9][a-z0-9-]{0,62})\.bandcamp\.com$/;
const BANDCAMP_SLUG_RE = /^[a-z0-9-]{1,200}$/i;

function bandcampRef(u: URL): MusicRef | null {
    const m = BANDCAMP_HOST_RE.exec(u.hostname.toLowerCase());
    if (!m || m[1] === 'www' || m[1] === 'daily' || m[1] === 'blog') return null;
    const s = segsOf(u);
    if (s.length !== 2 || (s[0] !== 'track' && s[0] !== 'album') || !BANDCAMP_SLUG_RE.test(s[1])) return null;
    return { provider: 'bandcamp', kind: s[0], id: `${m[1]}.bandcamp.com/${s[0]}/${s[1].toLowerCase()}` };
}

const DEEZER_HOSTS = new Set(['deezer.com', 'www.deezer.com']);
const DEEZER_KINDS = new Set(['track', 'album', 'playlist', 'artist', 'episode', 'show']);

function deezerRef(u: URL): MusicRef | null {
    if (!DEEZER_HOSTS.has(u.hostname.toLowerCase())) return null;
    let s = segsOf(u);
    if (s[0] && /^[a-z]{2}(?:-[a-z]{2})?$/i.test(s[0]) && !DEEZER_KINDS.has(s[0])) s = s.slice(1);
    if (s.length !== 2 || !DEEZER_KINDS.has(s[0]) || !/^\d{1,15}$/.test(s[1])) return null;
    return { provider: 'deezer', kind: s[0] as MusicKind, id: s[1] };
}

const TIDAL_HOSTS = new Set(['tidal.com', 'www.tidal.com', 'listen.tidal.com']);
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function tidalRef(u: URL): MusicRef | null {
    if (!TIDAL_HOSTS.has(u.hostname.toLowerCase())) return null;
    let s = segsOf(u);
    if (s[0] === 'browse') s = s.slice(1);
    // `/album/<id>/track/<id>` is that track.
    if (s.length === 4 && s[0] === 'album' && s[2] === 'track') s = s.slice(2);
    // `/album/thriller/1781800` (a slug before the id) is shared too.
    if (s.length === 3 && (s[0] === 'album' || s[0] === 'track')) s = [s[0], s[2]];
    if (s.length !== 2) return null;
    if ((s[0] === 'track' || s[0] === 'album') && /^\d{1,15}$/.test(s[1])) return { provider: 'tidal', kind: s[0], id: s[1] };
    if (s[0] === 'playlist' && UUID_RE.test(s[1])) return { provider: 'tidal', kind: 'playlist', id: s[1].toLowerCase() };
    return null;
}

const YT_ID_RE = /^[A-Za-z0-9_-]{11}$/;

/** music.youtube.com/watch?v=<id> (2026-12-12: a music card, not the video player). */
function youTubeMusicRef(u: URL): MusicRef | null {
    if (u.hostname.toLowerCase() !== 'music.youtube.com' || u.pathname !== '/watch') return null;
    const v = u.searchParams.get('v');
    return v && YT_ID_RE.test(v) ? { provider: 'youtubemusic', kind: 'track', id: v } : null;
}

/** A music link the app can play, or null. Short share links (spotify.link, on.soundcloud.com…) are not: their target is unknown without a request. */
export function musicRefOf(raw: unknown): MusicRef | null {
    const u = parseHttps(raw);
    if (!u) return null;
    return spotifyRef(u) ?? soundCloudRef(u) ?? appleRef(u) ?? bandcampRef(u) ?? deezerRef(u) ?? tidalRef(u) ?? youTubeMusicRef(u);
}

/** Bandcamp's numeric id for the page's album / track, as main reads it on play. */
export interface BandcampPlayerId { kind: 'album' | 'track'; id: string }

/** Whether the provider's player is a compact one-row player (a single track) or a tall list. */
export function musicFrameHeight(ref: MusicRef): number {
    const single = ref.kind === 'track' || ref.kind === 'episode';
    switch (ref.provider) {
        // Inside our card (2026-12-09) the card carries the cover, title and artist, so a single track uses
        // the services' compact players: Spotify's 80 px bar, SoundCloud's mini player.
        case 'spotify': return single ? 80 : 352;
        //   For a single SoundCloud track, its 20 px mini player (play button, waveform, its logo): our card shows
        //   the cover, title, "Playing" and the time, so the big white classic player only repeated them. Tried
        //   2026-12-09 against the 166 px classic, a 120 px classic and the artwork "visual" player.
        case 'soundcloud': return single ? 20 : 400;
        case 'applemusic': return single ? 175 : 450;
        // No artwork (the card shows it), no track list: one row whatever it is (an album plays through).
        case 'bandcamp': return 120;
        case 'deezer': return single ? 152 : 300;
        case 'tidal': return single ? 120 : 400;
        // YouTube's minimum player (its rules: at least 200 × 200, visible), in the card's cover square.
        case 'youtubemusic': return 200;
    }
}

const enc = encodeURIComponent;

/**
 * The provider's own player URL for a music link, built here from the reader's parse; null when it cannot
 * be (a Bandcamp page whose id main has not read, a malformed id). `scheme` follows the app's theme where
 * the player has one.
 */
export function musicFrameSrc(
    ref: MusicRef,
    opts: { scheme?: 'dark' | 'light'; bandcamp?: BandcampPlayerId | null; accent?: string | null; origin?: string } = {},
): string | null {
    const dark = opts.scheme !== 'light';
    let src: string;
    switch (ref.provider) {
        case 'spotify':
            if (!SPOTIFY_ID_RE.test(ref.id) || !SPOTIFY_KINDS.has(ref.kind)) return null;
            src = `https://open.spotify.com/embed/${ref.kind}/${ref.id}?theme=${dark ? '0' : '1'}`;
            break;
        case 'soundcloud': {
            const parts = ref.id.split('/');
            if (parts.length < 1 || parts.length > 4 || !parts.every((p) => SC_NAME_RE.test(p))) return null;
            const q = new URLSearchParams({
                url: `https://soundcloud.com/${ref.id}`,
                auto_play: 'true', visual: 'false', show_comments: 'false', hide_related: 'true',
                show_reposts: 'false', show_teaser: 'false', show_artwork: 'false',
                // The play button and the played part of the waveform in the app's accent (the card shows the cover).
                color: opts.accent && /^#[0-9a-f]{6}$/i.test(opts.accent) ? opts.accent.toLowerCase() : '#ff5500',
            });
            src = `https://w.soundcloud.com/player/?${q}`;
            break;
        }
        case 'applemusic': {
            const m = /^([a-z]{2})\/(album|playlist|song)\/([^/?#]+)\/([A-Za-z0-9.-]+)(?:\?i=(\d{1,15}))?$/.exec(ref.id);
            if (!m) return null;
            const q = new URLSearchParams({ theme: dark ? 'dark' : 'light' });
            if (m[5]) q.set('i', m[5]);
            src = `https://embed.music.apple.com/${m[1]}/${m[2]}/${m[3] === '_' ? 'x' : enc(decodeSafe(m[3]))}/${m[4]}?${q}`;
            break;
        }
        case 'bandcamp': {
            const b = opts.bandcamp;
            if (!b || (b.kind !== 'album' && b.kind !== 'track') || !/^\d{1,15}$/.test(b.id)) return null;
            const [bg, link] = dark ? ['333333', '0f91ff'] : ['ffffff', '0687f5'];
            src = `https://bandcamp.com/EmbeddedPlayer/v=2/${b.kind}=${b.id}/size=large/bgcol=${bg}/linkcol=${link}/tracklist=false/artwork=none/transparent=true/`;
            break;
        }
        case 'deezer':
            if (!/^\d{1,15}$/.test(ref.id) || !DEEZER_KINDS.has(ref.kind)) return null;
            src = `https://widget.deezer.com/widget/${dark ? 'dark' : 'light'}/${ref.kind}/${ref.id}?autoplay=true`;
            break;
        case 'tidal': {
            const plural = ref.kind === 'track' ? 'tracks' : ref.kind === 'album' ? 'albums' : ref.kind === 'playlist' ? 'playlists' : null;
            if (!plural || !(/^\d{1,15}$/.test(ref.id) || (ref.kind === 'playlist' && UUID_RE.test(ref.id)))) return null;
            src = `https://embed.tidal.com/${plural}/${ref.id}`;
            break;
        }
        case 'youtubemusic': {
            if (!YT_ID_RE.test(ref.id) || !opts.origin) return null;
            const q = new URLSearchParams({ autoplay: '1', origin: opts.origin, rel: '0', playsinline: '1' });
            src = `https://www.youtube-nocookie.com/embed/${ref.id}?${q}`;
            break;
        }
        default:
            return null;
    }
    // Defence in depth: whatever was built must sit on that provider's own player origin.
    try {
        return MUSIC_FRAME_ORIGINS[ref.provider].includes(new URL(src).origin) ? src : null;
    } catch {
        return null;
    }
}

function decodeSafe(s: string): string {
    try { return decodeURIComponent(s); } catch { return s; }
}

/** "track" → "Spotify track", for a card with no sender preview. */
export function musicNoun(ref: MusicRef): string {
    const site = MUSIC_SITE[ref.provider].site;
    const word: Record<MusicKind, string> = {
        track: ref.provider === 'applemusic' || ref.provider === 'deezer' || ref.provider === 'youtubemusic' ? 'song' : 'track',
        album: 'album', playlist: 'playlist', artist: 'artist', episode: 'episode', show: 'podcast', profile: 'profile',
    };
    return `${site} ${word[ref.kind]}`;
}

/** Apple's `/<cc>/album/<slug>/<id>`, SoundCloud's `<user>/<track>`: the words a link alone gives, for a card with no sender preview. */
export function musicTitleFromLink(ref: MusicRef): { title?: string; author?: string } {
    const words = (slug: string) => decodeSafe(slug).replace(/[-_]+/g, ' ').trim();
    if (ref.provider === 'soundcloud') {
        const [user, a, b] = ref.id.split('/');
        const name = a === 'sets' ? b : a;
        return { ...(name ? { title: words(name) } : {}), author: words(user) };
    }
    if (ref.provider === 'applemusic') {
        const slug = ref.id.split('/')[2];
        return slug && slug !== '_' ? { title: words(slug) } : {};
    }
    if (ref.provider === 'bandcamp') {
        const [host, , slug] = ref.id.split('/');
        return { title: words(slug), author: words(host.replace(/\.bandcamp\.com$/, '')) };
    }
    return {};
}

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', '#39': "'" };

/** A page description as plain words: SoundCloud's og:description carries HTML and entities. */
export function plainMusicText(t: string | undefined): string | undefined {
    if (!t) return undefined;
    const out = t
        .replace(/<[^>]{0,500}>/g, ' ')
        .replace(/&(#\d{1,7}|#x[0-9a-f]{1,6}|[a-z]{2,8}|#39);/gi, (all, e: string) => {
            const k = e.toLowerCase();
            if (ENTITIES[k]) return ENTITIES[k];
            const cp = k.startsWith('#x') ? parseInt(k.slice(2), 16) : k.startsWith('#') ? parseInt(k.slice(1), 10) : NaN;
            return Number.isFinite(cp) && cp > 31 && cp <= 0x10ffff ? String.fromCodePoint(cp) : all;
        })
        .replace(/\s+/g, ' ')
        .trim();
    return out || undefined;
}

/**
 * The sender's page title and description → the card's title and artist line. Each service words its page
 * differently (measured 2026-12-08):
 *   Spotify track    "Never Gonna Give You Up" · "Rick Astley · Whenever You Need Somebody · Song · 1987"
 *   Spotify album    "Listen to Whenever You Need Somebody - Album by Rick Astley | Spotify" · "Rick Astley · Album · 1987 · 10 songs"
 *   Apple Music      "3 Originals by Rick Astley on Apple Music" · "Album · 2002 · 31 Songs"
 *   Bandcamp         "Minecraft - Volume Alpha, by C418" · "24 track album"
 *   Deezer           "Harder, Better, Faster, Stronger" · "Daft Punk - song - 2001"
 *   TIDAL            "Michael Jackson - Billie Jean" · "Listen to Billie Jean on TIDAL"
 *   SoundCloud       "Flickermood" · the uploader's own words (HTML)
 */
export function musicCardText(ref: MusicRef, title: string | undefined, description: string | undefined): { title?: string; subtitle?: string } {
    let t = plainMusicText(title);
    let d = plainMusicText(description);
    if (ref.provider === 'spotify' && t) {
        const m = /^Listen to (.+?) - (?:Album|Single|EP|Playlist|Podcast|Compilation)(?: by (.+?))? \| Spotify$/.exec(t);
        if (m) t = m[1];
        t = t.replace(/ \| Spotify$/, '');
    }
    if (ref.provider === 'applemusic' && t) {
        t = t.replace(/ on Apple\s?Music$/, '');
        const m = /^(.+) by ([^]+)$/.exec(t);
        if (m && ref.kind !== 'playlist') { t = m[1]; d = d ? `${m[2]} · ${d}` : m[2]; }
    }
    if (ref.provider === 'bandcamp' && t) {
        const m = /^(.+), by (.+)$/.exec(t);
        if (m) { t = m[1]; d = d ? `${m[2]} · ${d}` : m[2]; }
    }
    if (ref.provider === 'deezer' && d) d = d.replace(/ - /g, ' · ');
    if (ref.provider === 'youtubemusic' && d) {
        // The sender's `author` is the channel: "Rick Astley - Topic", "RickAstleyVEVO".
        d = d.replace(/\s+-\s+Topic$/, '').replace(/VEVO$/, '').trim() || undefined;
    }
    if (ref.provider === 'tidal') {
        if (d && /^Listen to .+ on TIDAL$/.test(d)) d = undefined;
        const m = t ? /^(.+?) - (.+)$/.exec(t) : null;
        if (m) { t = m[2]; d = d ? `${m[1]} · ${d}` : m[1]; }
    }
    return { ...(t ? { title: t } : {}), ...(d ? { subtitle: d } : {}) };
}

/**
 * What a service's own player says about its playback, read from the messages it posts to the page
 * (2026-12-09), so our card can show "playing", the time and a progress line. Display only: nothing here
 * controls the player, and a message is read only when it comes from our own frame on that service's player
 * origin (MusicEmbed checks `event.source` and `event.origin` before calling this). Numbers are checked and
 * clamped; anything else is ignored.
 *   - Spotify posts `{type:'playback_update', payload:{isPaused, position, duration}}` (ms) by itself.
 *   - SoundCloud's widget answers only what it is asked (its documented Widget API): on `ready` we subscribe
 *     to play / pause / finish / playProgress and ask for the duration (`soundcloudSubscribe`).
 */
export interface PlayerState { playing?: boolean; pos?: number; dur?: number; ready?: boolean; /** SoundCloud set: the track playing (0-based). */ index?: number }

const secs = (ms: unknown): number | undefined =>
    typeof ms === 'number' && Number.isFinite(ms) && ms >= 0 && ms < 24 * 3600 * 1000 ? ms / 1000 : undefined;

export function readPlayerMessage(provider: MusicRef['provider'], data: unknown): PlayerState | null {
    let d: unknown = data;
    if (typeof d === 'string') {
        if (d.length > 4000) return null;
        try { d = JSON.parse(d); } catch { return null; }
    }
    if (!d || typeof d !== 'object') return null;
    const o = d as Record<string, unknown>;
    if (provider === 'spotify') {
        const p = (o.payload && typeof o.payload === 'object' ? o.payload : {}) as Record<string, unknown>;
        if (o.type === 'ready') return { ready: true };
        if (o.type === 'playback_started') return { playing: true };
        if (o.type !== 'playback_update' || typeof p.isPaused !== 'boolean') return null;
        return { playing: !p.isPaused, pos: secs(p.position), dur: secs(p.duration) };
    }
    if (provider === 'soundcloud') {
        const v = (o.value && typeof o.value === 'object' ? o.value : {}) as Record<string, unknown>;
        switch (o.method) {
            case 'ready': return { ready: true };
            case 'play': return { playing: true };
            case 'pause': case 'finish': return { playing: false };
            // Position only: SoundCloud also sends this after a seek while paused (measured 2026-12-12), so it
            // must not flip the button to Pause. play / pause / finish and isPaused carry the state.
            case 'playProgress': return { pos: secs(v.currentPosition) };
            case 'isPaused': return typeof o.value === 'boolean' ? { playing: !o.value } : null;
            case 'getDuration': return { dur: secs(o.value) };
            case 'getCurrentSoundIndex': return typeof o.value === 'number' && Number.isInteger(o.value) && o.value >= 0 && o.value < 10000 ? { index: o.value } : null;
            default: return null;
        }
    }
    return null;
}

/** The SoundCloud Widget API messages that ask its player to report playback to us (sent on its `ready`). */
export const SOUNDCLOUD_SUBSCRIBE: readonly string[] = [
    ...['play', 'pause', 'finish', 'playProgress'].map((value) => JSON.stringify({ method: 'addEventListener', value })),
    JSON.stringify({ method: 'getDuration' }),
    JSON.stringify({ method: 'isPaused' }), // in case it started before we listened
];

/**
 * Our own controls for SoundCloud's player (2026-12-12): its documented Widget API commands, sent only to
 * our frame on w.soundcloud.com. SoundCloud's API guidance allows a custom player when the sound is
 * credited to its uploader with a link back and SoundCloud's mark (MusicEmbed's credit line).
 */
export type SoundCloudCommand = { method: 'play' | 'pause' | 'getDuration' | 'getCurrentSoundIndex' } | { method: 'seekTo'; ms: number } | { method: 'skip'; index: number };
export function soundCloudCommand(c: SoundCloudCommand): string {
    if (c.method === 'seekTo') return JSON.stringify({ method: 'seekTo', value: Math.max(0, Math.round(c.ms)) });
    if (c.method === 'skip') return JSON.stringify({ method: 'skip', value: Math.max(0, Math.floor(c.index)) });
    return JSON.stringify({ method: c.method });
}

/** 0:07, 3:33, 1:02:05 */
export function formatPlayTime(s: number): string {
    const t = Math.max(0, Math.floor(s));
    const h = Math.floor(t / 3600), m = Math.floor((t % 3600) / 60), sec = t % 60;
    const mm = h ? String(m).padStart(2, '0') : String(m);
    return `${h ? `${h}:` : ''}${mm}:${String(sec).padStart(2, '0')}`;
}

/** The waveform's bars: `count` values 0-1 from the sender's 0-100 outline, stretched so quiet and loud parts differ. */

export function waveBars(wave: readonly number[], count: number): number[] {
    const lo = Math.min(...wave), hi = Math.max(...wave);
    const span = hi - lo;
    return Array.from({ length: count }, (_, i) => {
        const v = wave[Math.min(wave.length - 1, Math.floor((i * wave.length) / count))];
        return span < 4 ? 0.6 : 0.14 + 0.86 * Math.pow((v - lo) / span, 2.2);
    });
}
