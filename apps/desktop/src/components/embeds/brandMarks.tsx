/**
 * The real logo of the service a link embed comes from (owner 2026-12-12: "the bottom-left chip must show the real
 * logo of the service, not a generic icon").
 *
 * Shipped inside the app as path data (brandPaths.ts): nothing is fetched, no favicon, no tracking. The marks are
 * simple-icons 16.40.0 (CC0-1.0) path data, which follows each brand's own published mark, and Tenor's own
 * attribution wordmark. The trademarks stay their owners'; they are used only to name the service a link leads to
 * (nominative use), unaltered, in the brand's own colour or in plain black / white where the brand allows only that:
 *
 *   YouTube, Shorts, YouTube Music  red, the triangle white (youtube.com/howyoutubeworks/resources/brand-resources)
 *   Instagram                       the glyph (not the app icon) in Instagram's gradient (meta.com/brand/resources/instagram)
 *   TikTok, X, Threads, TIDAL,      black / white only: drawn in the chip's text colour
 *   GitHub
 *   Spotify                         the green icon with black waves (developer.spotify.com/documentation/design)
 *   Twitch                          the purple Glitch with its white face (brand.twitch.tv)
 *   Reddit                          the orange-red orb with the white Snoo (redditinc.com/brand)
 *   SoundCloud, Apple Music, ...    the brand's colour
 *   Tenor                           Tenor's "tenor" wordmark in its grey / white variant (developers.google.com/tenor/guides/attribution)
 *
 * Size: the chip mark is 16-18 px, below some brands' stated minimums for standalone logos (Instagram 29 px, YouTube
 * 20 dp). Every chat app draws them at this size in a link card; noted in the work log for the owner.
 *
 * A mark is decoration next to the service's name, which stays as text (screen readers read the name once).
 */
import React from 'react';
import { BRAND_PATHS, TENOR_WORDMARK } from './brandPaths';

import type { BrandId } from './brands';
import { t } from '../../i18n';

interface BrandStyle {
    name: string;
    /** The mark's fill; 'mono' = the chip's text colour; 'instagram' = Instagram's gradient. */
    fill: string;
    /** A shape drawn first, so the mark's cut-outs show the brand's own inner colour (24 × 24 units). */
    under?: React.ReactNode;
}

const WHITE = '#fff';
const BRANDS: Record<Exclude<BrandId, 'tenor'>, BrandStyle> = {
    youtube: { name: 'YouTube', fill: '#FF0000', under: <rect x="8.6" y="7.6" width="8" height="8.8" fill={WHITE} /> },
    youtubeshorts: { get name() { return t('YouTube Shorts'); }, fill: '#FF0000', under: <rect x="9" y="8.4" width="6.4" height="7.4" fill={WHITE} /> },
    youtubemusic: { get name() { return t('YouTube Music'); }, fill: '#FF0000', under: <circle cx="12" cy="12" r="9" fill={WHITE} /> },
    instagram: { get name() { return t('Instagram'); }, fill: 'instagram' },
    tiktok: { name: 'TikTok', fill: 'mono' },
    twitch: { name: 'Twitch', fill: '#9146FF', under: <path d="M6.857 1.714h13.714v9.429l-3.428 3.428h-3.429l-3 3v-3H6.857z" fill={WHITE} /> },
    x: { name: 'X', fill: 'mono' },
    reddit: { get name() { return t('Reddit'); }, fill: '#FF4500', under: <circle cx="12" cy="12" r="10.5" fill={WHITE} /> },
    spotify: { name: 'Spotify', fill: '#1ED760', under: <circle cx="12" cy="12" r="10.5" fill="#000" /> },
    soundcloud: { name: 'SoundCloud', fill: '#FF5500' },
    applemusic: { get name() { return t('Apple Music'); }, fill: '#FA243C', under: <rect x="3" y="3" width="18" height="18" rx="4" fill={WHITE} /> },
    bandcamp: { get name() { return t('Bandcamp'); }, fill: '#408294' },
    deezer: { get name() { return t('Deezer'); }, fill: '#A238FF' },
    tidal: { name: 'TIDAL', fill: 'mono' },
    giphy: { name: 'GIPHY', fill: 'mono' },
    imgur: { get name() { return t('Imgur'); }, fill: '#1BB76E' },
    bluesky: { get name() { return t('Bluesky'); }, fill: '#1185FE' },
    threads: { get name() { return t('Threads'); }, fill: 'mono' },
    facebook: { get name() { return t('Facebook'); }, fill: '#0866FF', under: <circle cx="12" cy="11" r="9" fill={WHITE} /> },
    vimeo: { get name() { return t('Vimeo'); }, fill: '#1AB7EA' },
    discord: { name: 'Discord', fill: '#5865F2' },
    github: { name: 'GitHub', fill: 'mono' },
};

/**
 * The mark, `size` px tall. Square for every brand but Tenor, whose mark is its wordmark (drawn wider, in place of
 * the name). `aria-hidden`: the service's name is always next to it as text.
 */
export const BrandMark: React.FC<{ brand: BrandId; size?: number; className?: string }> = ({ brand, size = 16, className }) => {
    const gid = `cl-bm-${React.useId().replace(/:/g, '')}`;
    if (brand === 'tenor') {
        const w = Math.round((size * 626) / 177 * 100) / 100;
        return (
            <svg className={className} data-brand="tenor" width={w} height={size} viewBox="0 0 626 177" aria-hidden="true" focusable="false">
                {TENOR_WORDMARK.map((p, i) => <path key={i} d={p.d} transform={p.x || p.y ? `translate(${p.x} ${p.y})` : undefined} fill="currentColor" />)}
            </svg>
        );
    }
    const s = BRANDS[brand];
    const fill = s.fill === 'mono' ? 'currentColor' : s.fill === 'instagram' ? `url(#${gid})` : s.fill;
    return (
        <svg className={className} data-brand={brand} width={size} height={size} viewBox="0 0 24 24" aria-hidden="true" focusable="false">
            {s.fill === 'instagram' && (
                <defs>
                    <radialGradient id={gid} cx="0.3" cy="1.07" r="1.3">
                        <stop offset="0" stopColor="#FFD600" />
                        <stop offset="0.25" stopColor="#FF7A00" />
                        <stop offset="0.5" stopColor="#FF0069" />
                        <stop offset="0.75" stopColor="#D300C5" />
                        <stop offset="1" stopColor="#7638FA" />
                    </radialGradient>
                </defs>
            )}
            {s.under}
            <path d={BRAND_PATHS[brand]} fill={fill} />
        </svg>
    );
};
