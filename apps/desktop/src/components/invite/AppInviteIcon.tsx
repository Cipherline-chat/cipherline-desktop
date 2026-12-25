/**
 * The picture of an invite to something in an app: the server's icon with the app's tile on its corner, or the app's
 * tile alone when the server is not one this member has.
 */
import React from 'react';
import { ServerIcon } from '../server/ServerIcon';
import { AppTile } from '../../miniapps/ui/AppIdentity';
import { mentionsLinks } from '../../miniapps/mentions/host';
import { miniappsSessionToken } from '../../miniapps/cards/sendCard';

/** What this device already holds about a server: nothing is asked for. */
export const knownServer = (serverId: string | null | undefined) =>
    (serverId ? mentionsLinks()?.servers?.().find(s => s.serverId === serverId) : undefined) ?? null;

export const AppInviteIcon: React.FC<{ serverId: string | null | undefined; appId: string; appName: string; animate?: boolean; still?: boolean }> = ({ serverId, appId, appName, animate, still }) => {
    const server = knownServer(serverId);
    if (!server) return <AppTile appId={appId} name={appName} size={48} />;
    return (
        <>
            <ServerIcon
                serverId={server.serverId} name={server.name} token={miniappsSessionToken()} animate={animate} still={still} className="inv-servericon"
                attachmentId={server.icon?.attachmentId ?? null} keyB64={server.icon?.keyB64 ?? null} nonceB64={server.icon?.nonceB64 ?? null}
            />
            <span className="inv-badge"><AppTile appId={appId} name={appName} size={20} /></span>
        </>
    );
};
