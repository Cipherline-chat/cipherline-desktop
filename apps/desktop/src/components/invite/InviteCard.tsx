/**
 * The one shape of every invite in chat (owner 2026-12-24: "right now it's just a flat slab with a bunch of blank
 * space"): the picture on the left, what it is in the middle, the one button on the right, as wide as that needs.
 * Where there is no room for the button beside the words it goes under them. Server invites, app room invites, app
 * cards and the preview in the invite dialog all draw this.
 */
import React from 'react';
import './invite-card.css';

export type InviteCardProps = Omit<React.HTMLAttributes<HTMLDivElement>, 'title'> & {
    /** The 48 px picture: a server icon, an app tile, or a skeleton. */
    icon: React.ReactNode;
    title: React.ReactNode;
    /** The whole title, for when it is cut after two lines. */
    titleText?: string;
    action?: React.ReactNode;
    /** The server's banner, a strip the icon sits over. */
    banner?: React.ReactNode;
    /** What an app that shows video is playing (InvitePicture): 16:9 above everything, and the card one fixed width. */
    picture?: React.ReactNode;
    /** Over or done: the picture is greyed, the words stay readable. */
    dead?: boolean;
};

export const InviteCard = React.forwardRef<HTMLDivElement, InviteCardProps>(function InviteCard(
    { icon, title, titleText, action, banner, picture, dead, className, children, ...rest }, ref,
) {
    return (
        <div {...rest} ref={ref} className={`inv${banner ? ' inv--banner' : ''}${picture ? ' inv--video' : ''}${dead ? ' inv--dead' : ''}${className ? ` ${className}` : ''}`}>
            {banner && <div className="inv-banner" aria-hidden="true">{banner}</div>}
            {picture}
            <div className="inv-main">
                <div className="inv-icon">{icon}</div>
                <div className="inv-text">
                    <div className="inv-title" title={titleText} dir="auto">{title}</div>
                    {children}
                </div>
                {action && <div className="inv-action">{action}</div>}
            </div>
        </div>
    );
});
