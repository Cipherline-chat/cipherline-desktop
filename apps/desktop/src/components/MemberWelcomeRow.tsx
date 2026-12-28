import React, { useState } from 'react';
import { EncryptedAvatar } from './EncryptedAvatar';
import { useOpenProfile, type ProfileAnchor } from '../contexts/ProfileOpenContext';
import { botOf } from '../utils/apps/botPeople';
import { welcomeLineParts, type WelcomeKind } from '../utils/welcomeLines';
import '../styles/member-welcome.css';

/**
 * A member joined / left row as a WELCOME (owner, 2026-12-04: "make them look
 * more like a welcome ... some random welcome every time ... I want things like
 * the profile pictures to be shown as well").
 *
 * Presentational only: ChatPane resolves who the row is about (name, avatar)
 * and owns the row's id, context menu and focus; this draws the
 * card. The line is one of a large pool picked by the ROW ID
 * (utils/welcomeLines.ts), so it never changes on re-render and every device
 * shows the same one.
 *
 *   join   a lume-tinted card, "Welcome" eyebrow
 *   leave  the same shape, quiet and neutral, "Goodbye"
 *
 * No corner badge on the avatar (owner, 2026-12-04: "leave that out").
 *
 * The avatar is the same EncryptedAvatar every message row uses (static and
 * animated GIF / WebP alike: the first frame at rest, playing while the card
 * is hovered, like a message author's avatar while its name is hovered). Just
 * the picture: no decoration, no ring, no badge (owner, 2026-12-04: "leave out
 * the avatar rings around their picture. just do their pic"). Clicking anywhere on the card (avatar,
 * name, line) opens their profile (owner, 2026-12-04: "make sure you can click
 * the thing too and it shows their profile"); the name is the keyboard button
 * for it. Finishing a text selection on the card is not a click. A deleted
 * account (no id) is neither clickable nor pictured,
 * and its card is the quiet neutral one with a plain line ("Deleted user
 * joined the server.") - a cheery welcome would greet nobody.
 */
export interface MemberWelcomeRowProps {
    rowId: string;
    kind: WelcomeKind;
    /** Null = the account was deleted. */
    userId: string | null;
    name: string;
    avatarId: string | null;
    token: string | null;
    /** "Today at 3:42 PM" and the full date for the tooltip (utils/systemRowTime). */
    timeLabel: string | null;
    timeTitle?: string;
    /** Server channels show strangers' avatars (the same rule message rows use). */
    bypassFriendGate: boolean;
    /** Opens the profile (ChatPane passes the server's role context, like a click on an
     *  author's name). Without it the card falls back to the global profile opener. */
    onOpenProfile?: (anchor: ProfileAnchor) => void;
}

export const MemberWelcomeRow: React.FC<MemberWelcomeRowProps> = ({
    rowId, kind, userId, name, avatarId, token, timeLabel, timeTitle, bypassFriendGate, onOpenProfile,
}) => {
    const [hovered, setHovered] = useState(false);
    const openProfile = useOpenProfile();
    const gone = !userId;
    const { before, after } = welcomeLineParts(rowId, kind, gone);
    const canOpen = !gone && !botOf(userId) && !!(onOpenProfile || openProfile);
    const open = (e: React.MouseEvent) => {
        if (!canOpen || e.button !== 0) return;
        // Dragging to select the line ends in a click on the card: that is a selection, not "open the profile".
        const sel = window.getSelection?.();
        if (sel && !sel.isCollapsed && sel.anchorNode && e.currentTarget.contains(sel.anchorNode)) return;
        e.stopPropagation();
        const anchor = { x: e.clientX, y: e.clientY };
        if (onOpenProfile) onOpenProfile(anchor);
        else openProfile!(userId!, anchor);
    };
    const tag = gone ? (kind === 'join' ? 'Joined' : 'Left') : kind === 'join' ? 'Welcome' : 'Goodbye';
    return (
        <div
            className={`cl-welcome cl-welcome--${kind}${gone ? ' cl-welcome--gone' : ''}${canOpen ? ' cl-welcome--opens' : ''}`}
            data-welcome-kind={kind}
            title={timeTitle}
            onClick={canOpen ? open : undefined}
            onMouseEnter={() => setHovered(true)}
            onMouseLeave={() => setHovered(false)}
        >
            <span className="cl-welcome__av">
                <EncryptedAvatar
                    attachmentId={avatarId}
                    userId={userId}
                    token={token}
                    className="w-full h-full"
                    fallbackSize={20}
                    bypassFriendGate={bypassFriendGate}
                    playing={hovered}
                    // The card opens the profile (with the server's role context); the avatar's own
                    // click would open it first, without that context, and swallow the card's.
                    disableClickProfile={!!onOpenProfile}
                />
            </span>
            <span className="cl-welcome__body">
                <span className="cl-welcome__eyebrow">
                    <span className="cl-welcome__tag">{tag}</span>
                    {timeLabel && <span className="cl-welcome__time" data-system-row-time>· {timeLabel}</span>}
                </span>
                <span className="cl-welcome__line">
                    {before}
                    {canOpen ? (
                        <button
                            type="button"
                            className="cl-welcome__name"
                            onClick={open}
                        >
                            {name}
                        </button>
                    ) : (
                        <span className="cl-welcome__name">{name}</span>
                    )}
                    {after}
                </span>
            </span>
        </div>
    );
};
