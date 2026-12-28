/**
 * The media slot P5 places above an app frame that holds `media.youtube` (contract §9.2).
 *
 * Draws, outside the app frame and in host UI only:
 *  - the consent card the first time an app asks to load a video in this server (owner D2);
 *  - YouTube's player (youtube-nocookie.com, the same frame attributes as a chat link's player),
 *    never smaller than 200 × 200 and never hidden while it plays (YouTube's terms: the player is
 *    visible, no audio-only playback);
 *  - a short bar when the member said "Not now", with "Turn on videos";
 *  - a plain message when a video cannot be embedded;
 *  - the video's still picture while the player has nothing to show (it is loading, or has gone silent), never over a
 *    player that shows something.
 */
import React, { useCallback, useEffect, useMemo, useRef, useSyncExternalStore } from 'react';
import { Miniapps } from '@cipherline/shared';
import { useRemoteThumb } from '../../components/embeds/useRemoteThumb';
import { youTubeThumbUrls } from '../../utils/youtubeLink';
import type { MediaSlotController } from './slotController';
import { t } from '../../i18n';
import './media-slot.css';

const { MEDIA_PROVIDER_NAMES, mediaRefOf } = Miniapps;

export interface MediaSlotProps {
    controller: MediaSlotController;
    /** The app's display name, for the consent card ("Watch Party plays videos from YouTube"). */
    appName: string;
    /** The page origin YouTube's player may be driven from. Defaults to this page's. */
    origin?: string;
    /**
     * Where the playing video goes, in the positioned box that holds the slot. This is the ONE way to move or resize the player
     * (beside the app, above it, out of the way of the app's windows, in a small floating window): only styles change, so YouTube's
     * frame is never taken out of the page and never loads again. Without it the player sits in the flow. At least 200 x 200.
     * The consent card and the "videos are off" bar are not placed: they stay in the flow.
     */
    place?: MediaPlace | null;
}

/** `radius` set: the app chose this box itself (`media.youtube.place`); the player fills it exactly, with no black of ours around it. */
export interface MediaPlace { left: number; top: number; width: number; height: number; radius?: number }

export const MediaSlot: React.FC<MediaSlotProps> = ({ controller, appName, origin, place }) => {
    const snap = useSyncExternalStore(
        (fn) => controller.subscribe(fn),
        () => controller.snapshot(),
        () => controller.snapshot(),
    );
    const frameRef = useRef<HTMLIFrameElement | null>(null);

    useEffect(() => {
        const onMessage = (e: MessageEvent) => controller.onWindowMessage(e);
        window.addEventListener('message', onMessage);
        return () => window.removeEventListener('message', onMessage);
    }, [controller]);

    // The player has the keyboard when its frame is the focused element of a window that is in front.
    useEffect(() => {
        controller.watchKeys(() => !!frameRef.current && document.activeElement === frameRef.current && document.hasFocus());
        return () => controller.watchKeys(null);
    }, [controller]);

    const pageOrigin = origin ?? (typeof window !== 'undefined' ? window.location.origin : '');
    const video = snap.video;
    // The src is fixed per mount (`key`): later videos go in with loadVideoById, not a new frame.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    const adapter = useMemo(() => controller.player(), [controller, video?.key]);
    const src = useMemo(
        () => (video && adapter ? adapter.src(video.id, pageOrigin, video.start, !video.held) : null),
        // eslint-disable-next-line react-hooks/exhaustive-deps
        [video?.key, adapter, pageOrigin],
    );
    const site = MEDIA_PROVIDER_NAMES[snap.provider];
    // A player speaks as soon as it has loaded its script, which can be before the frame's `load`: listen from the start.
    const mountFrame = useCallback((el: HTMLIFrameElement | null) => {
        frameRef.current = el;
        if (el) controller.attachFrame(el.contentWindow);
    }, [controller]);

    // The member already said yes to YouTube here, and the picture comes through the main process like a chat link's.
    const thumbUrls = useMemo(() => (video && snap.consent === 'granted' && mediaRefOf(video.id)?.provider === 'youtube' ? youTubeThumbUrls(video.id) : null), [video?.id, snap.consent]); // eslint-disable-line react-hooks/exhaustive-deps
    const thumb = useRemoteThumb(thumbUrls, true);

    if (snap.asking) {
        return (
            <section className="cl-media-slot cl-media-slot--consent" role="dialog" aria-modal="false" aria-labelledby="cl-media-consent-title">
                <div className="cl-media-consent">
                    <div className="cl-media-consent__mark" aria-hidden="true">
                        {snap.provider === 'youtube'
                            ? <svg viewBox="0 0 24 24" width="22" height="22"><path fill="currentColor" d="M21.6 7.2a2.5 2.5 0 0 0-1.8-1.8C18.2 5 12 5 12 5s-6.2 0-7.8.4A2.5 2.5 0 0 0 2.4 7.2 26 26 0 0 0 2 12a26 26 0 0 0 .4 4.8 2.5 2.5 0 0 0 1.8 1.8C5.8 19 12 19 12 19s6.2 0 7.8-.4a2.5 2.5 0 0 0 1.8-1.8A26 26 0 0 0 22 12a26 26 0 0 0-.4-4.8ZM10 15V9l5.2 3L10 15Z" /></svg>
                            : <svg viewBox="0 0 24 24" width="22" height="22"><path fill="currentColor" d="M8 5.5v13l11-6.500z" /></svg>}
                    </div>
                    <div className="cl-media-consent__text">
                        <h3 id="cl-media-consent-title">{t('{app} plays videos from {site}', { app: appName, site })}</h3>
                        <p>{t('{site} sees your IP address when a video loads. Nothing loads until you say yes, and we only ask once for this server.', { site })}</p>
                    </div>
                    <div className="cl-media-consent__actions">
                        <button type="button" className="cl-media-btn" onClick={() => controller.answerConsent(false)}>{t('Not now')}</button>
                        <button type="button" className="cl-media-btn cl-media-btn--primary" autoFocus onClick={() => controller.answerConsent(true)}>{t('Play videos')}</button>
                    </div>
                </div>
            </section>
        );
    }

    if (snap.consent === 'declined') {
        return (
            <section className="cl-media-slot cl-media-slot--bar" aria-label={t('{site} videos', { site })}>
                <span>{t('{site} videos are off for you, so you see the queue but not the video.', { site })}</span>
                <button type="button" className="cl-media-btn" onClick={() => controller.turnOn()}>{t('Turn on videos')}</button>
            </section>
        );
    }

    if (!video || !src) return null;

    return (
        <section
            className={`cl-media-slot cl-media-slot--video${place ? ' cl-media-slot--placed' : ''}${place?.radius !== undefined ? ' cl-media-slot--app' : ''}`}
            style={place ? { left: place.left, top: place.top, width: place.width, height: place.height, borderRadius: place.radius, '--cl-media-stage-h': `${place.height}px` } as React.CSSProperties : undefined}
            aria-label={t('{site} player', { site })}
        >
            <div className="cl-media-slot__stage" onMouseEnter={() => controller.pointer(true)} onMouseLeave={() => controller.pointer(false)}>
                <iframe
                    key={video.key}
                    ref={mountFrame}
                    className="cl-media-slot__player"
                    src={src}
                    // Scheme+host only to YouTube, as for chat players (YouTubeEmbed.tsx): the page
                    // policy is no-referrer, and without this the player refuses to start (error 153).
                    referrerPolicy="strict-origin-when-cross-origin"
                    allow="autoplay; encrypted-media; fullscreen; picture-in-picture"
                    allowFullScreen
                    title={t('{site} video player', { site })}
                    sandbox={adapter?.sandbox}
                    onLoad={() => controller.attachFrame(frameRef.current?.contentWindow ?? null)}
                />
                {snap.cover && (
                    <div className="cl-media-cover" data-cover={snap.cover} style={thumb ? { backgroundImage: `url(${thumb})` } : undefined}>
                        <div className="cl-media-cover__in">
                            <span role="status">{snap.cover === 'loading' ? t('Loading the video…') : snap.cover === 'paused' ? t('Paused') : snap.cover === 'waiting' ? t('Press here to play') : t('{site} stopped sending the video.', { site })}</span>
                            {snap.cover === 'loading' && <span className="cl-media-cover__spin" aria-hidden="true" />}
                            {snap.cover === 'stopped' && (
                                <button type="button" className="cl-media-btn cl-media-btn--primary" onClick={() => controller.reload()}>{t('Load again')}</button>
                            )}
                        </div>
                    </div>
                )}
                {snap.state === 'error' && (
                    <div className="cl-media-slot__error" role="status">
                        {snap.error === 'not_embeddable'
                            ? t('The owner of this video does not allow it to play outside {site}.', { site })
                            : snap.error === 'not_found'
                                ? t('This video is private, removed or does not exist.')
                                : t('This video could not be played.')}
                    </div>
                )}
            </div>
        </section>
    );
};
