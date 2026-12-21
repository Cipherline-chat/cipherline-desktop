/* eslint-disable react-refresh/only-export-components -- small helpers live beside the components they serve; hot reload of this file is not needed */
/**
 * An app channel's row in the channel list (contract §9.1): the app's tile instead of `#`, its name, and on the right
 * either who is in it right now (a count) or, when it is the open app, an "Open" mark. No unread dots for apps in v1.
 *
 * Owner 2026-12-13: a click opens the app, and a click on the open app closes it (so does the X in its header). The
 * second click of a quick double-click is ignored, so a reflexive double-click still just opens it. Keyboard: a real
 * button, Enter/Space do what a click does; the context menu key opens the channel menu.
 *
 * Phones: an app whose manifest does not list 'phone' never reaches a phone's list (contract §10). On desktop every
 * v1 app is listed; a phone-only app (none in v1) would be left out here the same way.
 */
import React from 'react';
import { AppTile } from './AppIdentity';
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
}

export function appRunsOnDesktop(raw: unknown): boolean {
    if (!Array.isArray(raw)) return true;
    return raw.includes('desktop');
}

export const AppChannelRow: React.FC<{
    ch: AppChannelRowData;
    className: string;
    onContextMenu?: (e: React.MouseEvent) => void;
    /** People in the shared session right now (from "Running now"). */
    hereCount?: number;
}> = ({ ch, className, onContextMenu, hereCount = 0 }) => {
    const s = useMiniapps();
    const installId = ch.miniapp_install_id ?? '';
    const open = !!installId && s.stage?.installId === installId;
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
            aria-label={t('{app}, app', { app: ch.name }) + (hereCount ? `, ${t('{count, plural, one {# person} other {# people}} here', { count: hereCount })}` : '')}
            aria-description={open ? t('Open. Press Enter to close it.') : t('Press Enter to open it.')}
            title={open ? t('Click to close {app}', { app: ch.name }) : (ch.topic ?? ch.name)}
            onClick={(e) => { if (e.detail <= 1) toggle(); }}
            onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggle(); } }}
            onContextMenu={onContextMenu}
            className={`${className} mapp-row`}
        >
            <AppTile appId={ch.miniapp_app_id ?? ''} name={ch.name} size={18} />
            <span className="truncate flex-1">{ch.name}</span>
            {open && <span className="mapp-row-open">{t('Open')}</span>}
            {hereCount > 0 && <span className="mapp-row-here" aria-hidden="true"><span className="mapp-live-dot" />{hereCount}</span>}
        </div>
    );
};
