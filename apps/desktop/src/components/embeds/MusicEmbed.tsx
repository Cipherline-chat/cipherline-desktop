/**
 * A music link (Spotify, SoundCloud, YouTube Music, Apple Music, Bandcamp, Deezer, TIDAL): our own card
 * (redesign 2026-12-12, owner: "completely wrapped in our own", with the SoundCloud waveform in its orange,
 * Spotify's green and so on). Two shapes, from Settings → Appearance → "Compact embeds":
 *   - Stage (regular embeds): cover, the service's mark, title, artist, a stats row (length, plays, likes,
 *     reposts, genre / year), our Play button and a waveform (SoundCloud) or a progress line, an album /
 *     playlist's first tracks.
 *   - Strip (compact embeds): one row with Play on the cover, the same facts in one line, the waveform below.
 *
 * Who plays the sound, by the services' own rules (checked 2026-12-12):
 *   - SoundCloud: its player runs out of sight and OUR controls drive it through its documented Widget API
 *     (play, pause, seek on the waveform, pick a track of a set). SoundCloud's API guidance allows a custom
 *     player when the sound is credited to its uploader with a link back and its mark: the credit line.
 *   - Spotify (Widget Terms: shown "without alteration", never obscured) and Apple Music, Bandcamp, Deezer,
 *     TIDAL: their own compact player appears inside our card on Play. Spotify reports its playback, so our
 *     green line and time follow it.
 *   - YouTube Music (YouTube's rules: the player visible, at least 200 × 200, never audio alone): YouTube's
 *     player takes the cover's square, 200 × 200, on Play. No wide video.
 *
 * Privacy, as for every third-party player here:
 *   - Before play, nothing reaches the service. The card is drawn from the sender's preview inside the
 *     encrypted message (cover, title, artist, and the music facts the sender's app read: LinkEmbed.music),
 *     or, without one, from the link alone.
 *   - The player URL is built HERE from the reader's own parse of the visible link, on that service's exact
 *     player origin (MUSIC_FRAME_ORIGINS == the CSP frame-src). A message cannot point it anywhere else.
 *   - On play the frame loads the service's page and scripts and sees the viewer's IP address (the button's
 *     tooltip says so). Settings → Privacy → "Show embeds" off draws no card at all.
 *   - Bandcamp's player needs an id the link does not carry: main reads it on play (`embed:bandcamp-player`).
 *
 * One player at a time per chat (useExclusivePlayback): another embed starting unmounts this frame.
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ExternalLink, Headphones, Heart, ListMusic, Music2, Pause, Play, Repeat2, X } from 'lucide-react';
import type { LinkEmbed, LinkEmbedMusic } from '@cipherline/shared';
import { useExclusivePlayback } from './embedPlayback';
import { useEmbedThumb } from './useEmbedThumb';
import { EmbedPictureViewer } from './EmbedPictureViewer';
import { isLocalPicture, pictureFilename, pictureOpenProps } from './embedPicture';
import { openExternalLink } from '../../utils/openExternalLink';
import { useEmbedLayout } from '../../utils/embedPrefs';
import { PLATFORM_LOGOS } from '../integrations/platformLogoData';
import {
    MUSIC_SITE, SOUNDCLOUD_SUBSCRIBE, formatPlayTime, musicCardText, musicFrameHeight, musicFrameSrc, musicNoun,
    musicTitleFromLink, readPlayerMessage, soundCloudCommand, type BandcampPlayerId, type MusicRef, type PlayerState,
    type SoundCloudCommand,
    waveBars,
} from '../../utils/linkEmbeds/musicLinks';
import '../../styles/sender-embeds.css';
import '../../styles/music-embeds.css';
import { t, intlLocale } from '../../i18n';
import { BrandMark } from './brandMarks';
import { brandForMusic } from './brands';

/** Services whose player gives a viewer who is not signed in to them only a short preview (measured 2026-12-08). */
const PREVIEW_ONLY = new Set<MusicRef['provider']>(['spotify', 'applemusic', 'deezer', 'tidal']);

/** The brand mark beside the site name (integrations/platformLogoData: Simple Icons, CC0 data). */
const MARK: Partial<Record<MusicRef['provider'], string>> = {
    spotify: 'spotify', soundcloud: 'soundcloud', youtubemusic: 'youtube_music', applemusic: 'apple_music', deezer: 'deezer', tidal: 'tidal',
};

const schemeNow = (): 'dark' | 'light' =>
    typeof document !== 'undefined' && document.documentElement.dataset.scheme === 'light' ? 'light' : 'dark';

const compact = (n: number): string => {
    try { return new Intl.NumberFormat(intlLocale(), { notation: 'compact', maximumFractionDigits: 1 }).format(n); } catch { return String(n); }
};

function Mark({ provider, size = 14 }: { provider: MusicRef['provider']; size?: number }) {
    const key = MARK[provider];
    const l = key ? PLATFORM_LOGOS[key] : null;
    if (!l) return <span className="cl-mu-dot" aria-hidden="true" />;
    return <svg className="cl-mu-mark" width={size} height={size} viewBox="0 0 24 24" aria-hidden="true">{l.under}<path d={l.d} fill={l.color} /></svg>;
}

export interface MusicEmbedProps {
    /** The link as it appears in the message. */
    url: string;
    ref_: MusicRef;
    /** The sender's preview (a `card`), when the message has one. */
    embed?: LinkEmbed;
    /** Own message: a "Remove embed" button. */
    onRemove?: () => void;
    /** Defaults to Settings → Appearance → "Compact embeds". */
    layout?: 'expanded' | 'compact';
}

export const MusicEmbed: React.FC<MusicEmbedProps> = ({ url, ref_, embed, onRemove, layout: layoutProp }) => {
    const pref = useEmbedLayout();
    const strip = (layoutProp ?? pref) === 'compact';
    const [playing, claim, release] = useExclusivePlayback();
    const thumb = useEmbedThumb(embed?.thumb && !embed.thumb.designed ? embed.thumb : undefined);
    const site = MUSIC_SITE[ref_.provider];
    const brand = brandForMusic(ref_.provider);
    const sc = ref_.provider === 'soundcloud';
    const ytm = ref_.provider === 'youtubemusic';
    const noun = musicNoun(ref_);
    const fromSender = embed ? musicCardText(ref_, embed.title, ytm ? embed.author : embed.description) : {};
    const fromLink = musicTitleFromLink(ref_);
    const title = fromSender.title ?? fromLink.title ?? noun;
    const subtitle = fromSender.title ? fromSender.subtitle : (fromLink.author ?? (fromLink.title ? noun : undefined));
    const music: LinkEmbedMusic = embed?.music ?? {};
    const cover = thumb.failed ? null : thumb.url;
    const coverLoading = !!embed?.thumb && !embed.thumb.designed && !thumb.url && !thumb.failed;

    // Bandcamp: the player id, read by main once play is pressed (each press is a new attempt).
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

    const src = useMemo(() => (playing
        ? musicFrameSrc(ref_, { scheme: schemeNow(), bandcamp: bandcamp.id ?? null, origin: typeof window !== 'undefined' ? window.location.origin : undefined })
        : null), [playing, ref_, bandcamp.id]);
    const [loadedSrc, setLoadedSrc] = useState<string | null>(null);

    // What the player reports (Spotify, SoundCloud): playing, position, length, a set's current track.
    // Read only from OUR frame on that service's player origin; display only.
    const frameRef = useRef<HTMLIFrameElement>(null);
    const [reported, setReported] = useState<PlayerState & { src?: string }>({});
    const live: PlayerState = reported.src === src ? reported : {};
    const ready = useRef(false);
    const pendingSeek = useRef<number | null>(null);
    const send = useCallback((c: SoundCloudCommand) => {
        const w = frameRef.current?.contentWindow;
        if (!w || !src || !sc) return;
        w.postMessage(soundCloudCommand(c), new URL(src).origin);
    }, [src, sc]);
    useEffect(() => {
        ready.current = false;
        if (!src) return;
        const origin = new URL(src).origin;
        const onMessage = (e: MessageEvent) => {
            const frame = frameRef.current?.contentWindow;
            if (!frame || e.source !== frame || e.origin !== origin) return;
            const st = readPlayerMessage(ref_.provider, e.data);
            if (!st) return;
            if (st.ready && sc) {
                ready.current = true;
                setLoadedSrc(src); // the widget says it is up: stop showing "Opening…"
                for (const m of SOUNDCLOUD_SUBSCRIBE) frame.postMessage(m, origin);
            }
            // Spotify's player waits for a second press unless told to start; its frame only exists after ours.
            if (st.ready && ref_.provider === 'spotify' && !ready.current) {
                ready.current = true;
                frame.postMessage({ command: 'play' }, origin);
            }
            if (sc && st.playing === true && st.pos === undefined) frame.postMessage(soundCloudCommand({ method: 'getCurrentSoundIndex' }), origin);
            if (sc && st.dur && pendingSeek.current !== null) {
                frame.postMessage(soundCloudCommand({ method: 'seekTo', ms: pendingSeek.current * st.dur * 1000 }), origin);
                pendingSeek.current = null;
            }
            setReported((old) => {
                const prev = old.src === src ? old : {};
                const next = {
                    src,
                    playing: st.playing ?? prev.playing,
                    pos: st.pos !== undefined ? Math.floor(st.pos) : prev.pos,
                    dur: st.dur !== undefined ? Math.round(st.dur) : prev.dur,
                    index: st.index ?? prev.index,
                };
                return old.src === src && next.playing === prev.playing && next.pos === prev.pos && next.dur === prev.dur && next.index === prev.index ? old : next;
            });
        };
        window.addEventListener('message', onMessage);
        return () => window.removeEventListener('message', onMessage);
    }, [src, ref_.provider, sc]);

    const waiting = needsBandcamp && bandcamp.failedAt !== attempt;
    const failed = playing && !src && !waiting;
    const active = playing && !!(src || waiting);
    const dur = live.dur ?? music.duration_s;
    const pos = active ? live.pos : undefined;
    const progress = active && dur && pos !== undefined ? Math.min(1, pos / dur) : 0;

    const start = (seekFrac?: number) => {
        setAttempt((n) => n + 1);
        if (seekFrac !== undefined) pendingSeek.current = seekFrac;
        if (!playing) claim();
    };
    const onPlayButton = (e: React.MouseEvent) => {
        e.stopPropagation();
        if (!active) { start(); return; }
        if (sc && ready.current) send({ method: live.playing ? 'pause' : 'play' });
    };
    const seekTo = (frac: number) => {
        const f = Math.max(0, Math.min(1, frac));
        if (!active) { start(f); return; }
        if (sc && dur && ready.current) {
            send({ method: 'seekTo', ms: f * dur * 1000 });
            setReported((o) => (o.src === src ? { ...o, pos: Math.floor(f * dur) } : o));
        }
    };

    const open = (e: React.MouseEvent) => { e.preventDefault(); e.stopPropagation(); openExternalLink(url); };
    const [viewing, setViewing] = useState(false);
    const openable = !!cover && isLocalPicture(cover);
    const pictureProps = openable ? pictureOpenProps(t('Enlarge the cover of {title}', { title }), () => setViewing(true)) : {};
    const preview = PREVIEW_ONLY.has(ref_.provider);
    const playText = active && sc && live.playing ? t('Pause') : preview ? t('Play preview') : t('Play');
    const playTip = sc
        ? t('Plays from SoundCloud. SoundCloud will see your IP address.')
        : t('Plays in {site}\'s own player. {site} will see your IP address.', { site: site.site });
    const style = { ['--cl-mu-brand' as string]: site.color } as React.CSSProperties;

    // ── pieces ─────────────────────────────────────────────────────────────
    const kindWord = music.tracks ? t('{kind} · {n} tracks', { kind: noun.replace(`${site.site} `, ''), n: music.tracks }) : noun.replace(`${site.site} `, '');
    const stateChip = active && live.playing !== undefined
        ? (
            <span className="cl-mu-state" data-state={live.playing ? 'playing' : 'paused'} role="status">
                {live.playing && <span className="cl-mu-eq" aria-hidden="true"><i /><i /><i /></span>}
                {live.playing ? t('Playing') : t('Paused')}
            </span>
        )
        : <span className="cl-mu-kind">{kindWord.charAt(0).toUpperCase() + kindWord.slice(1)}</span>;
    const released = music.released?.slice(0, 4);
    const year = released && !(subtitle ?? '').includes(released) ? released : undefined; // Spotify's line already says it
    const stats = (
        <>
            {music.duration_s && !strip ? <span>{formatPlayTime(music.duration_s)}</span> : null}
            {music.plays !== undefined && <span title={t('{n} plays', { n: music.plays.toLocaleString() })}><Headphones aria-hidden="true" />{compact(music.plays)}</span>}
            {music.likes !== undefined && <span title={t('{n} likes', { n: music.likes.toLocaleString() })}><Heart aria-hidden="true" />{compact(music.likes)}</span>}
            {music.reposts !== undefined && !strip && <span title={t('{n} reposts', { n: music.reposts.toLocaleString() })}><Repeat2 aria-hidden="true" />{compact(music.reposts)}</span>}
            {music.genre ? <span className="cl-mu-tag">{music.genre}</span> : year ? <span>{year}</span> : null}
        </>
    );
    const hasStats = !!(music.duration_s || music.plays !== undefined || music.likes !== undefined || music.genre || year);

    const bars = useMemo(() => (music.wave ? waveBars(music.wave, strip ? 96 : 72) : null), [music.wave, strip]);
    const onWaveKey = (e: React.KeyboardEvent) => {
        if (!dur) return;
        const step = e.key === 'ArrowRight' ? 5 : e.key === 'ArrowLeft' ? -5 : null;
        if (step !== null) { e.preventDefault(); seekTo(((pos ?? 0) + step) / dur); }
        else if (e.key === 'Home') { e.preventDefault(); seekTo(0); }
        else if (e.key === 'End') { e.preventDefault(); seekTo(0.99); }
    };
    const seekable = sc && !!dur;
    const meter = bars ? (
        <div
            className="cl-mu-wave"
            role={seekable ? 'slider' : 'progressbar'}
            tabIndex={seekable ? 0 : undefined}
            aria-label={t('Position in {title}', { title })}
            aria-valuemin={0} aria-valuemax={dur ?? 0} aria-valuenow={pos ?? 0}
            aria-valuetext={dur ? `${formatPlayTime(pos ?? 0)} / ${formatPlayTime(dur)}` : undefined}
            onClick={seekable ? (e) => { e.stopPropagation(); const r = e.currentTarget.getBoundingClientRect(); seekTo((e.clientX - r.left) / r.width); } : undefined}
            onKeyDown={seekable ? onWaveKey : undefined}
        >
            {bars.map((h, i) => <i key={i} className={i / bars.length < progress ? 'on' : undefined} style={{ height: `${(h * 100).toFixed(1)}%` }} />)}
        </div>
    ) : (
        <div className="cl-mu-line" role="progressbar" aria-label={t('Position in {title}', { title })} aria-valuemin={0} aria-valuemax={dur ?? 0} aria-valuenow={pos ?? 0}>
            <span style={{ width: `${(progress * 100).toFixed(2)}%` }} />
            {active && pos !== undefined && <b style={{ left: `${(progress * 100).toFixed(2)}%` }} />}
        </div>
    );
    const time = (
        <span className="cl-mu-time">
            {active && pos !== undefined ? <><b>{formatPlayTime(pos)}</b>{dur ? ` / ${formatPlayTime(dur)}` : ''}</> : dur ? formatPlayTime(dur) : null}
        </span>
    );
    // Our Play button: always for SoundCloud (ours drives its player); for the others only until their player shows.
    const ownButton = sc || !active;
    const playButton = (
        <button type="button" className="cl-mu-play" onClick={onPlayButton} aria-label={`${playText}: ${title} (${noun})`} title={playTip}>
            {active && sc && live.playing ? <Pause aria-hidden="true" /> : <Play aria-hidden="true" />}
        </button>
    );
    const tools = (
        <div className="cl-mu-tools">
            <a className="cl-mu-icon-btn" href={url} onClick={open} aria-label={t('Open on {site}', { site: site.site })} title={t('Open on {site}', { site: site.site })}>
                <ExternalLink />
            </a>
            {active && (
                <button type="button" className="cl-mu-icon-btn cl-mu-close" onClick={(e) => { e.stopPropagation(); release(); }}
                    aria-label={t('Close the {site} player', { site: site.site })} title={t('Close player')}>
                    <X />
                </button>
            )}
            {onRemove && !active && (
                <button type="button" className="cl-mu-icon-btn" aria-label={t('Remove embed')} title={t('Remove embed')}
                    onClick={(e) => { e.stopPropagation(); onRemove(); }}>
                    <X />
                </button>
            )}
        </div>
    );
    const frame = src && (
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
            {...(sc ? { tabIndex: -1, 'aria-hidden': true } : {})}
        />
    );
    const loaded = !!src && loadedSrc === src;
    // YouTube Music: YouTube's player in the cover's square while playing.
    const ytmFrame = ytm && active;
    const coverBox = (
        <div
            className={`cl-mu-cover${cover ? '' : ' cl-mu-cover--none'}${ytmFrame ? ' cl-mu-cover--player' : ''}`}
            {...(ytmFrame ? {} : pictureProps)}
            data-loading={coverLoading ? 'true' : undefined}
            data-loaded={ytmFrame && loaded ? 'true' : undefined}
        >
            {cover ? <img src={cover} alt="" draggable={false} decoding="async" /> : !coverLoading && <Music2 aria-hidden="true" />}
            {ytmFrame && frame}
            {strip && !ytmFrame && ownButton && playButton}
            {strip && !ytmFrame && <span className="cl-mu-badge"><Mark provider={ref_.provider} /></span>}
        </div>
    );
    // Their player shows the cover, title and bar itself: while it is up it replaces our card, never sits under it.
    const solo = active && !sc && !ytm;
    // The other services' own player, visible in our card (their rules); SoundCloud's runs out of sight.
    const deck = active && !ytm && (sc
        ? <div className="cl-mu-engine" aria-hidden="true">{frame}</div>
        : (
            <div className="cl-mu-deck" data-provider={ref_.provider} style={{ height: musicFrameHeight(ref_) }} data-loaded={loaded ? 'true' : undefined}>
                <div className="cl-mu-wait" role="status" aria-hidden={loaded ? true : undefined}>
                    <span className="cl-cep-spin" aria-hidden="true" />{t('Opening {site}…', { site: site.site })}
                </div>
                {frame}
            </div>
        ));
    const opening = active && sc && !loaded && (
        <span className="cl-mu-opening" role="status"><span className="cl-cep-spin" aria-hidden="true" />{t('Opening {site}…', { site: site.site })}</span>
    );
    const list = music.list?.length ? (
        <ol className="cl-mu-list">
            {music.list.map((tr, i) => {
                const now = active && sc && (live.index ?? 0) === i;
                return (
                    <li key={i} data-now={now ? 'true' : undefined}>
                        <button type="button" disabled={!sc} onClick={sc ? (e) => {
                            e.stopPropagation();
                            if (!active) { start(); return; }
                            send({ method: 'skip', index: i });
                        } : undefined} aria-label={sc ? t('Play {title}', { title: tr.title }) : undefined}>
                            <span className="cl-mu-n">{now && live.playing ? <span className="cl-mu-eq" aria-hidden="true"><i /><i /><i /></span> : i + 1}</span>
                            <span className="cl-mu-tt">{tr.title}</span>
                            {tr.duration_s ? <span className="cl-mu-td">{formatPlayTime(tr.duration_s)}</span> : null}
                        </button>
                    </li>
                );
            })}
            {music.tracks && music.tracks > music.list.length && (
                <li className="cl-mu-more"><a href={url} onClick={open}><ListMusic aria-hidden="true" />{t('{n} more tracks on {site}', { n: music.tracks - music.list.length, site: site.site })}</a></li>
            )}
        </ol>
    ) : null;
    const credit = sc && active && (
        <div className="cl-mu-credit">
            <Mark provider="soundcloud" size={12} />
            <span>{t('Streams from SoundCloud')}</span>
            {subtitle && <span className="cl-mu-by">{t('· by {artist}', { artist: subtitle })}</span>}
            <a href={url} onClick={open}>{t('Listen on SoundCloud')}<ExternalLink aria-hidden="true" /></a>
        </div>
    );
    const err = failed && <p className="cl-mu-err" role="alert">{t('This {site} player can\'t open here. Use Open to listen on {site}.', { site: site.site })}</p>;
    const titleLink = <a className="cl-se-title cl-mu-title" href={url} onClick={open} title={url}>{title}</a>;
    const showBar = !solo && !(ytm && active);

    return (
        <div
            className={`mt-2 cl-se cl-mu ${strip ? 'cl-mu--strip' : 'cl-mu--stage'}${active ? ' cl-mu--playing' : ''}${ytmFrame ? ' cl-mu--ytm-playing' : ''}`}
            data-embed="music" data-music-provider={ref_.provider} data-music-kind={ref_.kind}
            data-layout={strip ? 'strip' : 'stage'}
            data-playing={src ? 'true' : undefined}
            style={style}
            onClick={(e) => e.stopPropagation()}
        >
            {cover && <div className="cl-se-amb" aria-hidden="true"><img src={cover} alt="" /></div>}
            <div className="cl-se-veil" aria-hidden="true" />
            {solo ? (
                <div className="cl-mu-solo">
                    {deck}
                    {tools}
                </div>
            ) : strip ? (
                <div className="cl-mu-row">
                    {coverBox}
                    <div className="cl-mu-meta">
                        {titleLink}
                        {subtitle && <p className="cl-mu-sub">{subtitle}</p>}
                        <div className="cl-mu-stats">{stateChip}{stats}</div>
                    </div>
                    {tools}
                </div>
            ) : (
                <div className="cl-mu-row">
                    {coverBox}
                    <div className="cl-mu-meta">
                        <div className="cl-mu-top">
                            <span className="cl-mu-chip" title={site.site}>{brand ? <BrandMark brand={brand} className="cl-se-brand" /> : <Mark provider={ref_.provider} />}<b>{site.site}</b></span>
                            {stateChip}
                        </div>
                        {titleLink}
                        {subtitle && <p className="cl-mu-sub">{subtitle}</p>}
                        {hasStats && <div className="cl-mu-stats">{stats}</div>}
                    </div>
                    {tools}
                </div>
            )}
            {showBar && (
                <div className="cl-mu-bar">
                    {!strip && ownButton && playButton}
                    {meter}
                    {opening || time}
                </div>
            )}
            {!strip && !solo && list}
            {!solo && deck}
            {credit}
            {err}
            {viewing && openable && (
                <EmbedPictureViewer src={cover} pageUrl={url} filename={pictureFilename(url, embed?.thumb?.mime)} onClose={() => setViewing(false)} />
            )}
        </div>
    );
};
