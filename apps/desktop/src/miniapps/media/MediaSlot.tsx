/**
 * The media slot P5 places above an app frame that holds `media.youtube` (contract §9.2).
 *
 * Draws, outside the app frame and in host UI only:
 *  - the consent card the first time an app asks to load a video in this server (owner D2);
 *  - YouTube's player (youtube-nocookie.com, the same frame attributes as a chat link's player),
 *    never smaller than 200 × 200 and never hidden while it plays (YouTube's terms: the player is
 *    visible, no audio-only playback);
 *  - a short bar when the member said "Not now", with "Turn on videos";
 *  - a plain message when a video cannot be embedded.
 */
import React, { useEffect, useMemo, useRef, useSyncExternalStore } from 'react';
import { controlledPlayerSrc } from './youtubeProtocol';
import type { MediaSlotController } from './slotController';
import { t } from '../../i18n';
import './media-slot.css';

export interface MediaSlotProps {
    controller: MediaSlotController;
    /** The app's display name, for the consent card ("Watch Party plays videos from YouTube"). */
    appName: string;
    /** The page origin YouTube's player may be driven from. Defaults to this page's. */
    origin?: string;
}

export const MediaSlot: React.FC<MediaSlotProps> = ({ controller, appName, origin }) => {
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

    const pageOrigin = origin ?? (typeof window !== 'undefined' ? window.location.origin : '');
    const video = snap.video;
    // The src is fixed per mount (`key`): later videos go in with loadVideoById, not a new frame.
    const src = useMemo(
        () => (video ? controlledPlayerSrc(video.id, pageOrigin, video.start, true) : null),
        // eslint-disable-next-line react-hooks/exhaustive-deps
        [video?.key, pageOrigin],
    );

    if (snap.asking) {
        return (
            <section className="cl-media-slot cl-media-slot--consent" role="dialog" aria-modal="false" aria-labelledby="cl-media-consent-title">
                <div className="cl-media-consent">
                    <div className="cl-media-consent__mark" aria-hidden="true">
                        <svg viewBox="0 0 24 24" width="22" height="22"><path fill="currentColor" d="M21.6 7.2a2.5 2.5 0 0 0-1.8-1.8C18.2 5 12 5 12 5s-6.2 0-7.8.4A2.5 2.5 0 0 0 2.4 7.2 26 26 0 0 0 2 12a26 26 0 0 0 .4 4.8 2.5 2.5 0 0 0 1.8 1.8C5.8 19 12 19 12 19s6.2 0 7.8-.4a2.5 2.5 0 0 0 1.8-1.8A26 26 0 0 0 22 12a26 26 0 0 0-.4-4.8ZM10 15V9l5.2 3L10 15Z" /></svg>
                    </div>
                    <div className="cl-media-consent__text">
                        <h3 id="cl-media-consent-title">{t('{app} plays videos from YouTube', { app: appName })}</h3>
                        <p>{t('YouTube sees your IP address when a video loads. Nothing loads until you say yes, and we only ask once for this server.')}</p>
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
            <section className="cl-media-slot cl-media-slot--bar" aria-label={t('YouTube videos')}>
                <span>{t('YouTube videos are off for you, so you see the queue but not the video.')}</span>
                <button type="button" className="cl-media-btn" onClick={() => controller.turnOn()}>{t('Turn on videos')}</button>
            </section>
        );
    }

    if (!video || !src) return null;

    return (
        <section className="cl-media-slot cl-media-slot--video" aria-label={t('YouTube player')}>
            <div className="cl-media-slot__stage">
                <iframe
                    key={video.key}
                    ref={frameRef}
                    className="cl-media-slot__player"
                    src={src}
                    // Scheme+host only to YouTube, as for chat players (YouTubeEmbed.tsx): the page
                    // policy is no-referrer, and without this the player refuses to start (error 153).
                    referrerPolicy="strict-origin-when-cross-origin"
                    allow="autoplay; encrypted-media; picture-in-picture"
                    allowFullScreen
                    title={t('YouTube video player')}
                    onLoad={() => controller.attachFrame(frameRef.current?.contentWindow ?? null)}
                />
                {snap.state === 'error' && (
                    <div className="cl-media-slot__error" role="status">
                        {snap.error === 'not_embeddable'
                            ? t('The owner of this video does not allow it to play outside YouTube.')
                            : snap.error === 'not_found'
                                ? t('This video is private, removed or does not exist.')
                                : t('This video could not be played.')}
                    </div>
                )}
            </div>
        </section>
    );
};
