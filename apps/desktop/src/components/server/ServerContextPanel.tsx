/**
 * ServerContextPanel — the right-hand panel of a server: search, pinned messages and the member list (grouped by hoisted
 * role, then online and offline). It can be closed at any time, also during a call.
 *
 * With `section="calls"` it is the HOST of the calls in the channel list (owner 2026-12-24: calls are rows of that list).
 * It then draws no panel: it wraps the list (`children`), hands the call rows their data and actions through
 * calls/callsListContext.ts, and owns their menus and dialogs. One component for both because a person in a call and a
 * person in the member list have the same menu, the same moderation actions and the same dialogs.
 */

import { realGame } from '../../utils/richPresence';
import secureLocalStore from '../../utils/secureLocalStore';
import { getGroupRowPosition, getGroupRowRoundingClass, type GroupRowPosition } from '../../utils/hoistedGroupRow';
import React, { useState, useEffect, useRef, useMemo, useCallback } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import axios from 'axios';
import { Volume2, MoreVertical, User, MessageSquare, PhoneCall, UserMinus, UserPlus, Ban, Flag, Link as LinkIcon, LogOut, Radio, Edit3, Pencil, Crown, Shield, VolumeX, Pin, X, Search, MicOff, VideoOff, MonitorOff, HeadphoneOff, PencilOff, PenLine, PhoneOff, Music } from 'lucide-react';
import {
    annotationStore, ownedGrantTracks, selectCanGrantAnnotation, selectGrantTarget, isScreenShareTrack,
} from '../../utils/annotationStore';
import type { ChannelInfo, HuddleCallInfo, ServerInfo } from '../../hooks/useServers';
import { parseMoveDropTarget, type ParsedParticipantDrag } from './moveDrag';
import { API_BASE } from '../../constants';
import { apiUrl } from '../../utils/apiPath';
import { EncryptedAvatar } from '../EncryptedAvatar';
import { HoverPlayRow } from './HoverPlayRow';
import { StatusIcon } from '../StatusPicker';
import { GameControllerIcon } from '../GameControllerIcon';
import { StatusLine } from '../StatusLine';
// ── Bot status line + bio (contract 9.5.f): bots in the member list get the BOT tag, their status line and their card ──
import { useServerBots } from '../apps/useApps';
import { AppAvatar, AppTag, BotStatusLine } from '../apps/AppIdentity';
import { appIconSource } from '../apps/useAppImage';
import { AppProfilePopover } from '../apps/AppProfilePopover';
import type { ServerBot } from '../../utils/apps/serverBots';
import { STATUS_CONFIG, type UserStatus, type FriendStatusEntry } from '../../hooks/useUserStatus';
import { resolvePresence } from '../../utils/presenceState';
import { useContextMenu } from '../../hooks/useContextMenu';
import type { ContextMenuItem } from '../primitives/ContextMenu';
import { ChannelMessageSearch, type SearchableMessage } from './ChannelMessageSearch';
import { ConfirmDialog, type ConfirmOptions } from '../primitives/ConfirmDialog';
import { RenameCallDialog, NicknameDialog } from './ServerTextPromptDialogs';
import { callNameDraftError, cleanCallName } from '../../utils/callName';
import { ModerateMemberDialog } from './moderate/ModerateMemberDialog';
import type { ModAction } from './moderate/moderateModel';
import {
    canOfferDisconnect, disconnectConfirmCopy, disconnectErrorToast, hasManageCallMembers, hasModerateCallMedia,
    requestDisconnect, type DisconnectTarget,
} from '../../utils/callMemberDisconnect';
import { Permissions, hasPermission } from '@cipherline/shared';
import { getHighestRoleColor, getTopHoistedRole, readableNameColor } from '../../utils/roleColor';
import { buildMemberRoleDecor, roleNameStyle } from '../../utils/roleStyle';
import { RoleIconBadge } from './roles/RoleIconBadge';
import { useTheme } from '../../theme/engine';
import { useCallContextSafe, useCallTelemetrySafe } from '../../contexts/CallContext';
import { getEntrancePrefs, setEntranceMuted } from '../../utils/entrancePrefs';
import { PopoverMenu, calcPopoverPos } from '../call/PopoverMenu';
import { usePersistentVolume, usePersistentNsEnabled } from '../call/VideoTile';
import { getCallMedia, huddleCallMediaKey } from '../../utils/callMediaPresence';
import {
    fetchServerVoiceModeration, formatTimeLeft, getServerVoiceModeration, removeServerVoiceModeration,
    removeVoiceModerationLabel, useServerVoiceModerationFeed, useServerVoiceModerationVersion,
    type VoiceModerationBit,
} from '../../utils/serverVoiceModeration';
import { useDismissOnOutsideClick } from '../../hooks/useDismissOnOutsideClick';
import ReactDOM from 'react-dom';
import { ClSearch } from '../cl';
import { FlatIconBtn } from '../primitives/HoverActions';
import { writeToClipboard } from '../../utils/clipboard';
import { useToast } from '../../contexts/ToastContext';
import { canOfferFriendGatedAction } from '../../utils/friendGatedActions';
import { isHuddleAtCallLimit } from '../../utils/huddleCallLimit';
import { callNamingOf, canRenameHuddleCall, liveCallTitle } from '../../utils/callNaming';
import { nudges } from '../../utils/firstWeekNudgeStore';
import { refreshRoster, type RosterMember, type RosterRole } from '../../utils/serverRosterCache';
import { useServerRoster } from '../../hooks/useServerRoster';
import { useRolePicker } from '../../contexts/RolePickerContext';
import { getRoleOverride } from './roles/memberRoleMutation';
import { rolesMenuItem } from './roles/rolesMenuItem';
import { useChannelMemberFilter } from '../../hooks/useChannelMemberFilter';
import { filterMembers } from '../../utils/channelViewerCache';
import { useIncrementalRows } from '../../hooks/useIncrementalRows';
import { ROW_PX_ESTIMATE } from '../../utils/incrementalRows';
import { useCollapsedGroups } from '../../hooks/useCollapsedGroups';
import {
    memberGroupsCollapsedKey, validMemberGroupIds, planSections, expandedRowTotal,
    roleGroupId, ONLINE_GROUP_ID, OFFLINE_GROUP_ID,
} from '../../utils/memberGroupCollapse';
import { MemberGroupSection } from './MemberGroupSection';
import { canStartCallsIn, isJoinOnlyIn } from '../../utils/startCallsGate';
import { requestMoment } from '../../utils/moments';
import { buildModerationMenuItems } from './moderate/moderationMenu';
import { listMoveDestinations } from '../../utils/callMoveDestinations';
import { noteGuestMove } from '../../utils/guestCallKey';
import { VOICE_JOIN_DENIED_MESSAGE } from '../../utils/voiceJoinGate';
import type { ParticipantMeta } from '../../utils/participantMetadata';
import {
    CallsActionsContext, CallsCooldownContext, CallsDataContext, CallsLiveContext, CallsSummaryContext,
    type CallsListActions, type CallsListData, type CallsLive, type CallSummaries, type MenuAt,
} from './calls/callsListContext';
import { keepIfSame, summarizeCalls } from './calls/callsListModel';
import * as i18n from '../../i18n';

type ServerMember = RosterMember;
type RoleInfo = RosterRole;

const EMPTY_MEMBERS: ReadonlyArray<ServerMember> = [];
const EMPTY_ROLES: ReadonlyArray<RoleInfo> = [];

interface Props {
    server: ServerInfo;
    channel: ChannelInfo;
    token: string | null;
    userId: string | null;
    /**
     * Caller's resolved server-level permission bitfield. Use with
     * `hasPermission` from `@cipherline/shared`. Passed from Dashboard which
     * fetches it via `GET /v1/servers/:id/me/permissions`. 0n = no perms (default).
     */
    myPermissions?: bigint;
    /**
     * Per-channel resolved permission bitfields. Key = channel_id, value = bigint.
     * Used to gate CONNECT on voice and huddle channel rows without an extra API
     * round-trip — populated from the my_permissions field on each ChannelInfo
     * (injected by the channel list endpoint and parsed in Dashboard).
     */
    channelPermissionsMap?: Record<string, bigint>;

    // Voice participants (channel_id → user_id[]), kept live by WS events
    allChannels: ChannelInfo[];
    voiceParticipants: Record<string, string[]>;

    // Status / presence
    friendStatuses: Record<string, { status: string; current_game?: string | null; current_game_detail?: import('../../utils/richPresence').GameDetail | null; on_mobile?: boolean; custom_status_text?: string | null; custom_status_emoji?: string | null; custom_status_expires_at?: string | null }>;
    /** True once a complete presence snapshot has been applied: from then on
     *  a member absent from `friendStatuses` is offline, not whatever the
     *  roster said when it was fetched (see utils/presenceState.ts). */
    presenceAuthoritative?: boolean;
    myStatus: string;
    myCurrentGame: string | null;
    /** The user's own custom status (the member list shows it under their name). */
    myCustom?: { text: string; emoji: string; expiresAt: string | null };

    // Social graph
    globalFriends: { accepted: Array<{ user_id: string; username: string; avatar_url?: string }> } | null;
    conversations: Array<{ conversation_id: string; type: string; other_user_id?: string }>;
    sentFriendRequests: Set<string>;
    setSentFriendRequests: React.Dispatch<React.SetStateAction<Set<string>>>;

    /** Channel ID the local user is currently connected to (if any). */
    activeVoiceChannelId?: string | null;

    /** Active calls under any Huddle in this server, keyed by huddle channel id. */
    huddleCalls?: Record<string, HuddleCallInfo[]>;
    /** Call_id of the call the local user is currently in (Huddle path). */
    activeHuddleCallId?: string | null;
    /**
     * Real, derived encryption state of the local user's OWN active Huddle
     * call — 'connecting' while no confirmed room key is in hand yet,
     * 'connected' once one is (mirrors callsChannelGate in Dashboard.tsx).
     * Only ever applied to the row whose call matches activeHuddleCallId —
     * this device has no way to know another participant's key state, so
     * every other row's padlock is omitted rather than guessed.
     */
    myCallEncryptionState?: 'connecting' | 'connected' | 'mixed' | null;
    /** Decrypted messages for the active text channel. Empty in voice mode. */
    searchableMessages?: SearchableMessage[];

    // Callbacks
    onOpenProfile: (uid: string, pos: { x: number; y: number }, roleCtx?: { roleIds: string[]; roles: RoleInfo[]; serverId?: string; currentNickname?: string | null; canSetNickname?: boolean }) => void;
    onStartChat: (chat: { id: string; title?: string; type?: string; other_user_id?: string; avatar_url?: string }) => void;
    /** Async — resolves the real conversation_id (creates DM if needed) then opens it. */
    onOpenDMWithUser: (userId: string, title: string, avatarUrl?: string) => Promise<void>;
    onStartCall: (uid: string) => void;
    onBlock: (uid: string, username: string) => void;
    /**
     * Open the abuse-report flow for a member.
     *
     * Dashboard has been passing this since the report feature landed, but the
     * prop was never declared here and never used — so `Report User` simply
     * didn't exist in the member menu, and there was no way to report someone
     * from a server at all. TypeScript was flagging it the whole time
     * (TS2322 "Property 'onReport' does not exist") among the file's other
     * pre-existing errors.
     */
    onReport?: (uid: string, username: string) => void;
    /** "Mod history" in the member menu: open the audit log filtered to this member. */
    onOpenModHistory?: (memberId: string) => void;
    /** Called when the user clicks Join / switch on a voice channel. */
    onJoinVoiceChannel?: (channel: ChannelInfo) => void;
    /** Called when the user clicks a Huddle button — spawns a fresh call. */
    onSpawnHuddleCall?: (huddle: ChannelInfo) => void;
    /** Called when the user clicks Join on an existing call card. */
    onJoinExistingHuddleCall?: (callId: string, displayName: string) => void;
    /** Seconds remaining on a server-side call rate-limit cooldown (0 = no cooldown). */
    callCooldownSecs?: number;
    /** Called when the user clicks Leave on the active-self call card. */
    onLeaveHuddleCall?: () => void;
    /** Called when the user renames a call (spawner or MANAGE_CHANNELS). */
    /** May return a promise; a rejection is shown in the rename dialog (e.g. an older API refusing an emoji). */
    onRenameHuddleCall?: (callId: string, name: string) => void | Promise<unknown>;
    /** Called when the user clicks a search hit — jumps to that message in ChatPane. */
    onJumpToMessage?: (messageId: string) => void;
    /** Search bar's "Search older messages": pull the next older page into the channel. */
    onSearchOlder?: () => Promise<'loaded' | 'none'>;
    /** Called after any category/channel mutation so Dashboard can reload. */
    onChannelsChanged?: () => void;
    /**
     * Called whenever the member→role-color map changes so siblings (ChatPane,
     * CallPane) can colour sender / participant names without fetching roles
     * themselves. Keys are user_ids; values are hex strings or null.
     */
    onMemberRoleColorsChange?: (colors: Record<string, string | null>) => void;
    /**
     * Called whenever the member list is (re)loaded. Keys are user_ids; values are
     * avatar attachment IDs (or null). Forwarded to CallPane → SidebarConference so
     * VideoTile always has avatars even before LiveKit participant metadata propagates.
     */
    onMemberAvatarMapChange?: (map: Record<string, string | null>) => void;
    /**
     * Called whenever the member list is (re)loaded. Keys are user_ids of members
     * who have a non-null server nickname; values are the nickname strings.
     * ChatPane uses this to display server nicknames instead of account usernames.
     */
    onMemberNicknamesChange?: (nicknames: Record<string, string>) => void;
    /**
     * Increment this to force a members+roles re-fetch. Useful after the
     * server settings modal closes (roles may have been created/deleted).
     */
    rolesRefreshKey?: number;
    /**
     * Returns submenu items for "Invite to Server ▸" for the given target user.
     * Supplied by Dashboard which owns the invite-send logic.
     */
    onBuildInviteToServerItems?: (targetUserId: string) => Array<{ label: string; onSelect: () => void }>;
    /**
     * When true, the right panel renders the pinned-messages portal target
     * (ChatPane portals PinnedMessagesPanel into #pinned-panel-root) instead of
     * the normal huddle/voice/members content. Toggled by the Pin button in the
     * ChatPane header.
     */
    showPinnedPanel?: boolean;
    /** Called when the pinned panel's close button is clicked. */
    onClosePinnedPanel?: () => void;
    /** Count of pinned messages for the active channel (badge on the pin button). */
    pinnedCount?: number;
    /**
     * Current search query forwarded to PinnedMessagesPanel when the pinned
     * panel is open. Controlled externally so Dashboard's single chatSearch
     * state doubles as the pinned-search query.
     */
    pinnedSearchQuery?: string;
    /** Called whenever the user types in the pinned-search input. */
    onPinnedSearchChange?: (q: string) => void;
    /**
     * 'members' (default): the right-hand panel. 'calls': the host around the channel list, see the top of this file.
     */
    section?: 'members' | 'calls';
    /** The channel list, for the 'calls' host. */
    children?: React.ReactNode;
}

export type ServerContextPanelProps = Props;

/** Copies the call's per-person flags into a ref. Its own component, so the ref follows them without the host re-rendering. */
const TelemetryInto: React.FC<{ target: React.RefObject<Record<string, ParticipantMeta>> }> = ({ target }) => {
    const meta = useCallTelemetrySafe()?.participantMetadata;
    useEffect(() => { target.current = meta ?? {}; }, [meta, target]);
    return null;
};

export const ServerContextPanel: React.FC<Props> = ({
    server,
    channel,
    token,
    userId,
    myPermissions = 0n,
    allChannels,
    voiceParticipants,
    activeVoiceChannelId = null,
    huddleCalls = {},
    activeHuddleCallId = null,
    myCallEncryptionState = null,
    searchableMessages = [],
    friendStatuses,
    presenceAuthoritative = false,
    myStatus,
    myCurrentGame,
    myCustom,
    globalFriends,
    sentFriendRequests,
    setSentFriendRequests,
    onOpenProfile,
    onOpenDMWithUser,
    onStartCall,
    onBlock,
    onReport,
    onOpenModHistory,
    onJoinVoiceChannel,
    onSpawnHuddleCall,
    onJoinExistingHuddleCall,
    onLeaveHuddleCall,
    onRenameHuddleCall,
    onJumpToMessage,
    onSearchOlder,
    callCooldownSecs = 0,
    onMemberRoleColorsChange,
    onMemberAvatarMapChange,
    onMemberNicknamesChange,
    rolesRefreshKey,
    onBuildInviteToServerItems,
    channelPermissionsMap = {},
    showPinnedPanel = false,
    onClosePinnedPanel,
    pinnedSearchQuery = '',
    onPinnedSearchChange,
    section = 'members',
    children,
}) => {
    const isCallsHost = section === 'calls';
    // The roster lives in utils/serverRosterCache (stale-while-revalidate, LRU
    // over servers), not in this component: a server switch or a roster event
    // used to throw it away and put the whole list behind a spinner. Reading it
    // synchronously means a cached server's rows paint in the same render.
    const roster = useServerRoster(server.server_id);
    const members = roster?.members ?? EMPTY_MEMBERS;
    const serverRoles = roster?.roles ?? EMPTY_ROLES;
    // The member LIST shows only who can see the open channel (Discord). The
    // server decides (utils/channelViewerCache): a public channel is never
    // asked about, a restricted one paints its cached viewer set instantly and
    // revalidates in the background. `members` stays the FULL roster — name
    // colours, nicknames, avatars and call-participant rows need everyone.
    // The channel is looked up in the live list so its view_scope follows
    // permission changes without a re-selection.
    const liveChannel = useMemo(
        () => allChannels.find(c => c.channel_id === channel.channel_id) ?? channel,
        [allChannels, channel],
    );
    const memberFilter = useChannelMemberFilter(server.server_id, liveChannel, token);
    // The calls host draws no member list, so it does not sort one on every presence change.
    const listMembers = useMemo(() => (isCallsHost ? EMPTY_MEMBERS : filterMembers(members, memberFilter)), [isCallsHost, members, memberFilter]);
    const toast = useToast();

    /** Returns true if the current user has CONNECT permission on a given channel.
     *  Optimistic (true) when my_permissions hasn't loaded yet for that channel. */
    const canConnect = useCallback((channelId: string): boolean => {
        const p = channelPermissionsMap[channelId];
        if (p === undefined) return true; // not yet loaded — optimistic
        return !!(p & Permissions.CONNECT);
    }, [channelPermissionsMap]);

    /** START_CALLS in a Calls channel — may the current user START a new
     *  call there (as opposed to joining a running one, which needs only
     *  CONNECT)? UX mirror of HuddlesService.spawnCall, read from the live
     *  channel row's `can_start_call` (old API without it → old rule);
     *  optimistic until loaded, same as canConnect. utils/startCallsGate.ts. */
    const canStartCalls = useCallback(
        (channelId: string): boolean => canStartCallsIn(allChannels.find(c => c.channel_id === channelId)),
        [allChannels],
    );
    const isJoinOnlyChannel = useCallback(
        (channelId: string): boolean => isJoinOnlyIn(allChannels.find(c => c.channel_id === channelId)),
        [allChannels],
    );

    // Re-render on a theme switch: member names are drawn through readableNameColor.
    useTheme();
    // Compute userId→hex-color once and emit to parent whenever data changes.
    const memberRoleColors = useMemo<Record<string, string | null>>(() => {
        if (!serverRoles.length) return {};
        const map: Record<string, string | null> = {};
        for (const m of members) {
            map[m.user_id] = getHighestRoleColor(m.role_ids ?? [], serverRoles);
        }
        return map;
    }, [members, serverRoles]);
    // Gradient end + role icon per member (only members that have either).
    const memberRoleDecor = useMemo(
        () => buildMemberRoleDecor(members, serverRoles, server.server_id),
        [members, serverRoles, server.server_id],
    );
    // Use a ref so the effects below only re-run when the DATA changes, not when
    // the parent provides a fresh function identity on every render. Both callbacks
    // are inline arrows in Dashboard JSX — using them directly as effect deps
    // creates an infinite loop (callback changes → effect fires → setState → re-render → new callback → …).
    const onMemberRoleColorsChangeRef = useRef(onMemberRoleColorsChange);
    useEffect(() => { onMemberRoleColorsChangeRef.current = onMemberRoleColorsChange; });
    useEffect(() => { onMemberRoleColorsChangeRef.current?.(memberRoleColors); }, [memberRoleColors]);

    // Compute userId→nickname map and emit to parent whenever member list changes.
    const memberNicknames = useMemo<Record<string, string>>(() => {
        const map: Record<string, string> = {};
        for (const m of members) {
            if (m.nickname) map[m.user_id] = m.nickname;
        }
        return map;
    }, [members]);
    const onMemberNicknamesChangeRef = useRef(onMemberNicknamesChange);
    useEffect(() => { onMemberNicknamesChangeRef.current = onMemberNicknamesChange; });
    useEffect(() => { onMemberNicknamesChangeRef.current?.(memberNicknames); }, [memberNicknames]);
    // Set when the FIRST fetch for a server failed with nothing cached, so the
    // spinner gives way to the empty state instead of spinning forever.
    const [failedRosterFor, setFailedRosterFor] = useState<string | null>(null);
    const loading = roster === null && failedRosterFor !== server.server_id;
    // The member LIST additionally waits for a never-seen restricted channel's
    // viewer set, so it never paints all N members and then shrinks to two.
    const listLoading = loading || memberFilter.kind === 'loading';
    /** Rename-call dialog (replaces the old native window.prompt). */
    const [renameCall, setRenameCall] = useState<{ callId: string; name: string } | null>(null);
    const [renameDraft, setRenameDraft] = useState('');
    const [renameServerError, setRenameServerError] = useState<string | null>(null);
    const commitRenameCall = () => {
        if (!renameCall) return;
        if (callNameDraftError(renameDraft)) return; // the dialog shows why; nothing is stripped
        const next = cleanCallName(renameDraft);
        if (!next || next === renameCall.name) { setRenameCall(null); return; }
        setRenameServerError(null);
        const result = onRenameHuddleCall?.(renameCall.callId, next);
        if (result && typeof (result as Promise<unknown>).then === 'function') {
            // Keep the dialog open on a refusal and show the server's reason
            // (the API is the source of truth for the name rule; an older API
            // still on the plain-text rule answers 400 to an emoji).
            (result as Promise<unknown>).then(
                () => setRenameCall(null),
                (e: unknown) => {
                    const m = (e as { response?: { data?: { message?: unknown } } })?.response?.data?.message;
                    setRenameServerError(typeof m === 'string' ? m : Array.isArray(m) && typeof m[0] === 'string' ? m[0] : i18n.t('Could not rename the call'));
                },
            );
            return;
        }
        setRenameCall(null);
    };
    /** Pending destructive action awaiting styled confirmation. */
    const [pendingConfirm, setPendingConfirm] = useState<ConfirmOptions | null>(null);
    /** Kick / ban awaiting confirmation (its own dialog — it names the server and explains the consequence). */
    const [memberAction, setMemberAction] = useState<{
        action: ModAction; userId: string; displayName: string; avatarUrl: string | null;
    } | null>(null);
    /** Nickname-change dialog target. Null = closed. */
    const [nicknameDialog, setNicknameDialog] = useState<{ userId: string; currentNickname: string | null; displayName: string } | null>(null);
    const [nicknameInput, setNicknameInput] = useState('');
    const [nicknameSaving, setNicknameSaving] = useState(false);
    const [nicknameError, setNicknameError] = useState<string | null>(null);
    const saveNickname = useCallback(async (targetUserId: string, value: string) => {
        if (nicknameSaving) return;
        setNicknameSaving(true);
        setNicknameError(null);
        try {
            await axios.patch(
                apiUrl`/servers/${server.server_id}/members/${targetUserId}/nickname`,
                { nickname: value.trim() },
                { headers: { Authorization: `Bearer ${token}` } },
            );
            loadMembers();
            setNicknameDialog(null);
        // eslint-disable-next-line @typescript-eslint/no-explicit-any -- caught value is dynamic (axios / DOMException / Error); fields are read defensively
        } catch (err: any) {
            setNicknameError(err?.response?.data?.message || i18n.t('Failed to update nickname'));
        } finally {
            setNicknameSaving(false);
        }
    // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [nicknameSaving, server.server_id, token]);
    /** Locally-ignored member user_ids — suppresses their messages client-side. Persisted per user+server. */
    const [ignoredUsers, setIgnoredUsers] = useState<Set<string>>(() => {
        try {
            const raw = secureLocalStore.getItem(`cipherline_ignored_${userId}_${server.server_id}`);
            return new Set(raw ? JSON.parse(raw) : []);
        } catch { return new Set(); }
    });
    const toggleIgnore = (targetId: string) => {
        setIgnoredUsers(prev => {
            const next = new Set(prev);
            if (next.has(targetId)) next.delete(targetId); else next.add(targetId);
            try { secureLocalStore.setItem(`cipherline_ignored_${userId}_${server.server_id}`, JSON.stringify([...next])); } catch { /* persisting a UI preference is best-effort; a failed write must not break the UI */ }
            return next;
        });
    };
    // Member context menu — single hook owns one menu, items rebuilt per row.
    const memberMenu = useContextMenu();
    const rolePicker = useRolePicker();
    const openMemberMenu = (e: MenuAt, m: ServerMember, displayName: string) => {
        memberMenu.open(e, buildMemberMenu(m, displayName), displayName);
    };
    // Right-click on one call of a room that runs several.
    const callMenu = useContextMenu();

    // canManage: true when the caller has MANAGE_CHANNELS (or ADMINISTRATOR,
    // which is implied by ALL_PERMISSIONS). Owners always have ALL_PERMISSIONS
    // from the API, so this correctly covers them too.
    const canManage = !!userId && (
        hasPermission(myPermissions, Permissions.MANAGE_CHANNELS) ||
        hasPermission(myPermissions, Permissions.ADMINISTRATOR)
    );
    const canChangeOwnNick = !!userId && (
        hasPermission(myPermissions, Permissions.CHANGE_NICKNAME) ||
        hasPermission(myPermissions, Permissions.ADMINISTRATOR)
    );
    const canManageNick = !!userId && (
        hasPermission(myPermissions, Permissions.MANAGE_NICKNAMES) ||
        hasPermission(myPermissions, Permissions.ADMINISTRATOR)
    );
    /** MODERATE_CALL_MEDIA gives the moderator the ability to server-mute any
     *  participant's mic / camera / screen-share track in any call on this
     *  server — not just calls the moderator is in. Powers the right-click
     *  menu on voice-channel and huddle-call participant rows below. */
    const canServerMute = !!userId && hasModerateCallMedia(myPermissions);
    /** MANAGE_CALL_MEMBERS lets the moderator drag a participant from one call into
     *  another — including one that's at its member limit. The server still
     *  enforces that the moved member has CONNECT on the destination, so this
     *  can't be used to pull someone into a call their roles forbid. */
    const canMoveMembers = !!userId && hasManageCallMembers(myPermissions);

    /** Server-side track-mute helper for the participant context menu. Pairs
     *  with `serverCallMute` on the API; uses the participant's call/room name
     *  (huddle call_id for huddle participants, voice channel's active session
     *  id for voice-channel participants). Errors are silent-toast — the menu
     *  closes immediately on click for snappy UX. */
    const serverMuteCallParticipant = React.useCallback(
        (roomName: string, targetUserId: string, trackType: 'audio' | 'video' | 'screenshare' | 'deafen', muted: boolean) => {
            if (!token || !roomName) return;
            axios.patch(
                apiUrl`/servers/${server.server_id}/members/${targetUserId}/call-mute`,
                { track_type: trackType, muted, room_name: roomName },
                { headers: { Authorization: `Bearer ${token}` } },
            ).then(() => {
                // Mute / deafen persist for 24 h: pick up the new expiry for the tooltip.
                if (trackType === 'audio' || trackType === 'deafen') {
                    fetchServerVoiceModeration(axios, API_BASE, token, server.server_id).catch(() => { /* tooltip only */ });
                }
            }).catch(err => {
                console.error('[ServerContextPanel] server-mute failed:', err?.response?.data ?? err.message);
            });
        },
        [token, server.server_id],
    );

    // Moderators keep the server's active mutes / deafens (with expiry) loaded:
    // powers the "Server muted · 23 h left" tooltips and removing one from a
    // member who is not in voice. Everyone else gets the badges from presence.
    useServerVoiceModerationVersion(canServerMute ? server.server_id : null);
    useServerVoiceModerationFeed({
        serverId: server.server_id,
        // One poller per server view: the instance that draws the calls (always
        // on screen in the server view). The store is shared, so the member
        // menus in the right panel read the same entries.
        enabled: canServerMute && !!token && isCallsHost,
        load: () => fetchServerVoiceModeration(axios, API_BASE, token!, server.server_id),
    });

    /** Remove a server mute / deafen WITHOUT naming a call - works while the
     *  member is not in voice at all. Silent on success (no notices); the
     *  badge and the list just update. */
    const removeVoiceModeration = React.useCallback((targetUserId: string, bit: VoiceModerationBit) => {
        if (!token) return;
        removeServerVoiceModeration(axios, API_BASE, token, server.server_id, targetUserId, bit).catch(err => {
            console.error('[ServerContextPanel] remove server mute/deafen failed:', err?.response?.data ?? err.message);
        });
    }, [token, server.server_id]);

    /** Member-menu items for server mute / deafen. In a Calls-channel call: the
     *  two toggles (checked while active, "· 23 h left" when the expiry is
     *  known). Not in a call: only the REMOVE entries, and only while a
     *  restriction is active - it follows the member until it lapses or a
     *  moderator lifts it, in voice or not. */
    const buildVoiceModerationItems = React.useCallback(
        (uid: string): import('../primitives/ContextMenu').ContextMenuItem[] => {
            if (!canServerMute || uid === userId) return [];
            const t = getServerVoiceModeration(server.server_id, uid);
            const call = Object.values(huddleCalls).flat().find(c => c.participants.includes(uid));
            const pres = call ? getCallMedia(huddleCallMediaKey(call.call_id), uid) : null;
            const muted = t.mutedUntil > 0 || pres?.server_muted === true;
            const deafened = t.deafenedUntil > 0 || pres?.server_deafened === true;
            const left = (until: number) => { const s = formatTimeLeft(until); return s ? ` · ${s}` : ''; };
            if (call) {
                return [
                    { divider: true },
                    {
                        icon: <MicOff />, label: i18n.t('Server Mute{value}', { value: muted ? left(t.mutedUntil) : '' }), checked: muted,
                        onSelect: () => serverMuteCallParticipant(call.call_id, uid, 'audio', !muted),
                    },
                    {
                        icon: <HeadphoneOff />, label: i18n.t('Server Deafen{value}', { value: deafened ? left(t.deafenedUntil) : '' }), checked: deafened,
                        onSelect: () => serverMuteCallParticipant(call.call_id, uid, 'deafen', !deafened),
                    },
                ];
            }
            const items: import('../primitives/ContextMenu').ContextMenuItem[] = [];
            if (muted) {
                items.push({
                    icon: <MicOff />, label: removeVoiceModerationLabel('muted', t.mutedUntil),
                    onSelect: () => removeVoiceModeration(uid, 'muted'),
                });
            }
            if (deafened) {
                items.push({
                    icon: <HeadphoneOff />, label: removeVoiceModerationLabel('deafened', t.deafenedUntil),
                    onSelect: () => removeVoiceModeration(uid, 'deafened'),
                });
            }
            return items.length ? [{ divider: true }, ...items] : [];
        },
        [canServerMute, userId, server.server_id, huddleCalls, serverMuteCallParticipant, removeVoiceModeration],
    );

    /** The call's per-person flags (server mutes and the like), read when a menu opens. Written by <TelemetryInto>: this
     *  component must not subscribe to them, it wraps the whole channel list. */
    const participantMetaRef = useRef<Record<string, ParticipantMeta>>({});

    // Context menu instance for participants in active calls (voice channels +
    // huddles). Used when the local user is NOT in the participant's call —
    // they get the limited menu (View Profile + server moderation + Copy ID).
    // When the local user IS in the same call, we open a richer PopoverMenu
    // instead (state below), which adds local controls (volume, mute, NS,
    // hide video, hide screenshare) on top.
    const callParticipantMenu = useContextMenu();

    /** Open state for the rich call-participant popover (only used when local
     *  user is in the same call as the target). `uid` + `roomName` identify
     *  the target; `pos` is the absolute screen position from calcPopoverPos. */
    const [participantPopover, setParticipantPopover] = useState<{
        uid: string;
        displayName: string;
        roomName: string;
        pos: { top: number; left: number };
    } | null>(null);
    // Outside-click + global close-all-popovers dismissal for the popover.
    React.useEffect(() => {
        if (!participantPopover) return;
        const close = () => setParticipantPopover(null);
        window.addEventListener('close-all-popovers', close);
        return () => window.removeEventListener('close-all-popovers', close);
    }, [participantPopover]);

    /** Build the right-click menu shown on a call participant row. `roomName`
     *  is the LiveKit room identifier — `call_id` for huddles, `active_call_session_id`
     *  for voice channels. The server-moderation rows render as `checked` items
     *  reflecting current metadata state; clicking toggles. We snapshot the
     *  metadata at menu-open time, so flips after the menu is built come from a
     *  re-open (matches Discord behavior). */
    /** Participant currently being carried by a drag, or null. Drives the drag
     *  chip and tells the drop zones which of them are eligible. */
    const [movingParticipant, setMovingParticipant] = useState<ParsedParticipantDrag | null>(null);
    /** call_id that just received a moved member — drives the landing pulse. */
    const [landedCallId, setLandedCallId] = useState<string | null>(null);

    /** Fire the move. The server fans out the ordinary participant leave/join
     *  pair to everyone, so we deliberately do NOT mutate huddleCalls here —
     *  letting the WS round-trip be the single source of truth avoids a
     *  double-apply when the echo lands a moment later. */
    const commitMove = React.useCallback(async (
        targetUserId: string,
        dest: { kind: 'call'; callId: string; huddleId?: string } | { kind: 'huddle'; huddleId: string },
    ) => {
        if (!token) return;
        const url = dest.kind === 'call'
            ? apiUrl`/huddles/calls/${dest.callId}/move`
            : apiUrl`/huddles/${dest.huddleId}/move`;
        try {
            const res = await axios.post(url, { user_id: targetUserId },
                { headers: { Authorization: `Bearer ${token}` }, timeout: 15000 });
            const landed = res.data?.call_id ?? (dest.kind === 'call' ? dest.callId : null);
            if (landed) {
                setLandedCallId(landed);
                window.setTimeout(() => setLandedCallId(prev => (prev === landed ? null : prev)), 500);
            }
            // They cannot see that channel, so they cannot derive its call key:
            // as a key holder, hand them the room key (utils/guestCallKey). The
            // Dashboard owns the crypto; this just says who, where.
            const destHuddleId = dest.kind === 'huddle'
                ? dest.huddleId
                : dest.huddleId ?? Object.values(huddleCalls).flat().find(c => c.call_id === dest.callId)?.huddle_id;
            if (res.data?.target_lacks_access === true && typeof landed === 'string' && destHuddleId) {
                noteGuestMove({ callId: landed, huddleId: destHuddleId, serverId: server.server_id, guestUserId: targetUserId });
            }
        // eslint-disable-next-line @typescript-eslint/no-explicit-any -- caught value is dynamic (axios / DOMException / Error); fields are read defensively
        } catch (err: any) {
            const msg = err?.response?.data?.message;
            toast.push({
                kind: 'error',
                title: i18n.t('Couldn\'t move them'),
                message: typeof msg === 'string' && msg
                    ? msg
                    : i18n.t('The move was rejected — they may have left the call already.'),
            });
        }
    }, [token, toast, huddleCalls, server.server_id]);

    /** "Move to ▸" submenu for a participant — the keyboard/right-click
     *  equivalent of dragging them onto another call. Returns [] when the
     *  action doesn't apply (no permission, it's you, they aren't in a call,
     *  or there's nowhere else to put them) so callers can spread it
     *  unconditionally. Destinations mirror the drop targets exactly, and
     *  come from utils/callMoveDestinations: every other live call the VIEWER
     *  can join, plus any Calls channel with no call running where the viewer
     *  may start one — never filtered by the target's own access (a member
     *  without it lands as a guest of that call). Private channels say so. */
    const buildMoveToSubmenu = React.useCallback(
        (uid: string): import('../primitives/ContextMenu').ContextMenuItem[] => {
            if (!canMoveMembers || uid === userId) return [];
            const targets: import('../primitives/ContextMenu').ContextMenuItem[] = listMoveDestinations({
                targetUserId: uid,
                calls: Object.values(huddleCalls).flat(),
                channels: allChannels,
                callsByChannel: huddleCalls,
                canConnect,
                canStartCalls,
            }).map(d => d.kind === 'call'
                ? {
                    icon: <PhoneCall />,
                    label: d.label,
                    onSelect: () => void commitMove(uid, { kind: 'call', callId: d.callId, huddleId: d.huddleId }),
                }
                : {
                    icon: <Radio />,
                    label: d.label,
                    onSelect: () => void commitMove(uid, { kind: 'huddle', huddleId: d.huddleId }),
                });
            if (targets.length === 0) return [];
            return [
                { divider: true },
                // The parent row still needs an onSelect even though the
                // flyout does the work — opening the submenu IS the action.
                { icon: <LogOut />, label: i18n.t('Move to'), onSelect: () => {}, submenu: targets },
            ];
        },
        [canMoveMembers, userId, huddleCalls, allChannels, canConnect, canStartCalls, commitMove],
    );

    /** Disconnect `uid` from the call they are in. The server removes their
     *  presence (and tells everyone through the ordinary participant leave), so
     *  nothing is mutated here; a rejection is explained in the server's words. */
    const commitDisconnect = React.useCallback(async (target: DisconnectTarget, uid: string) => {
        if (!token) return;
        try {
            await requestDisconnect((u, b, c) => axios.post(u, b, c), API_BASE, token, target, uid);
        } catch (err) {
            toast.push(disconnectErrorToast(err));
        }
    }, [token, toast]);

    /** "Disconnect" for a participant, offered next to "Move to": needs
     *  MANAGE_CALL_MEMBERS, never on yourself, and only for someone listed in a
     *  call of this server. Asks "Disconnect <name> from the call?" first. */
    const buildDisconnectItems = React.useCallback(
        (uid: string, displayName: string): import('../primitives/ContextMenu').ContextMenuItem[] => {
            const huddleCall = Object.values(huddleCalls).flat().find(c => c.participants.includes(uid));
            const voiceChannelId = huddleCall
                ? undefined
                : Object.entries(voiceParticipants).find(([chId, ids]) =>
                    ids.includes(uid) && allChannels.some(c => c.channel_id === chId && c.kind === 'voice'))?.[0];
            const target: DisconnectTarget | null = huddleCall
                ? { kind: 'huddle', callId: huddleCall.call_id }
                : voiceChannelId ? { kind: 'voice', channelId: voiceChannelId } : null;
            if (!target || !canOfferDisconnect({
                canManageCallMembers: canMoveMembers, targetUserId: uid, selfUserId: userId, targetInCall: true,
            })) return [];
            const copy = disconnectConfirmCopy(displayName);
            return [{
                icon: <PhoneOff />, label: i18n.t('Disconnect'), danger: true,
                onSelect: () => setPendingConfirm({
                    ...copy,
                    onConfirm: () => { void commitDisconnect(target, uid); },
                }),
            }];
        },
        [canMoveMembers, userId, huddleCalls, voiceParticipants, allChannels, commitDisconnect, setPendingConfirm],
    );

    const buildCallParticipantMenu = React.useCallback(
        (uid: string, roomName: string | null, displayName: string) => {
            const items: import('../primitives/ContextMenu').ContextMenuItem[] = [
                {
                    icon: <User />, label: i18n.t('View Profile'),
                    onSelect: () => onOpenProfile(uid, { x: window.innerWidth / 2, y: window.innerHeight / 2 }, { roleIds: [], roles: [], serverId: server.server_id }),
                },
            ];
            if (uid !== userId) {
                const entranceMuted = getEntrancePrefs().muted.includes(uid);
                items.push({
                    icon: <Music />, label: i18n.t('Mute Entrance Sound'),
                    checked: entranceMuted,
                    onSelect: () => setEntranceMuted(uid, !entranceMuted),
                });
            }
            items.push(...buildMoveToSubmenu(uid));
            items.push(...buildDisconnectItems(uid, displayName));
            // Server-side moderation block — only when caller has MODERATE_CALL_MEDIA
            // and is not acting on themselves, and we have a room to target.
            if (canServerMute && uid !== userId && roomName) {
                const meta = participantMetaRef.current[uid];
                // Live LiveKit state when we are in their call; otherwise the server's
                // presence overlay / the moderator list (mute + deafen persist).
                const t = getServerVoiceModeration(server.server_id, uid);
                const pres = getCallMedia(huddleCallMediaKey(roomName), uid);
                const mutedAudio  = !!meta?.serverMutedAudio || t.mutedUntil > 0 || pres.server_muted === true;
                const deafened    = !!meta?.serverDeafened || t.deafenedUntil > 0 || pres.server_deafened === true;
                const mutedVideo  = !!meta?.serverMutedVideo;
                const mutedScreen = !!meta?.serverMutedScreenShare;
                const leftSuffix = (until: number) => { const s = formatTimeLeft(until); return s ? ` · ${s}` : ''; };
                items.push({ divider: true });
                items.push({
                    icon: <MicOff />, label: i18n.t('Server Mute{value}', { value: mutedAudio ? leftSuffix(t.mutedUntil) : '' }),
                    checked: mutedAudio,
                    onSelect: () => serverMuteCallParticipant(roomName, uid, 'audio', !mutedAudio),
                });
                items.push({
                    icon: <HeadphoneOff />, label: i18n.t('Server Deafen{value}', { value: deafened ? leftSuffix(t.deafenedUntil) : '' }),
                    checked: deafened,
                    onSelect: () => serverMuteCallParticipant(roomName, uid, 'deafen', !deafened),
                });
                items.push({
                    icon: <VideoOff />, label: i18n.t('Disable Video'),
                    checked: mutedVideo,
                    onSelect: () => serverMuteCallParticipant(roomName, uid, 'video', !mutedVideo),
                });
                items.push({
                    icon: <MonitorOff />, label: i18n.t('Disable Screen Share'),
                    checked: mutedScreen,
                    onSelect: () => serverMuteCallParticipant(roomName, uid, 'screenshare', !mutedScreen),
                });
            }
            // Hand out or take back annotation access. Read straight off the
            // store at open time (menus are built on right-click, so this is
            // always current). Exactly one of the two can apply: "Stop" needs
            // them to hold a grant on a surface WE own, "Allow" needs them to
            // hold none and us to be publishing a surface to grant on — and a
            // grant list is authoritative from its owner alone, so neither
            // will ever offer an action every other client would ignore.
            // `userId` is nullable here (no signed-in id = no surfaces owned);
            // bind it once so the closures below cannot see a different value
            // than the check did.
            const me = userId;
            const annotState = annotationStore.getState();
            if (me && uid !== me && ownedGrantTracks(annotState, me, uid).length > 0) {
                items.push({ divider: true });
                items.push({
                    icon: <PencilOff />, label: i18n.t('Stop Annotating'), danger: true,
                    onSelect: () => { annotationStore.revokeAllFrom(me, uid); },
                });
            } else if (me && selectCanGrantAnnotation(me, uid)(annotState)) {
                const target = selectGrantTarget(me)(annotState);
                items.push({ divider: true });
                items.push({
                    icon: <PenLine />,
                    label: target && isScreenShareTrack(target) ? i18n.t('Allow Annotating on Screen') : i18n.t('Allow Annotating'),
                    onSelect: () => { annotationStore.grantOnOwnedSurface(me, uid); },
                });
            }
            // Moderate: the same shared rows as the member list (empty without the permission, for yourself and for the owner).
            items.push(...buildModerationMenuItems({
                perms: myPermissions,
                viewerUserId: userId,
                ownerUserId: server.owner_user_id,
                target: { userId: uid, displayName, avatarUrl: members.find(x => x.user_id === uid)?.avatar_url ?? null },
                openAction: (action, t) => setMemberAction({ action, userId: t.userId, displayName: t.displayName, avatarUrl: t.avatarUrl ?? null }),
                onOpenModHistory,
            }));
            // Report — this menu (unlike buildMemberMenu) has no Block, since
            // it's the lightweight preview menu for someone in a call you are
            // NOT currently in (or whose member record hasn't loaded yet);
            // Report is still the one moderation action that belongs here
            // regardless. Never shown on self — `uid !== userId` mirrors
            // buildMemberMenu's `!isSelf` gate.
            if (onReport && uid !== userId) {
                items.push({ divider: true });
                items.push({
                    icon: <Flag />, label: i18n.t('Report User'), danger: true,
                    onSelect: () => onReport(uid, displayName),
                });
            }
            // Copy User ID — always available, useful for support/debugging.
            items.push({ divider: true });
            items.push({
                icon: <LinkIcon />, label: i18n.t('Copy User ID'),
                onSelect: () => writeToClipboard(uid).catch(() => toast.push({ kind: 'error', message: i18n.t('Could not copy — try selecting and copying manually.') })),
            });
            return items;
        },
        [canServerMute, userId, onOpenProfile, server.server_id, server.owner_user_id, myPermissions, members, onOpenModHistory, setMemberAction, serverMuteCallParticipant, onReport, buildMoveToSubmenu, buildDisconnectItems, toast],
    );


    // `force` = a mutation just happened (nickname, role toggle, kick, ban, a
    // roster-changed event), so a copy that is merely recent is not good enough.
    // The default revalidates only when the cached copy is older than FRESH_MS.
    // Either way the cached rows stay on screen; the answer replaces them only
    // if something differs.
    const rosterServerId = server.server_id;
    const revalidateRoster = useCallback((force: boolean) => {
        if (!token || !rosterServerId) return;
        const sid = rosterServerId;
        refreshRoster(sid, token, { force })
            .then(() => setFailedRosterFor(prev => (prev === sid ? null : prev)))
            .catch(err => {
                console.error('[ServerContextPanel] Failed to load members:', err);
                setFailedRosterFor(sid);
            });
    }, [token, rosterServerId]);
    const loadMembers = () => revalidateRoster(true);

    // Revalidate on open / server switch (not forced), and force a refetch when
    // rolesRefreshKey moves (settings modal closed after editing roles, or a
    // server:members_changed event).
    const lastRolesRefreshKeyRef = useRef(rolesRefreshKey);
    useEffect(() => {
        const forced = lastRolesRefreshKeyRef.current !== rolesRefreshKey;
        lastRolesRefreshKeyRef.current = rolesRefreshKey;
        revalidateRoster(forced);
    }, [revalidateRoster, rolesRefreshKey]);

    // Hand the parent the userId->avatar map whenever the roster changes,
    // including the instant a cached server is switched to (message rendering
    // in ChatPane reads it), not only after a fetch lands.
    const onMemberAvatarMapChangeRef = useRef(onMemberAvatarMapChange);
    useEffect(() => { onMemberAvatarMapChangeRef.current = onMemberAvatarMapChange; });
    useEffect(() => {
        if (!roster) return;
        const avatarMap: Record<string, string | null> = {};
        for (const m of roster.members) avatarMap[m.user_id] = m.avatar_url ?? null;
        onMemberAvatarMapChangeRef.current?.(avatarMap);
    }, [roster]);

    // Helper: live status for a member
    // Server-enforced enum — status strings that reach the client are always
    // one of UserStatus's four values, but the prop chain (ServerMember.status,
    // myStatus, friendStatuses[...].status) types them loosely as `string`.
    //
    // The roster's `m.status` is only a fallback, and only until the first
    // complete presence snapshot: the roster is fetched when the server is
    // opened, not on reconnect, so after an outage of our own it can say
    // "online" about someone who left an hour ago.
    const livePresence = (m: ServerMember): { status: UserStatus; onMobile: boolean } =>
        m.user_id === userId
            ? { status: myStatus as UserStatus, onMobile: false }
            : resolvePresence(friendStatuses[m.user_id] as FriendStatusEntry | undefined, m, presenceAuthoritative);
    const liveStatus = (m: ServerMember): UserStatus => livePresence(m).status;
    // 9.5.f: which members are bots (server app list; empty / null while bots are off here).
    const serverBots = useServerBots(server.server_id);
    const [botCard, setBotCard] = useState<{ bot: ServerBot; anchor: HTMLElement } | null>(null);
    const liveOnMobile = (m: ServerMember): boolean => livePresence(m).onMobile;

    // Games are a desktop signal — none while only on a phone.
    const liveGame = (m: ServerMember) =>
        m.user_id === userId
            ? myCurrentGame
            : (liveOnMobile(m) ? null : (friendStatuses[m.user_id]?.current_game ?? null));

    const memberMap = useMemo(() => new Map(members.map(m => [m.user_id, m])), [members]);

    // Search bar visible only in text-channel mode (no point in voice/huddle).
    const showSearch = channel.kind === 'text';

    // ── Hoisted-role grouping ───────────────────────────────────────────────
    // ONLINE members are grouped by their highest-position hoisted role
    // (roles with "Display members separately" checked). A member whose top
    // role is not hoisted falls down to their next highest hoisted role; if
    // none, they land in the generic "Members" bucket at the bottom of online.
    // Name colour is independent — driven by the highest-position role with a
    // real colour (getHighestRoleColor), handled separately below.
    // ALL OFFLINE members go into a single flat "Offline" section at the very
    // bottom of the panel regardless of role — keeps the list compact.
    const memberGroups = useMemo(() => {
        const onlineByRole = new Map<string, ServerMember[]>();
        const onlineNoRole: ServerMember[] = [];
        const allOffline:   ServerMember[] = [];

        for (const m of listMembers) {
            // 9.5.f: a bot has no presence; it is listed with the members who are here, not under Offline.
            const isOffline = liveStatus(m) === 'offline' && !serverBots?.has(m.user_id.toLowerCase());
            if (isOffline) { allOffline.push(m); continue; }
            const top = getTopHoistedRole(m.role_ids ?? [], serverRoles);
            if (top) {
                let bucket = onlineByRole.get(top.role_id);
                if (!bucket) { bucket = []; onlineByRole.set(top.role_id, bucket); }
                bucket.push(m);
            } else {
                onlineNoRole.push(m);
            }
        }

        const byName = (a: ServerMember, b: ServerMember) =>
            (a.nickname ?? a.username ?? '').localeCompare(b.nickname ?? b.username ?? '');
        onlineByRole.forEach(arr => arr.sort(byName));
        onlineNoRole.sort(byName);
        allOffline.sort(byName);

        // Order online groups by role position desc (only hoisted roles appear).
        const sortedRoles = serverRoles
            .filter(r => !r.is_everyone && r.hoisted)
            .sort((a, b) => b.position - a.position);
        const roleGroups = sortedRoles
            .filter(r => onlineByRole.has(r.role_id))
            .map(role => ({ role, members: onlineByRole.get(role.role_id)! }));

        return { roleGroups, onlineNoRole, allOffline };
    // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [listMembers, serverRoles, friendStatuses, myStatus, presenceAuthoritative, serverBots]);

    const { roleGroups, onlineNoRole, allOffline } = memberGroups;

    // ── Collapsible groups ──────────────────────────────────────────────────
    // Per account, per server, per group (role groups keyed by role_id, so a
    // rename keeps the state). Ids of roles that were deleted or stopped being
    // hoisted are pruned once the roster has loaded (`roster` null = unknown,
    // so nothing is pruned against the empty placeholder role list).
    const validGroupIds = useMemo(
        () => (roster ? validMemberGroupIds(serverRoles) : null),
        [roster, serverRoles],
    );
    const groupCollapse = useCollapsedGroups(
        userId ? memberGroupsCollapsedKey(userId, server.server_id) : null,
        userId,
        validGroupIds,
    );
    const sectionIds = [...roleGroups.map(g => roleGroupId(g.role.role_id)), ONLINE_GROUP_ID, OFFLINE_GROUP_ID];
    const sectionCounts = [...roleGroups.map(g => g.members.length), onlineNoRole.length, allOffline.length];
    const sectionCollapsed = sectionIds.map(id => groupCollapse.collapsed.has(id));

    // Only the first batch of rows is mounted; the rest are a spacer that adds
    // the next batch as it nears the viewport (see utils/incrementalRows for the
    // measurements). A server whose roster fits one batch renders as before.
    // Collapsed groups mount no rows and cost no budget.
    const { budget: rowBudget, hidden: hiddenRows, sentinelRef: rowSentinelRef } =
        useIncrementalRows(server.server_id, expandedRowTotal(sectionCounts, sectionCollapsed));
    const sectionPlan = planSections(sectionCounts, sectionCollapsed, rowBudget);
    const onlinePlan = sectionPlan[roleGroups.length];
    const offlinePlan = sectionPlan[roleGroups.length + 1];

    // ── Member tile ─────────────────────────────────────────────────────────
    // Build the per-member context menu items. Called fresh each open so the
    // friend / pending state is always current.
    const buildMemberMenu = (m: ServerMember, displayName: string) => {
        const isSelf = m.user_id === userId;
        const isFriend = !!globalFriends?.accepted.some(f => f.user_id === m.user_id);
        const isIgnored = ignoredUsers.has(m.user_id);

        // Role ids as every surface shows them: an in-flight toggle from the
        // shared role picker wins over the roster row.
        const effectiveRoleIds: string[] = [...(getRoleOverride(server.server_id, m.user_id) ?? m.role_ids ?? [])];
        // Managers get "Roles ▸" → the shared picker in a hover flyout (search,
        // scroll, hierarchy mirror, optimistic toggles). Gated on MANAGE_ROLES/ADMINISTRATOR and
        // at least one role below the viewer's highest — the API enforces both.
        const canEditRoles = !!rolePicker && rolePicker.canAssignRoles(server.server_id);

        const assignedRoles = serverRoles.filter(r => !r.is_everyone && effectiveRoleIds.includes(r.role_id));
        const roleCtx = { roleIds: effectiveRoleIds, roles: serverRoles.filter(r => !r.is_everyone) };

        // Message / Start a Call both work by DMing this member — same
        // createDm gate as "Invite to Server" below, and being in the same
        // server does NOT satisfy it (mutual friendship is required
        // regardless of shared server membership). canFriendGatedDm mirrors
        // the isFriend/pending/blocked branch a few lines down, which
        // already got this right for Add Friend / Remove Friend; Message,
        // Start a Call and Invite to Server previously did not.
        const canFriendGatedDm = canOfferFriendGatedAction(isSelf ? 'self' : isFriend ? 'friend' : 'stranger');
        const inviteSubItems = canFriendGatedDm && onBuildInviteToServerItems
            ? onBuildInviteToServerItems(m.user_id)
            : null;

        const items: ContextMenuItem[] = [
            { icon: <User />, label: i18n.t('View Profile'), onSelect: () => onOpenProfile(m.user_id, { x: window.innerWidth / 2, y: window.innerHeight / 2 }, { ...roleCtx, serverId: server.server_id, currentNickname: m.nickname ?? null, canSetNickname: m.user_id === userId ? canChangeOwnNick : canManageNick }) },
            ...(!isSelf && canFriendGatedDm ? [
                {
                    icon: <MessageSquare />, label: i18n.t('Message'),
                    onSelect: () => { onOpenDMWithUser(m.user_id, displayName, m.avatar_url ?? undefined); },
                },
                { icon: <PhoneCall />, label: i18n.t('Start a Call'), onSelect: () => onStartCall(m.user_id) },
                ...(inviteSubItems?.length ? [{ icon: <UserPlus />, label: i18n.t('Invite to Server'), onSelect: () => {}, submenu: inviteSubItems }] : []),
            ] : []),
            { divider: true as const },
            ...(isFriend ? [
                {
                    icon: <UserMinus />, label: i18n.t('Remove Friend'), danger: true,
                    onSelect: async () => {
                        try { await axios.delete(apiUrl`/friends/${m.user_id}`, { headers: { Authorization: `Bearer ${token}` } }); }
                        catch { /* non-fatal */ }
                    },
                },
            ] : sentFriendRequests.has(m.user_id) ? [
                { icon: <UserPlus />, label: i18n.t('Friend Request Sent'), disabled: true, onSelect: () => {} },
            ] : !isSelf ? [
                {
                    icon: <UserPlus />, label: i18n.t('Add Friend'),
                    onSelect: async () => {
                        try {
                            await axios.post(`${API_BASE}/friends/request`, { target_username: m.username, target_discriminator: m.discriminator }, { headers: { Authorization: `Bearer ${token}` } });
                            setSentFriendRequests(prev => new Set(prev).add(m.user_id));
                            nudges.notify({ kind: 'friend_request_sent' });
                        // eslint-disable-next-line @typescript-eslint/no-explicit-any -- caught value is dynamic (axios / DOMException / Error); fields are read defensively
                        } catch (err: any) {
                            const msg = err?.response?.data?.message || i18n.t('Could not send friend request.');
                            toast.push({ kind: 'error', title: i18n.t('Friend request failed'), message: msg });
                        }
                    },
                },
            ] : []),
            ...(!isSelf ? [
                {
                    icon: isIgnored ? <VolumeX className="text-yellow-400" /> : <VolumeX />,
                    label: isIgnored ? i18n.t('Unignore') : i18n.t('Ignore'),
                    onSelect: () => toggleIgnore(m.user_id),
                },
                { icon: <Ban />, label: i18n.t('Block'), danger: true, onSelect: () => onBlock(m.user_id, displayName) },
                // Sits beside Block because they're the same decision for the
                // user ("this person is a problem") with different outcomes:
                // Block is local and private, Report goes to moderation.
                ...(onReport ? [{
                    icon: <Flag />, label: i18n.t('Report User'), danger: true,
                    onSelect: () => onReport(m.user_id, displayName),
                }] : []),
            ] : []),
            // ── Roles section ───────────────────────────────────────────
            // Managers get "Roles ▸": the shared role picker as a hover flyout.
            // Everyone else sees a read-only list of the member's assigned roles.
            ...(canEditRoles ? [
                { divider: true as const },
                // Hover / → opens the role picker as a flyout beside this menu.
                rolesMenuItem({
                    serverId: server.server_id,
                    userId: m.user_id,
                    displayName,
                    fallbackRoleIds: effectiveRoleIds,
                }),
            ] : !canEditRoles && assignedRoles.length > 0 ? [
                { divider: true as const },
                {
                    icon: <Shield />,
                    label: i18n.t('Roles'),
                    onSelect: () => {},
                    submenu: assignedRoles.map(r => ({
                        label: r.name,
                        checked: true as const,
                        disabled: true,
                        onSelect: () => {},
                    })),
                },
            ] : []),
            // ── Nickname ───────────────────────────────────────────────
            ...((isSelf ? canChangeOwnNick : canManageNick) ? [
                { divider: true as const },
                {
                    icon: <Pencil />,
                    label: i18n.t('Change Nickname'),
                    onSelect: () => {
                        setNicknameInput(m.nickname ?? '');
                        setNicknameError(null);
                        setNicknameDialog({ userId: m.user_id, currentNickname: m.nickname ?? null, displayName });
                    },
                },
            ] : []),
            // ── Moderate: one shared builder (moderationMenu.tsx), same rows as the chat and profile menus ──
            ...buildModerationMenuItems({
                perms: myPermissions,
                viewerUserId: userId,
                ownerUserId: server.owner_user_id,
                target: { userId: m.user_id, displayName, avatarUrl: m.avatar_url ?? null },
                openAction: (action, t) => setMemberAction({ action, userId: t.userId, displayName: t.displayName, avatarUrl: t.avatarUrl ?? null }),
                onOpenModHistory,
            }),
        ];
        // "Move to ▸" — only materialises when they're actually in a call and
        // we hold MANAGE_CALL_MEMBERS, so it stays absent from the ordinary member
        // list where it would mean nothing.
        items.push(...buildMoveToSubmenu(m.user_id));
        items.push(...buildDisconnectItems(m.user_id, displayName));
        items.push(...buildVoiceModerationItems(m.user_id));
        return items;
    };

    // PERF: a render FUNCTION, not a component. It used to be declared as a
    // component (`const MemberTile = (...) => ...`, rendered as JSX) inside
    // this panel's body, which made it a brand-new component TYPE on every
    // panel render — so React unmounted and re-created every member row (DOM,
    // EncryptedAvatar and all) each time Dashboard re-rendered: every
    // presence/typing/unread event and every channel switch, x60 members in a
    // busy server. Called as a function, its output reconciles in place. It
    // uses no hooks, so this is behaviour-identical.
    const renderMemberTile = (m: ServerMember, groupPos: GroupRowPosition | null = null) => {
        const isMe = m.user_id === userId;
        const isOwner = m.user_id === server.owner_user_id;
        // 9.5.f: a bot has no presence; it shows the BOT tag and its developer-set status line instead.
        const bot = serverBots?.get(m.user_id.toLowerCase()) ?? null;
        const status = liveStatus(m);
        const onMobile = liveOnMobile(m);
        const game = liveGame(m);
        const showController = !!game && status !== 'offline';
        // Always show a real name — never the raw user_id. The members fetch
        // populates username for every active member; the "Unknown User"
        // fallback only kicks in for the brief gap between channel-load and
        // member-fetch completion, or for genuinely-stale data.
        const displayName = m.nickname ?? m.username ?? 'Unknown User';
        // Ring punches out the tile's background colour. The hoisted-group
        // wash (bg-black/[0.12], see below) is close enough in value to the
        // panel's own bg-cl-abyss that a single ring colour reads cleanly
        // against both — no separate "in a group" token needed.
        const dotRing = 'border-[color:var(--status-backing,var(--cl-abyss))]';
        // Hoisted-role groups ("Display members separately") render as one
        // merged slab: every row gets the same subtle darker wash, and only
        // the group's outer top/bottom corners round — interior seams are
        // square so consecutive rows butt flush. See utils/hoistedGroupRow.ts.
        // Hover still reads clearly on top: hover:bg-white/[0.04] sets the
        // same CSS property, so it simply replaces the wash for that one row.
        const groupClasses = groupPos
            ? `bg-black/[0.12] [--status-backing:color-mix(in_srgb,var(--cl-abyss),rgb(var(--cl-shade-rgb))_12%)] ${getGroupRowRoundingClass(groupPos)}`
            : 'rounded-lg';

        return (
            <HoverPlayRow
                key={m.user_id}
                className={`flex items-center gap-2.5 px-2 py-1.5 hover:bg-white/[0.04] [--status-backing:var(--cl-abyss)] hover:[--status-backing:color-mix(in_srgb,var(--cl-abyss),rgb(var(--cl-bright-rgb))_4%)] transition-colors relative group cursor-pointer ${groupClasses}`}
                onClick={(e) => {
                    if ((e.target as HTMLElement).closest('button')) return;
                    if (bot) { setBotCard({ bot, anchor: e.currentTarget as HTMLElement }); return; }
                    onOpenProfile(m.user_id, { x: e.clientX, y: e.clientY }, {
                        roleIds: m.role_ids ?? [],
                        roles: serverRoles.filter(r => !r.is_everyone),
                        serverId: server.server_id,
                        currentNickname: m.nickname ?? null,
                        canSetNickname: isMe ? canChangeOwnNick : canManageNick,
                    });
                }}
                onContextMenu={(e) => {
                    openMemberMenu(e, m, displayName);
                }}
            >
                {(playing) => (<>
                {/* Avatar + status dot — dim entire block when offline */}
                <div className={`relative w-8 h-8 shrink-0 transition-opacity ${status === 'offline' && !bot ? 'opacity-35' : ''}`}>
                    <div className="w-full h-full rounded-full overflow-hidden">
                        {bot ? (
                            <AppAvatar id={bot.appId} name={bot.name} size={32} image={bot.icon} source={bot.icon ? appIconSource(bot.appId) : null} />
                        ) : (
                        <EncryptedAvatar
                            attachmentId={m.avatar_url}
                            userId={m.user_id}
                            token={token}
                            className="w-full h-full"
                            fallbackSize={14}
                            bypassFriendGate
                            playing={playing}
                        />
                        )}
                    </div>
                    {bot ? null : showController ? (
                        /* Controller badge — no ring needed, icon reads on its own */
                        <span className="absolute -bottom-1 -right-1 flex items-center justify-center">
                            <GameControllerIcon
                                size={13}
                                color={STATUS_CONFIG[status]?.color ?? '#22c55e'}
                            />
                        </span>
                    ) : (
                        /* Plain status dot — ring punches out the tile's background */
                        <span className={`absolute -bottom-0.5 -right-0.5 border-[2px] ${dotRing} rounded-full flex items-center justify-center`}>
                            <StatusIcon status={status} currentGame={null} onMobile={onMobile} size={8} />
                        </span>
                    )}
                </div>

                {/* Name + activity */}
                <div className="flex-1 min-w-0">
                    {/* div (not p) so overflow:hidden doesn't clip the Crown tooltip */}
                    <div className={`flex items-center gap-1.5 font-semibold leading-tight min-w-0 ${showController ? 'text-[13px]' : 'text-[14px]'}`} style={{ color: status === 'offline' && !bot ? 'rgb(var(--cl-bright-rgb) / var(--cl-offline-name-alpha, 0.30))' : (readableNameColor(memberRoleColors[m.user_id]) ?? 'rgb(var(--cl-bright-rgb) / 0.88)') }}>
                        {(() => {
                            // Gradient on the NAME only (offline rows stay the dimmed solid).
                            const decor = memberRoleDecor[m.user_id];
                            const ns = status !== 'offline' && decor?.secondary
                                ? roleNameStyle(memberRoleColors[m.user_id], decor.secondary, 'rgb(var(--cl-bright-rgb) / 0.88)')
                                : null;
                            return (
                                <>
                                    <span className={`truncate ${ns?.className ?? ''}`} style={ns?.style}>{displayName}</span>
                                    {decor?.icon && (
                                        <RoleIconBadge
                                            icon={decor.icon}
                                            token={token}
                                            size={showController ? 14 : 16}
                                            className={status === 'offline' && !bot ? 'opacity-40' : undefined}
                                        />
                                    )}
                                </>
                            );
                        })()}
                        {isOwner && (
                            <span className="relative group/crown shrink-0 inline-flex items-center">
                                <Crown size={11} className="text-amber-400" />
                                <span className="pointer-events-none absolute bottom-full left-1/2 -translate-x-1/2 mb-1.5 px-2 py-0.5 rounded-md bg-cl-raise border border-cl-border/50 text-[10px] text-white/75 whitespace-nowrap shadow-lg opacity-0 group-hover/crown:opacity-100 transition-opacity z-50">
                                    {i18n.t('Server Owner')}</span>
                            </span>
                        )}
                        {isMe && <span className="text-[10px] text-cl-faint font-normal shrink-0">{i18n.t('(you)')}</span>}
                        {bot && <span className="shrink-0 inline-flex"><AppTag kind="app" verified={bot.verified} /></span>}
                    </div>
                    {bot ? <BotStatusLine status={bot.status} className="app-member-status" /> : status !== 'offline' && (
                        <StatusLine
                            entry={isMe
                                ? { status, custom_status_text: myCustom?.text ?? null, custom_status_emoji: myCustom?.emoji ?? null, custom_status_expires_at: myCustom?.expiresAt ?? null, current_game: game }
                                : { status, custom_status_text: friendStatuses[m.user_id]?.custom_status_text ?? null, custom_status_emoji: friendStatuses[m.user_id]?.custom_status_emoji ?? null, custom_status_expires_at: friendStatuses[m.user_id]?.custom_status_expires_at ?? null, current_game: game, current_game_detail: game ? friendStatuses[m.user_id]?.current_game_detail ?? null : null, on_mobile: onMobile }}
                            userId={m.user_id}
                            renderGame={g => g}
                            className="text-[12px] text-white/45 leading-tight mt-0.5"
                        />
                    )}
                </div>

                {/* More-options button — opens the same menu the right-click does. */}
                {!isMe && (
                    <FlatIconBtn
                        title={i18n.t('Member options')}
                        aria-label={i18n.t('Member options')}
                        onClick={(e) => {
                            e.stopPropagation();
                            openMemberMenu(e, m, displayName);
                        }}
                        className="opacity-0 group-hover:opacity-100"
                    >
                        <MoreVertical />
                    </FlatIconBtn>
                )}
                </>)}
            </HoverPlayRow>
        );
    };

    // ── The calls of the channel list (section 'calls') ─────────────────────
    //
    // This instance draws nothing of its own: it wraps the server's channel list (`children`) and gives the call rows in it
    // their data and their actions (calls/callsListContext.ts), plus the menus and dialogs below. The rows' menus are the
    // member menu of this file, which is why the host lives here and not in a file of its own.
    //
    // A call's title: while at least half the people in it play the same game, the game takes the title over (never the
    // stored name). The channel's "Call names" setting decides; rule in @cipherline/shared/call-naming.ts.
    const callTitlesRef = useRef<Record<string, string>>({});
    const callTitles = useMemo(() => {
        if (!isCallsHost) return callTitlesRef.current;
        const next: Record<string, string> = {};
        for (const ch of allChannels) {
            if (ch.kind !== 'huddle') continue;
            const naming = callNamingOf(ch);
            for (const c of huddleCalls[ch.channel_id] ?? []) {
                next[c.call_id] = liveCallTitle(c.name, c.participants, naming, uid => (uid === userId ? myCurrentGame : realGame(friendStatuses[uid])));
            }
        }
        // Presence changes many times a minute; the titles hardly ever do.
        return (callTitlesRef.current = keepIfSame(callTitlesRef.current, next));
    }, [isCallsHost, allChannels, huddleCalls, userId, myCurrentGame, friendStatuses]);
    const summaryRef = useRef<CallSummaries>({});
    const callSummaries = useMemo(
        () => (summaryRef.current = isCallsHost ? summarizeCalls(summaryRef.current, allChannels, huddleCalls, voiceParticipants, activeHuddleCallId, activeVoiceChannelId) : summaryRef.current),
        [isCallsHost, allChannels, huddleCalls, voiceParticipants, activeHuddleCallId, activeVoiceChannelId],
    );
    const cooling = callCooldownSecs > 0;
    const callsLive = useMemo<CallsLive>(() => ({ calls: huddleCalls, voice: voiceParticipants, titles: callTitles }), [huddleCalls, voiceParticipants, callTitles]);
    const callsData = useMemo<CallsListData>(() => ({
        serverId: server.server_id, token, userId,
        myCallId: activeHuddleCallId, myVoiceChannelId: activeVoiceChannelId,
        encryption: myCallEncryptionState, members: memberMap, roleColors: memberRoleColors, roleDecor: memberRoleDecor,
        canManage, canMoveMembers, cooling, canConnect, canStart: canStartCalls, isJoinOnly: isJoinOnlyChannel,
        moving: movingParticipant, landedCallId,
    }), [server.server_id, token, userId, activeHuddleCallId, activeVoiceChannelId, myCallEncryptionState,
        memberMap, memberRoleColors, memberRoleDecor, canManage, canMoveMembers, cooling, canConnect, canStartCalls, isJoinOnlyChannel, movingParticipant, landedCallId]);

    const canStartNewCall = (ch: ChannelInfo) => !cooling && canConnect(ch.channel_id) && canStartCalls(ch.channel_id)
        && !isHuddleAtCallLimit((huddleCalls[ch.channel_id] ?? []).length, ch.max_calls);
    /** Leave or join, rename (the starter or Manage Channels, narrowed by the channel's "Call names"), copy the id. */
    const callItems = (ch: ChannelInfo, c: HuddleCallInfo): ContextMenuItem[] => {
        const mine = activeHuddleCallId === c.call_id;
        const canRename = canRenameHuddleCall(callNamingOf(ch), { isStarter: c.spawner_user_id === userId, canManageChannels: canManage });
        return [
            ...(mine
                ? [{ icon: <LogOut />, label: i18n.t('Leave call'), onSelect: () => onLeaveHuddleCall?.() }]
                : !cooling && canConnect(ch.channel_id) ? [{ icon: <PhoneCall />, label: i18n.t('Join call'), onSelect: () => onJoinExistingHuddleCall?.(c.call_id, c.name) }] : []),
            ...(canRename ? [{ icon: <Edit3 />, label: i18n.t('Rename Call'), onSelect: () => { setRenameDraft(c.name); setRenameCall({ callId: c.call_id, name: c.name }); } }] : []),
            { icon: <LinkIcon />, label: i18n.t('Copy Call ID'), onSelect: () => writeToClipboard(c.call_id).catch(() => toast.push({ kind: 'error', message: i18n.t('Could not copy — try selecting and copying manually.') })) },
        ];
    };
    const callActionsNow: CallsListActions = {
        start: (ch) => { if (canStartNewCall(ch)) onSpawnHuddleCall?.(ch); },
        join: (_ch, c) => onJoinExistingHuddleCall?.(c.call_id, c.name),
        toggleVoice: (ch) => {
            if (canConnect(ch.channel_id)) onJoinVoiceChannel?.(ch);
            else toast.push({ kind: 'error', message: i18n.tDynamic(VOICE_JOIN_DENIED_MESSAGE) });
        },
        explain: (message) => toast.push({ kind: 'error', message }),
        callMenu: (at, ch, c) => callMenu.open(at, callItems(ch, c), callTitles[c.call_id] ?? c.name),
        openPerson: (uid, pos) => onOpenProfile(uid, pos, { roleIds: [], roles: [], serverId: server.server_id }),
        personMenu: (at, row, p) => {
            // In the same call: the volume card (volume, mute for me, noise suppression, hide video / share, moderation).
            // Otherwise the full member menu, as in the member list; the short call menu while the member is not loaded.
            if (p.inMyCall && p.uid !== userId && p.roomName) {
                window.dispatchEvent(new Event('close-all-popovers'));
                setParticipantPopover({ uid: p.uid, displayName: p.name, roomName: p.roomName, pos: calcPopoverPos(row.getBoundingClientRect()) });
                return;
            }
            const m = p.callId ? memberMap.get(p.uid) : undefined;
            if (m) openMemberMenu(at, m, p.name);
            else callParticipantMenu.open(at, buildCallParticipantMenu(p.uid, p.roomName, p.name), p.name);
        },
        channelMenuItems: (ch) => {
            if (ch.kind === 'voice') {
                const mine = activeVoiceChannelId === ch.channel_id;
                return canConnect(ch.channel_id) ? [{ icon: mine ? <LogOut /> : <Volume2 />, label: mine ? i18n.t('Disconnect') : i18n.t('Join Voice'), onSelect: () => onJoinVoiceChannel?.(ch) }] : [];
            }
            const calls = huddleCalls[ch.channel_id] ?? [];
            const mine = calls.find(c => c.call_id === activeHuddleCallId);
            return [
                ...(calls.length === 1 ? callItems(ch, calls[0]) : mine ? [{ icon: <LogOut />, label: i18n.t('Leave call'), onSelect: () => onLeaveHuddleCall?.() }] : []),
                ...(canStartNewCall(ch) ? [{ icon: <Radio />, label: i18n.t('Start a new call'), onSelect: () => onSpawnHuddleCall?.(ch) }]
                    // Greyed out, not missing, so it reads as "not allowed here".
                    : isJoinOnlyChannel(ch.channel_id) ? [{ icon: <Radio />, label: i18n.t('Start a new call (you don\'t have permission)'), onSelect: () => {}, disabled: true }] : []),
            ];
        },
        personDragStart: setMovingParticipant,
        personDragEnd: (pt, overId) => {
            setMovingParticipant(null);
            const dest = overId ? parseMoveDropTarget(overId, pt.callId) : null;
            if (!dest) return;
            // Your OWN row is just a quick way to switch calls: the ordinary join, so the "switch calls?" question and the
            // leave / start bookkeeping are the same as for a click.
            if (pt.userId === userId) {
                if (dest.kind === 'call') {
                    const target = Object.values(huddleCalls).flat().find(c => c.call_id === dest.callId);
                    onJoinExistingHuddleCall?.(dest.callId, target?.name ?? 'Call');
                } else {
                    const ch = allChannels.find(c => c.channel_id === dest.huddleId);
                    if (ch && canStartCalls(ch.channel_id)) onSpawnHuddleCall?.(ch);
                }
                return;
            }
            if (!canMoveMembers) return;
            // Somebody else onto an EMPTY call channel starts a call there in our name: refused without START_CALLS.
            if (dest.kind === 'huddle' && !canStartCalls(dest.huddleId)) return;
            void commitMove(pt.userId, dest);
        },
    };
    // The rows get ONE actions object for the life of the list (they are memoised on it); each function runs the newest closure.
    const callActionsRef = useRef(callActionsNow);
    useEffect(() => { callActionsRef.current = callActionsNow; });
    const [callActions] = useState<CallsListActions>(() => ({
        start: (...a) => callActionsRef.current.start(...a),
        join: (...a) => callActionsRef.current.join(...a),
        toggleVoice: (...a) => callActionsRef.current.toggleVoice(...a),
        explain: (...a) => callActionsRef.current.explain(...a),
        callMenu: (...a) => callActionsRef.current.callMenu(...a),
        openPerson: (...a) => callActionsRef.current.openPerson(...a),
        personMenu: (...a) => callActionsRef.current.personMenu(...a),
        channelMenuItems: (...a) => callActionsRef.current.channelMenuItems(...a),
        personDragStart: (...a) => callActionsRef.current.personDragStart(...a),
        personDragEnd: (...a) => callActionsRef.current.personDragEnd(...a),
    }));

    // ── Render ───────────────────────────────────────────────────────────────
    // Menus and dialogs, the same for both sections. All of them portal to document.body.
    const dialogs = (
        <>
            {/* Rename-call dialog — kit modal, not the old native window.prompt. */}
            <RenameCallDialog
                open={!!renameCall}
                draft={renameDraft}
                onDraftChange={v => { setRenameDraft(v); setRenameServerError(null); }}
                onSubmit={commitRenameCall}
                onClose={() => { setRenameCall(null); setRenameServerError(null); }}
                error={renameServerError}
            />

            {/* Nickname change dialog — kit modal; raised above the profile modal it opens from. */}
            <NicknameDialog
                open={!!nicknameDialog}
                isSelf={nicknameDialog?.userId === userId}
                displayName={nicknameDialog?.displayName ?? ''}
                value={nicknameInput}
                onChange={setNicknameInput}
                error={nicknameError}
                saving={nicknameSaving}
                onSubmit={() => { if (nicknameDialog) void saveNickname(nicknameDialog.userId, nicknameInput); }}
                onClose={() => setNicknameDialog(null)}
                overlayStyle={{ zIndex: 10020 }}
            />

            {memberAction && (
                <ModerateMemberDialog
                    action={memberAction.action}
                    serverId={server.server_id}
                    serverName={server.name}
                    memberId={memberAction.userId}
                    memberName={memberAction.displayName}
                    avatarUrl={memberAction.avatarUrl}
                    token={token}
                    myPermissions={myPermissions}
                    isOwner={server.owner_user_id === userId}
                    onDone={(r) => {
                        loadMembers();
                        // Moment after a successful ban: your first ever (ledger: once). The fact only, never who.
                        if (r.action === 'ban') requestMoment('first-ban');
                    }}
                    onOpenHistory={onOpenModHistory}
                    onClose={() => setMemberAction(null)}
                />
            )}
            {/* Styled confirmation (disconnect somebody) instead of window.confirm(). */}
            {pendingConfirm && (
                <ConfirmDialog
                    {...pendingConfirm}
                    onConfirm={() => { pendingConfirm.onConfirm(); setPendingConfirm(null); }}
                    onCancel={() => setPendingConfirm(null)}
                />
            )}

            {/* Context menus — all portal to document.body, never clipped by
                panel overflow or stacking contexts. */}
            {memberMenu.menu}
            {callMenu.menu}
            {callParticipantMenu.menu}
            {/* Rich call-participant popover — opened from the right-click handler
                on huddle/voice rows when the local user is in the same call as
                the target. Wraps PopoverMenu with the local-control state pulled
                from CallContext + per-uid persistent hooks. */}
            {participantPopover && (
                <HuddleParticipantPopover
                    uid={participantPopover.uid}
                    displayName={participantPopover.displayName}
                    roomName={participantPopover.roomName}
                    pos={participantPopover.pos}
                    canServerMute={canServerMute}
                    selfUserId={userId ?? ''}
                    onClose={() => setParticipantPopover(null)}
                    onOpenProfile={onOpenProfile}
                    serverId={server.server_id}
                    onServerMuteAction={serverMuteCallParticipant}
                />
            )}
            {/* 9.5.f: a bot's card (status line, bio, report) from the member list. */}
            {botCard && (
                <AppProfilePopover
                    appId={botCard.bot.appId}
                    name={botCard.bot.name}
                    verified={botCard.bot.verified}
                    icon={botCard.bot.icon}
                    status={botCard.bot.status}
                    description={botCard.bot.bio}
                    botUserId={botCard.bot.botUserId}
                    anchor={botCard.anchor}
                    onClose={() => setBotCard(null)}
                />
            )}
        </>
    );

    if (isCallsHost) {
        return (
            <CallsDataContext.Provider value={callsData}>
                <CallsActionsContext.Provider value={callActions}>
                    <CallsCooldownContext.Provider value={callCooldownSecs}>
                        <CallsSummaryContext.Provider value={callSummaries}>
                            <CallsLiveContext.Provider value={callsLive}>
                                {children}
                                <TelemetryInto target={participantMetaRef} />
                                {dialogs}
                            </CallsLiveContext.Provider>
                        </CallsSummaryContext.Provider>
                    </CallsCooldownContext.Provider>
                </CallsActionsContext.Provider>
            </CallsDataContext.Provider>
        );
    }

    // The panel itself: search, pinned messages, members. The call's own surfaces (#call-sidebar-root, #call-video-root,
    // #call-controlbar-root) belong to Dashboard, so they outlive this panel.
    return (
        <div className="flex flex-col">

            {/* Search bar — always first so it stays above the pinned panel
                regardless of call state or panel visibility. Text-channel mode
                only; voice/huddle channels have no message history to search. */}
            {showSearch && (
                /* 8px gutter on ALL FOUR sides — same rhythm as the DM panel, whose
                   search row is `px-2 py-2`, so the field lands in the same place in
                   both panels. This was `pt-3 pb-2`: 12px above against 8px below,
                   which sat the field 4px low and read as "the server search isn't
                   centred like the DM one". The horizontal half already matched; only
                   the vertical had drifted. Keep both axes symmetric. */
                <div className="px-2 py-2 flex items-center gap-1.5">
                    <div className="flex-1 min-w-0">
                    {!showSearch ? null : showPinnedPanel ? (
                        <div className="relative">
                            {/* Kit search field — `.srch` owns icon slot + input padding
                                (a Tailwind pl-9 on raw ClInput loses to the kit `.inp` rule). */}
                            <ClSearch
                                icon={<Search size={15} />}
                                type="text"
                                placeholder={i18n.t('Search pinned messages')}
                                value={pinnedSearchQuery}
                                onChange={(e) => onPinnedSearchChange?.(e.target.value)}
                                className="text-[13px]"
                                style={{ paddingTop: 8, paddingBottom: 8, borderRadius: 11, paddingRight: 32 }}
                            />
                            {pinnedSearchQuery.length > 0 && (
                                <button
                                    title={i18n.t('Clear')}
                                    onClick={() => onPinnedSearchChange?.('')}
                                    className="absolute right-2 top-1/2 -translate-y-1/2 w-[22px] h-[22px] flex items-center justify-center rounded-md text-cl-faint hover:text-cl-text hover:bg-white/[0.06] transition-colors"
                                >
                                    <X size={12} />
                                </button>
                            )}
                        </div>
                    ) : (
                        <ChannelMessageSearch
                            channelId={channel.channel_id}
                            messages={searchableMessages.map(m => {
                                if (m.sender_display_name) return m;
                                // Channel messages don't carry a sender name — resolve it
                                // from the member list this panel already fetched.
                                const mm = memberMap.get(m.sender_user_id);
                                return mm
                                    ? { ...m, sender_display_name: mm.nickname ?? mm.username ?? undefined }
                                    : m;
                            })}
                            onJumpToMessage={(id) => onJumpToMessage?.(id)}
                            onSearchOlder={onSearchOlder}
                        />
                    )}
                    </div>
                </div>
            )}

            {/* Pinned messages panel — slides in below the search bar.
                AnimatePresence drives the open/close height animation so the
                content below smoothly makes room rather than snapping. */}
            <AnimatePresence>
            {showPinnedPanel && (
                <motion.div
                    key="pinned-panel"
                    initial={{ height: 0, opacity: 0 }}
                    animate={{ height: 'auto', opacity: 1 }}
                    exit={{ height: 0, opacity: 0 }}
                    transition={{ duration: 0.22, ease: [0.22, 1, 0.36, 1] }}
                    className="shrink-0 border-b border-cl-border/50 bg-cl-deep overflow-hidden"
                >
                    <div className="flex flex-col" style={{ maxHeight: '40vh' }}>
                        <div className="flex items-center gap-2 px-3 py-2 shrink-0 border-b border-cl-border/40">
                            <Pin className="w-3.5 h-3.5 text-cl-lume-text shrink-0" />
                            <span className="text-[12px] font-semibold text-cl-text flex-1 leading-tight">{i18n.t('Pinned Messages')}</span>
                            <FlatIconBtn
                                title={i18n.t('Close pinned messages')}
                                aria-label={i18n.t('Close pinned messages')}
                                onClick={onClosePinnedPanel}
                                className="ml-0.5"
                            >
                                <X />
                            </FlatIconBtn>
                        </div>
                        {/* Portal target — ChatPane portals PinnedMessagesPanel here. */}
                        <div id="pinned-panel-root" className="flex-1 flex flex-col overflow-hidden min-h-0" />
                    </div>
                </motion.div>
            )}
            </AnimatePresence>

            <div className={`px-2 pb-3 space-y-4 ${showSearch ? 'pt-1' : 'pt-3'}`}>

                <div className="space-y-3">
                    {listLoading ? (
                        <div className="flex justify-center py-6">
                            <div className="w-4 h-4 border-2 border-white/20 border-t-cl-lume rounded-full animate-spin" />
                        </div>
                    ) : (
                        <div className="space-y-3">
                            {/* Sits inside the panel-wide px-2 gutter — member cards line up
                                with the huddle cards and the search bar. */}
                            {/* Online members: only render this entire block if anyone is online */}
                            {(roleGroups.length > 0 || onlineNoRole.length > 0) && (
                                <div className="space-y-3">
                                    {/* Hoisted role groups ("Display members separately") merge into
                                        one slab: every row shares the same subtle wash and only the
                                        group's outer top/bottom corners round (no per-row overflow
                                        wrapper, so the Crown tooltip never gets clipped). Rows sit
                                        flush (no gap) so consecutive rows butt seamlessly. */}
                                    {/* Every group header is a collapse toggle (MemberGroupSection);
                                        the count stays in the header while collapsed. A group whose
                                        members all go offline simply has nothing to show — its
                                        collapsed state is kept for when someone comes back. */}
                                    {roleGroups.map(({ role, members: gMembers }, gi) => sectionPlan[gi].showHeader && (
                                        <MemberGroupSection
                                            key={role.role_id}
                                            label={role.name}
                                            count={gMembers.length}
                                            collapsed={sectionCollapsed[gi]}
                                            onToggle={() => groupCollapse.toggle(sectionIds[gi])}
                                        >
                                            {gMembers.slice(0, sectionPlan[gi].rows).map((m, i) => renderMemberTile(m, getGroupRowPosition(i, gMembers.length)))}
                                        </MemberGroupSection>
                                    ))}

                                    {/* Online members with no hoisted role — flat, no card */}
                                    {onlinePlan.showHeader && (
                                        <MemberGroupSection
                                            label={i18n.t('Online')}
                                            count={onlineNoRole.length}
                                            collapsed={sectionCollapsed[roleGroups.length]}
                                            onToggle={() => groupCollapse.toggle(ONLINE_GROUP_ID)}
                                            rowsClassName="space-y-0.5"
                                        >
                                            {onlineNoRole.slice(0, onlinePlan.rows).map(m => renderMemberTile(m))}
                                        </MemberGroupSection>
                                    )}
                                </div>
                            )}

                            {/* Offline — flat list, no card regardless of role */}
                            {offlinePlan.showHeader && (
                                <MemberGroupSection
                                    label={i18n.t('Offline')}
                                    count={allOffline.length}
                                    collapsed={sectionCollapsed[roleGroups.length + 1]}
                                    onToggle={() => groupCollapse.toggle(OFFLINE_GROUP_ID)}
                                    rowsClassName="space-y-0.5"
                                >
                                    {allOffline.slice(0, offlinePlan.rows).map(m => renderMemberTile(m))}
                                </MemberGroupSection>
                            )}

                            {/* Stands in for the rows not mounted yet; entering the viewport
                                (plus a margin) mounts the next batch. Sized so the scrollbar
                                reflects the full list. */}
                            {hiddenRows > 0 && (
                                <div ref={rowSentinelRef} aria-hidden="true" style={{ height: hiddenRows * ROW_PX_ESTIMATE }} />
                            )}

                            {/* The list is who can see this channel. Said, so that somebody who is missing
                                (a newcomer still at Verification) does not read as not having joined. */}
                            {members.length > listMembers.length && (
                                <p className="text-cl-faint text-xs px-2 pt-1 leading-snug">
                                    {i18n.t('{hidden, plural, one {# more member can\'t see this channel} other {# more members can\'t see this channel}}', { hidden: members.length - listMembers.length })}
                                </p>
                            )}

                            {listMembers.length === 0 && (
                                <p className="text-center text-cl-faint text-xs py-4 px-3">{i18n.t('No members found')}</p>
                            )}
                        </div>
                    )}
                </div>
            </div>

            {dialogs}
        </div>
    );
};

export default ServerContextPanel;

// ── HuddleParticipantPopover ─────────────────────────────────────────────────
// Renders PopoverMenu (the same component used by in-call ParticipantCard /
// VideoTile) wired to CallContext state. Used for the huddle right-click case
// where the local user is in the same call as the target — the user wants the
// full set of local controls (volume, mute, NS, hide video, hide screenshare)
// plus the server-moderation block, identical to what they get in DM/group
// calls. We need a sub-component (not an inline render in ServerContextPanel)
// because usePersistentVolume / usePersistentNsEnabled are hooks that have to
// be called at component top-level for a specific user_id.

interface HuddleParticipantPopoverProps {
    uid: string;
    displayName: string;
    roomName: string;
    pos: { top: number; left: number };
    canServerMute: boolean;
    selfUserId: string;
    onClose: () => void;
    onOpenProfile: (uid: string, pos: { x: number; y: number }, roleCtx?: { roleIds: string[]; roles: RoleInfo[]; serverId?: string; currentNickname?: string | null; canSetNickname?: boolean }) => void;
    serverId: string;
    onServerMuteAction: (roomName: string, targetUserId: string, trackType: 'audio' | 'video' | 'screenshare' | 'deafen', muted: boolean) => void;
}

const HuddleParticipantPopover: React.FC<HuddleParticipantPopoverProps> = ({
    uid, displayName, roomName, pos, canServerMute, selfUserId,
    onClose, onOpenProfile, serverId, onServerMuteAction,
}) => {
    const callCtx = useCallContextSafe();
    const callTelemetry = useCallTelemetrySafe();
    const popoverRef = useRef<HTMLDivElement>(null);
    const [volume, setVolume] = usePersistentVolume(uid, 'mic');
    const [nsEnabled, setNsEnabled] = usePersistentNsEnabled(uid);

    // Swallow the outside click so it doesn't pass through to the chat view.
    useDismissOnOutsideClick(popoverRef, true, onClose);

    const isLocalMuted = callCtx?.localMutedIds.has(uid) ?? false;
    const isVideoHidden = callCtx?.hiddenVideoIds.has(uid) ?? false;
    const isScreenShareHidden = callCtx?.hiddenScreenShareIds.has(uid) ?? false;
    const tracks = callTelemetry?.participantTrackStates[uid];
    const meta = callTelemetry?.participantMetadata[uid];
    const isSelf = uid === selfUserId;

    return ReactDOM.createPortal(
        <PopoverMenu
            displayName={displayName}
            volume={volume}
            isLocalMuted={isLocalMuted}
            hasVideo={tracks?.hasCamera ?? false}
            isVideoHidden={isVideoHidden}
            hasScreenShare={tracks?.hasScreenShare ?? false}
            isScreenShareHidden={isScreenShareHidden}
            onVolumeChange={setVolume}
            onMuteChange={(v) => callCtx?.toggleLocalMute(uid, v)}
            nsEnabled={nsEnabled}
            onNsEnabledChange={setNsEnabled}
            onHideVideoChange={(v) => callCtx?.toggleHideVideo(uid, v)}
            onHideScreenShareChange={(v) => callCtx?.toggleHideScreenShare(uid, v)}
            popoverRef={popoverRef}
            onClose={onClose}
            style={pos}
            userId={uid}
            // Without these the annotation rows could never appear on THIS
            // popover — the one you get right-clicking a huddle participant
            // while you are in that huddle, i.e. exactly when you are most
            // likely to be sharing something. `selectCanRevoke('', uid)` is
            // always false, so the row was silently missing here alone.
            localIdentity={selfUserId}
            onRevokeAnnotation={onClose}
            onViewProfile={() => { onClose(); onOpenProfile(uid, { x: window.innerWidth / 2, y: window.innerHeight / 2 }, { roleIds: [], roles: [], serverId }); }}
            canServerMute={canServerMute && !isSelf}
            serverMutedAudio={meta?.serverMutedAudio ?? false}
            serverMutedVideo={meta?.serverMutedVideo ?? false}
            serverMutedScreenShare={meta?.serverMutedScreenShare ?? false}
            serverDeafened={meta?.serverDeafened ?? false}
            onServerMuteAudio={!isSelf ? (m) => { onServerMuteAction(roomName, uid, 'audio', m); onClose(); } : undefined}
            onServerMuteVideo={!isSelf ? (m) => { onServerMuteAction(roomName, uid, 'video', m); onClose(); } : undefined}
            onServerMuteScreenShare={!isSelf ? (m) => { onServerMuteAction(roomName, uid, 'screenshare', m); onClose(); } : undefined}
            onServerDeafen={!isSelf ? (d) => { onServerMuteAction(roomName, uid, 'deafen', d); onClose(); } : undefined}
        />,
        document.body
    );
};
