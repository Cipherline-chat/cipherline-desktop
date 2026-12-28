/**
 * The video key an app and its host pass as `video_id` (contract §9.2): one string for every site the media slot plays.
 * A YouTube video is its bare 11-character id, as it has always been; every other site is `<site>:<ref>`. Plain functions,
 * no platform APIs: the host, the Watch Party bundle and the phones' copy of these rules must agree exactly.
 */
import { YOUTUBE_ID_RE } from './ids';

export const MEDIA_PROVIDERS = ['youtube', 'twitch', 'vimeo', 'soundcloud', 'streamable', 'tiktok'] as const;
export type MediaProvider = typeof MEDIA_PROVIDERS[number];
export const MEDIA_PROVIDER_NAMES: Record<MediaProvider, string> = {
    youtube: 'YouTube', twitch: 'Twitch', vimeo: 'Vimeo', soundcloud: 'SoundCloud', streamable: 'Streamable', tiktok: 'TikTok',
};

/** `app.ready`'s feature name: this host plays the other sites, not only YouTube. */
export const MEDIA_PROVIDERS_FEATURE = 'media.providers';
/** Feature word: `media.youtube.load` takes `play: false` (load the video and wait). */
export const MEDIA_CUE_FEATURE = 'media.youtube.cue';

const OTHER = [
    'twitch:v[0-9]{1,12}',
    'twitch:live:[a-z0-9_]{2,25}',
    'vimeo:[0-9]{4,12}(?:/[0-9a-f]{6,16})?',
    'soundcloud:[a-z0-9_-]{1,64}/[a-z0-9_-]{1,120}',
    'streamable:[a-z0-9]{3,12}',
    'tiktok:[0-9]{10,22}',
].join('|');
export const MEDIA_KEY_RE = new RegExp(`^(?:[A-Za-z0-9_-]{11}|${OTHER})$`);

export const isMediaKey = (v: unknown): v is string => typeof v === 'string' && v.length <= 200 && MEDIA_KEY_RE.test(v);

export interface MediaRef {
    provider: MediaProvider;
    /** What follows the site's prefix: the id, `v<n>` / `live:<channel>` for Twitch, `<user>/<track>` for SoundCloud. */
    ref: string;
}

export function mediaRefOf(key: string): MediaRef | null {
    if (!isMediaKey(key)) return null;
    if (YOUTUBE_ID_RE.test(key)) return { provider: 'youtube', ref: key };
    const i = key.indexOf(':');
    return { provider: key.slice(0, i) as MediaProvider, ref: key.slice(i + 1) };
}

/** A live stream: nothing to scrub, no position to keep in step. */
export const isLiveKey = (key: string): boolean => key.startsWith('twitch:live:');

/** The video's own page: what its title is read from. */
export function mediaPageUrl(key: string): string | null {
    const r = mediaRefOf(key);
    if (!r) return null;
    switch (r.provider) {
        case 'youtube': return `https://www.youtube.com/watch?v=${r.ref}`;
        case 'twitch': return r.ref.startsWith('live:') ? `https://www.twitch.tv/${r.ref.slice(5)}` : `https://www.twitch.tv/videos/${r.ref.slice(1)}`;
        case 'vimeo': return `https://vimeo.com/${r.ref}`;
        case 'soundcloud': return `https://soundcloud.com/${r.ref}`;
        case 'streamable': return `https://streamable.com/${r.ref}`;
        // TikTok's page wants a user name in the path; `@_` is answered by the right video.
        case 'tiktok': return `https://www.tiktok.com/@_/video/${r.ref}`;
    }
}

// ── Pasted links ────────────────────────────────────────────────────────────────────────────────

export interface PastedMedia { video_id: string; start: number }
/** `clip`: Twitch clips have no way to be played in step. `short_link`: it names no video until the site is asked. */
export type PasteProblem = 'not_a_link' | 'twitch_clip' | 'short_link' | 'soundcloud_set';
export type PasteResult = { ok: true; media: PastedMedia } | { ok: false; problem: PasteProblem };

const MAX_START_S = 48 * 3600;

/** `90`, `1h2m3s`, `1:02:03` → seconds; anything else is 0. */
export function parseTime(raw: string | null | undefined): number {
    if (!raw) return 0;
    const v = raw.trim().toLowerCase();
    let s = 0;
    if (/^\d{1,6}$/.test(v)) s = Number(v);
    else if (/^\d{1,3}(?::[0-5]?\d){1,2}$/.test(v)) s = v.split(':').reduce((n, p) => n * 60 + Number(p), 0);
    else {
        const m = /^(?:(\d{1,3})h)?(?:(\d{1,4})m)?(?:(\d{1,6})s)?$/.exec(v);
        if (!m || (!m[1] && !m[2] && !m[3])) return 0;
        s = Number(m[1] ?? 0) * 3600 + Number(m[2] ?? 0) * 60 + Number(m[3] ?? 0);
    }
    return Number.isFinite(s) && s > 0 && s <= MAX_START_S ? Math.floor(s) : 0;
}

const YT_HOSTS = new Set(['youtube.com', 'www.youtube.com', 'm.youtube.com', 'music.youtube.com']);
/** First path parts on twitch.tv that are pages, not channels. */
const TWITCH_PAGES = new Set(['videos', 'directory', 'settings', 'subscriptions', 'inventory', 'wallet', 'drops', 'downloads', 'jobs', 'turbo', 'store', 'friends', 'following', 'search', 'popout', 'moderator', 'p', 'u', 'prime', 'bits', 'team']);
const SC_NOT_USER = new Set(['discover', 'search', 'stream', 'upload', 'you', 'pages', 'settings', 'messages', 'charts', 'tags', 'people', 'signin', 'logout', 'mobile', 'imprint', 'terms-of-use', 'stations']);
const SC_NOT_TRACK = new Set(['likes', 'reposts', 'tracks', 'albums', 'sets', 'followers', 'following', 'popular-tracks', 'comments', 'spotlight']);

export function parseMediaLink(input: string): PasteResult {
    const no = (problem: PasteProblem): PasteResult => ({ ok: false, problem });
    const yes = (video_id: string, start = 0): PasteResult => (isMediaKey(video_id) ? { ok: true, media: { video_id, start } } : no('not_a_link'));
    const raw = input.trim();
    if (!raw || raw.length > 2048) return no('not_a_link');
    if (YOUTUBE_ID_RE.test(raw)) return yes(raw);
    let u: URL;
    try { u = new URL(/^[a-z]+:\/\//i.test(raw) ? raw : `https://${raw}`); } catch { return no('not_a_link'); }
    if ((u.protocol !== 'https:' && u.protocol !== 'http:') || u.username || u.password) return no('not_a_link');
    const host = u.hostname.toLowerCase().replace(/^www\./, '');
    const segs = u.pathname.split('/').filter(Boolean);
    const hashT = new URLSearchParams(u.hash.replace(/^#/, '')).get('t');
    const t = () => parseTime(u.searchParams.get('t') ?? u.searchParams.get('start') ?? hashT);

    if (host === 'youtu.be' || YT_HOSTS.has(u.hostname.toLowerCase())) {
        let id: string | null | undefined = null;
        if (host === 'youtu.be') id = segs[0];
        else if (segs[0] === 'watch') id = u.searchParams.get('v');
        else if (segs[0] === 'embed' || segs[0] === 'shorts' || segs[0] === 'live') id = segs[1];
        return id && YOUTUBE_ID_RE.test(id) ? yes(id, t()) : no('not_a_link');
    }
    if (host === 'clips.twitch.tv') return no('twitch_clip');
    if (host === 'twitch.tv' || host === 'm.twitch.tv') {
        if (segs[1] === 'clip') return no('twitch_clip');
        const vod = segs[0] === 'videos' ? segs[1] : segs[1] === 'video' || segs[1] === 'v' ? segs[2] : null;
        if (vod && /^\d+$/.test(vod)) return yes(`twitch:v${vod}`, t());
        if (segs.length === 1 && !TWITCH_PAGES.has(segs[0].toLowerCase())) return yes(`twitch:live:${segs[0].toLowerCase()}`);
        return no('not_a_link');
    }
    if (host === 'vimeo.com' || host === 'player.vimeo.com') {
        let id: string | undefined, hash: string | null | undefined;
        if (host === 'player.vimeo.com') { if (segs[0] === 'video') id = segs[1]; hash = u.searchParams.get('h'); }
        else if (segs[0] === 'channels') id = segs[2];
        else if (segs[0] === 'groups' && segs[2] === 'videos') id = segs[3];
        else { id = segs[0]; hash = segs[1]; }
        if (!id || !/^\d+$/.test(id)) return no('not_a_link');
        return yes(hash && /^[0-9a-f]{6,16}$/.test(hash) ? `vimeo:${id}/${hash}` : `vimeo:${id}`, t());
    }
    if (host === 'on.soundcloud.com' || host === 'snd.sc') return no('short_link');
    if (host === 'soundcloud.com' || host === 'm.soundcloud.com') {
        if (segs[1] === 'sets') return no('soundcloud_set');
        if (segs.length !== 2 || SC_NOT_USER.has(segs[0].toLowerCase()) || SC_NOT_TRACK.has(segs[1].toLowerCase())) return no('not_a_link');
        return yes(`soundcloud:${segs[0].toLowerCase()}/${segs[1].toLowerCase()}`, t());
    }
    if (host === 'streamable.com') {
        const id = segs[0] === 'e' || segs[0] === 'o' ? segs[1] : segs.length === 1 ? segs[0] : undefined;
        return id ? yes(`streamable:${id.toLowerCase()}`, t()) : no('not_a_link');
    }
    if (host === 'vm.tiktok.com' || host === 'vt.tiktok.com') return no('short_link');
    if (host === 'tiktok.com' || host === 'm.tiktok.com') {
        if (segs[0] === 't') return no('short_link');
        const id = segs[1] === 'video' ? segs[2] : segs[0] === 'player' ? segs[2] : undefined;
        return id ? yes(`tiktok:${id}`) : no('not_a_link');
    }
    return no('not_a_link');
}
