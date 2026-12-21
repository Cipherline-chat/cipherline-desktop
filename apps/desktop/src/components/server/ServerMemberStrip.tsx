/**
 * ServerMemberStrip — the right panel snapped to a strip (collapsible right
 * panel, owner 2026-12-12/13): profile pictures only, each with its status
 * dot, offline ones dimmed. Clicking a face opens that member's profile.
 *
 * Scrolls like the server rail (owner 2026-12-13), without its look: the
 * native scrollbar is hidden and the rail's overlay scrollbar (RailScrollbar,
 * shown on hover / while scrolling, takes no width) sits in the strip's left
 * padding, so the faces stay truly centred whether or not the list scrolls.
 * No button and no count: the panel toggle is in the chat's top bar.
 *
 * Order never changes with presence (utils/rightPanelMode stripSections):
 * the roles shown separately first, in the member list's role order, then
 * everyone else, A-Z inside each; a thin divider between sections.
 *
 * The roster comes from utils/serverRosterCache (the same cache the full
 * panel reads), filtered to who can see the channel exactly like the full
 * list, and presence from the same resolver (utils/presenceState).
 */
import React, { useEffect, useMemo, useRef } from 'react';
import { useServerRoster } from '../../hooks/useServerRoster';
import { useChannelMemberFilter } from '../../hooks/useChannelMemberFilter';
import { filterMembers } from '../../utils/channelViewerCache';
import { refreshRoster, type RosterMember } from '../../utils/serverRosterCache';
import { resolvePresence } from '../../utils/presenceState';
import type { FriendStatusEntry, UserStatus } from '../../hooks/useUserStatus';
import { stripSections, RIGHT_PANEL_STRIP_PX } from '../../utils/rightPanelMode';
import { useIncrementalRows } from '../../hooks/useIncrementalRows';
import { RailScrollbar } from '../rail/RailScrollbar';
import { EncryptedAvatar } from '../EncryptedAvatar';
import { StatusIcon } from '../StatusIcon';
import { t } from '../../i18n';

interface Props {
    serverId: string;
    /** The open channel: the strip lists who can see it, like the full list. */
    channel: { channel_id: string; server_id: string; view_scope?: 'all' | 'restricted' } | null;
    token: string | null;
    userId: string | null;
    myStatus: string;
    friendStatuses: Record<string, unknown>;
    presenceAuthoritative: boolean;
    onOpenProfile: (uid: string, pos: { x: number; y: number }) => void;
}

const FACE_PX = 36;
const TILE_PX = FACE_PX + 8;
const ROW_PX = TILE_PX;

type Row = { kind: 'face'; m: RosterMember } | { kind: 'sep'; key: string };

export const ServerMemberStrip: React.FC<Props> = ({
    serverId, channel, token, userId, myStatus, friendStatuses, presenceAuthoritative, onOpenProfile,
}) => {
    const roster = useServerRoster(serverId);
    // Revalidate like the full panel does on open (stale-while-revalidate; a
    // fetch already in flight is shared, not repeated).
    useEffect(() => { if (token) refreshRoster(serverId, token).catch(() => { /* the full panel shows the error */ }); }, [serverId, token]);
    const memberFilter = useChannelMemberFilter(serverId, channel, token);

    const status = (m: RosterMember): UserStatus => (
        m.user_id === userId
            ? (myStatus as UserStatus)
            : resolvePresence(friendStatuses[m.user_id] as FriendStatusEntry | undefined, m, presenceAuthoritative).status
    );
    // Order depends on the roster, roles and the channel filter only (never on
    // presence), so a status change re-renders the dots without moving anyone.
    const rows = useMemo<Row[]>(() => {
        const members = filterMembers(roster?.members ?? [], memberFilter);
        const out: Row[] = [];
        stripSections(members, roster?.roles ?? []).forEach((s, i) => {
            if (i > 0) out.push({ kind: 'sep', key: `sep:${s.key}` });
            for (const m of s.members) out.push({ kind: 'face', m });
        });
        return out;
    }, [roster, memberFilter]);
    // Mount faces in batches as the strip scrolls (big servers).
    const inc = useIncrementalRows(`strip:${serverId}`, rows.length, 60, 600);
    const trackRef = useRef<HTMLUListElement | null>(null);

    const face = (m: RosterMember) => {
        const name = m.nickname || m.username || t('Unknown User');
        const st = status(m);
        const isOffline = st === 'offline';
        return (
            <li key={m.user_id} className="flex items-center justify-center shrink-0" style={{ width: TILE_PX, height: TILE_PX }}>
                <button
                    type="button"
                    className={`relative rounded-full outline-none focus-visible:ring-2 focus-visible:ring-cl-lume/70 transition-opacity ${isOffline ? 'opacity-45 hover:opacity-80' : 'hover:opacity-90'}`}
                    style={{ width: FACE_PX, height: FACE_PX }}
                    onClick={(e) => onOpenProfile(m.user_id, { x: e.clientX, y: e.clientY })}
                    title={name}
                    aria-label={isOffline ? t('{name}, offline', { name }) : name}
                    data-testid="member-strip-face"
                    data-offline={isOffline ? 'true' : undefined}
                >
                    <EncryptedAvatar
                        attachmentId={m.avatar_url ?? null}
                        userId={m.user_id}
                        token={token}
                        className="w-full h-full rounded-full overflow-hidden"
                        fallbackSize={14}
                        bypassFriendGate
                        disableClickProfile
                    />
                    {!isOffline && (
                        <span className="absolute bottom-[-2px] right-[-2px] flex items-center justify-center leading-none rounded-full border-2 border-[color:var(--status-backing,var(--cl-deep))] [--status-backing:var(--cl-deep)]">
                            <StatusIcon status={st} currentGame={null} size={9} />
                        </span>
                    )}
                </button>
            </li>
        );
    };

    const shown = rows.slice(0, inc.budget);
    return (
        <div className="cl-strip-box bg-cl-deep" style={{ width: RIGHT_PANEL_STRIP_PX }} data-testid="member-strip">
            <ul
                ref={trackRef}
                className="cl-strip-scroll"
                aria-label={t('Members')}
                data-testid="member-strip-scroll"
            >
                {shown.map(r => r.kind === 'face'
                    ? face(r.m)
                    : <li key={r.key} aria-hidden="true" className="shrink-0 self-center h-px w-6 my-1 bg-cl-border" data-testid="member-strip-sep" />)}
                {inc.hidden > 0 && <li ref={inc.sentinelRef} aria-hidden="true" className="shrink-0" style={{ height: inc.hidden * ROW_PX }} />}
            </ul>
            <RailScrollbar target={trackRef} />
        </div>
    );
};

export default ServerMemberStrip;
