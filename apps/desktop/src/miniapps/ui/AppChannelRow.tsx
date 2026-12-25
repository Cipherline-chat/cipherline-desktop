/* eslint-disable react-refresh/only-export-components -- small helpers live beside the components they serve; hot reload of this file is not needed */
/**
 * An app channel's row in the channel list (contract §9.1): the app's tile instead of `#`, its name, and on the right
 * when it is the open app, a small X: pressing the row again closes it. (It used to be the word "Open", which cut off
 * "Event Calendar".) Then the faces of the people in the app's rooms (§22, AppRowFaces.tsx), and furthest right the
 * unread mark of a text channel, drawn by the channel list itself (§25).
 *
 * Owner 2026-12-13: a click opens the app, and a click on the open app closes it (so does the X in its header). The
 * second click of a quick double-click is ignored, so a reflexive double-click still just opens it. Keyboard: a real
 * button, Enter/Space do what a click does; the context menu key opens the channel menu.
 *
 * An app that does not run on this computer keeps its row, a little dimmer, with a small phone sign; opening it says so
 * (../platforms.tsx).
 */
import type { Miniapps } from '@cipherline/shared';
import React from 'react';
import { Smartphone, X } from 'lucide-react';
import { appRunsOnDesktop } from '../platforms';
import { AppTile } from './AppIdentity';
import { AppRowFaces, inRoomsSentence } from './AppRowFaces';
import { useAppFaces } from '../runtime/roomFaces';
import { miniappsStore, useMiniapps } from '../store';
import { t } from '../../i18n';
import './miniapps.css';

/** App ids we know the look of, from the channel row (P2 sends `miniapp_app_id`); unknown = letter tile. */
export interface AppChannelRowData {
    channel_id: string;
    server_id: string;
    name: string;
    topic?: string | null;
    miniapp_install_id?: string | null;
    miniapp_app_id?: string | null;
    miniapp_platforms?: unknown;
    /** The app may notify (§25.3): the row's menu offers "Notifications". */
    miniapp_notify?: boolean;
    /** §2.1: the app has its own chat, and what it allows. */
    miniapp_chat?: Miniapps.AppChat;
}

export { appRunsOnDesktop };

export const AppChannelRow: React.FC<{
    ch: AppChannelRowData;
    className: string;
    onContextMenu?: (e: React.MouseEvent) => void;
    token?: string | null;
    /** The channel list's unread mark for this row, its words for a screen reader, and what a muted channel looks like. */
    mark?: React.ReactNode;
    markLabel?: string;
    muted?: React.ReactNode;
    dimmed?: boolean;
    unreadAnchor?: string;
}> = ({ ch, className, onContextMenu, token = null, mark, markLabel, muted, dimmed, unreadAnchor }) => {
    const s = useMiniapps();
    const installId = ch.miniapp_install_id ?? '';
    const open = !!installId && s.stage?.installId === installId;
    const faces = useAppFaces(installId);
    const elsewhere = !appRunsOnDesktop(ch.miniapp_platforms);
    const toggle = () => {
        if (!installId) return;
        miniappsStore.toggleStage({ installId, serverId: ch.server_id, channelId: ch.channel_id, appId: ch.miniapp_app_id ?? '' });
    };
    return (
        <div
            role="button"
            tabIndex={0}
            data-channel-id={ch.channel_id}
            data-mapp-row={installId}
            aria-current={open ? 'page' : undefined}
            aria-pressed={open}
            aria-label={t('{app}, app', { app: ch.name }) + (elsewhere ? `, ${t('only for phones')}` : '') + (faces ? `, ${inRoomsSentence(faces)}` : '') + (markLabel ? `, ${markLabel}` : '')}
            aria-description={open ? t('Open. Press Enter to close it.') : t('Press Enter to open it.')}
            title={open ? t('Click to close {app}', { app: ch.name }) : elsewhere ? t('{app} is only for phones', { app: ch.name }) : (ch.topic ?? ch.name)}
            onClick={(e) => { if (e.detail <= 1) toggle(); }}
            onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggle(); } }}
            onContextMenu={onContextMenu}
            className={`${className} mapp-chan-row`}
            data-unread-anchor={unreadAnchor}
        >
            <AppTile appId={ch.miniapp_app_id ?? ''} name={ch.name} size={18} />
            <span className={`truncate flex-1 mapp-chan-name ${dimmed ? 'opacity-50' : elsewhere ? 'opacity-60' : ''}`}>{ch.name}</span>
            {elsewhere && <Smartphone size={13} className="mapp-chan-elsewhere" aria-hidden="true" />}
            {muted}
            {open && <span className="mapp-chan-open" aria-hidden="true"><X size={13} /></span>}
            {faces && <AppRowFaces faces={faces} token={token} />}
            {mark}
        </div>
    );
};
