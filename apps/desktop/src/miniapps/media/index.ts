/**
 * Host media slot for apps (contract §9.2). What P5's runtime uses:
 *
 *   const slot = createMediaSlot({ serverId, userId, emit: (ev) => port.event('media.state', ev) });
 *   // bridge router: every `media.youtube.*` request → slot.handle(method, params)
 *   //   (MediaSlotError.code is the bridge error code)
 *   // layout: <MediaSlot controller={slot} appName={manifest.name} /> above the AppFrame
 *   // frame closed: slot.dispose()
 *
 * Only for installs whose manifest holds the `media.youtube` capability.
 */
import { Miniapps } from '@cipherline/shared';
import { MediaSlotController, type MediaStateEvent } from './slotController';
import { createConsentStore } from './youtubeConsent';
import { loadYouTubeMeta } from '../../utils/youtubeMeta';
import { loadThumbs } from './thumbs';

const { mediaPageUrl, mediaRefOf } = Miniapps;

export { MediaSlotController, MediaSlotError } from './slotController';
export type { MediaStateEvent, MediaSlotSnapshot } from './slotController';
export { MediaSlot } from './MediaSlot';
export type { MediaPlace } from './MediaSlot';
export { isMediaMethod, MEDIA_METHODS } from './mediaParams';

/** A video's title and maker: YouTube by id; the other sites from the video's own page, as a link preview reads it. */
async function loadMeta(key: string): Promise<{ title: string; author: string } | null> {
    const api = typeof window !== 'undefined' ? window.electronAPI : undefined;
    const url = mediaPageUrl(key);
    if (mediaRefOf(key)?.provider === 'youtube') return loadYouTubeMeta(key, api?.youtubeOEmbed);
    const got = url ? await api?.unfurlLink?.(url) : null;
    const embed = got?.ok ? got.embed : null;
    if (!embed || typeof embed.title !== 'string' || !embed.title) return null;
    return { title: embed.title, author: typeof embed.author === 'string' ? embed.author : '' };
}

export function createMediaSlot(opts: { serverId: string; userId: string; emit(ev: MediaStateEvent): void }): MediaSlotController {
    return new MediaSlotController({
        serverId: opts.serverId,
        consent: createConsentStore(opts.userId),
        emit: opts.emit,
        fetchMeta: (key) => loadMeta(key),
        thumbs: (ids) => loadThumbs(ids),
    });
}
