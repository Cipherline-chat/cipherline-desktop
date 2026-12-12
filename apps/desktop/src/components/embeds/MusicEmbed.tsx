/**
 * A music link (Spotify, SoundCloud, Apple Music, Bandcamp, Deezer, TIDAL; 2026-12-08): a card with the
 * cover, the title and the artist, and the service's OWN player mounted in place when the viewer presses
 * play (utils/linkEmbeds/musicLinks.ts).
 *
 * Privacy, as for every third-party player here:
 *   - Before play, nothing reaches the service. The card is drawn from the sender's preview inside the
 *     encrypted message (cover, title, description, the site's icon), or, without one, from the link alone.
 *   - The player URL is built HERE from the reader's own parse of the visible link, on that service's exact
 *     player origin (MUSIC_FRAME_ORIGINS == the CSP frame-src). A message cannot point it anywhere else.
 *   - On play the frame loads the service's page and scripts and sees the viewer's IP address (the button's
 *     tooltip says so). Settings → Privacy → "Show embeds" off draws no card at all.
 *   - Bandcamp's player needs an id the link does not carry: main reads it from the artist's Bandcamp page on
 *     play (`embed:bandcamp-player`), the moment the viewer has chosen to contact Bandcamp anyway.
 *
 * One player at a time per chat (useExclusivePlayback): another embed starting unmounts this frame and the
 * card comes back. A frame cannot be paused from outside, so unmounting is how it stops.
 */
import React, { useEffect, useRef, useState } from 'react';
import { ExternalLink, Music2, Play, X } from 'lucide-react';
import type { LinkEmbed } from '@cipherline/shared';
import { useExclusivePlayback } from './embedPlayback';
import { useEmbedThumb } from './useEmbedThumb';
import { EmbedPictureViewer } from './EmbedPictureViewer';
import { isLocalPicture, pictureFilename, pictureOpenProps } from './embedPicture';
import { openExternalLink } from '../../utils/openExternalLink';
import {
    MUSIC_SITE, SOUNDCLOUD_SUBSCRIBE, formatPlayTime, musicCardText, musicFrameHeight, musicFrameSrc, musicNoun,
    musicTitleFromLink, readPlayerMessage, type BandcampPlayerId, type MusicRef, type PlayerState,
} from '../../utils/linkEmbeds/musicLinks';
import '../../styles/sender-embeds.css';
import '../../styles/music-embeds.css';
import { t } from '../../i18n';

/** Services whose player gives a viewer who is not signed in to them only a short preview (measured 2026-12-08). */
const PREVIEW_ONLY = new Set<MusicRef['provider']>(['spotify', 'applemusic', 'deezer', 'tidal']);

const schemeNow = (): 'dark' | 'light' =>
    typeof document !== 'undefined' && document.documentElement.dataset.scheme === 'light' ? 'light' : 'dark';

/** The app's accent as #rrggbb, for players that take a colour (SoundCloud); null when it can't be read. */
const accentNow = (): string | null => {
    if (typeof document === 'undefined') return null;
    const v = getComputedStyle(document.documentElement).getPropertyValue('--cl-lume-ui').trim();
    const hex = /^#([0-9a-f]{6})$/i.exec(v);
    if (hex) return `#${hex[1].toLowerCase()}`;
    const rgb = /^rgba?\(\s*(\d{1,3})[\s,]+(\d{1,3})[\s,]+(\d{1,3})/i.exec(v);
    return rgb ? `#${rgb.slice(1, 4).map((n) => Math.min(255, Number(n)).toString(16).padStart(2, '0')).join('')}` : null;
};

export interface MusicEmbedProps {
    /** The link as it appears in the message. */
    url: string;
    ref_: MusicRef;
    /** The sender's preview (a `card`), when the message has one. */
    embed?: LinkEmbed;
    /** Own message: a "Remove embed" button. */
    onRemove?: () => void;
}

export const MusicEmbed: React.FC<MusicEmbedProps> = ({ url, ref_, embed, onRemove }) => {
    const [playing, claim, release] = useExclusivePlayback();
    const thumb = useEmbedThumb(embed?.thumb && !embed.thumb.designed ? embed.thumb : undefined);
    const icon = useEmbedThumb(embed?.kind === 'card' ? embed.author_icon : undefined);
    const site = MUSIC_SITE[ref_.provider];
    const noun = musicNoun(ref_);
    const fromSender = embed ? musicCardText(ref_, embed.title, embed.description) : {};
    const fromLink = musicTitleFromLink(ref_);
    const title = fromSender.title ?? fromLink.title ?? noun;
    const subtitle = fromSender.title ? fromSender.subtitle : (fromLink.author ?? (fromLink.title ? noun : undefined));
    const cover = thumb.failed ? null : thumb.url;
    const coverLoading = !!embed?.thumb && !embed.thumb.designed && !thumb.url && !thumb.failed;
    const iconUrl = icon.failed ? null : icon.url;

    // Bandcamp: the player id, read by main once play is pressed. Each press is a new `attempt`, so a failed
    // read is asked again on the next press.
    const [bandcamp, setBandcamp] = useState<{ id?: BandcampPlayerId; failedAt?: number }>({});
    const [attempt, setAttempt] = useState(0);
    const needsBandcamp = playing && ref_.provider === 'bandcamp' && !bandcamp.id;
    useEffect(() => {
        if (!needsBandcamp) return;
        let live = true;
        const ask = window.electronAPI?.bandcampPlayer;
        Promise.resolve(ask ? ask(url) : null)
            .then((id) => { if (live) setBandcamp(id ? { id } : { failedAt: attempt }); })
            .catch(() => { if (live) setBandcamp({ failedAt: attempt }); });
        return () => { live = false; };
    }, [needsBandcamp, url, attempt]);

    const src = playing ? musicFrameSrc(ref_, { scheme: schemeNow(), bandcamp: bandcamp.id ?? null, accent: accentNow() }) : null;
    // The player fades in over the deck's placeholder once its page has loaded, so no white flash.
    const [loadedSrc, setLoadedSrc] = useState<string | null>(null);

    // What the player reports about its playback (Spotify, SoundCloud), for the card's "Playing" mark, time
    // and progress line. Read only from OUR frame on that service's player origin; display only.
    const frameRef = useRef<HTMLIFrameElement>(null);
    const [reported, setReported] = useState<PlayerState & { src?: string }>({});
    const live: PlayerState = reported.src === src ? reported : {};
    useEffect(() => {
        if (!src) return;
        const origin = new URL(src).origin;
        const onMessage = (e: MessageEvent) => {
            const frame = frameRef.current?.contentWindow;
            if (!frame || e.source !== frame || e.origin !== origin) return;
            const st = readPlayerMessage(ref_.provider, e.data);
            if (!st) return;
            if (st.ready && ref_.provider === 'soundcloud') for (const m of SOUNDCLOUD_SUBSCRIBE) frame.postMessage(m, origin);
            setReported((old) => {
                const prev = old.src === src ? old : {};
                const next = {
                    src,
                    playing: st.playing ?? prev.playing,
                    pos: st.pos !== undefined ? Math.floor(st.pos) : prev.pos,
                    dur: st.dur !== undefined ? Math.round(st.dur) : prev.dur,
                };
                return old.src === src && next.playing === prev.playing && next.pos === prev.pos && next.dur === prev.dur ? old : next;
            });
        };
        window.addEventListener('message', onMessage);
        return () => window.removeEventListener('message', onMessage);
    }, [src, ref_.provider]);
    // SoundCloud's mini player already draws its waveform and time, so our line would only repeat them.
    const showsOwnProgress = ref_.provider === 'soundcloud' && musicFrameHeight(ref_) <= 40;
    const progress = !showsOwnProgress && live.dur && live.pos !== undefined ? Math.min(1, live.pos / live.dur) : null;
    const waiting = needsBandcamp && bandcamp.failedAt !== attempt;
    const failed = playing && !src && !waiting;
    const height = musicFrameHeight(ref_);

    const open = (e: React.MouseEvent) => { e.preventDefault(); e.stopPropagation(); openExternalLink(url); };
    const [viewing, setViewing] = useState(false);
    const openable = !!cover && isLocalPicture(cover);
    const pictureProps = openable ? pictureOpenProps(t('Enlarge the cover of {title}', { title }), () => setViewing(true)) : {};
    const preview = PREVIEW_ONLY.has(ref_.provider);
    const playText = preview ? t('Play preview') : t('Play');
    const style = { ['--cl-mu-brand' as string]: site.color } as React.CSSProperties;

    const sitePill = (
        <span className="cl-se-site cl-mu-site">
            {iconUrl
                ? <span className="cl-se-mark cl-se-mark--icon" aria-hidden="true" style={{ width: 16, height: 16 }}><img src={iconUrl} alt="" draggable={false} decoding="async" /></span>
                : <span className="cl-mu-dot" aria-hidden="true" />}
            {site.site}
        </span>
    );

    return (
        <div
            className={`mt-2 cl-se cl-mu${playing && (src || waiting) ? ' cl-mu--playing' : ''}`}
            data-embed="music" data-music-provider={ref_.provider} data-music-kind={ref_.kind}
            data-playing={src ? 'true' : undefined}
            style={style}
            onClick={(e) => e.stopPropagation()}
        >
            {cover && <div className="cl-se-amb" aria-hidden="true"><img src={cover} alt="" /></div>}
            <div className="cl-se-veil" aria-hidden="true" />
            {playing && (src || waiting) ? (
                <div className="cl-mu-player">
                    <div className="cl-mu-row cl-mu-row--now">
                        <div className={`cl-mu-cover cl-mu-cover--now${cover ? '' : ' cl-mu-cover--none'}`} {...pictureProps}>
                            {cover ? <img src={cover} alt="" draggable={false} decoding="async" /> : <Music2 aria-hidden="true" />}
                        </div>
                        <div className="cl-mu-meta cl-mu-meta--now">
                            <div className="cl-mu-now-top">
                                {sitePill}
                                {live.playing !== undefined && (
                                    <span className="cl-mu-state" data-state={live.playing ? 'playing' : 'paused'} role="status">
                                        {live.playing && <span className="cl-mu-eq" aria-hidden="true"><i /><i /><i /></span>}
                                        {live.playing ? t('Playing') : t('Paused')}
                                    </span>
                                )}
                            </div>
                            <a className="cl-se-title cl-mu-now-title cl-se-clamp-1" href={url} onClick={open} title={url}>{title}</a>
                            {subtitle && <p className="cl-mu-sub cl-se-clamp-1">{subtitle}</p>}
                        </div>
                        <div className="cl-mu-tools">
                            <a className="cl-mu-icon-btn" href={url} onClick={open}
                                aria-label={t('Open on {site}', { site: site.site })} title={t('Open on {site}', { site: site.site })}>
                                <ExternalLink />
                            </a>
                            <button type="button" className="cl-mu-icon-btn cl-mu-close" onClick={(e) => { e.stopPropagation(); release(); }}
                                aria-label={t('Close the {site} player', { site: site.site })} title={t('Close player')}>
                                <X />
                            </button>
                        </div>
                    </div>
                    {progress !== null && (
                        <div className="cl-mu-progress">
                            <div className="cl-mu-track" role="progressbar" aria-label={t('Played')} aria-valuemin={0}
                                aria-valuemax={live.dur} aria-valuenow={live.pos}>
                                <span style={{ width: `${(progress * 100).toFixed(2)}%` }} />
                            </div>
                            <span className="cl-mu-time">{formatPlayTime(live.pos ?? 0)} / {formatPlayTime(live.dur ?? 0)}</span>
                        </div>
                    )}
                    <div className="cl-mu-deck" data-provider={ref_.provider} style={{ height }} data-loaded={src && loadedSrc === src ? 'true' : undefined}>
                        <div className="cl-mu-wait" role="status" aria-hidden={src && loadedSrc === src ? true : undefined}>
                            <span className="cl-cep-spin" aria-hidden="true" />{t('Opening {site}…', { site: site.site })}
                        </div>
                        {src && (
                            <iframe
                                key={src}
                                ref={frameRef}
                                src={src}
                                onLoad={() => setLoadedSrc(src)}
                                // Scheme + host only, as for the video players (the page itself is 'no-referrer').
                                referrerPolicy="strict-origin-when-cross-origin"
                                allow="autoplay; encrypted-media; clipboard-write"
                                // The frame may run its own scripts in its own origin; it may not navigate us or open popups unasked.
                                sandbox="allow-scripts allow-same-origin allow-popups allow-popups-to-escape-sandbox allow-presentation"
                                title={t('{site} player: {title}', { site: site.site, title })}
                                loading="eager"
                            />
                        )}
                    </div>
                </div>
            ) : (
                <div className="cl-mu-row">
                    <div className={`cl-mu-cover${cover ? '' : ' cl-mu-cover--none'}`} {...pictureProps} data-loading={coverLoading ? 'true' : undefined}>
                        {cover ? <img src={cover} alt="" draggable={false} decoding="async" /> : !coverLoading && <Music2 aria-hidden="true" />}
                    </div>
                    <div className="cl-mu-meta">
                        {sitePill}
                        <a className="cl-se-title cl-se-clamp-2" href={url} onClick={open} title={url}>{title}</a>
                        {subtitle && <p className="cl-mu-sub cl-se-clamp-1">{subtitle}</p>}
                        <div className="cl-mu-actions">
                            <button
                                type="button"
                                className="cl-mu-play"
                                onClick={(e) => { e.stopPropagation(); setAttempt((n) => n + 1); if (!playing) claim(); }}
                                aria-label={`${playText}: ${title} (${noun})`}
                                title={t('Plays in {site}\'s own player. {site} will see your IP address.', { site: site.site })}
                            >
                                <Play aria-hidden="true" />{playText}
                            </button>
                            <a className="cl-mu-open" href={url} onClick={open} title={url}>
                                <ExternalLink aria-hidden="true" />{t('Open')}</a>
                        </div>
                        {failed && <p className="cl-mu-err" role="alert">{t('This {site} player can\'t open here. Use Open to listen on {site}.', { site: site.site })}</p>}
                    </div>
                </div>
            )}
            {onRemove && !(playing && (src || waiting)) && (
                <button type="button" className="cl-se-remove" aria-label={t('Remove embed')} title={t('Remove embed')}
                    onClick={(e) => { e.stopPropagation(); onRemove(); }}>
                    <X />
                </button>
            )}
            {viewing && openable && (
                <EmbedPictureViewer src={cover} pageUrl={url} filename={pictureFilename(url, embed?.thumb?.mime)} onClose={() => setViewing(false)} />
            )}
        </div>
    );
};
