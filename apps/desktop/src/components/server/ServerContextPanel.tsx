/**
 * ServerContextPanel — right-hand panel shown when viewing a server channel.
 *
 * Layout (top → bottom):
 *   1. Channel info header (name, topic, server name)
 *   2. Voice Channels section — shows every voice channel; if participants are
 *      present they're listed inline with avatar + status (always visible, even
 *      if you're not in the channel yourself).
 *   3. Members list — grouped ONLINE / OFFLINE, with real avatars, status dots,
 *      and a context menu matching the group-chat member panel exactly.
 */

import secureLocalStore from '../../utils/secureLocalStore';
import { getGroupRowPosition, getGroupRowRoundingClass, type GroupRowPosition } from '../../utils/hoistedGroupRow';
import React, { useState, useEffect, useRef, useMemo, useCallback } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import axios from 'axios';
import { Minus, Volume2, MoreVertical, ChevronDown, ChevronRight, User, MessageSquare, PhoneCall, UserMinus, UserPlus, Ban, Flag, Link as LinkIcon, LogOut, Radio, Edit3, Folder, Plus, Pencil, Trash2, Crown, Shield, VolumeX, Lock, Pin, X, Search, MicOff, VideoOff, MonitorOff, HeadphoneOff, PencilOff, PenLine, PhoneOff, Music } from 'lucide-react';
import {
    annotationStore, ownedGrantTracks, selectCanGrantAnnotation, selectGrantTarget, isScreenShareTrack,
} from '../../utils/annotationStore';
import { AnnotationGrantBadge } from '../call/AnnotationGrantBadge';
import {
    DndContext, DragOverlay, PointerSensor, KeyboardSensor,
    useSensor, useSensors, useDraggable, useDroppable,
    type DragEndEvent, type DragOverEvent, type DragStartEvent,
} from '@dnd-kit/core';
import {
    SortableContext, useSortable,
    verticalListSortingStrategy, arrayMove,
} from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import type { ChannelInfo, HuddleCallInfo, CategoryInfo, ServerInfo, DividerInfo } from '../../hooks/useServers';
import { buildChannelTree, dividerVisibility, dividerAriaLabel, type TreeLeaf } from './channelTree';
import { DividerHitArea } from './ChannelDividerRow';
import { DividerFormDialog } from './DividerFormDialog';
import { SortableCallsDivider, CallsTopDropzone, CALLS_TOP_END_ID } from './callsDividers';
import { useCallsDividers } from './useCallsDividers';
import { planCallsDrop, callsDividerKey, callsChannelKey, orderForContainer, CALLS_DIVIDER_PREFIX } from './callsLayout';
import {
    PT_PREFIX, CALL_DROP_PREFIX, HUDDLE_DROP_PREFIX,
    parseParticipantDragId, parseMoveDropTarget,
    type ParsedParticipantDrag,
} from './moveDrag';
import { API_BASE } from '../../constants';
import { apiUrl } from '../../utils/apiPath';
import { revealChannelRow } from '../../utils/channelRefs';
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
import { useChannelMutes } from '../../contexts/ChannelMuteContext';
import { buildMuteItems, MutedGlyph } from './muteMenu';
import type { ContextMenuItem } from '../primitives/ContextMenu';
import { ChannelIconRenderer } from './ChannelIconPicker';
import { HuddleButton } from './HuddleButton';
import { HuddleCallCard } from './HuddleCallCard';
import { ChannelMessageSearch, type SearchableMessage } from './ChannelMessageSearch';
import { CategoryFormDialog } from './CategoryFormDialog';
import { CategoryDeleteDialog } from './CategoryDeleteDialog';
import { categoryDeleteConfirm, categoryContents, expectedCounts, type CategoryContents } from './categoryDelete';
import { CategoryHeading } from './CategoryHeading';
import { categoryDividerLook, CATEGORY_HEADER_ACTIONS_CLASS, CATEGORY_LABEL_CLASS, CATEGORY_LABEL_STYLE } from './categoryHeadingStyle';
import { ChannelSettingsDialog, type ChannelOptimism } from './ChannelSettingsDialog';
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
import { SpeakingRing } from '../call/SpeakingRing';
import { getEntrancePrefs, setEntranceMuted } from '../../utils/entrancePrefs';
import { PopoverMenu, calcPopoverPos } from '../call/PopoverMenu';
import { usePersistentVolume, usePersistentNsEnabled } from '../call/VideoTile';
import { ParticipantStatusIcons } from './ParticipantStatusIcons';
import { getCallMedia, huddleCallMediaKey, voiceChannelMediaKey } from '../../utils/callMediaPresence';
import {
    fetchServerVoiceModeration, formatTimeLeft, getServerVoiceModeration, removeServerVoiceModeration,
    removeVoiceModerationLabel, useServerVoiceModerationFeed, useServerVoiceModerationVersion,
    type VoiceModerationBit,
} from '../../utils/serverVoiceModeration';
import { useDismissOnOutsideClick } from '../../hooks/useDismissOnOutsideClick';
import ReactDOM from 'react-dom';
import { PingReadout } from '../call/PingReadout';
import { ClButton, ClSearch } from '../cl';
import { FlatIconBtn } from '../primitives/HoverActions';
import { writeToClipboard } from '../../utils/clipboard';
import { useToast } from '../../contexts/ToastContext';
import { canOfferFriendGatedAction } from '../../utils/friendGatedActions';
import { isHuddleAtCallLimit } from '../../utils/huddleCallLimit';
import { callNamingOf, canRenameHuddleCall, liveCallTitle, type CallNamingSettings } from '../../utils/callNaming';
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
import { endsWhenNotice } from '../../utils/endCallOnLeave';
import { requestMoment } from '../../utils/moments';
import { buildModerationMenuItems } from './moderate/moderationMenu';
import { listMoveDestinations } from '../../utils/callMoveDestinations';
import { noteGuestMove } from '../../utils/guestCallKey';
import { PresenceRoster } from '../call/presenceMotion';
import { CALL_CARD_ENTER, CALL_CARD_EXIT } from '../call/presenceVariants';
import { VOICE_JOIN_DENIED_MESSAGE } from '../../utils/voiceJoinGate';
import * as i18n from '../../i18n';

// ── Sortable wrappers for Huddle DnD ────────────────────────────────────────

function HuddleDropIndicator({ position = 'top' }: { position?: 'top' | 'bottom' }) {
    const posClass = position === 'top' ? 'top-0 -translate-y-1/2' : 'bottom-0 translate-y-1/2';
    return (
        <div className={`absolute ${posClass} left-1 right-1 z-30 pointer-events-none flex items-center`}>
            <div className="w-2 h-2 rounded-full bg-cl-lume shrink-0 -ml-1" />
            <div className="flex-1 h-0.5 bg-cl-lume rounded-r-full" />
        </div>
    );
}

/** Entire huddle card is draggable — no grip button. */
function SortableHuddleItem({ huddle, disabled, isDragging, dropLine, children }: {
    huddle: ChannelInfo;
    disabled: boolean;
    isDragging: boolean;
    dropLine: 'top' | 'bottom' | null;
    children: React.ReactNode;
}) {
    const { attributes, listeners, setNodeRef, transform, transition } = useSortable({
        id: `hd:${huddle.channel_id}`,
        disabled,
    });
    return (
        <div
            ref={setNodeRef}
            style={{ transform: CSS.Transform.toString(transform), transition }}
            className="relative"
            /* Target for a clicked #channel link (utils/channelRefs.revealChannelRow). */
            data-channel-id={huddle.channel_id}
            {...(disabled ? {} : { ...attributes, ...listeners })}
        >
            {dropLine === 'top' && <HuddleDropIndicator position="top" />}
            <div style={{ opacity: isDragging ? 0.35 : 1 }} className={disabled ? '' : 'touch-none select-none'}>
                {children}
            </div>
            {dropLine === 'bottom' && <HuddleDropIndicator position="bottom" />}
        </div>
    );
}

// ── Force-move drag-and-drop (MANAGE_CALL_MEMBERS) ─────────────────────────────────
//
// Drag a participant out of one call and drop them on another. These share the
// huddle-reorder DndContext below rather than nesting a second one, and are
// told apart by an id prefix — the same convention the reorder code already
// uses for `hd:` / `hcat:`:
//
//   pt:{callId}:{userId}  draggable — a participant row
//   call:{callId}         droppable — an existing call
//   hud:{huddleId}        droppable — a Calls channel with no active call
//
/** Wraps a participant row so it can be picked up and carried to another call.
 *  `disabled` covers both "you lack MANAGE_CALL_MEMBERS" and "this row is you"
 *  (dragging yourself is handled by the caller as an ordinary join).
 *
 *  pointerdown is stopped at this level so the enclosing SortableHuddleItem —
 *  whose whole card is its own drag activator — never starts a huddle reorder
 *  from a pointer-down that began on a participant. This is dnd-kit's
 *  documented approach for nested draggables and keeps the huddle's existing
 *  grab-anywhere behaviour intact for managers. */
function DraggableParticipant({ callId, userId, disabled, children }: {
    callId: string;
    userId: string;
    disabled: boolean;
    children: React.ReactNode;
}) {
    const { attributes, listeners, setNodeRef, isDragging } = useDraggable({
        id: `${PT_PREFIX}${callId}:${userId}`,
        disabled,
    });
    if (disabled) return <>{children}</>;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- untyped REST/WS payload or third-party shape; modelling it is tracked typing debt
    const { onPointerDown, ...restListeners } = (listeners ?? {}) as Record<string, any>;
    return (
        <div
            ref={setNodeRef}
            {...attributes}
            {...restListeners}
            onPointerDown={(e: React.PointerEvent) => { e.stopPropagation(); onPointerDown?.(e); }}
            className={`cl-move-src${isDragging ? ' is-dragging' : ''}`}
        >
            {children}
        </div>
    );
}

/** Drop zone around a call (or an empty Calls channel). `eligible` is false
 *  for the participant's own current call and while nothing is being dragged,
 *  which keeps the highlight off targets that would be a no-op. */
function MoveDropZone({ id, eligible, children }: {
    id: string;
    eligible: boolean;
    children: React.ReactNode;
}) {
    const { setNodeRef, isOver } = useDroppable({ id, disabled: !eligible });
    return (
        <div
            ref={setNodeRef}
            className={eligible ? `cl-move-dst${isOver ? ' is-over' : ''}` : undefined}
        >
            {children}
            {eligible && isOver && (
                <div className="cl-move-hint" aria-hidden>
                    <PhoneCall className="w-3.5 h-3.5" />
                    <span>{i18n.t('Move here')}</span>
                </div>
            )}
        </div>
    );
}

/** Huddle category section — header row is the drag activator. */
function SortableHuddleCatSection({ catId, disabled, isDragging, dropLine, children }: {
    catId: string;
    disabled: boolean;
    isDragging: boolean;
    dropLine: 'top' | 'bottom' | null;
    children: (
        setHeaderRef: (el: HTMLElement | null) => void,
        headerDragProps: React.HTMLAttributes<HTMLElement>,
    ) => React.ReactNode;
}) {
    const { attributes, listeners, setNodeRef, setActivatorNodeRef, transform, transition } = useSortable({
        id: `hcat:${catId}`,
        disabled,
    });
    return (
        <div
            ref={setNodeRef}
            style={{ transform: CSS.Transform.toString(transform), transition }}
            className="relative"
        >
            {dropLine === 'top' && <HuddleDropIndicator position="top" />}
            <div style={{ opacity: isDragging ? 0.35 : 1 }}>
                {children(
                    setActivatorNodeRef as (el: HTMLElement | null) => void,
                    disabled ? {} : { ...attributes, ...listeners } as React.HTMLAttributes<HTMLElement>,
                )}
            </div>
            {dropLine === 'bottom' && <HuddleDropIndicator position="bottom" />}
        </div>
    );
}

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
    /** All categories for this server. Right panel filters to kind='huddle'. */
    categories?: CategoryInfo[];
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
    /** Every divider of this server (text list AND Calls panel); this panel draws the `calls` ones. */
    dividers?: DividerInfo[];
    /** Apply a change to the parent's divider state at once (optimistic). */
    onApplyDividers?: (update: (list: DividerInfo[]) => DividerInfo[]) => void;
    /** Apply a change to this server's channel list in the parent's state at
     *  once, without a refetch (optimistic create / edit / delete). */
    onApplyChannels?: (update: (list: ChannelInfo[]) => ChannelInfo[]) => void;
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
     * Which part of the panel this instance draws (collapsible panel, owner
     * 2026-12-12). Calls now live at the bottom of the channel list, like the
     * phone apps: `ServerCallsSection` renders this component with 'calls'
     * there, and the right-hand panel renders it with 'members' (search,
     * pinned messages, members). 'all' is the old combined panel.
     *
     * One component rather than two because the Calls rows and the member
     * list share their menus, moderation actions and dialogs (a participant's
     * right-click IS the member menu plus the call actions); splitting the
     * state would mean keeping two copies of it in step.
     */
    section?: 'all' | 'calls' | 'members';
}

export type ServerContextPanelProps = Props;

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
    categories = [],
    onChannelsChanged,
    dividers: serverDividers,
    onApplyDividers,
    onApplyChannels,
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
    section = 'all',
}) => {
    const showCallsPart = section !== 'members';
    const showMembersPart = section !== 'calls';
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
    const listMembers = useMemo(() => filterMembers(members, memberFilter), [members, memberFilter]);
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
    const [voiceCollapsed, setVoiceCollapsed] = useState(false);
    /** The whole Calls block in the channel list (section 'calls'); collapsed
     *  still shows the channel you are in, like the phone apps. */
    const [callsBlockCollapsed, setCallsBlockCollapsed] = useState(false);
    /** Per-huddle expand state for the active-calls list under each button.
     *  Auto-expands when there are calls; user can manually collapse. */
    const [huddleExpanded, setHuddleExpanded] = useState<Record<string, boolean>>({});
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
    /** Per-huddle-category collapse state. */
    const [collapsedCats, setCollapsedCats] = useState<Record<string, boolean>>({});
    /** Category form dialog state (right panel creates huddle categories). */
    const [categoryDialog, setCategoryDialog] = useState<
        | { mode: 'create' }
        | { mode: 'edit'; category: CategoryInfo }
        | null
    >(null);
    /** Huddle create dialog. `defaultCategoryId` is pre-filled when created from a category + button. */
    const [createHuddleSettings, setCreateHuddleSettings] = useState<{ defaultCategoryId: string | null } | null>(null);
    /** Huddle being edited/viewed. The dialog manages its own internal tab state. */
    const [huddleSettings, setHuddleSettings] = useState<ChannelInfo | null>(null);
    /** Pending destructive action awaiting styled confirmation. */
    const [pendingConfirm, setPendingConfirm] = useState<ConfirmOptions | null>(null);
    /** The two-choice Calls-category delete (CategoryDeleteDialog). */
    const [categoryDelete, setCategoryDelete] = useState<{ cat: CategoryInfo; contents: CategoryContents } | null>(null);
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
    const openMemberMenu = (e: React.MouseEvent, m: ServerMember, displayName: string) => {
        memberMenu.open(e, buildMemberMenu(m, displayName), displayName);
    };
    // Voice-channel-row context menu (right-click on a voice channel name).
    const voiceMenu = useContextMenu();
    // Mute (utils/channelMute.ts) for Calls channels, voice channels and categories.
    const mute = useChannelMutes();
    // Huddle / call right-click menu.
    const huddleMenu = useContextMenu();
    // Category header right-click menu.
    const catMenu = useContextMenu();
    // Blank-space right-click → create huddle / create category.
    const createMenu = useContextMenu();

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
        enabled: canServerMute && !!token && showCallsPart,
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

    // Track states published by SidebarConference into shared CallContext.
    // Declared here (not further down) because buildCallParticipantMenu and
    // the JSX for huddle rows below both depend on participantMetadata —
    // useCallback evaluates its deps array during render, so the binding has
    // to exist by then or we hit "Cannot access X before initialization".
    const callCtx = useCallContextSafe();
    // High-freq telemetry (speaking flags at 30 Hz, stats at 3 s) lives in a
    // separate context so only this component (which actually renders them) is
    // the one re-rendering at that cadence, not low-freq siblings.
    const callTelemetry = useCallTelemetrySafe();
    const participantTrackStates = callTelemetry?.participantTrackStates ?? {};
    // eslint-disable-next-line react-hooks/exhaustive-deps -- falls back to a fresh {} only when no call telemetry is available (no call in progress); with telemetry the reference is stable
    const participantMetadata = callTelemetry?.participantMetadata ?? {};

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
                const meta = participantMetadata[uid];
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
        [canServerMute, userId, onOpenProfile, server.server_id, server.owner_user_id, myPermissions, members, onOpenModHistory, setMemberAction, serverMuteCallParticipant, participantMetadata, onReport, buildMoveToSubmenu, buildDisconnectItems, toast],
    );


    // ── Huddle DnD state (optimistic reorder) ───────────────────────────
    const [localHuddles, setLocalHuddles] = useState<ChannelInfo[]>(() =>
        allChannels.filter(c => c.kind === 'huddle').sort((a, b) => a.position - b.position)
    );
    const [localHuddleCats, setLocalHuddleCats] = useState<CategoryInfo[]>(() =>
        categories.filter(c => c.kind === 'huddle').sort((a, b) => a.position - b.position)
    );
    const localHuddlesRef = useRef(localHuddles);
    const localHuddleCatsRef = useRef(localHuddleCats);
    const callsDiv = useCallsDividers({
        serverId: server.server_id, token, dividers: serverDividers, onApplyDividers, onChanged: onChannelsChanged, toast,
    });
    const localDividers = callsDiv.dividers;
    const localDividersRef = callsDiv.ref;
    const huddleBackupRef = useRef({ huddles: localHuddles, cats: localHuddleCats, dividers: localDividers });
    /** Add / edit a Calls divider (null container = the top of the Calls list). */
    const [dividerDialog, setDividerDialog] = useState<
        | { mode: 'create'; container: string | null }
        | { mode: 'edit'; divider: DividerInfo }
        | null
    >(null);

    useEffect(() => {
        const sorted = allChannels.filter(c => c.kind === 'huddle').sort((a, b) => a.position - b.position);
        setLocalHuddles(sorted);
        localHuddlesRef.current = sorted;
        huddleBackupRef.current.huddles = sorted;
    }, [allChannels]);

    useEffect(() => {
        const sorted = categories.filter(c => c.kind === 'huddle').sort((a, b) => a.position - b.position);
        setLocalHuddleCats(sorted);
        localHuddleCatsRef.current = sorted;
        huddleBackupRef.current.cats = sorted;
    }, [categories]);

    const [huddleActiveId, setHuddleActiveId] = useState<string | null>(null);
    const [huddleOverId,   setHuddleOverId]   = useState<string | null>(null);

    const huddleSensors = useSensors(
        useSensor(PointerSensor, { activationConstraint: { distance: 8 } }),
        // Keyboard drag (space to lift, arrows to move, space to drop) so the
        // gesture isn't pointer-only. The "Move to…" context submenu is the
        // primary non-pointer path; this is the belt-and-braces one.
        useSensor(KeyboardSensor),
    );

    /** The Calls container (category id, or null for the top) a drag-over target sits in. */
    function containerOfKey(overId: string, fallback: string | null): string | null {
        if (overId.startsWith('hd:')) {
            const h = localHuddlesRef.current.find(x => x.channel_id === overId.slice(3));
            return h ? (h.parent_category_id ?? null) : fallback;
        }
        if (overId.startsWith(CALLS_DIVIDER_PREFIX)) {
            const d = localDividersRef.current.find(x => x.divider_id === overId.slice(CALLS_DIVIDER_PREFIX.length));
            return d ? (d.parent_category_id ?? null) : fallback;
        }
        if (overId.startsWith('hcat:')) return overId.slice(5);
        // The end-of-Calls-list zone: the top level, under no category.
        if (overId === CALLS_TOP_END_ID) return null;
        return fallback;
    }

    /**
     * A drag that involves a Calls divider (or a container that holds one):
     * the legacy slot-preserving channel reorder cannot place an item next to a
     * divider, so write the destination (and source) container's full order
     * through the layout endpoint instead.
     */
    function commitCallsLayoutDrop(dragId: string, overId: string | null) {
        const backup = huddleBackupRef.current;
        const dragKey = dragId;
        const isDiv = dragId.startsWith(CALLS_DIVIDER_PREFIX);
        const was = isDiv
            ? backup.dividers.find(d => callsDividerKey(d.divider_id) === dragId)?.parent_category_id ?? null
            : backup.huddles.find(h => callsChannelKey(h.channel_id) === dragId)?.parent_category_id ?? null;
        const now = isDiv
            ? localDividersRef.current.find(d => callsDividerKey(d.divider_id) === dragId)?.parent_category_id ?? null
            : localHuddlesRef.current.find(h => callsChannelKey(h.channel_id) === dragId)?.parent_category_id ?? null;
        if (overId === null && was === now) return; // dropped where it started: nothing to write
        const plan = planCallsDrop(localHuddlesRef.current, localDividersRef.current, dragKey, overId, was, now);
        if (!plan) return;
        // Optimistic: renumber every listed container.
        const posOf = new Map(plan.containers.flatMap(c => c.items.map(i => [i.key, i.position] as const)));
        const nextH = localHuddlesRef.current.map(h => (posOf.has(callsChannelKey(h.channel_id)) ? { ...h, position: posOf.get(callsChannelKey(h.channel_id))! } : h));
        const nextD = localDividersRef.current.map(d => (posOf.has(callsDividerKey(d.divider_id)) ? { ...d, position: posOf.get(callsDividerKey(d.divider_id))! } : d));
        setLocalHuddles(nextH); localHuddlesRef.current = nextH;
        callsDiv.setLocal(nextD); localDividersRef.current = nextD;
        axios.patch(apiUrl`/servers/${server.server_id}/channel-layout`, {
            containers: plan.containers.map(c => ({
                parent_category_id: c.parent, list_kind: 'calls',
                items: c.items.map(i => ({ kind: i.kind, id: i.id })),
            })),
        }, { headers: { Authorization: `Bearer ${token}` } })
            .then(() => onChannelsChanged?.())
            .catch(() => {
                setLocalHuddles(backup.huddles); localHuddlesRef.current = backup.huddles;
                callsDiv.setLocal(backup.dividers); localDividersRef.current = backup.dividers;
                toast.push({ kind: 'error', message: i18n.t('Couldn\'t move that. It\'s back where it was.') });
            });
    }

    function onHuddleDragStart({ active }: DragStartEvent) {
        const pt = parseParticipantDragId(active.id as string);
        if (pt) {
            setMovingParticipant(pt);
            return; // a move — none of the reorder bookkeeping below applies
        }
        setHuddleActiveId(active.id as string);
        setHuddleOverId(null);
        huddleBackupRef.current = {
            huddles: localHuddlesRef.current,
            cats: localHuddleCatsRef.current,
            dividers: localDividersRef.current,
        };
    }

    function onHuddleDragOver({ active, over }: DragOverEvent) {
        const dragId = active.id as string;
        if (parseParticipantDragId(dragId)) return; // move drags need no reflow
        setHuddleOverId(over ? (over.id as string) : null);
        if (!over || !canManage) return;

        // A Calls divider dragged across categories reflows optimistically
        // (the same way a Calls channel does below).
        if (dragId.startsWith(CALLS_DIVIDER_PREFIX)) {
            const did = dragId.slice(CALLS_DIVIDER_PREFIX.length);
            const dvs = localDividersRef.current;
            const activeDv = dvs.find(d => d.divider_id === did);
            if (!activeDv) return;
            const target = containerOfKey(over.id as string, activeDv.parent_category_id ?? null);
            if (target === (activeDv.parent_category_id ?? null)) return;
            const end = orderForContainer(localHuddlesRef.current, dvs, target).reduce((m, i) => Math.max(m, i.position), 0) + 1000;
            const moved = dvs.map(d => (d.divider_id === did ? { ...d, parent_category_id: target, position: end } : d));
            callsDiv.setLocal(moved);
            localDividersRef.current = moved;
            return;
        }
        if (!dragId.startsWith('hd:')) return;

        const huddleId = dragId.slice(3);
        const hds = localHuddlesRef.current;
        const activeHd = hds.find(h => h.channel_id === huddleId);
        if (!activeHd) return;

        const currentCatId = activeHd.parent_category_id ?? null;
        const overId = over.id as string;

        // Calls channels always live under a category: the top-level zone is for dividers only.
        const targetCatId: string | null = overId === CALLS_TOP_END_ID ? currentCatId : containerOfKey(overId, currentCatId);

        if (targetCatId === currentCatId) return;

        const targetHds = hds.filter(h => (h.parent_category_id ?? null) === targetCatId);
        const newPos = targetHds.length > 0
            ? Math.max(...targetHds.map(h => h.position)) + 1000
            : 1000;

        const newHuddles = hds.map(h =>
            h.channel_id === huddleId
                ? { ...h, parent_category_id: targetCatId, position: newPos }
                : h
        );
        setLocalHuddles(newHuddles);
        localHuddlesRef.current = newHuddles;
    }

    function onHuddleDragEnd({ active, over }: DragEndEvent) {
        // ── Force-move: dropped a participant on a call / Calls channel ──
        const pt = parseParticipantDragId(active.id as string);
        if (pt) {
            setMovingParticipant(null);
            if (!over) return;
            const dest = parseMoveDropTarget(over.id as string, pt.callId);
            if (!dest) return;
            // Dragging your OWN row is just a fast way to switch calls — no
            // permission needed, and it must go through the ordinary join so
            // the leave/spawn bookkeeping and the "switch calls?" prompt all
            // behave exactly as if the row had been clicked.
            if (pt.userId === userId) {
                if (dest.kind === 'call') {
                    const target = Object.values(huddleCalls).flat().find(c => c.call_id === dest.callId);
                    onJoinExistingHuddleCall?.(dest.callId, target?.name ?? 'Call');
                } else {
                    const hd = localHuddlesRef.current.find(h => h.channel_id === dest.huddleId);
                    if (hd && canStartCalls(hd.channel_id)) onSpawnHuddleCall?.(hd);
                }
                return;
            }
            if (!canMoveMembers) return;
            // Moving someone onto an EMPTY Calls channel spawns a call there
            // with us as spawner — the server refuses it without START_CALLS.
            if (dest.kind === 'huddle' && !canStartCalls(dest.huddleId)) return;
            void commitMove(pt.userId, dest);
            return;
        }

        setHuddleActiveId(null);
        setHuddleOverId(null);

        if (!over || !canManage) {
            callsDiv.setLocal(huddleBackupRef.current.dividers);
            localDividersRef.current = huddleBackupRef.current.dividers;
            setLocalHuddles(huddleBackupRef.current.huddles);
            localHuddlesRef.current = huddleBackupRef.current.huddles;
            setLocalHuddleCats(huddleBackupRef.current.cats);
            localHuddleCatsRef.current = huddleBackupRef.current.cats;
            return;
        }

        const dragId = active.id as string;
        const overId = over.id as string;

        // ── Calls dividers: a divider is dragged, dropped on, or sits in the
        //    container a channel is moving in/out of → layout endpoint. ──
        if (!dragId.startsWith('hcat:')) {
            const hasDividers = (parent: string | null) => localDividersRef.current.some(d => (d.parent_category_id ?? null) === parent);
            const dragIsDiv = dragId.startsWith(CALLS_DIVIDER_PREFIX);
            const dragged = dragIsDiv ? null : localHuddlesRef.current.find(h => callsChannelKey(h.channel_id) === dragId);
            const was = dragged ? (huddleBackupRef.current.huddles.find(h => h.channel_id === dragged.channel_id)?.parent_category_id ?? null) : null;
            const now = dragged ? (dragged.parent_category_id ?? null) : null;
            if (dragIsDiv || (dragged && (hasDividers(now) || hasDividers(was)))) {
                if (dragId === overId && !dragIsDiv && was === now) return;
                commitCallsLayoutDrop(dragId, dragId === overId ? null : overId);
                return;
            }
        }
        if (dragId === overId) {
            // Released over itself: a no-op ONLY if it is still in the category
            // it started in. After onDragOver moved it to another category the
            // row sits under the pointer, so over === self there too, and
            // returning here silently dropped the move (never PATCHed).
            const was = huddleBackupRef.current.huddles.find(h => `hd:${h.channel_id}` === dragId);
            const now = localHuddlesRef.current.find(h => `hd:${h.channel_id}` === dragId);
            if (!was || !now || (was.parent_category_id ?? null) === (now.parent_category_id ?? null)) return;
        }

        const hds = localHuddlesRef.current;
        const hcats = localHuddleCatsRef.current;

        // ── Huddle-category reorder ────────────────────────────────────
        if (dragId.startsWith('hcat:') && overId.startsWith('hcat:')) {
            const activeIdx = hcats.findIndex(c => c.category_id === dragId.slice(5));
            const overIdx   = hcats.findIndex(c => c.category_id === overId.slice(5));
            if (activeIdx === -1 || overIdx === -1) return;

            const newCats = arrayMove(hcats, activeIdx, overIdx).map((c, i) => ({
                ...c, position: (i + 1) * 1000,
            }));
            setLocalHuddleCats(newCats);
            localHuddleCatsRef.current = newCats;

            axios.patch(apiUrl`/servers/${server.server_id}/categories/reorder`, {
                category_ids: newCats.map(c => c.category_id),
            }, { headers: { Authorization: `Bearer ${token}` } })
                .then(() => onChannelsChanged?.())
                .catch(() => {
                    setLocalHuddleCats(huddleBackupRef.current.cats);
                    localHuddleCatsRef.current = huddleBackupRef.current.cats;
                });
            return;
        }

        // ── Huddle reorder / move ──────────────────────────────────────
        if (dragId.startsWith('hd:')) {
            const huddleId = dragId.slice(3);
            const activeHd = hds.find(h => h.channel_id === huddleId);
            if (!activeHd) return;

            const catId = activeHd.parent_category_id ?? null;
            let finalHuddles = hds;

            if (overId.startsWith('hd:')) {
                const overHuddleId = overId.slice(3);
                const overHd = hds.find(h => h.channel_id === overHuddleId);

                if (overHd && (overHd.parent_category_id ?? null) === catId) {
                    const containerHds = hds
                        .filter(h => (h.parent_category_id ?? null) === catId)
                        .sort((a, b) => a.position - b.position);
                    const fromIdx = containerHds.findIndex(h => h.channel_id === huddleId);
                    const toIdx   = containerHds.findIndex(h => h.channel_id === overHuddleId);

                    if (fromIdx !== -1 && toIdx !== -1 && fromIdx !== toIdx) {
                        const reordered = arrayMove(containerHds, fromIdx, toIdx)
                            .map((h, i) => ({ ...h, position: (i + 1) * 1000 }));
                        finalHuddles = [
                            ...hds.filter(h => (h.parent_category_id ?? null) !== catId),
                            ...reordered,
                        ];
                        setLocalHuddles(finalHuddles);
                        localHuddlesRef.current = finalHuddles;
                    }
                }
            }

            const sortedHCats = [...hcats].sort((a, b) => a.position - b.position);
            const uncatHds = finalHuddles
                .filter(h => !h.parent_category_id)
                .sort((a, b) => a.position - b.position);
            const catHds = sortedHCats.flatMap(cat =>
                finalHuddles
                    .filter(h => h.parent_category_id === cat.category_id)
                    .sort((a, b) => a.position - b.position)
            );

            const items = [...uncatHds, ...catHds].map(h => ({
                channel_id: h.channel_id,
                parent_category_id: h.parent_category_id ?? null,
            }));
            if (items.length === 0) return;

            axios.patch(apiUrl`/servers/${server.server_id}/channels/reorder`, { items }, {
                headers: { Authorization: `Bearer ${token}` },
            })
                .then(() => onChannelsChanged?.())
                .catch(() => {
                    setLocalHuddles(huddleBackupRef.current.huddles);
                    localHuddlesRef.current = huddleBackupRef.current.huddles;
                });
        }
    }

    // (Member-menu dismissal lives inside useContextMenu — no extra wiring.)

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

    // Build lookup map for voice participant info
    const memberMap = new Map(members.map(m => [m.user_id, m]));

    // (callCtx + participantTrackStates + participantMetadata moved to the top
    // of the component — see the block above the canServerMute helper. They
    // were declared here originally, but the buildCallParticipantMenu
    // useCallback (declared higher up) reads `participantMetadata` in its
    // deps array, which is evaluated during render BEFORE this line ran —
    // hit TDZ as "Cannot access participantMetadata before initialization".)

    // Voice channels with participants
    const voiceChannels = useMemo(() => allChannels.filter(c => c.kind === 'voice'), [allChannels]);
    // Calls block folded (channel list only): keep the channel you are in on
    // screen, the Calls channel holding your call or the voice channel you
    // are connected to, and nothing else.
    const callsBlockFolded = section === 'calls' && callsBlockCollapsed;
    const shownVoiceChannels = callsBlockFolded
        ? voiceChannels.filter(vc => vc.channel_id === activeVoiceChannelId)
        : voiceChannels;
    const myCallsChannel = activeHuddleCallId
        ? localHuddles.find(h => (huddleCalls[h.channel_id] ?? []).some(c => c.call_id === activeHuddleCallId)) ?? null
        : null;

    // Huddle categories: use localHuddleCats (DnD-aware), preserve user order.
    const huddleCategories = useMemo(() => localHuddleCats, [localHuddleCats]);

    // Group huddles by parent_category_id; preserve user-defined position order.
    const huddleGroups = useMemo(() => {
        const sorted = [...localHuddles].sort((a, b) => a.position - b.position);
        const uncategorized = sorted.filter(h => !h.parent_category_id);
        const byCat: Record<string, ChannelInfo[]> = {};
        for (const h of sorted) {
            if (h.parent_category_id) (byCat[h.parent_category_id] ||= []).push(h);
        }
        return { uncategorized, byCat };
    }, [localHuddles]);
    // The Calls list as a tree (Calls channels + dividers, in display order) and
    // which dividers to draw: every one the server sent (the same rule as the
    // text list - channelTree.dividerVisibility).
    const callsTree = useMemo(
        () => buildChannelTree(localHuddles, localHuddleCats, localDividers),
        [localHuddles, localHuddleCats, localDividers],
    );
    const callsDividerVis = useMemo(() => dividerVisibility(callsTree), [callsTree]);
    const callsItemsOf = (catId: string | null): TreeLeaf[] => (
        catId === null
            ? callsTree.top
            : (callsTree.categories.find(c => c.category.category_id === catId)?.items ?? []).filter((i): i is TreeLeaf => i.kind !== 'subcategory')
    );
    const callsKeyOf = (leaf: TreeLeaf) => (leaf.kind === 'channel' ? callsChannelKey(leaf.id) : callsDividerKey(leaf.id));
    const callsVisibleItems = (catId: string | null) =>
        callsItemsOf(catId).filter(l => l.kind === 'channel' || callsDividerVis.shown.has(l.id));
    const buildCallsDividerMenu = (d: DividerInfo): ContextMenuItem[] => (canManage && !d.divider_id.startsWith('pending:') ? [
        { icon: <Pencil />, label: i18n.t('Edit Divider'), onSelect: () => setDividerDialog({ mode: 'edit', divider: d }) },
        {
            icon: <Trash2 />, label: i18n.t('Delete Divider'), danger: true,
            onSelect: () => setPendingConfirm({
                title: d.label ? i18n.t('Delete the "{dLabel}" divider?', { dLabel: d.label }) : i18n.t('Delete this divider?'),
                message: i18n.t('Only the divider goes; Calls channels stay where they are.'),
                confirmLabel: i18n.t('Delete'),
                onConfirm: () => callsDiv.remove(d),
            }),
        },
    ] : []);
    const renderCallsDivider = (d: DividerInfo) => {
        const pending = d.divider_id.startsWith('pending:');
        const menu = buildCallsDividerMenu(d);
        return (
            <DividerHitArea
                divider={d}
                interactive={canManage}
                pending={pending}
                ariaLabel={dividerAriaLabel(d)}
                tabIndex={canManage && !pending ? 0 : undefined}
                onContextMenu={menu.length ? (e) => { e.stopPropagation(); catMenu.open(e, menu, d.label ? `Divider · ${d.label}` : 'Divider'); } : undefined}
                onDoubleClick={canManage && !pending ? () => setDividerDialog({ mode: 'edit', divider: d }) : undefined}
                onKeyDown={canManage && !pending ? (e) => {
                    if (e.key === 'Enter') { e.preventDefault(); setDividerDialog({ mode: 'edit', divider: d }); }
                } : undefined}
            />
        );
    };
    /** Where a newly added Calls divider lands: the end of its container. */
    const callsEndOf = (catId: string | null) =>
        orderForContainer(localHuddles, localDividers, catId).reduce((m, i) => Math.max(m, i.position), 0) + 1000;

    // ── Huddle drop-line helper ──────────────────────────────────────────
    const getHuddleDropLine = (
        itemKey: string,
        containerKeys: string[],
    ): 'top' | 'bottom' | null => {
        if (!huddleActiveId || huddleOverId !== itemKey) return null;
        const aIdx = containerKeys.indexOf(huddleActiveId);
        const oIdx = containerKeys.indexOf(itemKey);
        if (oIdx === -1) return null;
        return (aIdx === -1 || aIdx < oIdx) ? 'bottom' : 'top';
    };

    // Search bar visible only in text-channel mode (no point in voice/huddle).
    const showSearch = channel.kind === 'text';

    // Auto-expand any Huddle that has active calls.
    // If the user manually collapsed a Huddle and a new call arrives, clear
    // the override so the ?? default (calls.length > 0 → true) kicks in again.
    useEffect(() => {
        setHuddleExpanded(prev => {
            let changed = false;
            const next = { ...prev };
            for (const h of localHuddles) {
                const hasCalls = (huddleCalls[h.channel_id]?.length ?? 0) > 0;
                if (hasCalls && prev[h.channel_id] === false) {
                    // Clear the explicit-false override so ?? true takes over
                    delete next[h.channel_id];
                    changed = true;
                }
            }
            return changed ? next : prev;
        });
    }, [huddleCalls, localHuddles]);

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

    // ── Huddle channel delete ───────────────────────────────────────────────
    // Optimistic: gone from the list at once; restored with a toast if the
    // server refuses (a 404 means it is already gone, which is success).
    const deleteHuddleApi = async (h: ChannelInfo) => {
        if (!token) return;
        onApplyChannels?.(list => list.filter(c => c.channel_id !== h.channel_id));
        try {
            await axios.delete(apiUrl`/servers/${server.server_id}/channels/${h.channel_id}`, {
                headers: { Authorization: `Bearer ${token}` },
            });
        } catch (e) {
            if (!(axios.isAxiosError(e) && e.response?.status === 404)) {
                console.error('[ServerContextPanel] delete huddle:', e);
                onApplyChannels?.(list => (list.some(c => c.channel_id === h.channel_id) ? list : [...list, h]));
                toast.push({ kind: 'error', message: i18n.t('Couldn\'t delete {hName}. It\'s back in the list.', { hName: h.name }) });
                return;
            }
        }
        onChannelsChanged?.();
    };

    // Optimistic create / edit for the Calls-channel dialogs. Calls channels
    // have no placeholder row (the dialog just closes and the row appears when
    // the server answers); edits show immediately and roll back on refusal.
    const huddleOptimism: ChannelOptimism = {
        addPending: () => { /* no placeholder for Calls channels */ },
        settle: (_tempId, saved) => onApplyChannels?.(list => (list.some(c => c.channel_id === saved.channel_id)
            ? list.map(c => (c.channel_id === saved.channel_id ? { ...c, ...saved } : c))
            : [...list, saved])),
        dropPending: () => { /* nothing was added */ },
        patch: (channelId, patch) => onApplyChannels?.(list => list.map(c => (c.channel_id === channelId ? { ...c, ...patch } : c))),
        committed: () => onChannelsChanged?.(),
        fail: (message) => toast.push({ kind: 'error', message }),
    };

    // ── Per-huddle category delete ──────────────────────────────────────────
    const deleteCategoryApi = async (cat: CategoryInfo) => {
        if (!token) return;
        await axios.delete(apiUrl`/servers/${server.server_id}/categories/${cat.category_id}`, {
            headers: { Authorization: `Bearer ${token}` },
        });
        onChannelsChanged?.();
    };

    /** The category AND everything in it - one server transaction, never a
     *  channel-by-channel loop. A refusal deletes nothing; show its message. */
    const deleteCategoryWithContentsApi = async (cat: CategoryInfo, contents: CategoryContents) => {
        if (!token) return;
        try {
            await axios.post(
                apiUrl`/servers/${server.server_id}/categories/${cat.category_id}/delete-with-contents`,
                expectedCounts(contents),
                { headers: { Authorization: `Bearer ${token}` } },
            );
        } catch (e) {
            console.error('[ServerContextPanel] delete category with contents:', e);
            const msg = (e as { response?: { data?: { message?: unknown } } })?.response?.data?.message;
            toast.push({ kind: 'error', message: typeof msg === 'string' ? msg : i18n.t('Couldn\'t delete ‘{catName}’.', { catName: cat.name }) });
        }
        onChannelsChanged?.();
    };

    /** Open the two-choice delete for a Calls category (menu + edit dialog). */
    const requestDeleteCategory = (cat: CategoryInfo) => {
        setCategoryDelete({
            cat,
            contents: categoryContents(cat.category_id, {
                categories: localHuddleCatsRef.current, channels: localHuddlesRef.current, dividers: localDividersRef.current,
            }),
        });
    };

    // Build category header context-menu items (only for canManage users).
    const buildCatMenu = (cat: CategoryInfo) => [
        ...buildMuteItems(mute, cat.category_id, 'Category'),
        ...(canManage ? [
            {
                icon: <Plus />, label: i18n.t('Create Calls channel here'),
                onSelect: () => {
                    setCreateHuddleSettings({ defaultCategoryId: cat.category_id });
                },
            },
            {
                icon: <Minus />, label: i18n.t('Add Divider Here'),
                onSelect: () => setDividerDialog({ mode: 'create', container: cat.category_id }),
            },
            { divider: true as const },
            {
                icon: <Pencil />, label: i18n.t('Edit Category'),
                onSelect: () => setCategoryDialog({ mode: 'edit', category: cat }),
            },
            {
                // Two choices (CategoryDeleteDialog). The old confirm here said
                // every Calls channel inside would be deleted - the plain delete
                // never did that; it moves them to the top of the Calls panel.
                icon: <Trash2 />, label: i18n.t('Delete Category'), danger: true as const,
                onSelect: () => requestDeleteCategory(cat),
            },
        ] : []),
    ];

    // ── Dynamic call display name ────────────────────────────────────────────
    // The game being played can take over a call's TITLE (never its stored
    // name — nothing is sent to the server for it): when at least half the
    // participants play the same game, the most-played one (ties: first
    // found). Whether that happens, and how, is the Calls channel's "Call
    // names" setting — replace the name (default), show it after the name,
    // or never (incl. "Never change call names"). Rule + setting live in
    // @cipherline/shared/call-naming.ts; see utils/callNaming.ts.
    //
    // Reactively recalculates whenever friendStatuses / myCurrentGame change
    // so the card title updates live as people start/stop games or join/leave.
    const computeCallDisplayName = React.useCallback(
        (participantIds: string[], defaultName: string, setting: CallNamingSettings): string =>
            liveCallTitle(defaultName, participantIds, setting, uid => (uid === userId
                ? myCurrentGame
                : (friendStatuses[uid]?.current_game ?? null))),
        [userId, myCurrentGame, friendStatuses],
    );

    // Helper: render a HuddleButton + its call cards.
    const renderHuddle = (h: ChannelInfo) => {
        const calls = huddleCalls[h.channel_id] ?? [];
        // Preserve spawn order — oldest first (stable arrival order from server).
        const sortedCalls = [...calls].sort(
            (a, b) => new Date(a.spawned_at).getTime() - new Date(b.spawned_at).getTime()
        );
        const aggregateParticipants = calls.reduce((sum, c) => sum + c.participants.length, 0);
        const expanded = huddleExpanded[h.channel_id] ?? (calls.length > 0);
        const isActiveForMe = calls.some(c => c.call_id === activeHuddleCallId);
        // Gate on both cooldown (rate-limit) AND channel CONNECT permission.
        const hCanJoin = canConnect(h.channel_id);
        // Mirrors HuddlesService.spawnCall's server-enforced cap ("This Calls
        // channel has reached its call limit of N") — `calls` is the same
        // live, event-driven `huddleCalls` state the row already renders
        // "X/Y calls" from, so this needs no extra fetch or poll. UX mirror
        // only: the server remains the authority and still refuses the spawn
        // independently.
        const hAtCallLimit = isHuddleAtCallLimit(calls.length, h.max_calls);
        // Same gate the "+" button applies via `canConnect` (passed to
        // HuddleButton below) — the right-click "Start a new call" item used
        // to skip the cooldown check, so it stayed clickable while the "+"
        // button was disabled for it.
        // START_CALLS: may start a NEW call here. Joining the running calls
        // listed under the row needs only hCanJoin — a join-only member gets
        // a disabled "+" with a tooltip instead (HuddleButton `canStart`).
        const hCanStart = canStartCalls(h.channel_id);
        const hJoinOnly = isJoinOnlyChannel(h.channel_id);
        const canStartNewCall = callCooldownSecs === 0 && hCanJoin && hCanStart && !hAtCallLimit;
        // This channel's "Call names" setting — game titles + who may rename.
        const hNaming = callNamingOf(h);
        return (
            // Dropping onto a Calls channel that has no live call spawns one
            // and puts them in it. Only eligible while empty — once there are
            // calls, the per-call drop zones own the gesture, and a second
            // overlapping target would make the hit-testing ambiguous.
            <MoveDropZone
                id={`${HUDDLE_DROP_PREFIX}${h.channel_id}`}
                eligible={!!movingParticipant && calls.length === 0 && hCanStart}
            >
            <HuddleButton
                key={h.channel_id}
                name={h.name}
                muted={mute.isMuted(h.channel_id) || mute.isMuted(h.parent_category_id) || mute.isMuted(server.server_id)}
                iconName={h.icon_name ?? null}
                iconEmoji={h.icon_emoji ?? null}
                activeParticipantCount={aggregateParticipants}
                activeCallCount={calls.length}
                maxCalls={h.max_calls}
                canConnect={callCooldownSecs === 0 && hCanJoin}
                canStart={hCanStart}
                atCallLimit={hAtCallLimit}
                cooldownSecs={callCooldownSecs > 0 ? callCooldownSecs : undefined}
                isActiveForMe={isActiveForMe}
                // Only my own active call's row may show a padlock/spinner —
                // this device has no way to know another live call's key
                // state (see the Props comment on myCallEncryptionState).
                encryptionState={isActiveForMe ? myCallEncryptionState : null}
                expanded={expanded}
                onToggleExpanded={() => setHuddleExpanded(prev => ({ ...prev, [h.channel_id]: !expanded }))}
                onSpawn={() => { if (canStartNewCall) onSpawnHuddleCall?.(h); }}
                onContextMenu={(e) => huddleMenu.open(e, [
                    ...buildMuteItems(mute, h.channel_id, 'Channel'),
                    ...(canStartNewCall ? [{
                        icon: <Radio />, label: i18n.t('Start a new call'),
                        onSelect: () => onSpawnHuddleCall?.(h),
                    }] : []),
                    // Join-only: show the action greyed out rather than
                    // silently missing, so it reads as "not allowed here".
                    ...(!canStartNewCall && hJoinOnly ? [{
                        icon: <Radio />, label: i18n.t('Start a new call (you don\'t have permission)'),
                        onSelect: () => {}, disabled: true,
                    }] : []),
                    ...((canStartNewCall || hJoinOnly) && canManage ? [{ divider: true as const }] : []),
                    ...(canManage ? [
                        {
                            icon: <Pencil />, label: i18n.t('Edit Calls channel'),
                            onSelect: () => setHuddleSettings(h),
                        },
                        {
                            icon: <Trash2 />, label: i18n.t('Delete Calls channel'), danger: true as const,
                            onSelect: () => setPendingConfirm({
                                title: i18n.t('Delete "{hName}"?', { hName: h.name }),
                                message: i18n.t('This channel will be permanently removed.'),
                                confirmLabel: i18n.t('Delete'),
                                onConfirm: () => { void deleteHuddleApi(h); },
                            }),
                        },
                        { divider: true as const },
                    ] : []),
                    {
                        icon: <LinkIcon />, label: i18n.t('Copy Channel ID'),
                        onSelect: () => writeToClipboard(h.channel_id).catch(() => toast.push({ kind: 'error', message: i18n.t('Could not copy — try selecting and copying manually.') })),
                    },
                ], h.name)}
            >
                <AnimatePresence initial={false} mode="popLayout">
                {sortedCalls.map(c => {
                    const isMine = activeHuddleCallId === c.call_id;
                    // Match the API contract (`huddles.service.ts → renameCall`):
                    // the spawner may rename their own call and MANAGE_CHANNELS
                    // (or ADMINISTRATOR via canManage) any — narrowed by the
                    // channel's "Call names" setting (locked: nobody; starters
                    // off: managers only). UX mirror; the server decides.
                    const startedByMe = c.spawner_user_id === userId;
                    const canRename = canRenameHuddleCall(hNaming, { isStarter: startedByMe, canManageChannels: canManage });
                    const participantsLite = c.participants.map(uid => {
                        const m = memberMap.get(uid);
                        return {
                            user_id: uid,
                            nickname: m?.nickname ?? null,
                            username: m?.username,
                            avatar_url: m?.avatar_url ?? null,
                        };
                    });
                    // "End call when the starter leaves" is a CHANNEL setting (Calls channel
                    // settings -> Call behavior). Here it is only a quiet line on the card for
                    // everyone who can see the call; the server decides when a call ends.
                    const creatorMember = memberMap.get(c.spawner_user_id);
                    const endsNote = endsWhenNotice(c, h, userId, creatorMember?.nickname || creatorMember?.username);
                    return (
                        <motion.div
                            // render_key: a call this client started is drawn
                            // client-side from the click (utils/joinView.ts) and
                            // keeps that card's key once it is the server's call,
                            // so it never remounts / re-animates at the hand-over.
                            key={c.render_key ?? c.call_id}
                            className={landedCallId === c.call_id ? 'cl-move-landed rounded-xl' : undefined}
                            initial={{ opacity: 0, y: -6 }}
                            animate={{ opacity: 1, y: 0, transition: CALL_CARD_ENTER }}
                            exit={{ opacity: 0, y: -6, transition: CALL_CARD_EXIT }}
                        >
                        <MoveDropZone
                            id={`${CALL_DROP_PREFIX}${c.call_id}`}
                            eligible={!!movingParticipant && movingParticipant.callId !== c.call_id}
                        >
                            {/* When participants exist, pull HuddleCallCard *inside* the
                                shared gray container so the call card's rounded-lg bottom
                                corners show the container's bg instead of leaving transparent
                                corner gaps between the call card and participant rows.
                                When isMine, #call-sidebar-root in pane4El is CSS-hidden so
                                participants don't appear at the top of the panel; the live
                                audio/video engine keeps running inside the hidden
                                SidebarConference — only the visual list moves here. */}
                            {c.participants.length > 0 ? (
                                <div className={isMine ? '' : 'rounded-t-lg rounded-b-xl overflow-hidden bg-white/[0.04] border-x border-b border-white/[0.07]'}>
                                    <HuddleCallCard
                                        callId={c.call_id}
                                        name={computeCallDisplayName(c.participants, c.name, hNaming)}
                                        participants={participantsLite}
                                        isMine={isMine}
                                        canRename={canRename}
                                        startedByMe={startedByMe}
                                        endsNote={endsNote}
                                        canConnect={callCooldownSecs === 0 && hCanJoin}
                                        token={token}
                                        spawnedAt={c.spawned_at}
                                        memberLimit={h.member_limit}
                                        onJoin={() => onJoinExistingHuddleCall?.(c.call_id, c.name)}
                                        onLeave={() => onLeaveHuddleCall?.()}
                                        onContextMenu={(e) => huddleMenu.open(e, [
                                            isMine
                                                ? { icon: <LogOut />, label: i18n.t('Leave call'), onSelect: () => onLeaveHuddleCall?.() }
                                                : { icon: <PhoneCall />, label: i18n.t('Join call'), onSelect: () => onJoinExistingHuddleCall?.(c.call_id, c.name) },
                                            ...(canRename ? [{
                                                icon: <Edit3 />, label: i18n.t('Rename'),
                                                onSelect: () => { setRenameDraft(c.name); setRenameCall({ callId: c.call_id, name: c.name }); },
                                            }] : []),
                                            { icon: <LinkIcon />, label: i18n.t('Copy Call ID'), onSelect: () => writeToClipboard(c.call_id).catch(() => toast.push({ kind: 'error', message: i18n.t('Could not copy — try selecting and copying manually.') })) },
                                        ], c.name)}
                                    />
                                    <div className="flex flex-col w-full">
                                        {/* Join / leave animate per person (components/call/presenceMotion):
                                            a mid-call join grows in like the card did on the first join,
                                            a leave collapses out as a short ghost. The card itself still
                                            owns first-join / last-leave (AnimatePresence above). */}
                                        <PresenceRoster
                                            ids={c.participants}
                                            rowClassName="w-full"
                                            renderRow={(uid) => {
                                            const m = memberMap.get(uid);
                                            const displayName = m?.nickname || m?.username || 'Unknown User';
                                            const isMe = uid === userId;
                                            const roleColor = memberRoleColors[uid] ?? null;
                                            const callSecondary = memberRoleDecor[uid]?.secondary;
                                            const callNs = callSecondary ? roleNameStyle(roleColor, callSecondary, 'rgb(var(--cl-bright-rgb) / 0.8)') : null;
                                            return (
                                                <DraggableParticipant
                                                    key={uid}
                                                    callId={c.call_id}
                                                    userId={uid}
                                                    // You can always drag yourself (it's just a quick
                                                    // way to switch calls); dragging anyone else needs
                                                    // MANAGE_CALL_MEMBERS.
                                                    disabled={!canMoveMembers && !isMe}
                                                >
                                                <HoverPlayRow
                                                    className="flex items-center gap-2.5 px-2 py-1.5 hover:bg-white/[0.04] transition-colors w-full cursor-pointer relative isolate"
                                                    onClick={(e) => onOpenProfile(uid, { x: e.clientX, y: e.clientY }, { roleIds: [], roles: [], serverId: server.server_id })}
                                                    onContextMenu={(e) => {
                                                        e.preventDefault();
                                                        // MUST stop propagation here — the participant row is a
                                                        // descendant of HuddleButton's DOM, which has its own
                                                        // onContextMenu that calls huddleMenu.open() and dispatches
                                                        // 'close-all-popovers'. Without stopPropagation the
                                                        // contextmenu event bubbles up to HuddleButton, which
                                                        // immediately closes the participant popover we just opened.
                                                        e.stopPropagation();
                                                        // In the same huddle call → open the rich PopoverMenu
                                                        // (volume, mute, NS, hide video/SS, view profile, server
                                                        // moderation block). Outside the call → fall back to the
                                                        // compact ContextMenu (no local controls would do anything).
                                                        if (activeHuddleCallId === c.call_id && uid !== userId) {
                                                            window.dispatchEvent(new Event('close-all-popovers'));
                                                            const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
                                                            setParticipantPopover({
                                                                uid,
                                                                displayName,
                                                                roomName: c.call_id,
                                                                pos: calcPopoverPos(rect),
                                                            });
                                                        } else {
                                                            // Not in the call — show the full member menu (same as
                                                            // right-clicking their row in the members list) so all
                                                            // moderation, friend, and role actions are accessible.
                                                            // Fall back to the compact call menu only if the member
                                                            // record hasn't loaded yet.
                                                            if (m) {
                                                                openMemberMenu(e, m, displayName);
                                                            } else {
                                                                callParticipantMenu.open(
                                                                    e,
                                                                    buildCallParticipantMenu(uid, c.call_id, displayName),
                                                                    displayName,
                                                                );
                                                            }
                                                        }
                                                    }}
                                                >
                                                    {(playing) => (<>
                                                    {/* Speaking ring subscribes per identity (SpeakingRing) so a
                                                        speaking flip doesn't re-render this whole panel. */}
                                                    <SpeakingRing
                                                        uid={uid}
                                                        className="w-8 h-8 rounded-full overflow-hidden bg-cl-surface flex items-center justify-center shrink-0 transition-[box-shadow] duration-150"
                                                        glow={6}
                                                        glowAlpha={0.5}
                                                        idleClassName="ring-1 ring-white/10"
                                                    >
                                                        {(speaking) => (
                                                            <EncryptedAvatar
                                                                attachmentId={m?.avatar_url ?? null}
                                                                userId={uid}
                                                                token={token}
                                                                fallbackSize={13}
                                                                bypassFriendGate
                                                                playing={playing}
                                                                speaking={speaking}
                                                                className="w-full h-full object-cover"
                                                            />
                                                        )}
                                                    </SpeakingRing>
                                                    <span
                                                        className={`flex-1 text-[13px] truncate ${callNs?.className ?? ''}`}
                                                        style={callNs ? callNs.style : { color: readableNameColor(roleColor) ?? 'rgb(var(--cl-bright-rgb) / 0.8)' }}
                                                    >
                                                        {(isMe ? i18n.t('{displayName} (you)', { displayName }) : i18n.t('{displayName}', { displayName }))}
                                                    </span>
                                                    <AnnotationGrantBadge identity={uid} size={12} />
                                                    {/* Ping + signal bars — local user only */}
                                                    {isMe && <PingReadout stats={callTelemetry?.callStats} />}
                                                    {/* Camera / screen-share (+ in-call mute/deafen/moderation)
                                                        badges. In this call → live LiveKit state; not in it →
                                                        server presence (call:media_state), so people outside the
                                                        call see the same icons. See ParticipantStatusIcons. */}
                                                    <ParticipantStatusIcons
                                                        userId={uid}
                                                        inThisCall={activeHuddleCallId === c.call_id}
                                                        mediaKey={huddleCallMediaKey(c.call_id)}
                                                        track={participantTrackStates[uid]}
                                                        meta={participantMetadata[uid]}
                                                        localMuted={callCtx?.localMutedIds.has(uid) ?? false}
                                                        videoHidden={callCtx?.hiddenVideoIds.has(uid) ?? false}
                                                        screenHidden={callCtx?.hiddenScreenShareIds.has(uid) ?? false}
                                                        iconClass="w-3.5 h-3.5"
                                                        serverId={server.server_id}
                                                    />
                                                    </>)}
                                                </HoverPlayRow>
                                                </DraggableParticipant>
                                            );
                                            }}
                                        />
                                    </div>
                                </div>
                            ) : (
                                <HuddleCallCard
                                    callId={c.call_id}
                                    name={computeCallDisplayName(c.participants, c.name, hNaming)}
                                    participants={participantsLite}
                                    isMine={isMine}
                                    canRename={canRename}
                                    startedByMe={startedByMe}
                                    endsNote={endsNote}
                                    canConnect={callCooldownSecs === 0 && hCanJoin}
                                    token={token}
                                    spawnedAt={c.spawned_at}
                                    memberLimit={h.member_limit}
                                    onJoin={() => onJoinExistingHuddleCall?.(c.call_id, c.name)}
                                    onLeave={() => onLeaveHuddleCall?.()}
                                    onContextMenu={(e) => huddleMenu.open(e, [
                                        isMine
                                            ? { icon: <LogOut />, label: i18n.t('Leave call'), onSelect: () => onLeaveHuddleCall?.() }
                                            : { icon: <PhoneCall />, label: i18n.t('Join call'), onSelect: () => onJoinExistingHuddleCall?.(c.call_id, c.name) },
                                        ...(canRename ? [{
                                            icon: <Edit3 />, label: i18n.t('Rename'),
                                            onSelect: () => { setRenameDraft(c.name); setRenameCall({ callId: c.call_id, name: c.name }); },
                                        }] : []),
                                        { icon: <LinkIcon />, label: i18n.t('Copy Call ID'), onSelect: () => writeToClipboard(c.call_id).catch(() => toast.push({ kind: 'error', message: i18n.t('Could not copy — try selecting and copying manually.') })) },
                                    ], c.name)}
                                />
                            )}
                        </MoveDropZone>
                        </motion.div>
                    );
                })}
                </AnimatePresence>
            </HuddleButton>
            </MoveDropZone>
        );
    };

    // ── Render ───────────────────────────────────────────────────────────────
    //
    // The panel shows the channel header, voice-channel rows (with participants),
    // huddle sections, and the member list.
    //
    // #call-sidebar-root, #call-video-root, and #call-controlbar-root are all owned
    // by Dashboard's pane4El so they survive navigation away from this panel without
    // remounting the LiveKit component tree. The isMine branch above renders nothing
    // in place of the old inline portal target — SidebarConference's participant rows
    // always appear in pane4El now.
    return (
        <div className="flex flex-col">

            {/* Search bar — always first so it stays above the pinned panel
                regardless of call state or panel visibility. Text-channel mode
                only; voice/huddle channels have no message history to search. */}
            {showMembersPart && showSearch && (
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
            {showMembersPart && showPinnedPanel && (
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

            {/* Scrollable content — right-click blank area → create huddle / category.
                Always rendered so call video, voice/huddle rows, and the member list
                remain visible regardless of pinned panel state. */}
            <div
                className={section === 'calls'
                    // Inside the channel list, which has its own px-2 gutter.
                    ? 'pt-4 pb-2'
                    : `px-2 pb-3 space-y-4 ${showSearch ? 'pt-1' : 'pt-3'}`}
                data-testid={section === 'calls' ? 'server-calls-block' : undefined}
                onContextMenu={(e) => {
                    if (!showCallsPart) return;
                    // Inside the channel list: never also open the list's own
                    // "Create Channel" menu behind this one.
                    e.stopPropagation();
                    if (!canManage) return;
                    // Huddles must always live under a category — create from the
                    // category's + button or right-click menu. Blank-space only
                    // offers creating a new Huddle Category.
                    createMenu.open(e, [
                        {
                            icon: <Folder />, label: i18n.t('Create Calls Category'),
                            onSelect: () => setCategoryDialog({ mode: 'create' }),
                        },
                        {
                            icon: <Minus />, label: i18n.t('Add Divider'),
                            onSelect: () => setDividerDialog({ mode: 'create', container: null }),
                        },
                    ]);
                }}
            >

                {showCallsPart && (<div className={section === 'calls' ? 'space-y-3' : 'space-y-4'}>
                {/* ── The Calls block header (channel list only) — the phone's one
                    "Calls" block closing the list. Collapsed, it still shows the
                    channel you are in (ServersView.swift callsCollapsed). ── */}
                {section === 'calls' && (
                    <div
                        role="button"
                        tabIndex={0}
                        aria-expanded={!callsBlockCollapsed}
                        aria-label={i18n.t('Calls, category')}
                        data-testid="server-calls-header"
                        className="group flex items-center gap-2 w-full px-2 py-px min-h-[18px] rounded cursor-pointer select-none transition-colors outline-none hover:bg-cl-raise/40 focus-visible:ring-1 focus-visible:ring-cl-lume/60"
                        onClick={() => setCallsBlockCollapsed(v => !v)}
                        onKeyDown={(e) => {
                            if (e.target !== e.currentTarget) return;
                            if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setCallsBlockCollapsed(v => !v); }
                        }}
                    >
                        <span className="shrink-0 text-cl-faint group-hover:text-cl-text transition-colors w-4 h-4 flex items-center justify-center">
                            {callsBlockCollapsed ? <ChevronRight size={16} /> : <ChevronDown size={16} />}
                        </span>
                        <Volume2 size={13} className="shrink-0 text-cl-muted group-hover:text-cl-text transition-colors" />
                        <span className={CATEGORY_LABEL_CLASS} style={CATEGORY_LABEL_STYLE}>{i18n.t('Calls')}</span>
                    </div>
                )}
                {/* ── Huddles (Phase M) — DnD-sortable categories + huddles ─ */}
                <DndContext
                    sensors={huddleSensors}
                    onDragStart={onHuddleDragStart}
                    onDragOver={onHuddleDragOver}
                    onDragEnd={onHuddleDragEnd}
                >
                    {callsBlockFolded ? (
                        // Folded Calls block: only the Calls channel holding your call.
                        myCallsChannel ? <div className="space-y-1.5">{renderHuddle(myCallsChannel)}</div> : null
                    ) : (<>
                    <SortableContext
                        items={huddleCategories.map(c => `hcat:${c.category_id}`)}
                        strategy={verticalListSortingStrategy}
                    >
                        {huddleCategories.map(cat => {
                            const catHuddles = huddleGroups.byCat[cat.category_id] ?? [];
                            const collapsed = !!collapsedCats[cat.category_id];
                            const catMenuItems = buildCatMenu(cat);
                            const catKey  = `hcat:${cat.category_id}`;
                            const catKeys = huddleCategories.map(c => `hcat:${c.category_id}`);
                            return (
                                <SortableHuddleCatSection
                                    key={cat.category_id}
                                    catId={cat.category_id}
                                    disabled={!canManage}
                                    isDragging={huddleActiveId === catKey}
                                    dropLine={getHuddleDropLine(catKey, catKeys)}
                                >
                                    {(setHeaderRef, headerDragProps) => (
                                        <div>
                                            {/* Entire header row is the drag activator */}
                                            <div
                                                ref={canManage ? setHeaderRef : undefined}
                                                {...(canManage ? headerDragProps : {})}
                                                role="button"
                                                tabIndex={0}
                                                aria-expanded={!collapsed}
                                                aria-label={(categoryDividerLook(cat) ? i18n.t('{catName}, divider category', { catName: cat.name }) : i18n.t('{catName}, category', { catName: cat.name }))}
                                                className={`group flex items-center gap-1.5 mb-1.5 px-1 w-full ${canManage ? 'min-h-[22px]' : ''} rounded outline-none focus-visible:ring-1 focus-visible:ring-cl-lume/60 hover:bg-transparent transition-colors ${canManage ? 'cursor-grab active:cursor-grabbing select-none touch-none' : 'cursor-pointer'}`}
                                                onClick={() => setCollapsedCats(prev => ({ ...prev, [cat.category_id]: !prev[cat.category_id] }))}
                                                onKeyDown={(e) => {
                                                    // Keys on the header's own buttons belong to them.
                                                    if (e.target !== e.currentTarget) return;
                                                    if (e.key === 'Enter' || e.key === ' ') {
                                                        e.preventDefault();
                                                        setCollapsedCats(prev => ({ ...prev, [cat.category_id]: !prev[cat.category_id] }));
                                                    }
                                                }}
                                                onContextMenu={(e) => {
                                                    e.stopPropagation();
                                                    if (catMenuItems.length > 0) catMenu.open(e, catMenuItems, cat.name);
                                                }}
                                            >
                                                {/* Same heading as the text list: the bold top-level
                                                    label, or the divider of a divider category. */}
                                                <CategoryHeading
                                                    category={cat}
                                                    collapsed={collapsed}
                                                    iconSize={15}
                                                    fallbackIcon={<Radio size={15} className="text-cl-muted group-hover:text-cl-text transition-colors shrink-0" />}
                                                    muted={mute.isMuted(cat.category_id)}
                                                />
                                                {canManage && (
                                                    <div className={`${CATEGORY_HEADER_ACTIONS_CLASS} items-center gap-0.5 shrink-0`}>
                                                        <FlatIconBtn
                                                            title={i18n.t('Add to this category')}
                                                            aria-label={i18n.t('Add to this category')}
                                                            aria-haspopup="menu"
                                                            onClick={(e) => {
                                                                e.stopPropagation();
                                                                const r = e.currentTarget.getBoundingClientRect();
                                                                // Calls has no sub-categories: a channel or a divider.
                                                                catMenu.open({ clientX: r.left, clientY: r.bottom + 2 }, [
                                                                    { icon: <Plus />, label: i18n.t('Create Calls Channel'), onSelect: () => setCreateHuddleSettings({ defaultCategoryId: cat.category_id }) },
                                                                    { icon: <Minus />, label: i18n.t('Add Divider'), onSelect: () => setDividerDialog({ mode: 'create', container: cat.category_id }) },
                                                                ], cat.name);
                                                            }}
                                                        >
                                                            <Plus />
                                                        </FlatIconBtn>
                                                        <FlatIconBtn
                                                            title={i18n.t('Category options')}
                                                            aria-label={i18n.t('Category options')}
                                                            onClick={(e) => { e.stopPropagation(); if (catMenuItems.length > 0) catMenu.open(e, catMenuItems, cat.name); }}
                                                        >
                                                            <MoreVertical />
                                                        </FlatIconBtn>
                                                    </div>
                                                )}
                                            </div>
                                            {(() => {
                                                // When collapsed, still show the active-call huddle if the
                                                // local user is in a call inside this category.
                                                const activeHuddleInCat = collapsed
                                                    ? catHuddles.find(h =>
                                                        (huddleCalls[h.channel_id] ?? []).some(c => c.call_id === activeHuddleCallId)
                                                      )
                                                    : undefined;

                                                if (collapsed && !activeHuddleInCat) return null;

                                                if (collapsed && activeHuddleInCat) {
                                                    // Only render the one active huddle; suppress DnD wrapper
                                                    // (dragging while collapsed would be confusing anyway).
                                                    return (
                                                        <div className="space-y-1.5">
                                                            {renderHuddle(activeHuddleInCat)}
                                                        </div>
                                                    );
                                                }

                                                // Normal expanded state — render all huddles (and dividers) with DnD.
                                                const shown = callsVisibleItems(cat.category_id);
                                                const keys = shown.map(callsKeyOf);
                                                return (
                                                    <div className="space-y-1.5">
                                                        <SortableContext items={keys} strategy={verticalListSortingStrategy}>
                                                            {shown.map(leaf => {
                                                                const key = callsKeyOf(leaf);
                                                                if (leaf.kind === 'divider') {
                                                                    return (
                                                                        <SortableCallsDivider
                                                                            key={key}
                                                                            id={leaf.id}
                                                                            disabled={!canManage || leaf.id.startsWith('pending:')}
                                                                            isDragging={huddleActiveId === key}
                                                                            dropLine={(() => { const l = getHuddleDropLine(key, keys); return l ? <HuddleDropIndicator position={l} /> : null; })()}
                                                                        >
                                                                            {renderCallsDivider(leaf.divider)}
                                                                        </SortableCallsDivider>
                                                                    );
                                                                }
                                                                const h = leaf.channel;
                                                                return (
                                                                    <SortableHuddleItem
                                                                        key={h.channel_id}
                                                                        huddle={h}
                                                                        disabled={!canManage}
                                                                        isDragging={huddleActiveId === key}
                                                                        dropLine={getHuddleDropLine(key, keys)}
                                                                    >
                                                                        {renderHuddle(h)}
                                                                    </SortableHuddleItem>
                                                                );
                                                            })}
                                                        </SortableContext>
                                                        {shown.length === 0 && catHuddles.length === 0 && (
                                                            <p className="text-[11px] text-cl-faint px-1 py-1">{i18n.t('No huddles yet — click + to add one')}</p>
                                                        )}
                                                    </div>
                                                );
                                            })()}
                                        </div>
                                    )}
                                </SortableHuddleCatSection>
                            );
                        })}
                    </SortableContext>

                    {/* Uncategorized huddles (+ the Calls list's top-level dividers) */}
                    {(() => {
                        const shown = callsVisibleItems(null);
                        if (shown.length === 0) return null;
                        const keys = shown.map(callsKeyOf);
                        return (
                            <div className="space-y-1.5">
                                <SortableContext items={keys} strategy={verticalListSortingStrategy}>
                                    {shown.map(leaf => {
                                        const key = callsKeyOf(leaf);
                                        if (leaf.kind === 'divider') {
                                            return (
                                                <SortableCallsDivider
                                                    key={key}
                                                    id={leaf.id}
                                                    disabled={!canManage || leaf.id.startsWith('pending:')}
                                                    isDragging={huddleActiveId === key}
                                                    dropLine={(() => { const l = getHuddleDropLine(key, keys); return l ? <HuddleDropIndicator position={l} /> : null; })()}
                                                >
                                                    {renderCallsDivider(leaf.divider)}
                                                </SortableCallsDivider>
                                            );
                                        }
                                        const h = leaf.channel;
                                        return (
                                            <SortableHuddleItem
                                                key={h.channel_id}
                                                huddle={h}
                                                disabled={!canManage}
                                                isDragging={huddleActiveId === key}
                                                dropLine={getHuddleDropLine(key, keys)}
                                            >
                                                {renderHuddle(h)}
                                            </SortableHuddleItem>
                                        );
                                    })}
                                </SortableContext>
                            </div>
                        );
                    })()}

                    {canManage && (
                        <CallsTopDropzone
                            dragActive={!!huddleActiveId?.startsWith(CALLS_DIVIDER_PREFIX)}
                            overHere={huddleOverId === CALLS_TOP_END_ID}
                        />
                    )}
                    </>)}

                    <DragOverlay dropAnimation={null}>
                        {huddleActiveId?.startsWith('hd:') && (() => {
                            const h = localHuddles.find(x => x.channel_id === huddleActiveId.slice(3));
                            return h ? (
                                <div className="opacity-75 pointer-events-none shadow-2xl text-[13px] font-semibold text-cl-muted bg-cl-deep rounded-xl border border-white/[0.1] px-3 py-2">
                                    {h.name}
                                </div>
                            ) : null;
                        })()}
                        {huddleActiveId?.startsWith(CALLS_DIVIDER_PREFIX) && (() => {
                            const d = localDividers.find(x => x.divider_id === huddleActiveId.slice(CALLS_DIVIDER_PREFIX.length));
                            return d ? (
                                <div className="opacity-80 pointer-events-none shadow-2xl bg-cl-deep rounded-md border border-white/[0.1]">
                                    <DividerHitArea divider={d} interactive={false} ariaLabel={dividerAriaLabel(d)} />
                                </div>
                            ) : null;
                        })()}
                        {huddleActiveId?.startsWith('hcat:') && (() => {
                            const cat = localHuddleCats.find(x => x.category_id === huddleActiveId.slice(5));
                            return cat ? (
                                <div className="opacity-75 pointer-events-none shadow-2xl text-[13px] font-semibold text-cl-muted bg-cl-deep rounded px-2 py-1">
                                    {cat.name}
                                </div>
                            ) : null;
                        })()}
                        {movingParticipant && (() => {
                            const m = memberMap.get(movingParticipant.userId);
                            const moveSecondary = memberRoleDecor[movingParticipant.userId]?.secondary;
                            const moveNs = moveSecondary ? roleNameStyle(memberRoleColors[movingParticipant.userId], moveSecondary, 'var(--cl-text)') : null;
                            const name = m?.nickname || m?.username || 'Unknown User';
                            return (
                                <div className="cl-move-chip">
                                    <div className="cl-move-chip-av">
                                        <EncryptedAvatar
                                            attachmentId={m?.avatar_url ?? null}
                                            userId={movingParticipant.userId}
                                            token={token}
                                            fallbackSize={13}
                                            bypassFriendGate
                                            disableClickProfile
                                            className="w-full h-full object-cover"
                                        />
                                    </div>
                                    <span
                                        className={`cl-move-chip-name ${moveNs?.className ?? ''}`}
                                        style={moveNs ? moveNs.style : { color: readableNameColor(memberRoleColors[movingParticipant.userId]) ?? 'var(--cl-text)' }}
                                    >
                                        {name}
                                    </span>
                                </div>
                            );
                        })()}
                    </DragOverlay>
                </DndContext>

                {/* ── Voice Channels ─────────────────────────────────────── */}
                {shownVoiceChannels.length > 0 && (
                    <div>
                        <ClButton
                            variant="ghost"
                            fullWidth
                            row
                            onClick={() => setVoiceCollapsed(v => !v)}
                            className="mb-1.5 group"
                        >
                            {voiceCollapsed
                                ? <ChevronRight size={11} className="text-cl-faint group-hover:text-cl-muted transition-colors shrink-0" />
                                : <ChevronDown size={11} className="text-cl-faint group-hover:text-cl-muted transition-colors shrink-0" />
                            }
                            <Volume2 size={11} className="text-cl-faint group-hover:text-cl-muted transition-colors shrink-0" />
                            <h4 className="text-[11px] font-mono font-semibold uppercase tracking-widest text-cl-faint group-hover:text-cl-muted transition-colors">
                                {i18n.t('Voice Channels')}</h4>
                        </ClButton>
                        {!voiceCollapsed && <div className="space-y-1">
                            {shownVoiceChannels.map(vc => {
                                const participants = voiceParticipants[vc.channel_id] ?? [];
                                const isActive = participants.length > 0;
                                const isMine = activeVoiceChannelId === vc.channel_id;
                                // Gate join actions by CONNECT permission resolved per-channel.
                                const vcCanJoin = canConnect(vc.channel_id);
                                return (
                                    /* Outer card — rounded-xl overflow-hidden is the ONLY
                                       source of corner rounding. Every row inside is straight;
                                       the clip handles the top-left/top-right/bottom-left/
                                       bottom-right curves automatically regardless of how many
                                       participants are in the channel. */
                                    <div key={vc.channel_id} className="rounded-xl overflow-hidden" data-channel-id={vc.channel_id}>
                                        {/* Channel name row */}
                                        <div
                                            className={`flex items-center gap-2 px-2 py-1.5 transition-colors group
                                                ${vcCanJoin
                                                    ? 'cursor-pointer hover:bg-white/[0.04]'
                                                    : 'cursor-not-allowed opacity-40 select-none'
                                                }
                                                ${isMine ? 'bg-green-500/[0.08]' : isActive ? 'bg-green-500/[0.04]' : ''}
                                            `}
                                            onClick={() => { if (vcCanJoin) onJoinVoiceChannel?.(vc); else toast.push({ kind: 'error', message: i18n.tDynamic(VOICE_JOIN_DENIED_MESSAGE) }); }}
                                            onContextMenu={(e) => voiceMenu.open(e, [
                                                ...buildMuteItems(mute, vc.channel_id, 'Channel'),
                                                ...(vcCanJoin ? [{
                                                    icon: isMine ? <LogOut /> : <Volume2 />,
                                                    label: isMine ? i18n.t('Disconnect') : i18n.t('Join Voice'),
                                                    onSelect: () => onJoinVoiceChannel?.(vc),
                                                }] : []),
                                                {
                                                    icon: <LinkIcon />, label: i18n.t('Copy Channel ID'),
                                                    onSelect: () => writeToClipboard(vc.channel_id).catch(() => toast.push({ kind: 'error', message: i18n.t('Could not copy — try selecting and copying manually.') })),
                                                },
                                            ], `🔊 ${vc.name}`)}
                                            title={
                                                !vcCanJoin ? i18n.t('You don\'t have permission to connect to this channel')
                                                : isMine ? i18n.t('You are connected')
                                                : i18n.t('Click to join')
                                            }
                                        >
                                            {vc.icon_name ? (
                                                <ChannelIconRenderer name={vc.icon_name} size={12}
                                                    className={isMine ? 'text-green-400 shrink-0' : isActive ? 'text-green-400/70 shrink-0' : 'text-cl-faint group-hover:text-cl-faint shrink-0'} />
                                            ) : vc.icon_emoji ? (
                                                <span className="text-[14px] leading-none shrink-0 w-3 text-center">{vc.icon_emoji}</span>
                                            ) : (
                                                <Volume2 size={12} className={isMine ? 'text-green-400' : isActive ? 'text-green-400/70' : 'text-cl-faint group-hover:text-cl-faint'} />
                                            )}
                                            <span className={`flex-1 text-[12px] font-medium truncate ${isMine ? 'text-green-300' : isActive ? 'text-green-300/80' : 'text-cl-faint group-hover:text-cl-muted'}`}>
                                                {vc.name}
                                            </span>
                                            {(mute.isMuted(vc.channel_id) || mute.isMuted(vc.parent_category_id) || mute.isMuted(server.server_id)) && <MutedGlyph size={11} />}
                                            {isMine ? (
                                                <span className="text-[10px] text-green-400 shrink-0 font-semibold">{i18n.t('● Live')}</span>
                                            ) : isActive ? (
                                                <span className="text-[10px] text-green-400/60 shrink-0">
                                                    {participants.length}
                                                </span>
                                            ) : vcCanJoin ? (
                                                <span className="text-[10px] text-cl-faint group-hover:text-cl-faint shrink-0 transition-colors">{i18n.t('Join')}</span>
                                            ) : (
                                                <Lock size={10} className="text-cl-faint shrink-0" />
                                            )}
                                        </div>
                                        {/* Participants — simple WS-state row list.
                                            SidebarConference participant rows are portaled
                                            into the persistent #call-sidebar-root in
                                            Dashboard's aside, not here. */}
                                        {/* Always mounted while not in this channel (not only when
                                            someone is in it), so the FIRST person joining animates in
                                            the same way a mid-call join does, and the last one leaving
                                            collapses out as a ghost instead of vanishing. */}
                                        {!isMine && (
                                            <div>
                                                <PresenceRoster
                                                    ids={participants}
                                                    rowClassName="w-full"
                                                    renderRow={(uid) => {
                                                        const pm = memberMap.get(uid);
                                                        const pName = pm?.nickname ?? pm?.username ?? 'Unknown User';
                                                        const pStatus = liveStatus(pm ?? { user_id: uid } as ServerMember);
                                                        const pOnMobile = liveOnMobile(pm ?? { user_id: uid } as ServerMember);
                                                        return (
                                                            <HoverPlayRow
                                                                key={uid}
                                                                className="flex items-center gap-2 px-2 py-1.5 hover:bg-white/[0.03] transition-colors cursor-pointer group relative isolate"
                                                                onClick={(e) => onOpenProfile(uid, { x: e.clientX, y: e.clientY })}
                                                                onContextMenu={(e) => callParticipantMenu.open(
                                                                    e,
                                                                    buildCallParticipantMenu(uid, vc.active_call_session_id, pName),
                                                                    pName,
                                                                )}
                                                            >
                                                                {(playing) => (<>
                                                                <div className="relative w-8 h-8 shrink-0">
                                                                    <SpeakingRing
                                                                        uid={uid}
                                                                        className="w-full h-full rounded-full overflow-hidden transition-[box-shadow] duration-150"
                                                                        glow={6}
                                                        glowAlpha={0.5}
                                                                    >
                                                                        {(speaking) => (
                                                                            <EncryptedAvatar
                                                                                attachmentId={pm?.avatar_url ?? null}
                                                                                userId={uid}
                                                                                token={token}
                                                                                className="w-full h-full"
                                                                                fallbackSize={13}
                                                                                bypassFriendGate
                                                                                playing={playing}
                                                                                speaking={speaking}
                                                                            />
                                                                        )}
                                                                    </SpeakingRing>
                                                                    <span className="absolute bottom-[-1px] right-[-2px] border border-[color:var(--status-backing,var(--cl-abyss))] [--status-backing:var(--cl-abyss)] rounded-full">
                                                                        <StatusIcon status={pStatus} currentGame={null} onMobile={pOnMobile} size={7} />
                                                                    </span>
                                                                </div>
                                                                <span className="text-[13px] font-medium text-cl-muted truncate flex-1 group-hover:text-white/80 transition-colors">{pName}</span>
                                                                <AnnotationGrantBadge identity={uid} size={12} />
                                                                {/* Status badges. These rows only render for a voice channel
                                                                    the viewer is NOT in (`!isMine` above), so camera /
                                                                    screen share come from server presence
                                                                    (call:media_state); see ParticipantStatusIcons. */}
                                                                <ParticipantStatusIcons
                                                                    userId={uid}
                                                                    inThisCall={isMine}
                                                                    mediaKey={voiceChannelMediaKey(vc.channel_id)}
                                                                    track={participantTrackStates[uid]}
                                                                    meta={participantMetadata[uid]}
                                                                    localMuted={callCtx?.localMutedIds.has(uid) ?? false}
                                                                    videoHidden={callCtx?.hiddenVideoIds.has(uid) ?? false}
                                                                    screenHidden={callCtx?.hiddenScreenShareIds.has(uid) ?? false}
                                                                    iconClass="w-3 h-3"
                                                                    serverId={server.server_id}
                                                                />
                                                                </>)}
                                                            </HoverPlayRow>
                                                        );
                                                    }}
                                                />
                                            </div>
                                        )}
                                    </div>
                                );
                            })}
                        </div>}
                    </div>
                )}

                </div>)}

                {/* ── Members ────────────────────────────────────────────── */}
                {showMembersPart && (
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

                            {listMembers.length === 0 && (
                                <p className="text-center text-cl-faint text-xs py-4 px-3">{i18n.t('No members found')}</p>
                            )}
                        </div>
                    )}
                </div>
                )}
            </div>

            {/* Rename-call dialog — kit modal, not the old native window.prompt. */}
            <RenameCallDialog
                open={!!renameCall}
                draft={renameDraft}
                onDraftChange={v => { setRenameDraft(v); setRenameServerError(null); }}
                onSubmit={commitRenameCall}
                onClose={() => { setRenameCall(null); setRenameServerError(null); }}
                error={renameServerError}
            />

            {/* Huddle create dialog — right-click blank space / category + button. */}
            {createHuddleSettings && (
                <ChannelSettingsDialog
                    serverId={server.server_id}
                    token={token}
                    defaultKind="huddle"
                    defaultCategoryId={createHuddleSettings.defaultCategoryId}
                    categories={categories}
                    canManage={canManage}
                    ownerUserId={server.owner_user_id}
                    currentUserId={userId}
                    myPermissions={myPermissions}
                    channels={allChannels}
                    onClose={() => setCreateHuddleSettings(null)}
                    onSaved={() => { setCreateHuddleSettings(null); onChannelsChanged?.(); }}
                    onCreatedKeepOpen={() => onChannelsChanged?.()}
                    // Create another unchecked: select the new Calls channel (scroll +
                    // flash its row, expanded). Never joins a call - that stays deliberate.
                    onNavigateToCreated={(ch) => {
                        setHuddleExpanded(prev => ({ ...prev, [ch.channel_id]: true }));
                        requestAnimationFrame(() => requestAnimationFrame(() => { revealChannelRow(ch.channel_id, document); }));
                    }}
                    optimism={onApplyChannels ? huddleOptimism : undefined}
                />
            )}

            {/* Edit huddle dialog (unified: overview + permissions tabs). */}
            {huddleSettings && (
                <ChannelSettingsDialog
                    serverId={server.server_id}
                    token={token}
                    channel={huddleSettings}
                    categories={categories}
                    canManage={canManage}
                    ownerUserId={server.owner_user_id}
                    currentUserId={userId}
                    myPermissions={myPermissions}
                    channels={allChannels}
                    onClose={() => setHuddleSettings(null)}
                    onSaved={() => { setHuddleSettings(null); onChannelsChanged?.(); }}
                    onDelete={canManage ? (ch) => { setHuddleSettings(null); void deleteHuddleApi(ch); } : undefined}
                    optimism={onApplyChannels ? huddleOptimism : undefined}
                />
            )}

            {/* Category form — right panel creates huddle categories only. */}
            {categoryDialog && (
                <CategoryFormDialog
                    serverId={server.server_id}
                    token={token}
                    category={categoryDialog.mode === 'edit' ? categoryDialog.category : null}
                    kind="huddle"
                    ownerUserId={server.owner_user_id}
                    currentUserId={userId}
                    myPermissions={myPermissions}
                    categories={categories}
                    channels={allChannels}
                    onClose={() => setCategoryDialog(null)}
                    onSaved={() => { setCategoryDialog(null); onChannelsChanged?.(); }}
                    onDelete={canManage ? (cat) => requestDeleteCategory(cat) : undefined}
                />
            )}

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
            {/* Styled confirmation dialog — replaces window.confirm() for
                destructive actions (delete huddle, delete category). */}
            {categoryDelete && (
                <CategoryDeleteDialog
                    name={categoryDelete.cat.name}
                    isSub={false}
                    panel="calls"
                    only={categoryDeleteConfirm({ name: categoryDelete.cat.name, isSub: false, hasSubcategories: false, isPrivate: null, panel: 'calls' })}
                    contents={categoryDelete.contents}
                    onCancel={() => setCategoryDelete(null)}
                    onConfirm={(choice) => {
                        const { cat, contents } = categoryDelete;
                        setCategoryDelete(null);
                        if (choice === 'everything') void deleteCategoryWithContentsApi(cat, contents);
                        else void deleteCategoryApi(cat).catch(e => {
                            console.error('[ServerContextPanel] delete huddle category:', e);
                            const msg = (e as { response?: { data?: { message?: unknown } } })?.response?.data?.message;
                            toast.push({ kind: 'error', message: typeof msg === 'string' ? msg : i18n.t('Couldn\'t delete ‘{catName}’.', { catName: cat.name }) });
                        });
                    }}
                />
            )}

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
            {voiceMenu.menu}
            {dividerDialog && (
                <DividerFormDialog
                    divider={dividerDialog.mode === 'edit' ? dividerDialog.divider : null}
                    containerName={(() => {
                        const id = dividerDialog.mode === 'create' ? dividerDialog.container : dividerDialog.divider.parent_category_id;
                        return id ? (categories.find(c => c.category_id === id)?.name ?? null) : null;
                    })()}
                    onClose={() => setDividerDialog(null)}
                    onSubmit={(v) => {
                        if (dividerDialog.mode === 'create') callsDiv.create(dividerDialog.container, v, callsEndOf(dividerDialog.container));
                        else callsDiv.update(dividerDialog.divider, v);
                    }}
                    onDelete={dividerDialog.mode === 'edit' ? () => callsDiv.remove(dividerDialog.divider) : undefined}
                />
            )}
            {huddleMenu.menu}
            {catMenu.menu}
            {createMenu.menu}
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
