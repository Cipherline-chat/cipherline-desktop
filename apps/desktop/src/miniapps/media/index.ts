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
import { MediaSlotController, type MediaStateEvent } from './slotController';
import { createConsentStore } from './youtubeConsent';
import { loadYouTubeMeta } from '../../utils/youtubeMeta';
import { loadThumbs } from './thumbs';

export { MediaSlotController, MediaSlotError } from './slotController';
export type { MediaStateEvent, MediaSlotSnapshot } from './slotController';
export { MediaSlot } from './MediaSlot';
export type { MediaPlace } from './MediaSlot';
export { isMediaMethod, MEDIA_METHODS } from './mediaParams';

export function createMediaSlot(opts: { serverId: string; userId: string; emit(ev: MediaStateEvent): void }): MediaSlotController {
    return new MediaSlotController({
        serverId: opts.serverId,
        consent: createConsentStore(opts.userId),
        emit: opts.emit,
        fetchMeta: (id) => loadYouTubeMeta(id, typeof window !== 'undefined' ? window.electronAPI?.youtubeOEmbed : undefined),
        thumbs: (ids) => loadThumbs(ids),
    });
}
