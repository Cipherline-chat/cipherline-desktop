import React, { useEffect, useRef, useState } from 'react';
import type { ChannelInfo, ServerInfo } from '../../../hooks/useServers';
import { MemberActivityCard } from '../community/MemberActivityCard';
import { ServerGuidePage } from './ServerGuidePage';
import { canManageAutomationsClient } from '../community/automationsModel';
import type { GuideSettingsTab } from './ServerGuideEditor';
import { ServerPageShell } from './ServerPageShell';
import { ServerRolesPage } from './ServerRolesPage';
import { SERVER_PAGE_TITLE, listenServerPages, type ServerPageRequest } from './serverPages';

const NO_CHANNELS: ChannelInfo[] = [];
/** Matches ClModal's exit transition, so the page fades out before it unmounts. */
const EXIT_MS = 260;

/**
 * Draws the server menu's member pages (Server guide, Roles, Leaderboard & my activity), whoever asked for them (`openServerPage`).
 * Mounted ONCE by Dashboard. One page at a time, in one pop-up: a page asking for another (the guide's "Choose your roles", a welcome
 * card's role button inside the guide) swaps the content in place, and closing returns focus to whatever opened the first one.
 * A request for a server this account is no longer in is not claimed, and a page whose server goes away closes itself.
 */
export const ServerPagesHost: React.FC<{
    token: string | null;
    userId: string | null;
    servers: readonly ServerInfo[];
    channelsOf: (serverId: string) => ChannelInfo[] | undefined;
    /** Go to a channel (the guide's "Where to start"); the page closes first. */
    onOpenChannel: (channelId: string) => void;
    /** This account's server-level permissions (the guide's "Edit guide" shows for Manage Server / Administrator; UX only). */
    permsOf?: (serverId: string) => bigint | undefined;
    /** Open Server Settings for that server on a tab; returns false when it cannot from here (the page then hides the shortcut). */
    canOpenSettings?: (serverId: string) => boolean;
    onOpenSettings?: (serverId: string, tab: GuideSettingsTab) => void;
}> = ({ token, userId, servers, channelsOf, onOpenChannel, permsOf, canOpenSettings, onOpenSettings }) => {
    const [req, setReq] = useState<ServerPageRequest | null>(null);
    const [closing, setClosing] = useState(false);
    const serversRef = useRef(servers);
    useEffect(() => { serversRef.current = servers; }, [servers]);
    const closeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

    useEffect(() => listenServerPages(r => {
        if (!serversRef.current.some(s => s.server_id === r.serverId)) return false;
        if (closeTimer.current) { clearTimeout(closeTimer.current); closeTimer.current = null; }
        setClosing(false);
        setReq({ ...r });
        return true;
    }), []);
    useEffect(() => () => { if (closeTimer.current) clearTimeout(closeTimer.current); }, []);

    const close = () => {
        if (closeTimer.current) return;
        setClosing(true);
        closeTimer.current = setTimeout(() => { closeTimer.current = null; setReq(null); setClosing(false); }, EXIT_MS);
    };

    const server = req ? servers.find(s => s.server_id === req.serverId) ?? null : null;
    // The server went away (left, removed, deleted) while its page was open.
    useEffect(() => {
        // eslint-disable-next-line react-hooks/set-state-in-effect -- nothing left to show
        if (req && !server) setReq(null);
    }, [req, server]);
    if (!req || !server) return null;

    const channels = channelsOf(server.server_id) ?? NO_CHANNELS;
    const page = req.page;
    return (
        <ServerPageShell
            open={!closing}
            server={server}
            token={token}
            title={SERVER_PAGE_TITLE[page]}
            pageKey={page}
            onClose={close}
            testId={`server-page-${page}`}
        >
            {page === 'guide' && (
                <ServerGuidePage
                    key={server.server_id}
                    server={server}
                    token={token}
                    channels={channels}
                    focusRules={req.focus === 'rules'}
                    onOpenChannel={id => { close(); onOpenChannel(id); }}
                    onOpenRoles={() => setReq({ serverId: server.server_id, page: 'roles' })}
                    canEdit={canManageAutomationsClient(permsOf?.(server.server_id) ?? 0n)}
                    userId={userId}
                    onOpenSettings={onOpenSettings && canOpenSettings?.(server.server_id) ? tab => { close(); onOpenSettings(server.server_id, tab); } : undefined}
                />
            )}
            {page === 'roles' && <ServerRolesPage key={server.server_id} serverId={server.server_id} token={token} channels={channels} firstMenuId={req.menuId} />}
            {page === 'activity' && <MemberActivityCard key={server.server_id} server={{ server_id: server.server_id, name: server.name }} token={token} userId={userId} />}
        </ServerPageShell>
    );
};

export default ServerPagesHost;
