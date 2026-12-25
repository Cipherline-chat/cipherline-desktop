/**
 * ServerIcon — renders a server's icon attachment, with the 2-letter
 * abbreviation as fallback. Decrypts the encrypted blob client-side using
 * the inline key + nonce stored on the Server row.
 *
 * Why a separate component (vs reusing EncryptedAvatar):
 *   - Server icons aren't user-scoped (no friend-gate / profile-open click),
 *     so the EncryptedAvatar hooks would be no-ops at best.
 *   - The fallback shape is different: a colored abbreviation card, not a
 *     single-person silhouette.
 *
 * Animated icons / banners (GIF, animated WebP - free for everyone): the same
 * rule as animated avatars. A list shows the FIRST FRAME and plays on hover;
 * a surface that IS the open server (its banner, its settings preview) passes
 * `animate`. Nothing plays while Cipherline is not the focused window
 * (utils/animatedImage `useStillGate`). Static images ignore all of it.
 *
 * Sizes: pass `className` for the wrapper (controls dimensions). The
 * abbreviation auto-scales relative to the wrapper's font size — set
 * `text-[Npx]` in className to match the size you want.
 */

import React, { useState } from 'react';
import { useEncryptedAvatar, avatarUrlMime } from '../../hooks/useEncryptedAvatar';
import { mayBeAnimated, useStillGate } from '../../utils/animatedImage';
import { userColor } from '../../utils/avatarColor';
import { serverAbbreviation } from '../../utils/serverAbbreviation';
import { safeImageSrc } from '../../utils/safeMediaUrl';

interface Props {
    /** Server id — drives the deterministic fallback color. */
    serverId: string;
    /** Server name — drives the 2-letter abbreviation in the fallback. */
    name: string;
    attachmentId: string | null;
    keyB64: string | null;
    nonceB64: string | null;
    token: string | null;
    /** Wrapper classes (size, rounding). */
    className?: string;
    /** An animated image plays here (while the app is in front). Default false:
     *  lists show the first frame and play on hover. The server rail passes this
     *  only for the server you are in (owner 2026-10-31). */
    animate?: boolean;
    /** A PARENT says "play now" (e.g. the pointer is over the rail tile around
     *  this icon). Transient, unlike `animate`. */
    playing?: boolean;
    /** Hover and `playing` move nothing (reduced motion, or an invite scrolled out of sight); `animate` is then left off too. */
    still?: boolean;
    /** This is the server's BANNER, drawn wide (masthead, settings preview),
     *  not its icon. Tells the image cache to keep the full picture: without it
     *  the cache treats the image like an avatar, and a build that shrinks
     *  avatars to display size (Cipherline Next's RAM work) turned a 1200 px
     *  banner into a ~200 px copy stretched across the channel list. */
    banner?: boolean;
}

const BANNER_KIND = { kind: 'banner' } as const;

// Memoised: every prop is a primitive, and the rail re-renders all its tiles on
// each Dashboard commit (a server switch is ~15 commits); without it each icon
// re-ran its hooks every time (~40 ms of a switch with 7 servers, measured 2026-12-11).
export const ServerIcon = React.memo(ServerIconImpl);
ServerIcon.displayName = 'ServerIcon';

function ServerIconImpl({ serverId, name, attachmentId, keyB64, nonceB64, token, className, animate = false, playing: told = false, still = false, banner = false }: Props) {
    const inlineKey = (attachmentId && keyB64 && nonceB64) ? { keyB64, nonceB64 } : null;
    // Only a validated image URL (blob:, data:image/*, trusted https) ever reaches <img src>.
    const fullUrl = safeImageSrc(useEncryptedAvatar(attachmentId, token, inlineKey, banner ? BANNER_KIND : undefined)) ?? null;
    const mime = avatarUrlMime(fullUrl);
    const [over, setHovered] = useState(false);
    const hovered = over && !still;
    const playing = told && !still;
    const url = useStillGate(fullUrl, mime, animate || hovered || playing);
    // Kept on while `animate` is true: clicking a rail tile turns `animate` on under
    // the pointer, and dropping these then missed the leave, so the icon kept playing
    // after you moved to another server.
    const hover = mayBeAnimated(mime)
        ? { onMouseEnter: () => setHovered(true), onMouseLeave: () => setHovered(false) }
        : undefined;


    if (url) {
        // data-av-id: lets the next launch's painted Home copy hand this picture to the first build (utils/avatarSeed.ts).
        return <img src={url} alt={name} decoding="async" data-av-id={attachmentId ?? undefined} className={`object-cover ${className ?? ''}`} {...hover} />;
    }

    const bg = userColor(serverId);
    return (
        <div
            className={`flex items-center justify-center font-bold ${className ?? ''}`}
            style={{ backgroundColor: bg, color: '#000000' }}
            title={name}
            {...hover}
        >
            {serverAbbreviation(name)}
        </div>
    );
}
