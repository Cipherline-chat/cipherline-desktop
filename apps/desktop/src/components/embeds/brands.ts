/**
 * Which service a link embed comes from, and its name (owner 2026-12-12: the chip shows the service's real logo).
 * Decided from the VISIBLE link only (never from the message). The logos themselves: brandMarks.tsx.
 */
import type { BRAND_PATHS } from './brandPaths';
import { t } from '../../i18n';

export type BrandId = keyof typeof BRAND_PATHS | 'tenor';

export const BRAND_NAMES: Record<BrandId, string> = {
    youtube: 'YouTube',
    get youtubeshorts() { return t('YouTube Shorts'); },
    get youtubemusic() { return t('YouTube Music'); },
    get instagram() { return t('Instagram'); },
    get tiktok() { return t('TikTok'); },
    twitch: 'Twitch',
    get x() { return t('X'); },
    get reddit() { return t('Reddit'); },
    spotify: 'Spotify',
    get soundcloud() { return t('SoundCloud'); },
    get applemusic() { return t('Apple Music'); },
    get bandcamp() { return t('Bandcamp'); },
    get deezer() { return t('Deezer'); },
    get tidal() { return t('TIDAL'); },
    giphy: 'GIPHY',
    get imgur() { return t('Imgur'); },
    get bluesky() { return t('Bluesky'); },
    get threads() { return t('Threads'); },
    get facebook() { return t('Facebook'); },
    get vimeo() { return t('Vimeo'); },
    discord: 'Discord',
    github: 'GitHub',
    tenor: 'Tenor',
};

export const brandName = (b: BrandId): string => BRAND_NAMES[b];

/** The service a link belongs to, from its host (and, for YouTube, its path), or null for any other site. */
export function brandForUrl(raw: string | undefined | null): BrandId | null {
    if (!raw) return null;
    let u: URL;
    try { u = new URL(raw); } catch { return null; }
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return null;
    const h = u.hostname.toLowerCase().replace(/^(www|m|mobile)\./, '');
    const is = (...hosts: string[]) => hosts.some((d) => h === d || h.endsWith(`.${d}`));
    if (h === 'music.youtube.com') return 'youtubemusic';
    if (is('youtube.com', 'youtu.be', 'youtube-nocookie.com')) return /^\/shorts\//.test(u.pathname) ? 'youtubeshorts' : 'youtube';
    if (is('instagram.com', 'instagr.am')) return 'instagram';
    if (is('tiktok.com')) return 'tiktok';
    if (is('twitch.tv')) return 'twitch';
    if (is('x.com', 'twitter.com', 'fxtwitter.com', 'vxtwitter.com', 'fixupx.com')) return 'x';
    if (is('reddit.com', 'redd.it')) return 'reddit';
    if (is('spotify.com', 'spotify.link')) return 'spotify';
    if (is('soundcloud.com', 'on.soundcloud.com')) return 'soundcloud';
    if (h === 'music.apple.com') return 'applemusic';
    if (is('bandcamp.com')) return 'bandcamp';
    if (is('deezer.com', 'deezer.page.link')) return 'deezer';
    if (is('tidal.com')) return 'tidal';
    if (is('tenor.com')) return 'tenor';
    if (is('giphy.com')) return 'giphy';
    if (is('imgur.com')) return 'imgur';
    if (is('bsky.app')) return 'bluesky';
    if (is('threads.net', 'threads.com')) return 'threads';
    if (is('facebook.com', 'fb.watch')) return 'facebook';
    if (is('vimeo.com')) return 'vimeo';
    if (is('discord.com', 'discord.gg')) return 'discord';
    if (is('github.com')) return 'github';
    return null;
}

/** The music services' ids (musicLinks.ts MusicProvider) are brand ids too. */
export const brandForMusic = (p: string): BrandId | null => (Object.prototype.hasOwnProperty.call(BRAND_NAMES, p) ? (p as BrandId) : null);

