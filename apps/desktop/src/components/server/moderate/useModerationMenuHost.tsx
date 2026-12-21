/**
 * Dashboard-side wiring for ModerationMenuContext: hands out the shared
 * moderation rows and renders the one ModerateMemberDialog they open.
 */
import React, { useCallback, useMemo, useState } from 'react';
import type { ModerationMenuApi } from '../../../contexts/ModerationMenuContext';
import { invalidateRoster, refreshRoster, getRoster } from '../../../utils/serverRosterCache';
import { requestMoment } from '../../../utils/moments';
import { ModerateMemberDialog } from './ModerateMemberDialog';
import type { ModAction } from './moderateModel';
import { buildModerationMenuItems } from './moderationMenu';

export interface ModerationMenuHostArgs {
    token: string | null | undefined;
    myUserId: string | null | undefined;
    servers: ReadonlyArray<{ server_id: string; name: string; owner_user_id: string }>;
    myPermissions: Readonly<Record<string, bigint>>;
    onOpenModHistory?: (memberId: string) => void;
}

interface Open { action: ModAction; serverId: string; userId: string; displayName: string; avatarUrl: string | null }

export function useModerationMenuHost({ token, myUserId, servers, myPermissions, onOpenModHistory }: ModerationMenuHostArgs): {
    api: ModerationMenuApi;
    node: React.ReactNode;
} {
    const [open, setOpen] = useState<Open | null>(null);

    const items = useCallback<ModerationMenuApi['items']>((serverId, userId, displayName, avatarUrl) => {
        if (!serverId) return [];
        const srv = servers.find(s => s.server_id === serverId);
        if (!srv) return [];
        const avatar = avatarUrl ?? getRoster(serverId)?.members.find(m => m.user_id === userId)?.avatar_url ?? null;
        return buildModerationMenuItems({
            perms: myPermissions[serverId] ?? 0n,
            viewerUserId: myUserId,
            ownerUserId: srv.owner_user_id,
            target: { userId, displayName, avatarUrl: avatar },
            openAction: (action, t) => setOpen({ action, serverId, userId: t.userId, displayName: t.displayName, avatarUrl: t.avatarUrl ?? null }),
            onOpenModHistory,
        });
    }, [servers, myPermissions, myUserId, onOpenModHistory]);

    const api = useMemo<ModerationMenuApi>(() => ({ items }), [items]);

    const srv = open ? servers.find(s => s.server_id === open.serverId) : null;
    const node = open && srv && token ? (
        <ModerateMemberDialog
            key={`${open.serverId}:${open.userId}:${open.action}`}
            action={open.action}
            serverId={open.serverId}
            serverName={srv.name}
            memberId={open.userId}
            memberName={open.displayName}
            avatarUrl={open.avatarUrl}
            token={token}
            myPermissions={myPermissions[open.serverId] ?? 0n}
            isOwner={srv.owner_user_id === myUserId}
            onDone={(r) => { if (r.action === 'ban') requestMoment('first-ban'); invalidateRoster(open.serverId); void refreshRoster(open.serverId, token, { force: true }).catch(() => { /* list refreshes on next open */ }); }}
            onOpenHistory={onOpenModHistory}
            onClose={() => setOpen(null)}
            overlayStyle={{ zIndex: 10020 }}
        />
    ) : null;

    return { api, node };
}
