import React from 'react';
import type { HeldFrame } from '../../utils/shareHoldFrame';
import { t } from '../../i18n';

/**
 * What stands in for a screen share while it republishes (utils/shareHold.ts): the
 * last frame, slightly dimmed so it does not read as a live picture, and a small
 * note that it is coming back. Pointer-transparent throughout, so the tile's click
 * and right-click behave exactly as they do on the video.
 */

/** The held frame. Sits where the <video> does and takes the same fit and corner clip. */
export const ShareHoldPicture = ({ frame, clipPath, subtle, plain }: { frame: HeldFrame; clipPath?: string; subtle?: boolean; plain?: boolean }) => {
    const hostRef = React.useRef<HTMLDivElement>(null);
    React.useLayoutEffect(() => {
        const host = hostRef.current;
        if (!host) return;
        host.replaceChildren(frame.canvas);
        return () => { host.replaceChildren(); };
    }, [frame]);
    return (
        <div
            ref={hostRef}
            aria-hidden="true"
            data-share-hold-frame=""
            className="absolute inset-0 z-[1] pointer-events-none"
            style={{ clipPath, filter: plain ? undefined : subtle ? 'brightness(0.86) saturate(0.9)' : 'brightness(0.62) saturate(0.85)' }}
        />
    );
};

/**
 * The note. Fades in after a beat (index.css) so the quick republishes, which are
 * over in well under a second, do not flash text at anyone. On a tile too narrow
 * for the words it is just the dot. `belowAvatar`: no frame could be taken, so the
 * tile's centred avatar is showing and the note goes under it.
 */
export const ShareHoldNote = ({ belowAvatar, avatarPx = 0 }: { belowAvatar: boolean; avatarPx?: number }) => (
    <div
        role="status"
        aria-label={t('Changing stream settings. The stream will be back shortly.')}
        data-share-hold-note=""
        className="@container absolute inset-0 z-[6] flex items-center justify-center pointer-events-none"
    >
        <div
            className="cl-share-hold-note flex items-center gap-2 bg-pure-black/55 backdrop-blur-sm rounded-lg px-3 py-1.5"
            style={belowAvatar ? { transform: `translateY(${avatarPx / 2 + 26}px)` } : undefined}
        >
            <span className="cl-share-hold-dot w-1.5 h-1.5 rounded-full bg-cl-lume shrink-0" />
            <span className="hidden @[220px]:inline text-pure-white/90 text-xs font-medium whitespace-nowrap">
                {t('Changing stream settings')}</span>
        </div>
    </div>
);

/**
 * The sharer's window (a game they clicked away from) is not sending new pictures
 * (windowShareStarve.ts, SHARE_IDLE_ATTR). Said instead of leaving a frozen frame
 * that looks like a broken stream; it goes when the sharer's pictures resume.
 */
export const ShareIdleNote = () => (
    <div
        role="status"
        data-share-idle-note=""
        className="@container absolute inset-x-0 bottom-3 z-[6] flex items-center justify-center pointer-events-none"
    >
        <div className="flex items-center gap-2 bg-pure-black/60 backdrop-blur-sm rounded-lg px-3 py-1.5 max-w-[92%]">
            <span className="w-1.5 h-1.5 rounded-full bg-cl-lume shrink-0" />
            <span className="hidden @[260px]:inline text-pure-white/90 text-xs font-medium leading-snug">
                {t('The sharer’s game isn’t sending new pictures right now (it may be paused or minimized).')}</span>
        </div>
    </div>
);
