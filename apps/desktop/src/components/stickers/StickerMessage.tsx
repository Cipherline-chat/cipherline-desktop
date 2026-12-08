/**
 * A sticker message in the feed: the image, large (STICKER_DISPLAY_PX = 160
 * CSS px, stored at 2x), no text and no card chrome. The message's `text` is
 * only the fallback an older client shows. Right-click on the row offers "Add
 * to My stickers" (ChatPane's message menu, `addToMyStickersItem`).
 */
import React from 'react';
import { STICKER_DISPLAY_PX } from '@cipherline/shared';
import { StickerImage } from './StickerImage';
import { ExplicitGuard } from '../explicit/ExplicitMedia';
import type { StickerRef } from '../../utils/stickers/wire';
import type { ExplicitLabel } from '@cipherline/shared';
import { t } from '../../i18n';

export const StickerMessage: React.FC<{ sticker: StickerRef; token: string | null; size?: number; explicitLabel?: ExplicitLabel | null; explicitKey?: string | null }> = ({ sticker, token, size = STICKER_DISPLAY_PX, explicitLabel = null, explicitKey = null }) => (
    <div
        className="cl-sticker-msg mt-0.5 inline-flex"
        role="group"
        aria-label={t('Sticker: {stickerName}', { stickerName: sticker.name })}
        data-sticker-source={sticker.source}
        style={{ width: size, height: size }}
    >
        {/* Explicit-image filter (utils/explicitBlur): acts on the SENDER's label only; the viewer never classifies. */}
        <ExplicitGuard label={explicitLabel} cacheKey={explicitKey ?? `st:${sticker.source}:${sticker.id}`} surface="media" noun="sticker" style={{ borderRadius: 12 }}>
            <StickerImage sticker={sticker} token={token} size={size} />
        </ExplicitGuard>
    </div>
);

export default StickerMessage;
