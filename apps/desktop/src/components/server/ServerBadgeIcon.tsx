/**
 * A server's icon with a small mark on its corner: the app's tile on an invite to an app, a # on a channel a thing can
 * be sent to (owner 2026-12-24: the server's icon, not a bare hashtag). The mark is ringed in the colour behind it
 * (`--sbi-ring`), so set that on rows that change colour.
 */
import React from 'react';
import { Hash } from 'lucide-react';
import { ServerIcon } from './ServerIcon';
import type { ServerIconRef } from '../../miniapps/mentions/host';
import './server-badge-icon.css';

export const ServerBadgeIcon: React.FC<{
    serverId: string;
    name: string;
    icon: ServerIconRef | null | undefined;
    token: string | null;
    /** `'#'` for a channel; anything else is drawn as it is (an app tile). */
    badge: '#' | React.ReactNode;
    /** The pointer or the keyboard is on the row: an animated icon plays. */
    playing?: boolean;
}> = ({ serverId, name, icon, token, badge, playing }) => (
    <span className="sbi" aria-hidden="true">
        <ServerIcon
            serverId={serverId} name={name} token={token} playing={playing} className="sbi-icon"
            attachmentId={icon?.attachmentId ?? null} keyB64={icon?.keyB64 ?? null} nonceB64={icon?.nonceB64 ?? null}
        />
        <span className={`sbi-badge${badge === '#' ? ' sbi-badge--hash' : ''}`}>{badge === '#' ? <Hash size={11} strokeWidth={3} /> : badge}</span>
    </span>
);
