/**
 * What is playing, on an invite to an app that plays video (owner 2026-12-24: "the invite showed the video preview of
 * the video that was playing, and it can update as videos change").
 *
 * The id comes from the room's card, which an app wrote: only an 11-character YouTube id is taken from it. The picture
 * is fetched exactly like a YouTube link's in chat (through the main process, no cookies, no referrer) and follows the
 * same two settings, "show embeds" and "load images", AND the member's own yes to YouTube for this server (the one
 * Watch Party asks before it plays anything): fetching the picture tells YouTube this computer's address. The box is the same size with and without a picture.
 */
import React, { useEffect, useState, useSyncExternalStore } from 'react';
import { Clapperboard } from 'lucide-react';
import { useRemoteThumb } from '../embeds/useRemoteThumb';
import { useImagesAutoLoad, useShowEmbeds } from '../../hooks/usePrivacySettings';
import { isYouTubeId, youTubeThumbUrls } from '../../utils/youtubeLink';
import { createConsentStore, subscribeConsent } from '../../miniapps/media/youtubeConsent';
import { miniappsIdentity } from '../../miniapps/runtime/records';
import { t } from '../../i18n';

/** Apps whose invites keep room for a picture, whether or not one is there yet. */
export const SHOWS_VIDEO: ReadonlySet<string> = new Set(['cl.watchparty']);

/** How long the last picture may stand in for the next one. */
const LATE_MS = 6_000;

/** `data.video.youtube` of a room's card, or null. */
export function videoIdOf(data: unknown): string | null {
    const video = data && typeof data === 'object' ? (data as { video?: unknown }).video : null;
    const id = video && typeof video === 'object' ? (video as { youtube?: unknown }).youtube : null;
    return isYouTubeId(id) ? id : null;
}

export const InvitePicture: React.FC<{
    videoId: string | null;
    /** The card is on or near the screen: nothing is fetched for one nobody has scrolled to. */
    near: boolean;
    /** The room's card has been read, so "nothing playing" is known and not guessed. */
    known: boolean;
    /** The small one beside the words (the invite dialog). */
    thumb?: boolean;
    /** The server the app is in: whose YouTube yes counts. */
    serverId: string | null;
}> = ({ videoId, near, known, thumb, serverId }) => {
    const embeds = useShowEmbeds();
    const images = useImagesAutoLoad();
    const agreed = () => {
        const me = miniappsIdentity()?.userId;
        return !!me && !!serverId && createConsentStore(me).get(serverId) === 'granted';
    };
    const consented = useSyncExternalStore(subscribeConsent, agreed, agreed);
    const allowed = embeds && images && consented;
    const urls = videoId ? youTubeThumbUrls(videoId) : null;
    const src = useRemoteThumb(urls, allowed && near);
    // The last picture stays under the next one, so a change of video never blinks.
    const [frames, setFrames] = useState<{ cur: string | null; prev: string | null }>({ cur: null, prev: null });
    // A new video whose picture does not come must not keep wearing the last one.
    useEffect(() => {
        if (!videoId || src) return;
        const late = setTimeout(() => setFrames({ cur: null, prev: null }), LATE_MS);
        return () => clearTimeout(late);
    }, [videoId, src]);
    if (!videoId || !allowed) {
        if (frames.cur) setFrames({ cur: null, prev: null });
    } else if (src && src !== frames.cur) setFrames({ cur: src, prev: frames.cur });

    const why = videoId && !(embeds && images) ? t('Video previews are off') : videoId && !consented ? t('Videos from YouTube are not on for you yet') : !videoId && known ? t('Nothing playing yet') : null;
    return (
        <div className={`inv-picture${thumb ? ' inv-picture--thumb' : ''}`} data-testid="invite-picture">
            {frames.cur ? (
                <>
                    {frames.prev && <img key={frames.prev} src={frames.prev} alt="" />}
                    <img key={frames.cur} src={frames.cur} alt="" className="inv-picture-new" />
                </>
            ) : (
                <span className="inv-picture-idle">
                    <Clapperboard size={thumb ? 18 : 24} aria-hidden="true" />
                    {!thumb && why && <span>{why}</span>}
                </span>
            )}
        </div>
    );
};
