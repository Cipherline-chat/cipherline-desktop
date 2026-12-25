/**
 * ServerChannelList — Pane 2 for a server view.
 *
 * Renders, top-to-bottom:
 *   1. Optional banner image (when server.banner_attachment is set)
 *   2. Server name + Settings (gear)
 *   3. The top of the list: uncategorized channels, calls and dividers
 *   4. For each top-level ChannelCategory: a collapsible section with header
 *      + hover-revealed `+ add channel` and `⋯ category options` buttons,
 *      then its items - channels, dividers and SUB-CATEGORIES (one level;
 *      each collapsible on its own, indented with a guide line) - in one
 *      order (channelTree.ts).
 *
 * CALLS are ordinary rows of this list (design B, owner 2026-12-24): a Calls
 * channel sits anywhere a text channel can, with the people in it named under
 * it (calls/CallChannelRow). The live data and every call action come from the
 * host that wraps this list (ServerCallsSection); here a call is one more leaf.
 *
 * Dividers are purely visual (ChannelDividerRow); every divider the server
 * sends is drawn where it was placed (channelTree.dividerVisibility).
 *
 * Drag-and-drop (canManage only):
 *   • Drag channels, dividers and sub-categories anywhere they may live; the
 *     drop is planned once, from the layout at drag start (layoutDrop.ts),
 *     applied optimistically and saved with PATCH .../channel-layout.
 *     A sub-category may only sit inside a top-level category: over the top
 *     of the list its drop line / zone and ghost turn red (not-allowed
 *     cursor + inline hint), and releasing there explains why in a dialog
 *     instead of moving it (layoutDrop.decideLayoutDrop).
 *   • Drag category headers to reorder top-level categories.
 *   • Activation threshold is 8 px so clicks still work normally.
 */

import { openAppReport } from '../../miniapps/ui/reportApp';
import secureLocalStore from '../../utils/secureLocalStore';
import '../../styles/mod-inbox.css';
import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { AppSettingsTab } from '../../miniapps/ui/AppSettingsDialog';
import { onAppSettingsRequest } from '../../miniapps/ui/appSettingsRequest';
import {
    Hash, ChevronDown, ChevronRight, ShieldAlert,
    CheckCheck, Link as LinkIcon, Pencil, Trash2, Plus, Folder,
    MoreVertical, CornerDownRight, Minus, Ban, Bell, BellDot, BellOff, SlidersHorizontal, Volume2, Flag } from 'lucide-react';
import { useLockdownState } from './lockdown/lockdownModStore';
import { badgeText, shieldLabel, shieldTitle } from '../moderation/moderationModel';
import axios from 'axios';
import {
    DndContext, DragOverlay, KeyboardCode, KeyboardSensor, MeasuringStrategy, PointerSensor, pointerWithin, rectIntersection, useDroppable,
    useSensor, useSensors,
    type CollisionDetection, type DragEndEvent, type DragOverEvent, type DragStartEvent, type Active, type Over,
} from '@dnd-kit/core';
import {
    SortableContext, useSortable,
    verticalListSortingStrategy, type SortingStrategy,
} from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import type { ChannelInfo, CategoryInfo, DividerInfo, ServerInfo } from '../../hooks/useServers';
import { UNCATEGORIZED_END_ID } from './channelDrop';
import { buildChannelTree, channelsIn, insertPending, isCallsCategory, dividerAriaLabel, dividerVisibility, parseItemKey, topLevelLeaves, type TreeItem, type TreeLeaf, type TreeSub } from './channelTree';
import { callsSideOf, decideLayoutDrop, layoutOrderFromTree, layoutPatchBody, applyPlanPositions, makeLayoutCollisionDetection, topCategoryOrder, planPlaceNew, destinationOf, LIST_END_ID, TOP, type CallsSide, type DropPlace, type LayoutOrder, type LayoutDropPlan, type Placement } from './layoutDrop';
import { isCallsChannelKind, isCategoryBandPosition } from '@cipherline/shared';
import { CallChannelRow, FoldedCallsMark } from './calls/CallChannelRow';
import { MovingPersonChip } from './calls/CallPeople';
import { useCallsActions, useCallSummaries } from './calls/callsListContext';
import { foldedCalls } from './calls/callsListModel';
import { CALL_DROP_PREFIX, HUDDLE_DROP_PREFIX, parseParticipantDragId } from './moveDrag';
import { callMoveQuestion } from './callMoveCheck';
import type { ChannelOptimism } from './ChannelSettingsDialog';
import { useContextMenu } from '../../hooks/useContextMenu';
import { useChannelMutes } from '../../contexts/ChannelMuteContext';
import { effectiveMutedChannels } from '../../utils/channelMute';
import { buildMuteItems, MutedGlyph } from './muteMenu';
import type { ContextMenuItem } from '../primitives/ContextMenu';
import { HoverActions } from '../primitives/HoverActions';
import { ConfirmDialog, type ConfirmOptions } from '../primitives/ConfirmDialog';
import { ServerIcon } from './ServerIcon';
import { ChannelSettingsDialog } from './ChannelSettingsDialog';
import { CategoryFormDialog } from './CategoryFormDialog';
import { DividerFormDialog, type DividerValues } from './DividerFormDialog';
import { ChannelDividerVisual, DividerHitArea } from './ChannelDividerRow';
import { ChannelIconRenderer } from './ChannelIconPicker';
import { apiUrl } from '../../utils/apiPath';
import { Permissions, hasPermission } from '@cipherline/shared';
import { MascotEmpty } from '../MascotEmpty';
import cipherlineMark from '../../assets/cipherline-mark.svg';
import { ClButton } from '../cl';
import { writeToClipboard } from '../../utils/clipboard';
import { useToast } from '../../contexts/ToastContext';
import { hoverPrefetchChannelViewers, cancelHoverPrefetch } from '../../utils/channelViewerCache';
import { revealChannelRow } from '../../utils/channelRefs';
import { usePrefersReducedMotion } from '../../hooks/usePrefersReducedMotion';
import { buildUnreadModel, channelBadgeKind, channelKey, categoryKey, strongerKind, type UnreadKind } from './offscreenUnread';
import { useOffscreenUnread } from './useOffscreenUnread';
import { OffscreenUnreadPill } from './OffscreenUnreadPill';
import { categoryDeleteConfirm, categoryRestrictsView, categoryContents, expectedCounts, type CategoryContents, type CategoryDeleteConfirm } from './categoryDelete';
import { buildServerMenuItems, SERVER_MENU_WIDTH } from './menu/serverMenu';
import { useServerMenuAvailability } from './menu/useServerMenuAvailability';
import { openServerPage } from './menu/serverPages';
import type { MemberOptionsTab } from './ServerMemberOptionsModal';
import '../../styles/server-menu.css';
import { CategoryDeleteDialog } from './CategoryDeleteDialog';
import { CategoryHeading } from './CategoryHeading';
import { categoryDividerLook, CATEGORY_HEADER_ACTIONS_CLASS } from './categoryHeadingStyle';
import { overrideFromWire, roleFromWire } from './channelPerms/effectivePermissions';
import * as i18n from '../../i18n';
import { AppChannelRow, type AppChannelRowData } from '../../miniapps/ui/AppChannelRow';
import { isAppChannel } from '../../miniapps/ui/MiniappChannelView';
import { miniappsStore, useMiniapps } from '../../miniapps/store';
import { chatCovered } from '../../miniapps/stage';
import { rememberChannel } from '../../miniapps/cards/postDialogState';
import { setNotifyLevel, useNotifyLevels } from '../../miniapps/notify/useNotifyLevel';
import { hideEmptyAppsCategories } from '../../miniapps/ui/appsCategory';
import { useMiniappsUsable } from '../../miniapps/usable';
import { useFollowRoomFaces } from '../../miniapps/runtime/roomFaces';
import { peekInstall } from '../../miniapps/runtime/installData';
import { canManageApplications } from '@cipherline/shared';
// Loaded on first use: most sessions never open an app's settings.
const AppSettingsDialog = React.lazy(() => import('../../miniapps/ui/AppSettingsDialog'));

// ── Sortable wrappers (defined at module level — no re-creation on render) ──

/**
 * Thin horizontal drop-indicator line rendered above or below a sortable item.
 * `refused`: the dragged item cannot land here (a sub-category over the top of
 * the list), drawn in the danger colour instead of the accent.
 */
/** Where a dragged item will land, named on the drop line (owner, 2026-12-16): "No category" at the
 *  top level, else the category's name. A line under a category's last channel used to look the same
 *  whether the item went into that category or below it. */
function DropLabel({ label, inline = false }: { label: string; inline?: boolean }) {
    return (
        <span
            data-drop-label=""
            className={`shrink-0 max-w-[70%] truncate px-1.5 rounded-full text-[10px] font-bold leading-[15px] tracking-wide bg-cl-lume text-cl-on-lume shadow-sm ${inline ? '' : '-ml-px'}`}
        >
            {label}
        </span>
    );
}

function DropIndicator({ position = 'top', refused = false, label = null }: { position?: 'top' | 'bottom'; refused?: boolean; label?: string | null }) {
    const posClass = position === 'top' ? 'top-0 -translate-y-1/2' : 'bottom-0 translate-y-1/2';
    const tone = refused ? 'bg-cl-flash' : 'bg-cl-lume';
    return (
        <div
            className={`absolute ${posClass} left-1 right-1 z-30 pointer-events-none flex items-center`}
            data-drop-indicator={refused ? 'refused' : 'ok'}
        >
            <div className={`w-2 h-2 rounded-full ${tone} shrink-0 -ml-1`} />
            <div className={`flex-1 h-0.5 ${tone} ${label && !refused ? '' : 'rounded-r-full'}`} />
            {label && !refused && <DropLabel label={label} />}
        </div>
    );
}

/** Wraps a channel or divider row — the entire row is draggable, shows the drop line. */
function SortableLeaf({ id, disabled, isDragging, dropLine, dropRefused = false, dropLabel = null, children }: {
    id: string;
    dropLabel?: string | null;
    disabled: boolean;
    isDragging: boolean;
    dropLine: 'top' | 'bottom' | null;
    /** The drop line marks a spot the dragged item cannot land (drawn red). */
    dropRefused?: boolean;
    children: React.ReactNode;
}) {
    const { attributes, listeners, setNodeRef, transform, transition } = useSortable({ id, disabled });
    return (
        <div
            ref={setNodeRef}
            style={{ transform: CSS.Transform.toString(transform), transition }}
            className="relative"
            {...(disabled ? {} : { ...attributes, ...listeners })}
        >
            {dropLine === 'top' && <DropIndicator position="top" refused={dropRefused} label={dropLabel} />}
            <div style={{ opacity: isDragging ? 0.35 : 1 }} className={disabled ? '' : 'touch-none select-none'}>
                {children}
            </div>
            {dropLine === 'bottom' && <DropIndicator position="bottom" refused={dropRefused} label={dropLabel} />}
        </div>
    );
}

/**
 * Wraps a category section, a sub-category block or a call with its names —
 * the header row is the drag activator. Render prop exposes `setHeaderRef` + `headerDragProps` so
 * the caller puts them on the header (not a separate grip button).
 */
function SortableSection({ id, disabled, isDragging, dropLine, dropRefused = false, dropLabel = null, children }: {
    id: string;
    dropRefused?: boolean;
    dropLabel?: string | null;
    disabled: boolean;
    isDragging: boolean;
    dropLine: 'top' | 'bottom' | null;
    children: (
        setHeaderRef: (el: HTMLElement | null) => void,
        headerDragProps: React.HTMLAttributes<HTMLElement>,
    ) => React.ReactNode;
}) {
    const { attributes, listeners, setNodeRef, setActivatorNodeRef, transform, transition } = useSortable({ id, disabled });
    return (
        <div
            ref={setNodeRef}
            style={{ transform: CSS.Transform.toString(transform), transition }}
            className="relative"
        >
            {dropLine === 'top' && <DropIndicator position="top" refused={dropRefused} label={dropLabel} />}
            <div style={{ opacity: isDragging ? 0.35 : 1 }}>
                {children(
                    setActivatorNodeRef as (el: HTMLElement | null) => void,
                    disabled ? {} : { ...attributes, ...listeners } as React.HTMLAttributes<HTMLElement>,
                )}
            </div>
            {dropLine === 'bottom' && <DropIndicator position="bottom" refused={dropRefused} label={dropLabel} />}
        </div>
    );
}

/**
 * Sentinel drop target for "the very end of the uncategorized channel list".
 * Always mounted — including when the uncategorized list is empty — so
 * there is never a boundary with no valid droppable to land on (see
 * channelDrop.ts's header comment for the bug this fixes). Only meaningfully
 * sized while a drag is in progress; otherwise it's a hairline that doesn't
 * disturb the resting layout.
 */
function UncategorizedDropzone({ dragActive, overHere = false, refused = false, label = null }: {
    label?: string | null;
    dragActive: boolean;
    /** The list's own over-tracking (onDragOver) says the pointer is here - the same signal `refused` comes from. */
    overHere?: boolean;
    /** The dragged item cannot land here (a sub-category): drawn red. */
    refused?: boolean;
}) {
    const { setNodeRef, isOver: dndOver } = useDroppable({ id: UNCATEGORIZED_END_ID });
    const isOver = dndOver || overHere;
    return (
        <div
            ref={setNodeRef}
            data-drop-zone={dragActive && isOver ? (refused ? 'refused' : 'ok') : undefined}
            // No height transition: the zone opens the moment a drag starts and
            // the drop targets below it are measured right then; an animated
            // height left them measured mid-animation, a few px off.
            className={`rounded-md transition-colors ${
                dragActive
                    ? (isOver
                        ? (refused ? 'h-7 my-0.5 bg-cl-flash/10 ring-1 ring-cl-flash/40' : 'h-7 my-0.5 bg-cl-lume/10 ring-1 ring-cl-lume/30')
                        : 'h-5')
                    : 'h-0'
            } flex items-center justify-center overflow-hidden`}
        >
            {dragActive && isOver && !refused && label && <DropLabel label={label} inline />}
        </div>
    );
}

/**
 * Height of the strip at the top of a category section (its `pt-4` gap, not the
 * header) where a dragged channel or divider lands ABOVE the category, at the
 * top level. Anywhere on the header itself is INSIDE the category.
 */
const CATEGORY_ABOVE_STRIP_PX = 16;
/** A channel's own row (h-8). */
const CHANNEL_ROW_PX = 32;

/** Bottom edge (client px) of the last drawn row, header or divider in the list. */
function lastRowBottom(list: HTMLElement): number {
    let bottom = -Infinity;
    for (const el of list.querySelectorAll('[data-channel-id], [data-divider-id], [aria-expanded]')) {
        const r = el.getBoundingClientRect();
        if (r.height > 0) bottom = Math.max(bottom, r.bottom);
    }
    return bottom;
}

/** Sortable strategy that moves nothing (the drop line alone shows the spot). */
const noShiftStrategy: SortingStrategy = () => null;

/** Which half of the drop target the dragged item's centre is in. Over a
 *  top-level category section: whether the POINTER is in its top gap
 *  ('before') or on it ('into') - the pointer is what chose the section.
 *  A call with its people under it is dragged by its own row (that is what
 *  travels with the pointer), so that row's centre counts, not the block's. */
function dropPlace(active: Active, over: Over | null, pointerY: number | null): DropPlace {
    const a = active.rect.current.translated;
    if (!a || !over) return 'after';
    const y = a.top + (String(active.id).startsWith('ch:') ? Math.min(a.height, CHANNEL_ROW_PX) : a.height) / 2;
    if (String(over.id).startsWith('cat:') && !String(active.id).startsWith('cat:')) {
        return (pointerY ?? y) < over.rect.top + CATEGORY_ABOVE_STRIP_PX ? 'before' : 'into';
    }
    return y > over.rect.top + over.rect.height / 2 ? 'after' : 'before';
}

/**
 * Sentinel drop target for "the very end of the list", after the last
 * category: an uncategorized channel or divider (or a category) dropped here
 * goes below every category. Mounted only while there are categories.
 */
function ListEndDropzone({ dragActive, overHere = false, refused = false, label = null }: {
    label?: string | null;
    dragActive: boolean;
    overHere?: boolean;
    refused?: boolean;
}) {
    const { setNodeRef, isOver: dndOver } = useDroppable({ id: LIST_END_ID });
    const isOver = dndOver || overHere;
    return (
        <div
            ref={setNodeRef}
            data-drop-zone={dragActive && isOver ? (refused ? 'refused' : 'ok') : undefined}
            data-list-end-zone=""
            className={`rounded-md transition-colors ${
                dragActive
                    ? (isOver
                        ? (refused ? 'h-7 mt-2 bg-cl-flash/10 ring-1 ring-cl-flash/40' : 'h-7 mt-2 bg-cl-lume/10 ring-1 ring-cl-lume/30')
                        : 'h-8 mt-2')
                    : 'h-0'
            } flex items-center justify-center overflow-hidden`}
        >
            {dragActive && isOver && !refused && label && <DropLabel label={label} inline />}
        </div>
    );
}

/** Open a context menu from the keyboard (Shift+F10 / the Menu key) at the element. */
function isMenuKey(e: React.KeyboardEvent) {
    return e.key === 'ContextMenu' || (e.shiftKey && e.key === 'F10');
}
function anchorOf(el: HTMLElement) {
    const r = el.getBoundingClientRect();
    return { clientX: r.left + 24, clientY: r.bottom };
}

/** A menu hanging off a button: its left edge, just under the button. */
function buttonAnchor(el: HTMLElement) {
    const r = el.getBoundingClientRect();
    return { clientX: r.left, clientY: r.bottom + 2 };
}

// ── Props ────────────────────────────────────────────────────────────────────

type NotifMode = 'all' | 'mentions' | 'none';

const KEYBOARD_DRAG = {
    keyboardCodes: { start: [KeyboardCode.Space], cancel: [KeyboardCode.Esc], end: [KeyboardCode.Space, KeyboardCode.Enter] },
};

interface Props {
    server: ServerInfo;
    channels: ChannelInfo[];
    categories: CategoryInfo[];
    /** Channel-list dividers (already limited by the server to containers this member can see). */
    dividers?: DividerInfo[];
    loading: boolean;
    activeChannelId: string | null;
    onSelectChannel: (channel: ChannelInfo) => void;
    /** Opens this server's own settings for you at one page: Notifications, My profile here (nickname) or Storage (retention,
     *  cache). Rows of the server menu (the server name); every member has them. */
    onOpenMemberOptions?: (tab: MemberOptionsTab) => void;
    /** Leave this server (the server menu's last row). Not offered to the owner, who cannot leave. */
    onLeaveServer?: () => void;
    /** Opens the full admin "Manage Server" modal. Only passed when caller has
     *  MANAGE_SERVER / MANAGE_ROLES / ADMINISTRATOR or is the owner. */
    onOpenServerSettings?: () => void;
    userId?: string | null;
    token: string | null;
    /** Caller's resolved server-level permission bitfield (0n = no perms). */
    myPermissions?: bigint;
    mutedChannelIds?: Set<string>;
    onMarkChannelRead?: (channelId: string) => void;
    unreadCounts?: Record<string, number>;
    /** @mention counts per channel — shown as amber badge, always visible regardless of server mute. */
    mentionCounts?: Record<string, number>;
    /** Effective server-level notification mode (after applying user's server pref). */
    serverNotifMode?: NotifMode;
    /** This user's own per-channel notification levels (channel id → level;
     *  absent = follow the server). A channel's own level wins over the
     *  server's, so each row is red/grey by its own level — the same rule the
     *  server's rail tile uses (utils/unreadBadges.serverRailBadgeStates).
     *  Mutes are applied separately (mutedSet), not folded in here. */
    channelNotifPrefs?: Record<string, NotifMode>;
    /** Set (or with null, clear back to the server's level) this user's own
     *  level for a text channel — the right-click "Notifications" submenu.
     *  Per device, like the server level; absent = no submenu. */
    onSetChannelNotif?: (channelId: string, mode: NotifMode | null) => void;
    onChannelsChanged?: () => void;
    /** Apply a change to this server's channel list in the parent's state at
     *  once (no refetch) - how create / rename / delete show up instantly. */
    onApplyChannels?: (update: (list: ChannelInfo[]) => ChannelInfo[]) => void;
    /** Same, for categories (sub-category create / move) and dividers. */
    onApplyCategories?: (update: (list: CategoryInfo[]) => CategoryInfo[]) => void;
    onApplyDividers?: (update: (list: DividerInfo[]) => DividerInfo[]) => void;
    onDeleteChannelApi?: (channel: ChannelInfo) => Promise<void>;
    onDeleteCategoryApi?: (category: CategoryInfo) => Promise<void>;
    /** Delete a category AND everything in it (one server transaction; the
     *  counts are the ones the dialog showed). Absent = only "delete category
     *  only" is offered. */
    onDeleteCategoryWithContentsApi?: (category: CategoryInfo, expected: ReturnType<typeof expectedCounts>) => Promise<void>;
    onOpenInvite?: () => void;
    /**
     * The Moderation screen (components/moderation: the Mod inbox and Lockdown mode as one screen): the ONE shield button, with the
     * waiting count on it and a red ring while the server is locked down. Shown only to members who can use it.
     */
    onOpenModInbox?: () => void;
    modInboxCount?: number;
    /** Fired after a successful text/voice channel create (not edit). */
    onChannelCreated?: (channel: ChannelInfo) => void | Promise<void>;
}

const NO_DIVIDERS: DividerInfo[] = [];
const isCall = (c: ChannelInfo) => isCallsChannelKind(c.kind);
/** What this list draws: text channels, installed apps (an app channel the API did not describe, with no install id, stays
 *  out: it would render as a plain chat) and calls. */
const isListed = (c: ChannelInfo) => c.kind === 'text' || isAppChannel(c) || isCall(c);
/** Calls have nothing to read: no badge, no unread arrow, nothing to mark as read. */
const textIn = (list: ChannelInfo[]) => list.filter(c => !isCall(c));
/** A row being created, and where it was asked for (it has no position of its own until the server answers). */
type PendingRow<T> = T & { pendingAt?: Placement };
const errMsg = (e: unknown) =>
    ((e as { response?: { data?: { message?: unknown } } })?.response?.data?.message as string | undefined) ?? null;

// ── Component ────────────────────────────────────────────────────────────────

const ServerChannelListBody: React.FC<Props> = ({
    server, channels, categories, dividers = NO_DIVIDERS, loading,
    activeChannelId, onSelectChannel, onOpenServerSettings, onOpenMemberOptions,
    token, userId, myPermissions = 0n,
    mutedChannelIds, onMarkChannelRead, unreadCounts,
    mentionCounts, serverNotifMode = 'all', channelNotifPrefs, onSetChannelNotif,
    onChannelsChanged, onApplyChannels, onApplyCategories, onApplyDividers,
    onDeleteChannelApi, onDeleteCategoryApi, onDeleteCategoryWithContentsApi, onOpenInvite,
    onOpenModInbox, modInboxCount = 0,
    onChannelCreated, onLeaveServer,
}) => {
    i18n.useLocale(); // memoised below: nothing else redraws it when the language changes
    // Lockdown: the header's Moderation shield wears a red ring while this server is locked down (styles/mod-inbox.css).
    const serverLockdown = useLockdownState(server.server_id);
    const miniappsUi = useMiniapps();
    // The channel whose chat is on screen: none while an app covers it. Then its row is a row like any other, with its
    // dot on the right and a plain icon (owner 2026-12-24).
    const shownChannelId = chatCovered(miniappsUi, server.server_id) ? null : activeChannelId;
    // The app open in this server is on screen: like the open channel, its row carries no unread mark.
    // An app with its own chat keeps its mark while it is open, until the chat is in sight (contract §2.1).
    const openStageId = miniappsUi.stage?.serverId === server.server_id && !miniappsUi.floating ? miniappsUi.stage.channelId : null;
    const openAppChannelId = openStageId && (channels.find(c => c.channel_id === openStageId) as AppChannelRowData | undefined)?.miniapp_chat ? null : openStageId;
    const ctx = useContextMenu();
    const toast = useToast();
    // The calls in this list: what a call row can do, and which channels have a live one (folders show the count and keep
    // MY call on screen). Who is in a call, and who talks, is read by the rows alone: it never redraws the list.
    const callsActions = useCallsActions();
    const callSums = useCallSummaries();
    // ── The server menu (the server NAME) ────────────────────────────────
    // Every row first hands focus back to the name, so a page it opens (ClModal remembers its opener) returns focus there when it closes.
    const serverMenu = useContextMenu();
    const serverMenuBtnRef = useRef<HTMLButtonElement>(null);
    const isServerOwner = !!userId && server.owner_user_id === userId;
    // Rows for features that are off or empty are left out (owner 2026-12-06). null = not known yet: keep the row.
    const menuAvail = useServerMenuAvailability(server.server_id, token);
    const openServerMenu = (el: HTMLElement) => {
        const run = (fn: () => void) => () => { serverMenuBtnRef.current?.focus(); fn(); };
        const sid = server.server_id;
        serverMenu.open(buttonAnchor(el), buildServerMenuItems({
            isOwner: isServerOwner,
            // Server guide is optional: off hides it for members only; managers keep it to switch it back on. Same rule as `guideInMenu`
            // (claude/edit-server-guide, serverGuideModel.ts): swap to that helper and the typed `server.guide_enabled` once it merges.
            onGuide: (server as { guide_enabled?: boolean | null }).guide_enabled === false && !(isServerOwner || hasPermission(myPermissions, Permissions.MANAGE_SERVER) || hasPermission(myPermissions, Permissions.ADMINISTRATOR)) ? undefined : run(() => { openServerPage({ serverId: sid, page: 'guide' }); }),
            onRoles: menuAvail.roles === false ? undefined : run(() => { openServerPage({ serverId: sid, page: 'roles' }); }),
            onActivity: menuAvail.activity === false ? undefined : run(() => { openServerPage({ serverId: sid, page: 'activity' }); }),
            onNotifications: onOpenMemberOptions && run(() => onOpenMemberOptions('notifications')),
            onProfile: onOpenMemberOptions && run(() => onOpenMemberOptions('identity')),
            onStorage: onOpenMemberOptions && run(() => onOpenMemberOptions('storage')),
            onInvite: onOpenInvite && run(onOpenInvite),
            onModeration: onOpenModInbox && run(onOpenModInbox),
            onServerSettings: onOpenServerSettings && run(onOpenServerSettings),
            onLeave: onLeaveServer && run(onLeaveServer),
        }), server.name, SERVER_MENU_WIDTH);
    };
    // Escape / an outside click closes the menu with nothing picked: focus goes back to the name, never to <body>.
    const serverMenuWasOpen = useRef(false);
    useEffect(() => {
        if (serverMenu.isOpen) { serverMenuWasOpen.current = true; return; }
        if (!serverMenuWasOpen.current) return;
        serverMenuWasOpen.current = false;
        const a = document.activeElement;
        if (!a || a === document.body) serverMenuBtnRef.current?.focus();
    }, [serverMenu.isOpen]);
    // Mute (utils/channelMute.ts): a channel is muted by its own mute, its
    // category's (or parent category's), or the server's. Merged with the
    // caller's `mutedChannelIds` so either source dims + silences the row.
    const mute = useChannelMutes();
    const mutedSet = useMemo(() => {
        const cats = new Map(categories.map(c => [c.category_id, c.parent_category_id ?? null]));
        const own = effectiveMutedChannels(mute.mutes, channels.map(c => c.channel_id), {
            categoryOfChannel: id => channels.find(c => c.channel_id === id)?.parent_category_id ?? null,
            parentOfCategory: id => cats.get(id) ?? null,
            serverOfChannel: () => server.server_id,
        }, mute.now);
        if (mutedChannelIds) for (const id of mutedChannelIds) own.add(id);
        return own;
    }, [mute.mutes, mute.now, channels, categories, server.server_id, mutedChannelIds]);
    // canManage: true when the caller has MANAGE_CHANNELS or ADMINISTRATOR.
    // The API returns ALL_PERMISSIONS for the server owner, so owners pass too.
    // UX only - every write below is re-checked by the server.
    const canManage = !!userId && (
        hasPermission(myPermissions, Permissions.MANAGE_CHANNELS) ||
        hasPermission(myPermissions, Permissions.ADMINISTRATOR)
    );
    const appsUsable = useMiniappsUsable(token);
    // The "Notifications" choice of the apps here (contract §25), for their rows' menus.
    const notifyLevelOf = useNotifyLevels(token ?? '', !!token && appsUsable.enabled && channels.some(c => isAppChannel(c) && (c as AppChannelRowData).miniapp_notify));
    // Faces on the app rows (§22): asked for the server on screen only. The list itself does not redraw for them.
    useFollowRoomFaces(server.server_id, token, userId, appsUsable.enabled, channels.filter(isAppChannel).map(c => c.channel_id).join(','));

    // ── Local state for optimistic DnD updates ──────────────────────────
    // Sorted by position initially; updated by DnD then re-synced from props.
    const [localChannels, setLocalChannels] = useState<ChannelInfo[]>(() =>
        [...channels].sort((a, b) => a.position - b.position)
    );
    const [localCategories, setLocalCategories] = useState<CategoryInfo[]>(() =>
        [...categories].sort((a, b) => a.position - b.position)
    );
    const [localDividers, setLocalDividers] = useState<DividerInfo[]>(dividers);

    // Refs: always current values, safe to read inside DnD callbacks.
    const localChannelsRef = useRef(localChannels);
    const localCategoriesRef = useRef(localCategories);
    const localDividersRef = useRef(localDividers);
    const backupRef = useRef({ channels: localChannels, categories: localCategories, dividers: localDividers });
    const dragStartOrderRef = useRef<LayoutOrder | null>(null);
    const dragStartCallsRef = useRef<CallsSide | undefined>(undefined);

    // Channels being created, shown the instant the dialog is submitted and
    // swapped for the server's row when it answers (or dropped, with a toast,
    // if it refuses). Local to this list on purpose: they are not real channels
    // yet, so nothing else in the app (key sweeps, unread, selection) sees them.
    const [pendingChannels, setPendingChannels] = useState<PendingRow<ChannelInfo>[]>([]);
    const isPending = (c: { channel_id: string }) => c.channel_id.startsWith('pending:');

    useEffect(() => {
        const sorted = [...channels].sort((a, b) => a.position - b.position);
        setLocalChannels(sorted);
        localChannelsRef.current = sorted;
        backupRef.current.channels = sorted;
    }, [channels]);

    useEffect(() => {
        const sorted = [...categories].sort((a, b) => a.position - b.position);
        setLocalCategories(sorted);
        localCategoriesRef.current = sorted;
        backupRef.current.categories = sorted;
    }, [categories]);

    // Re-sync from props during render (not in an effect), then mirror into
    // the refs the DnD callbacks read.
    const [syncedDividers, setSyncedDividers] = useState(dividers);
    if (dividers !== syncedDividers) {
        setSyncedDividers(dividers);
        setLocalDividers(dividers);
    }
    useEffect(() => {
        localDividersRef.current = localDividers;
    }, [localDividers]);
    useEffect(() => {
        backupRef.current.dividers = dividers;
    }, [dividers]);

    // ── The tree ─────────────────────────────────────────────────────────
    // Uses the local lists so DnD optimistic updates are reflected.
    const tree = useMemo(() => {
        const channelRows = [...localChannels, ...pendingChannels].filter(isListed);
        const cats = hideEmptyAppsCategories(localCategories, channelRows, localDividers, { canManage, appsUsable: appsUsable.enabled });
        const waiting = (x: PendingRow<ChannelInfo | DividerInfo>) => !!x.pendingAt;
        return insertPending(
            buildChannelTree(channelRows.filter(c => !waiting(c)), cats, localDividers.filter(d => !waiting(d))),
            channelRows.filter(waiting) as PendingRow<ChannelInfo>[], localDividers.filter(waiting) as PendingRow<DividerInfo>[],
        );
    }, [localChannels, localCategories, localDividers, pendingChannels, canManage, appsUsable.enabled]);
    const visibleDividers = useMemo(() => dividerVisibility(tree), [tree]);
    const topLevelIds = useMemo(() => new Set(tree.categories.map(c => c.category.category_id)), [tree]);
    const pointerYRef = useRef<number | null>(null);
    // A dragged category may land beside any uncategorized item of the top level. A dragged PERSON (out of one call, into
    // another) only ever means a call: the channel rows around them are not targets (moveDrag.ts).
    const collisionDetection = useMemo((): CollisionDetection => {
        const topLeaves = new Set(topLevelLeaves(tree).map(l => l.key));
        const rows = makeLayoutCollisionDetection(id => topLeaves.has(id));
        return (args) => {
            pointerYRef.current = args.pointerCoordinates?.y ?? null; // null with the keyboard
            if (!parseParticipantDragId(String(args.active.id))) return rows(args);
            const calls = { ...args, droppableContainers: args.droppableContainers.filter(c => String(c.id).startsWith(CALL_DROP_PREFIX) || String(c.id).startsWith(HUDDLE_DROP_PREFIX)) };
            const under = pointerWithin(calls);
            return under.length ? under : rectIntersection(calls); // no pointer with the keyboard
        };
    }, [tree]);
    const categoryName = (id: string | null | undefined) =>
        (id ? localCategories.find(c => c.category_id === id)?.name : null) ?? null;

    /** End position of a container in the CURRENT tree (channels, dividers, sub-categories alike). */
    const endOf = (container: string | null): number => {
        // At the top: the items above the categories (a new uncategorized item
        // lands there, as on the server), never the category band.
        const items: TreeItem[] = container === null ? topLevelLeaves(tree).filter(i => !isCategoryBandPosition(i.position))
            : tree.categories.find(c => c.category.category_id === container)?.items
                ?? tree.categories.flatMap(c => c.items).find((i): i is TreeSub => i.kind === 'subcategory' && i.id === container)?.items
                ?? [];
        return (items.length ? Math.max(...items.map(i => i.position)) : 0) + 1000;
    };

    // ── Create at a chosen spot ──────────────────────────────────────────
    // "Create Channel Below" / "Add Divider Below" (a channel, a divider, a
    // category) and blank space under the list (the very bottom) - owner,
    // 2026-12-16, community report: a new item no longer has to start inside a
    // category or above all of them. The server creates it where it always has
    // (the end of its container; at the top level, above the categories), then
    // ONE layout write moves it into place. No API change.

    /** The list as the refs hold it right now (a create's answer arrives after the render that started it). */
    const treeNow = (extra?: ChannelInfo) => {
        const list = localChannelsRef.current;
        return buildChannelTree(
            (extra && !list.some(c => c.channel_id === extra.channel_id) ? [...list, extra] : list).filter(isListed),
            localCategoriesRef.current,
            localDividersRef.current,
        );
    };

    /**
     * Apply a layout plan locally and send it. `onFail` runs if the server
     * refuses (a drag restores its backup; a placement re-reads the list).
     */
    const commitPlan = (plan: LayoutDropPlan, onFail: () => void) => {
        const apply = showPlan(plan);
        axios.patch(apiUrl`/servers/${server.server_id}/channel-layout`, layoutPatchBody(plan), auth)
            .then(() => {
                // Keep the parent's state (and cache) in step until the echo lands.
                onApplyChannels?.(apply.channels);
                onApplyCategories?.(apply.categories);
                onApplyDividers?.(apply.dividers);
                onChannelsChanged?.();
            })
            .catch(onFail);
    };

    /** The local half of commitPlan: draw the plan, send nothing. */
    const showPlan = (plan: LayoutDropPlan) => {
        const moves = applyPlanPositions(plan);
        const patchOf = (key: string) => moves.get(key);
        const moveChannels = (list: ChannelInfo[]) => list.map(c => {
            const m = patchOf(`ch:${c.channel_id}`);
            return m ? { ...c, parent_category_id: m.parent, position: m.position } : c;
        });
        const moveCategories = (list: CategoryInfo[]) => list.map(c => {
            const m = patchOf(`sub:${c.category_id}`);
            if (m) return { ...c, parent_category_id: m.parent, position: m.position };
            const t = patchOf(`cat:${c.category_id}`);
            return t ? { ...c, position: t.position } : c;
        });
        const moveDividers = (list: DividerInfo[]) => list.map(d => {
            const m = patchOf(`div:${d.divider_id}`);
            if (!m) return d;
            // A divider is on the side of the category it sits in; with no category it keeps the plan's (layoutDrop CallsSide).
            const calls = m.parent ? localCategoriesRef.current.some(c => c.category_id === m.parent && isCallsCategory(c)) : !!plan.calls?.has(`div:${d.divider_id}`);
            return { ...d, parent_category_id: m.parent, position: m.position, list_kind: calls ? 'calls' as const : 'text' as const };
        });
        const nextChannels = moveChannels(localChannelsRef.current);
        const nextCats = moveCategories(localCategoriesRef.current);
        const nextDividers = moveDividers(localDividersRef.current);
        setLocalChannels(nextChannels); localChannelsRef.current = nextChannels;
        setLocalCategories(nextCats); localCategoriesRef.current = nextCats;
        setLocalDividers(nextDividers); localDividersRef.current = nextDividers;
        return { channels: moveChannels, categories: moveCategories, dividers: moveDividers };
    };

    /**
     * Move a just-created item to its placement. Returns the item's planned
     * position (so its row is written there straight away), or null when it
     * already sits there / the placement does not apply.
     */
    const placeCreated = (key: string, container: string | null, pl: Placement | null | undefined, saved?: ChannelInfo): { position: number; send: () => void } | null => {
        if (!pl || pl.container !== container) return null;
        // The list may not hold the new row yet: put it where the server did
        // (the end of its container; at the top level, above the categories),
        // so an item that is already in place sends nothing.
        const now = treeNow(saved);
        const start = layoutOrderFromTree(now);
        const c = container ?? TOP;
        if (c in start && !start[c].includes(key)) {
            const list = start[c].slice();
            const firstCat = c === TOP ? list.findIndex(k => k.startsWith('cat:')) : -1;
            list.splice(firstCat < 0 ? list.length : firstCat, 0, key);
            start[c] = list;
        }
        const plan = planPlaceNew(start, key, pl, callsSideOf(now));
        if (!plan) return null;
        const at = applyPlanPositions(plan).get(key);
        if (!at) return null;
        return {
            position: at.position,
            send: () => commitPlan(plan, () => {
                onChannelsChanged?.();
                toast.push({ kind: 'error', message: i18n.t('Couldn\'t move it to the spot you picked. Drag it there instead.') });
            }),
        };
    };

    /** Placements of channels being created, by placeholder id. */
    const pendingPlacements = useRef(new Map<string, Placement>());

    // ── Inline form dialog state ─────────────────────────────────────────
    const optimism: ChannelOptimism = {
        addPending: (temp) => {
            const pl = channelDialog?.mode === 'create' ? channelDialog.placement : undefined;
            const container = temp.parent_category_id ?? null;
            const applies = !!pl && pl.container === container;
            if (applies) pendingPlacements.current.set(temp.channel_id, pl!);
            setPendingChannels(prev => [...prev, { ...temp, position: endOf(container), ...(applies ? { pendingAt: pl } : {}) }]);
        },
        settle: (tempId, saved) => {
            setPendingChannels(prev => prev.filter(c => c.channel_id !== tempId));
            const pl = pendingPlacements.current.get(tempId);
            pendingPlacements.current.delete(tempId);
            const key = `ch:${saved.channel_id}`;
            const placed = placeCreated(key, saved.parent_category_id ?? null, pl, saved);
            const row = placed ? { ...saved, position: placed.position } : saved;
            onApplyChannels?.(list => (list.some(c => c.channel_id === saved.channel_id)
                ? list.map(c => (c.channel_id === saved.channel_id ? { ...c, ...row } : c))
                : [...list, row]));
            if (placed) {
                placed.send();
                // "Create another": the next one goes below this one, so a batch keeps its order.
                setChannelDialog(d => (d?.mode === 'create' && d.placement === pl ? { ...d, placement: { ...pl!, after: key } } : d));
            }
        },
        dropPending: (tempId) => { pendingPlacements.current.delete(tempId); setPendingChannels(prev => prev.filter(c => c.channel_id !== tempId)); },
        committed: () => onChannelsChanged?.(),
        patch: (channelId, patch) => onApplyChannels?.(list => list.map(c => (c.channel_id === channelId ? { ...c, ...patch } : c))),
        fail: (message) => toast.push({ kind: 'error', message }),
    };

    /** Remove the channel from the list now; put it back (and say so) if the
     *  server refuses. A 404 means it is already gone - that is success. */
    const deleteChannelOptimistic = async (ch: ChannelInfo) => {
        if (!onDeleteChannelApi) return;
        onApplyChannels?.(list => list.filter(c => c.channel_id !== ch.channel_id));
        try {
            await onDeleteChannelApi(ch);
            onChannelsChanged?.();
        } catch (e) {
            if (axios.isAxiosError(e) && e.response?.status === 404) { onChannelsChanged?.(); return; }
            console.error('[ServerChannelList] delete channel:', e);
            onApplyChannels?.(list => (list.some(c => c.channel_id === ch.channel_id) ? list : [...list, ch]));
            toast.push({ kind: 'error', message: isCall(ch) ? i18n.t('Couldn\'t delete {hName}. It\'s back in the list.', { hName: ch.name }) : i18n.t('Couldn\'t delete #{chName}. It\'s back in the list.', { chName: ch.name }) });
        }
    };

    // ── Dividers: optimistic create / edit / delete ──────────────────────
    const auth = { headers: { Authorization: `Bearer ${token}` } };
    const applyDividers = (update: (list: DividerInfo[]) => DividerInfo[]) => {
        const next = update(localDividersRef.current);
        setLocalDividers(next);
        localDividersRef.current = next;
        onApplyDividers?.(update);
    };
    const pendingSeq = useRef(0);

    const createDivider = (container: string | null, v: DividerValues, placement?: Placement) => {
        const tempId = `pending:div:${++pendingSeq.current}`;
        const pl = placement && placement.container === container ? placement : undefined;
        const temp: PendingRow<DividerInfo> = {
            divider_id: tempId, server_id: server.server_id, parent_category_id: container,
            position: endOf(container), ...v, ...(pl ? { pendingAt: pl } : {}),
        };
        applyDividers(list => [...list, temp]);
        axios.post(apiUrl`/servers/${server.server_id}/dividers`, {
            style: v.style,
            ...(container ? { parent_category_id: container } : {}),
            ...(v.label ? { label: v.label } : {}),
            ...(v.color ? { color: v.color } : {}),
        }, auth)
            .then(res => {
                const saved = res.data as DividerInfo;
                // Swap the placeholder in at the server's position first, so the
                // layout write below sees the real row, then move it into place.
                applyDividers(list => list.map(d => (d.divider_id === tempId ? saved : d)));
                const placed = placeCreated(`div:${saved.divider_id}`, saved.parent_category_id ?? null, pl);
                if (placed) {
                    applyDividers(list => list.map(d => (d.divider_id === saved.divider_id ? { ...d, position: placed.position } : d)));
                    placed.send();
                } else {
                    onChannelsChanged?.();
                }
            })
            .catch(e => {
                applyDividers(list => list.filter(d => d.divider_id !== tempId));
                toast.push({ kind: 'error', message: errMsg(e) ?? i18n.t('Couldn\'t add that divider.') });
            });
    };

    const updateDivider = (d: DividerInfo, v: DividerValues) => {
        applyDividers(list => list.map(x => (x.divider_id === d.divider_id ? { ...x, ...v } : x)));
        axios.patch(apiUrl`/servers/${server.server_id}/dividers/${d.divider_id}`, {
            style: v.style, label: v.label ?? '', color: v.color,
        }, auth)
            .then(() => onChannelsChanged?.())
            .catch(e => {
                applyDividers(list => list.map(x => (x.divider_id === d.divider_id ? d : x)));
                toast.push({ kind: 'error', message: errMsg(e) ?? i18n.t('Couldn\'t save that divider. It\'s back as it was.') });
            });
    };

    const deleteDivider = (d: DividerInfo) => {
        applyDividers(list => list.filter(x => x.divider_id !== d.divider_id));
        axios.delete(apiUrl`/servers/${server.server_id}/dividers/${d.divider_id}`, auth)
            .then(() => onChannelsChanged?.())
            .catch(e => {
                if (axios.isAxiosError(e) && e.response?.status === 404) { onChannelsChanged?.(); return; }
                applyDividers(list => (list.some(x => x.divider_id === d.divider_id) ? list : [...list, d]));
                toast.push({ kind: 'error', message: i18n.t('Couldn\'t delete that divider. It\'s back in the list.') });
            });
    };

    /** Right-click an app → App settings (Overview / Permissions / the app's own Settings). */
    const [appDialog, setAppDialog] = useState<{ installId: string; categoryId: string | null; tab?: AppSettingsTab; action?: string } | null>(null);
    // An app asked for its own App Settings (`ui.openSettings` / `ui.openPermissions`, contract §5.5): this server's only.
    useEffect(() => onAppSettingsRequest(r => {
        if (r.serverId !== server.server_id) return;
        const ch = channels.find(c => c.miniapp_install_id === r.installId);
        if (!ch) return;
        setAppDialog({ installId: r.installId, categoryId: ch.parent_category_id ?? null, tab: r.tab, ...(r.action ? { action: r.action } : {}) });
    }), [server.server_id, channels]);
    const [channelDialog, setChannelDialog] = useState<
        | { mode: 'create'; defaultCategoryId: string | null; defaultKind: 'text' | 'huddle'; placement?: Placement }
        | { mode: 'edit'; channel: ChannelInfo }
        | null
    >(null);
    // After a create (Create another UNCHECKED) the user lands in the new
    // channel. Skipped if they opened a different channel while the create was
    // in flight (the dialog closes instantly; the server answers later) so we
    // never yank them out of what they moved on to.
    const activeIdRef = useRef(activeChannelId);
    activeIdRef.current = activeChannelId;
    const activeAtDialogOpenRef = useRef<string | null>(activeChannelId);
    useEffect(() => { if (channelDialog) activeAtDialogOpenRef.current = activeIdRef.current; }, [channelDialog]);
    const navigateToCreated = useCallback((ch: ChannelInfo) => {
        if (activeIdRef.current !== activeAtDialogOpenRef.current) return;
        // Text: exactly a sidebar click (opens the chat, runs the key bootstrap).
        // Calls: never joins - the row is only scrolled into view and flashed.
        if (ch.kind === 'text') onSelectChannel(ch);
        requestAnimationFrame(() => requestAnimationFrame(() => { revealChannelRow(ch.channel_id, document); }));
    }, [onSelectChannel]);
    const [categoryDialog, setCategoryDialog] = useState<
        | { mode: 'create'; parentCategoryId?: string | null }
        | { mode: 'edit'; category: CategoryInfo; initialTab?: 'overview' | 'permissions' }
        | null
    >(null);
    const [dividerDialog, setDividerDialog] = useState<
        | { mode: 'create'; container: string | null; placement?: Placement }
        | { mode: 'edit'; divider: DividerInfo }
        | null
    >(null);
    const [pendingConfirm, setPendingConfirm] = useState<ConfirmOptions | null>(null);
    /** A call dropped into another category that would open or close it for somebody: drawn there, not sent yet. */
    const [moveAsk, setMoveAsk] = useState<{ title: string; lines: string[]; commit: () => void } | null>(null);
    /** The two-choice category delete (CategoryDeleteDialog). */
    const [categoryDelete, setCategoryDelete] = useState<{
        cat: CategoryInfo; isSub: boolean; only: CategoryDeleteConfirm; contents: CategoryContents;
    } | null>(null);

    const createMenu = useContextMenu();

    // ── Category / sub-category collapse state ───────────────────────────
    // One map for both (ids never collide); per user, per server, encrypted
    // at rest (secureLocalStore; classified in services/backupRegistry.ts).
    const collapseKey = userId ? `cipherline_category_collapsed_${userId}_${server.server_id}` : null;
    const [collapsedCats, setCollapsedCats] = useState<Record<string, boolean>>(() => {
        if (!collapseKey) return {};
        try { return JSON.parse(secureLocalStore.getItem(collapseKey) || '{}'); } catch { return {}; }
    });
    useEffect(() => {
        if (!collapseKey) { setCollapsedCats({}); return; }
        try { setCollapsedCats(JSON.parse(secureLocalStore.getItem(collapseKey) || '{}')); } catch { setCollapsedCats({}); }
    }, [collapseKey]);

    const toggleCategory = (id: string) => {
        setCollapsedCats(prev => {
            const next = { ...prev, [id]: !prev[id] };
            if (collapseKey) {
                try { secureLocalStore.setItem(collapseKey, JSON.stringify(next)); } catch { /* full / disabled */ }
            }
            return next;
        });
    };

    /** Open a category if it is collapsed (the off-screen-unread jump landing in one). Persists like a manual toggle. */
    const expandCategory = useCallback((id: string) => {
        setCollapsedCats(prev => {
            if (!prev[id]) return prev;
            const next = { ...prev, [id]: false };
            if (collapseKey) {
                try { secureLocalStore.setItem(collapseKey, JSON.stringify(next)); } catch { /* full / disabled */ }
            }
            return next;
        });
    }, [collapseKey]);

    // ── DnD setup ────────────────────────────────────────────────────────
    const [activeId, setActiveId] = useState<string | null>(null);
    const [overId,   setOverId]   = useState<string | null>(null);
    const [overPlace, setOverPlace] = useState<DropPlace>('after');
    const overAtRef = useRef<string | null>(null);
    // The dragged item cannot land where the pointer is (decideLayoutDrop says
    // 'refused'): the drop line / zone and the ghost turn red, the cursor is
    // not-allowed, and releasing there opens `subcatRefusal` instead of moving.
    const [overRefused, setOverRefused] = useState(false);
    /** The drop line's label: where the dragged item would land (null = no label). */
    const [dropLabel, setDropLabel] = useState<string | null>(null);
    const [subcatRefusal, setSubcatRefusal] = useState(false);
    useEffect(() => {
        if (!overRefused) return;
        const root = document.documentElement;
        root.classList.add('cl-drag-refused');
        return () => root.classList.remove('cl-drag-refused');
    }, [overRefused]);

    const sensors = useSensors(
        useSensor(PointerSensor, { activationConstraint: { distance: 8 } }),
        // The Calls panel's keyboard way to move a call, or a person to another call: Space picks up and drops, the arrows
        // move, Escape cancels. Not Enter to pick up (dnd-kit's default): Enter uses the row.
        useSensor(KeyboardSensor, KEYBOARD_DRAG),
    );

    function onDragStart({ active }: DragStartEvent) {
        const person = parseParticipantDragId(String(active.id));
        if (person) { callsActions?.personDragStart(person); return; }
        setActiveId(active.id as string);
        overAtRef.current = null;
        setOverId(null);
        setOverRefused(false);
        backupRef.current = {
            channels: localChannelsRef.current,
            categories: localCategoriesRef.current,
            dividers: localDividersRef.current,
        };
        dragStartOrderRef.current = layoutOrderFromTree(tree);
        dragStartCallsRef.current = callsSideOf(tree);
    }

    // Nothing moves between containers while the pointer travels: the drop is
    // decided once in onDragEnd from the drag-start layout (layoutDrop.ts).
    // Runs on every move (onDragMove), not only when the target changes: the preview otherwise kept saying "inside the
    // category" after the pointer had moved above it, and a call with ten people in it is a tall row whose upper and lower
    // half are different places. Does nothing until the row or the half changes.
    function onDragOver({ active, over }: Pick<DragOverEvent, 'active' | 'over'>) {
        if (parseParticipantDragId(String(active.id))) return; // the call rows mark their own drop zones
        const place = dropPlace(active, over, pointerYRef.current);
        const at = `${over?.id ?? ''}|${place}`;
        if (overAtRef.current === at) return;
        overAtRef.current = at;
        setOverId(over ? (over.id as string) : null);
        setOverPlace(place);
        const startOrder = dragStartOrderRef.current;
        const verdict = over && startOrder ? decideLayoutDrop(startOrder, active.id as string, over.id as string, place, topLevelIds, dragStartCallsRef.current) : null;
        setOverRefused(verdict?.kind === 'refused');
        setDropLabel(verdict?.kind === 'move' && startOrder ? dropLabelFor(startOrder, active.id as string, verdict.plan) : null);
    }

    /**
     * The drop line names the destination whenever it is the top level (a
     * server with categories) or a different container than the item's own:
     * "No category" vs the category's name, so a line under a category's last
     * channel says whether the item goes into that category or below it.
     */
    function dropLabelFor(startOrder: LayoutOrder, key: string, plan: LayoutDropPlan): string | null {
        if (key.startsWith('cat:') || tree.categories.length === 0) return null;
        const dest = destinationOf(plan, key);
        if (dest === null) return null;
        const source = Object.keys(startOrder).find(c => startOrder[c].includes(key)) ?? null;
        if (dest === TOP) return i18n.t('No category');
        if (dest === source) return null;
        return categoryName(dest);
    }

    function restoreBackup() {
        const b = backupRef.current;
        setLocalChannels(b.channels); localChannelsRef.current = b.channels;
        setLocalCategories(b.categories); localCategoriesRef.current = b.categories;
        setLocalDividers(b.dividers); localDividersRef.current = b.dividers;
    }

    function onDragEnd({ active, over }: DragEndEvent) {
        const person = parseParticipantDragId(String(active.id));
        if (person) { callsActions?.personDragEnd(person, over ? String(over.id) : null); return; }
        setActiveId(null);
        setOverId(null);
        setOverRefused(false);
        setDropLabel(null);
        const startOrder = dragStartOrderRef.current;
        dragStartOrderRef.current = null;

        if (!over || !canManage) { restoreBackup(); return; }

        const dragId = active.id as string;
        const dropId = over.id as string;
        const cats = localCategoriesRef.current;

        // ── Everything: channels, dividers, sub-categories, categories ─
        // One pure decision for every drop, from the layout as it was when the
        // drag began (layoutDrop.ts): released over itself = no change. A
        // top-level category shares the top level with uncategorized items.
        if (!startOrder || !(parseItemKey(dragId) || dragId.startsWith('cat:'))) return;
        const verdict = decideLayoutDrop(startOrder, dragId, dropId, dropPlace(active, over, pointerYRef.current), topLevelIds, dragStartCallsRef.current);
        if (verdict.kind === 'refused') {
            // Nothing moved (no relocation during the drag); say why instead
            // of a silent snap-back. The server refuses the same drop anyway.
            setSubcatRefusal(true);
            return;
        }
        if (verdict.kind !== 'move') return;
        const plan = verdict.plan;

        // A category-only move with no uncategorized item among the categories:
        // PATCH .../categories/reorder, the request every API version knows.
        const catOrder = topCategoryOrder(plan);
        if (dragId.startsWith('cat:') && !plan.includeTopCategories && catOrder) {
            const posOf = new Map(catOrder.map((id, i) => [id, (i + 1) * 1000]));
            const newCats = cats.map(c => (posOf.has(c.category_id) ? { ...c, position: posOf.get(c.category_id)! } : c));
            setLocalCategories(newCats);
            localCategoriesRef.current = newCats;
            axios.patch(apiUrl`/servers/${server.server_id}/categories/reorder`, { category_ids: catOrder }, auth)
                .then(() => onChannelsChanged?.())
                .catch(() => {
                    setLocalCategories(backupRef.current.categories);
                    localCategoriesRef.current = backupRef.current.categories;
                    toast.push({ kind: 'error', message: i18n.t('Couldn\'t move that category. It\'s back where it was.') });
                });
            return;
        }

        const commit = () => commitPlan(plan, () => {
            restoreBackup();
            toast.push({ kind: 'error', message: i18n.t('Couldn\'t move that. It\'s back where it was.') });
        });
        // A call that changes category follows the new place's permissions, as a text channel does. Say so before it
        // happens when that opens or closes it for somebody (owner, 2026-12-24).
        const moved = parseItemKey(dragId);
        const call = moved?.kind === 'channel' ? localChannelsRef.current.find(c => c.channel_id === moved.id && isCall(c)) : undefined;
        const dest = destinationOf(plan, dragId);
        const to = dest === TOP ? null : dest;
        if (!call || !token || to === (call.parent_category_id ?? null)) { commit(); return; }
        showPlan(plan);
        void callMoveQuestion({ serverId: server.server_id, token, ch: call, to, categories: cats }).then(q => {
            if (q) setMoveAsk({ ...q, commit });
            else commit();
        });
    }

    // ── Drop-line helper ─────────────────────────────────────────────────
    /** 'top' | 'bottom' | null for the drop indicator on `itemKey`. */
    const getDropLine = (itemKey: string, containerKeys: string[]): 'top' | 'bottom' | null => {
        if (!activeId || overId !== itemKey || activeId === itemKey) return null;
        // A channel / divider over a sub-category header goes INTO it: the
        // header highlights instead of drawing a line (see renderSub).
        if (itemKey.startsWith('sub:') && !activeId.startsWith('sub:')) return null;
        // A channel / divider over a category section: a line above it in the
        // header's top strip (lands above the category), else the header
        // highlights (lands inside). A sub-category always goes inside.
        if (itemKey.startsWith('cat:') && !activeId.startsWith('cat:')) {
            return overPlace === 'before' && !activeId.startsWith('sub:') ? 'top' : null;
        }
        const aIdx = containerKeys.indexOf(activeId);
        const oIdx = containerKeys.indexOf(itemKey);
        if (oIdx === -1) return null;
        // Same container: sortable semantics; otherwise the pointer's half.
        if (aIdx !== -1) return aIdx < oIdx ? 'bottom' : 'top';
        return overPlace === 'after' ? 'bottom' : 'top';
    };

    // ── Off-screen unread indicator ──────────────────────────────────────
    // What each badge says, keyed by anchor (offscreenUnread.ts owns the rule,
    // renderChannelRow draws from the same function). A channel inside a
    // collapsed category or sub-category has no row, so its header stands in.
    const unreadModel = useMemo(() => buildUnreadModel({
        uncategorized: textIn(topLevelLeaves(tree).flatMap(i => (i.kind === 'channel' ? [i.channel] : []))),
        categories: tree.categories.map(c => ({
            category_id: c.category.category_id,
            channels: textIn(c.items.flatMap(i => (i.kind === 'channel' ? [i.channel] : []))),
            subcategories: c.items.filter((i): i is TreeSub => i.kind === 'subcategory').map(s => ({
                category_id: s.id,
                channels: textIn(channelsIn(s.items)),
            })),
        })),
        collapsed: collapsedCats,
        unreadCounts, mentionCounts, mutedChannelIds: mutedSet, serverNotifMode, channelNotifPrefs, activeChannelId: shownChannelId,
        openAppChannelId,
    }), [tree, collapsedCats, unreadCounts, mentionCounts, mutedSet, serverNotifMode, channelNotifPrefs, shownChannelId, openAppChannelId]);
    const reducedMotion = usePrefersReducedMotion();
    const [listEl, setListEl] = useState<HTMLDivElement | null>(null);
    const offscreen = useOffscreenUnread({
        scroller: listEl, model: unreadModel, reducedMotion, onExpandCategory: expandCategory,
    });

    /** Rolled-up unread state of a collapsed sub-category: strongest kind and a count. */
    const subUnread = (sub: TreeSub): { kind: UnreadKind; count: number } | null => rolledUnread(channelsIn(sub.items));

    /** Rolled-up unread state of any set of channels (a collapsed category or sub-category). */
    const rolledUnread = (inside: ChannelInfo[]): { kind: UnreadKind; count: number } | null => {
        let kind: UnreadKind | null = null;
        let unread = 0;
        let mentions = 0;
        for (const ch of textIn(inside)) {
            const k = channelBadgeKind({
                unread: unreadCounts?.[ch.channel_id] ?? 0,
                mentions: mentionCounts?.[ch.channel_id] ?? 0,
                serverNotifMode,
                channelNotifMode: channelNotifPrefs?.[ch.channel_id],
                channelMuted: mutedSet.has(ch.channel_id),
                active: shownChannelId === ch.channel_id || openAppChannelId === ch.channel_id,
            });
            if (!k) continue;
            kind = kind ? strongerKind(kind, k) : k;
            unread += unreadCounts?.[ch.channel_id] ?? 0;
            mentions += mentionCounts?.[ch.channel_id] ?? 0;
        }
        if (!kind) return null;
        return { kind, count: kind === 'mention' ? mentions : kind === 'unread' ? unread : 0 };
    };

    // ── Context menu builders ────────────────────────────────────────────
    /** "Notifications" ▸ <server level> (server default) / All Messages /
     *  @Mentions Only — this user's own level for one text channel, the same
     *  three choices as the phone's "Notify me". "Off" is the timed Mute right
     *  below it, so there is no separate "nothing" level here; a channel
     *  carrying an old stored 'none' shows no tick until one is picked. */
    const buildChannelNotifItem = (channelId: string): ContextMenuItem => {
        const own = channelNotifPrefs?.[channelId];
        const levelLabel = (m: NotifMode) => m === 'all' ? i18n.t('All Messages') : m === 'mentions' ? i18n.t('@Mentions Only') : i18n.t('Mute');
        const pick = (mode: NotifMode | null) => onSetChannelNotif?.(channelId, mode);
        return {
            icon: <Bell />,
            label: i18n.t('Notifications'),
            onSelect: () => {},
            // "Todos los mensajes (predeterminado del servidor)": the default
            // row runs far past the 220 px menu in several languages.
            flyoutWidth: 'auto',
            submenu: [
                { icon: <Hash />, label: i18n.t('{def} (server default)', { def: levelLabel(serverNotifMode) }), checked: own === undefined, onSelect: () => pick(null) },
                { icon: <Bell />, label: i18n.t('All Messages'), checked: own === 'all', onSelect: () => pick('all') },
                { icon: <BellDot />, label: i18n.t('@Mentions Only'), checked: own === 'mentions', onSelect: () => pick('mentions') },
            ],
        };
    };
    /** "Notifications" of an app's row: the app's three choices, the same setting as in its header (contract §25). */
    const buildAppNotifItem = (authToken: string, installId: string, own: 'all' | 'direct' | 'none'): ContextMenuItem => {
        const pick = (l: 'all' | 'direct' | 'none') => () => setNotifyLevel(authToken, installId, l);
        return {
            icon: <Bell />,
            label: i18n.t('Notifications'),
            onSelect: () => {},
            flyoutWidth: 'auto',
            submenu: [
                { icon: <Bell />, label: i18n.t('All'), checked: own === 'all', onSelect: pick('all') },
                { icon: <BellDot />, label: i18n.t('Only for me'), checked: own === 'direct', onSelect: pick('direct') },
                { icon: <BellOff />, label: i18n.t('None'), checked: own === 'none', onSelect: pick('none') },
            ],
        };
    };
    /**
     * "Create Channel Below" / "Add Divider Below" an item (`after` = its key),
     * in its own container. On a category header these sit next to "... Here"
     * (inside it): Here = in the category, Below = under it, in no category.
     */
    const buildCreateBelowItems = (container: string | null, after: string): ContextMenuItem[] => {
        const placement: Placement = { container, after };
        return [
            {
                icon: <Plus />, label: i18n.t('Create Channel Below'),
                onSelect: () => setChannelDialog({ mode: 'create', defaultCategoryId: container, defaultKind: 'text', placement }),
            },
            {
                icon: <Volume2 />, label: i18n.t('Create Call Below'),
                onSelect: () => setChannelDialog({ mode: 'create', defaultCategoryId: container, defaultKind: 'huddle', placement }),
            },
            {
                icon: <Minus />, label: i18n.t('Add Divider Below'),
                onSelect: () => setDividerDialog({ mode: 'create', container, placement }),
            },
        ];
    };

    const buildChannelMenu = (ch: ChannelInfo): ContextMenuItem[] => {
        // An app channel has no unread state or notification level of its own. Its settings are the app's: App settings
        // (Overview, Permissions like a channel, the app's own Settings), for whoever may change any of them. The API
        // checks each change again; a member who may manage only this one app is known from its loaded view.
        if (isAppChannel(ch)) {
            const installId = ch.miniapp_install_id ?? null;
            const mayOpenSettings = !!installId && (canManage || canManageApplications(myPermissions)
                || (!!userId && userId === server.owner_user_id) || peekInstall(installId)?.me.can_manage === true);
            const lit = ((unreadCounts?.[ch.channel_id] ?? 0) + (mentionCounts?.[ch.channel_id] ?? 0)) > 0;
            const level = installId && (ch as AppChannelRowData).miniapp_notify ? notifyLevelOf?.(installId) : undefined;
            return [
                ...(mayOpenSettings ? [
                    {
                        icon: <SlidersHorizontal />, label: i18n.t('App Settings'),
                        onSelect: () => setAppDialog({ installId: installId!, categoryId: ch.parent_category_id ?? null }),
                    },
                    { divider: true as const },
                ] : []),
                ...(onMarkChannelRead ? [{
                    icon: <CheckCheck />, label: i18n.t('Mark as Read'),
                    disabled: !lit,
                    onSelect: () => onMarkChannelRead(ch.channel_id),
                }] : []),
                ...(level && token ? [buildAppNotifItem(token, installId!, level)] : []),
                ...(installId ? [{ icon: <Flag />, label: i18n.t('Report this app'), onSelect: () => openAppReport(installId, ch.name) }] : []),
                ...buildMuteItems(mute, ch.channel_id, 'Channel'),
                {
                    icon: <LinkIcon />, label: i18n.t('Copy Channel ID'),
                    onSelect: () => writeToClipboard(ch.channel_id).catch(() => toast.push({ kind: 'error', message: i18n.t('Could not copy — try selecting and copying manually.') })),
                },
            ];
        }
        const call = isCall(ch);
        const callItems = call ? callsActions?.channelMenuItems(ch) ?? [] : [];
        const hasUnread = ((unreadCounts?.[ch.channel_id] ?? 0) + (mentionCounts?.[ch.channel_id] ?? 0)) > 0;
        return [
            ...callItems,
            ...(callItems.length ? [{ divider: true as const }] : []),
            ...(onMarkChannelRead && !call ? [{
                icon: <CheckCheck />, label: i18n.t('Mark as Read'),
                disabled: !hasUnread,
                onSelect: () => onMarkChannelRead(ch.channel_id),
            }] : []),
            ...(onSetChannelNotif && ch.kind === 'text' ? [buildChannelNotifItem(ch.channel_id)] : []),
            ...buildMuteItems(mute, ch.channel_id, 'Channel'),
            {
                icon: <LinkIcon />, label: i18n.t('Copy Channel ID'),
                onSelect: () => writeToClipboard(ch.channel_id).catch(() => toast.push({ kind: 'error', message: i18n.t('Could not copy — try selecting and copying manually.') })),
            },
            ...(canManage ? [
                { divider: true as const },
                ...(isPending(ch) ? [] : buildCreateBelowItems(ch.parent_category_id ?? null, `ch:${ch.channel_id}`)),
                {
                    icon: <Pencil />, label: call ? i18n.t('Edit Calls channel') : i18n.t('Edit Channel'),
                    onSelect: () => setChannelDialog({ mode: 'edit', channel: ch }),
                },
                ...(onDeleteChannelApi ? [{
                    icon: <Trash2 />, label: call ? i18n.t('Delete Calls channel') : i18n.t('Delete Channel'), danger: true,
                    onSelect: () => setPendingConfirm({
                        title: call ? i18n.t('Delete "{hName}"?', { hName: ch.name }) : i18n.t('Delete "#{chName}"?', { chName: ch.name }),
                        message: i18n.t('This channel will be permanently removed.'),
                        confirmLabel: i18n.t('Delete'),
                        onConfirm: () => { void deleteChannelOptimistic(ch); },
                    }),
                }] : []),
            ] : []),
        ];
    };

    const deleteCategoryNow = (cat: CategoryInfo) => {
        if (!onDeleteCategoryApi) return;
        void onDeleteCategoryApi(cat)
            .then(() => onChannelsChanged?.())
            .catch(e => {
                console.error('[ServerChannelList] delete category:', e);
                toast.push({ kind: 'error', message: errMsg(e) ?? i18n.t('Couldn\'t delete ‘{catName}’.', { catName: cat.name }) });
            });
    };

    /** The whole subtree in ONE request - never channel by channel. A refusal
     *  (someone else's channel inside, or the contents changed) shows the
     *  server's message; nothing was deleted then. */
    const deleteCategoryWithContentsNow = (cat: CategoryInfo, contents: CategoryContents) => {
        if (!onDeleteCategoryWithContentsApi) return;
        void onDeleteCategoryWithContentsApi(cat, expectedCounts(contents))
            .then(() => onChannelsChanged?.())
            .catch(e => {
                console.error('[ServerChannelList] delete category with contents:', e);
                toast.push({ kind: 'error', message: errMsg(e) ?? i18n.t('Couldn\'t delete ‘{catName}’.', { catName: cat.name }) });
                onChannelsChanged?.();
            });
    };

    /**
     * Open the delete confirm for a category. A top-level category that still
     * holds sub-categories is checked first: if it is PRIVATE the server would
     * refuse (409), so the dialog says why with Delete disabled and the way
     * out (categoryDelete.ts). If its overrides cannot be read, the normal
     * confirm opens and the server's message is shown if it refuses.
     */
    const requestDeleteCategory = async (cat: CategoryInfo) => {
        const isSub = !!cat.parent_category_id && !topLevelIds.has(cat.category_id);
        const hasSubcategories = !isSub && localCategoriesRef.current.some(c => c.parent_category_id === cat.category_id);
        let isPrivate: boolean | null = null;
        if (hasSubcategories && token) {
            try {
                const [roles, overrides] = await Promise.all([
                    axios.get(apiUrl`/servers/${server.server_id}/roles`, auth),
                    axios.get(apiUrl`/servers/${server.server_id}/categories/${cat.category_id}/overrides`, auth),
                ]);
                isPrivate = categoryRestrictsView(
                    ((roles.data ?? []) as Parameters<typeof roleFromWire>[0][]).map(roleFromWire),
                    ((overrides.data ?? []) as Parameters<typeof overrideFromWire>[0][]).map(overrideFromWire),
                );
            } catch { isPrivate = null; }
        }
        const confirm = categoryDeleteConfirm({
            name: cat.name, isSub, parentName: categoryName(cat.parent_category_id), hasSubcategories, isPrivate,
        });
        if (onDeleteCategoryWithContentsApi) {
            // Two choices: contents move up a level, or go with it.
            const contents = categoryContents(cat.category_id, {
                categories: localCategoriesRef.current, channels: localChannelsRef.current, dividers: localDividersRef.current,
            });
            setCategoryDelete({ cat, isSub, only: confirm, contents });
            return;
        }
        setPendingConfirm({
            ...confirm,
            confirmLabel: i18n.t('Delete'),
            onConfirm: () => { if (!confirm.confirmDisabled) deleteCategoryNow(cat); },
        });
    };

    // Every item here is a MANAGE_CHANNELS-gated action (create/edit/delete),
    // so the whole menu is empty for a member who lacks it — the server
    // still refuses these calls independently; this is UX only. "Create
    // Channel Here" used to sit outside the canManage check (only Edit/Delete
    // were gated), so any member could right-click a category header and see
    // the option, even though POST /channels would 403.
    /** Every channel under a category (its sub-categories' too) or a sub-category. */
    const channelsUnder = (categoryId: string): ChannelInfo[] => {
        const top = tree.categories.find(c => c.category.category_id === categoryId);
        if (top) return channelsIn(top.items);
        const sub = tree.categories.flatMap(c => c.items).find((i): i is TreeSub => i.kind === 'subcategory' && i.id === categoryId);
        return sub ? channelsIn(sub.items) : [];
    };

    /**
     * One menu for categories AND sub-categories, so they cannot drift apart.
     * The only difference is by design: a sub-category cannot hold
     * sub-categories (one level). No "Move to top level" and no separate "Edit
     * Permissions" (owner, 2026-11-16): Edit has a Permissions tab and its
     * "Sits in" picker moves a sub-category. Mark as
     * Read and Copy ID are for every member; the rest needs MANAGE_CHANNELS
     * (UX only - the server re-checks every write).
     */
    const buildCategoryMenu = (cat: CategoryInfo): ContextMenuItem[] => {
        const isSub = !!cat.parent_category_id && !topLevelIds.has(cat.category_id);
        const inside = textIn(channelsUnder(cat.category_id));
        const hasUnread = inside.some(ch => ((unreadCounts?.[ch.channel_id] ?? 0) + (mentionCounts?.[ch.channel_id] ?? 0)) > 0);
        const noun = isSub ? i18n.t('Sub-category') : i18n.t('Category');
        return [
            ...(onMarkChannelRead ? [{
                icon: <CheckCheck />, label: i18n.t('Mark as Read'),
                disabled: !hasUnread,
                onSelect: () => { for (const ch of inside) onMarkChannelRead(ch.channel_id); },
            }] : []),
            ...buildMuteItems(mute, cat.category_id, isSub ? 'Sub-category' : 'Category'),
            ...(canManage ? [
                ...(onMarkChannelRead ? [{ divider: true as const }] : []),
                {
                    icon: <Plus />, label: i18n.t('Create Channel Here'),
                    onSelect: () => setChannelDialog({ mode: 'create', defaultCategoryId: cat.category_id, defaultKind: 'text' }),
                },
                {
                    icon: <Volume2 />, label: i18n.t('Create Call Here'),
                    onSelect: () => setChannelDialog({ mode: 'create', defaultCategoryId: cat.category_id, defaultKind: 'huddle' }),
                },
                ...(!isSub ? [{
                    icon: <CornerDownRight />, label: i18n.t('Create Sub-category Here'),
                    onSelect: () => setCategoryDialog({ mode: 'create', parentCategoryId: cat.category_id }),
                }] : []),
                {
                    icon: <Minus />, label: i18n.t('Add Divider Here'),
                    onSelect: () => setDividerDialog({ mode: 'create', container: cat.category_id }),
                },
                // Outside the category, straight below it (top-level categories only:
                // below a sub-category is still inside its parent; the last channel's
                // "Create Channel Below" covers that).
                ...(!isSub ? [{ divider: true as const }, ...buildCreateBelowItems(null, `cat:${cat.category_id}`)] : []),
                { divider: true as const },
                {
                    icon: <Pencil />, label: i18n.t('Edit {noun}', { noun }),
                    onSelect: () => setCategoryDialog({ mode: 'edit', category: cat }),
                },
            ] : []),
            { divider: true as const },
            {
                icon: <LinkIcon />, label: i18n.t('Copy {noun} ID', { noun }),
                onSelect: () => writeToClipboard(cat.category_id).catch(() => toast.push({ kind: 'error', message: i18n.t('Could not copy — try selecting and copying manually.') })),
            },
            ...(canManage && onDeleteCategoryApi ? [{
                icon: <Trash2 />, label: i18n.t('Delete {noun}', { noun }), danger: true,
                onSelect: () => { void requestDeleteCategory(cat); },
            }] : []),
        ];
    };

    /**
     * The header "+" menu (managers). A top-level category can hold channels,
     * calls, dividers and sub-categories; a sub-category all but the last
     * (one nesting level). Each option preselects this category as the parent.
     * Sub-categories are offered ONLY from here and the category's own menu,
     * never from blank space.
     */
    const buildAddMenu = (cat: CategoryInfo): ContextMenuItem[] => {
        const isSub = !!cat.parent_category_id && !topLevelIds.has(cat.category_id);
        return [
            {
                icon: <Plus />, label: i18n.t('Create Channel'),
                onSelect: () => setChannelDialog({ mode: 'create', defaultCategoryId: cat.category_id, defaultKind: 'text' }),
            },
            {
                icon: <Volume2 />, label: i18n.t('Create Call'),
                onSelect: () => setChannelDialog({ mode: 'create', defaultCategoryId: cat.category_id, defaultKind: 'huddle' }),
            },
            {
                icon: <Minus />, label: i18n.t('Add Divider'),
                onSelect: () => setDividerDialog({ mode: 'create', container: cat.category_id }),
            },
            ...(!isSub ? [{
                icon: <CornerDownRight />, label: i18n.t('Create Sub-category'),
                onSelect: () => setCategoryDialog({ mode: 'create', parentCategoryId: cat.category_id }),
            }] : []),
        ];
    };

    const buildDividerMenu = (d: DividerInfo): ContextMenuItem[] => (canManage && !d.divider_id.startsWith('pending:') ? [
        ...buildCreateBelowItems(d.parent_category_id ?? null, `div:${d.divider_id}`),
        { divider: true as const },
        { icon: <Pencil />, label: i18n.t('Edit Divider'), onSelect: () => setDividerDialog({ mode: 'edit', divider: d }) },
        {
            icon: <Trash2 />, label: i18n.t('Delete Divider'), danger: true,
            onSelect: () => setPendingConfirm({
                title: d.label ? i18n.t('Delete the "{dLabel}" divider?', { dLabel: d.label }) : i18n.t('Delete this divider?'),
                message: i18n.t('Only the divider goes; channels stay where they are.'),
                confirmLabel: i18n.t('Delete'),
                onConfirm: () => deleteDivider(d),
            }),
        },
    ] : []);

    // ── Render helpers ───────────────────────────────────────────────────
    // Menu vocabulary (selm/ctxm): active rows glow lume, hover is a faint
    // lume wash — not the flat raise box.
    // An app open in this server (miniapps/stage.ts): its row is the highlighted one while it fills the chat pane,
    // and a channel's row only while that channel's chat is on screen (in the chat pane, or beside the app).
    const stageHere = miniappsUi.stage && miniappsUi.stage.serverId === server.server_id ? miniappsUi.stage : null;
    const channelRowCls = (channelId: string, on = shownChannelId === channelId) =>
        `group flex items-center gap-2 px-2 py-1.5 rounded-[9px] cursor-pointer transition-all text-sm select-none relative ${
            on
                ? 'bg-cl-lume/10 text-cl-lume-text font-semibold cl-row-active'
                : 'text-cl-muted font-medium hover:text-cl-text hover:bg-cl-lume/[0.06]'
        }`;

    /** A row's unread mark, for text channels and app channels alike (channelBadgeKind says which). */
    const unreadMark = (badge: UnreadKind | null, unread: number, mentions: number) => (
        <>
            {/* @mention badge — always shown regardless of mute */}
            {badge === 'mention' && (
                <span className="ml-auto min-w-[16px] h-4 px-0.5 rounded-full bg-cl-flash text-cl-text text-[9px] font-bold flex items-center justify-center group-hover:opacity-0 transition-opacity shrink-0">
                    {mentions > 99 ? '99+' : mentions}
                </span>
            )}
            {/* Unread badge — only when not muted and no mention badge */}
            {/* @mentions-only draws a plain grey dot, no number: there is
                something new, but the user asked not to be pinged for it.
                Same treatment as the rail (components/RailBadge.tsx). */}
            {(badge === 'quiet' || badge === 'unread') && (badge === 'quiet' ? (
                <span
                    role="img"
                    aria-label={i18n.t('Unread')}
                    className="ml-auto mr-1 w-2 h-2 rounded-full bg-cl-faint group-hover:opacity-0 transition-opacity shrink-0"
                />
            ) : (
                <span
                    className="ml-auto w-4 h-4 rounded-full bg-cl-lume text-[9px] font-bold flex items-center justify-center group-hover:opacity-0 transition-opacity shrink-0"
                    style={{ color: 'var(--cl-on-lume)' }}
                >
                    {unread > 99 ? '99+' : unread}
                </span>
            ))}
        </>
    );

    const renderChannelRow = (ch: ChannelInfo) => {
        const isMuted = mutedSet.has(ch.channel_id);
        const channelMode = channelNotifPrefs?.[ch.channel_id];
        const isChannelMuted = (channelMode ?? serverNotifMode) === 'none' || isMuted;
        const unread = unreadCounts?.[ch.channel_id] ?? 0;
        const mentions = mentionCounts?.[ch.channel_id] ?? 0;
        // One rule for the badge AND the off-screen pill (offscreenUnread.ts):
        //  - 'mention': the red badge, always, regardless of mute;
        //  - 'unread':  the counted lume badge — not when muted;
        //  - 'quiet':   the plain grey dot, no number, for a channel whose
        //               level (its own, else the server's) is
        //               "@mentions only" and that is NOT muted: "there is something
        //               new here" without claiming it wants attention. Same
        //               treatment as the rail (components/RailBadge.tsx);
        //  - null:      nothing (the open channel, or muted with no mention).
        const badge = channelBadgeKind({
            unread, mentions, serverNotifMode, channelNotifMode: channelMode, channelMuted: isMuted, active: shownChannelId === ch.channel_id || openAppChannelId === ch.channel_id,
        });
        if (isAppChannel(ch)) {
            return (
                <AppChannelRow key={ch.channel_id}
                    token={token}
                    ch={ch as AppChannelRowData}
                    className={channelRowCls(ch.channel_id, stageHere?.installId === ch.miniapp_install_id)}
                    onContextMenu={(e) => ctx.open(e, buildChannelMenu(ch), ch.name)}
                    mark={badge ? unreadMark(badge, unread, mentions) : null}
                    markLabel={badge === 'mention' ? i18n.t('{count, plural, one {# mention} other {# mentions}}', { count: mentions }) : badge ? i18n.t('Unread') : undefined}
                    muted={isMuted ? <MutedGlyph size={12} /> : null}
                    dimmed={isChannelMuted}
                    unreadAnchor={badge ? channelKey(ch.channel_id) : undefined}
                />
            );
        }
        if (isPending(ch)) {
            // Created locally, not acknowledged yet: visible but inert.
            return (
                <div
                    key={ch.channel_id}
                    aria-busy="true"
                    className="flex items-center gap-2 px-2 py-1.5 rounded-[9px] text-sm select-none text-cl-muted font-medium opacity-60 motion-safe:animate-pulse"
                    title={i18n.t('Creating channel...')}
                >
                    {ch.icon_name ? (
                        <ChannelIconRenderer name={ch.icon_name} size={16} className="shrink-0 text-cl-faint" />
                    ) : isCall(ch) ? (
                        <Volume2 size={16} className="shrink-0 text-cl-faint" />
                    ) : (
                        <Hash size={16} className="shrink-0 text-cl-faint" />
                    )}
                    <span className="truncate flex-1">{ch.name}</span>
                </div>
            );
        }
        return (
            <div
                key={ch.channel_id}
                /* Target for a clicked #channel link (utils/channelRefs.revealChannelRow). */
                data-channel-id={ch.channel_id}
                onClick={() => { onSelectChannel(ch); rememberChannel(server.server_id, ch.channel_id); if (stageHere) miniappsStore.showCompanion(server.server_id); }}
                // With an app open, a click puts this chat beside it (owner 2026-12-12, miniapps/stage.ts). The app
                // closes only with a click on its own row or its X (owner 2026-12-13).
                // Rest the pointer on a restricted channel and its member-sidebar
                // viewer set is fetched before the click (utils/channelViewerCache).
                onMouseEnter={() => hoverPrefetchChannelViewers(ch, token)}
                onMouseLeave={cancelHoverPrefetch}
                onContextMenu={(e) => ctx.open(e, buildChannelMenu(ch), `${ch.icon_emoji ?? '#'} ${ch.name}`)}
                className={channelRowCls(ch.channel_id)}
                title={ch.topic ?? ch.name}
                data-unread-anchor={badge ? channelKey(ch.channel_id) : undefined}
            >
                {ch.icon_name ? (
                    <ChannelIconRenderer
                        name={ch.icon_name}
                        size={16}
                        className={`shrink-0 ${shownChannelId === ch.channel_id ? 'text-cl-lume-text' : 'text-cl-faint group-hover:text-cl-muted'}`}
                    />
                ) : ch.icon_emoji ? (
                    <span className="shrink-0 text-[15px] leading-none w-4 text-center">{ch.icon_emoji}</span>
                ) : (
                    <Hash
                        size={16}
                        className={`shrink-0 ${shownChannelId === ch.channel_id ? 'text-cl-lume-text' : 'text-cl-faint group-hover:text-cl-muted'}`}
                    />
                )}
                <span className={`truncate flex-1 ${isChannelMuted ? 'opacity-50' : ''}`}>{ch.name}</span>
                {ch.age_restricted && (
                    <span role="img" aria-label={i18n.t('Age-restricted channel')} title={i18n.t('Age-restricted (18+)')} className="shrink-0 text-cl-glow-text/80" data-testid="age-restricted-icon">
                        <ShieldAlert size={12} aria-hidden="true" />
                    </span>
                )}
                {isMuted && <MutedGlyph size={12} />}
                {unreadMark(badge, unread, mentions)}
            </div>
        );
    };

    const renderDividerRow = (d: DividerInfo) => {
        const pending = d.divider_id.startsWith('pending:');
        const menu = buildDividerMenu(d);
        const confirmDelete = () => setPendingConfirm({
            title: d.label ? i18n.t('Delete the "{dLabel}" divider?', { dLabel: d.label }) : i18n.t('Delete this divider?'),
            message: i18n.t('Only the divider goes; channels stay where they are.'),
            confirmLabel: i18n.t('Delete'),
            onConfirm: () => deleteDivider(d),
        });
        return (
            <DividerHitArea
                divider={d}
                interactive={canManage}
                pending={pending}
                ariaLabel={dividerAriaLabel(d)}
                tabIndex={canManage && !pending ? 0 : undefined}
                onContextMenu={menu.length ? (e) => ctx.open(e, menu, d.label ? `Divider · ${d.label}` : 'Divider') : undefined}
                onDoubleClick={canManage && !pending ? () => setDividerDialog({ mode: 'edit', divider: d }) : undefined}
                onKeyDown={canManage && !pending ? (e) => {
                    if (e.key === 'Enter') { e.preventDefault(); setDividerDialog({ mode: 'edit', divider: d }); }
                    else if (e.key === 'Delete' || e.key === 'Backspace') { e.preventDefault(); confirmDelete(); }
                    else if (isMenuKey(e)) { e.preventDefault(); ctx.open(anchorOf(e.currentTarget), menu, 'Divider'); }
                } : undefined}
            />
        );
    };

    /** A call with the people in it. `handle` = the list's drag handle (its line only: the names under it are people). */
    const renderCallRow = (ch: ChannelInfo, handle?: { ref: (el: HTMLElement | null) => void; props: React.HTMLAttributes<HTMLElement> }) => (
        <CallChannelRow
            key={ch.channel_id}
            ch={ch}
            className={channelRowCls(ch.channel_id, false)}
            muted={mutedSet.has(ch.channel_id)}
            onMenu={(at) => ctx.open(at, buildChannelMenu(ch), ch.name)}
            handleRef={handle?.ref}
            handleProps={handle?.props}
        />
    );

    /** What a folded category keeps showing of its calls: how many run, and MY call's row. */
    const foldedCallsOf = (items: TreeItem[]) => {
        const inside = channelsIn(items).filter(isCall);
        const { live, mine } = foldedCalls(inside.map(c => c.channel_id), callSums);
        return { live, mine: inside.filter(c => mine.includes(c.channel_id)) };
    };

    const renderLeaf = (leaf: TreeLeaf, containerKeys: string[]) => {
        if (leaf.kind === 'divider' && !visibleDividers.shown.has(leaf.id)) return null;
        const pending = leaf.id.startsWith('pending:');
        if (leaf.kind === 'channel' && isCall(leaf.channel) && !pending) {
            return (
                <SortableSection
                    key={leaf.key}
                    id={leaf.key}
                    disabled={!canManage}
                    isDragging={activeId === leaf.key}
                    dropLine={getDropLine(leaf.key, containerKeys)}
                    dropRefused={overRefused && overId === leaf.key}
                    dropLabel={dropLabel}
                >
                    {(ref, props) => renderCallRow(leaf.channel, canManage ? { ref, props } : undefined)}
                </SortableSection>
            );
        }
        return (
            <SortableLeaf
                key={leaf.key}
                id={leaf.key}
                disabled={!canManage || pending}
                isDragging={activeId === leaf.key}
                dropLine={getDropLine(leaf.key, containerKeys)}
                dropRefused={overRefused && overId === leaf.key}
                dropLabel={dropLabel}
            >
                {leaf.kind === 'channel' ? renderChannelRow(leaf.channel) : renderDividerRow(leaf.divider)}
            </SortableLeaf>
        );
    };

    const renderSub = (sub: TreeSub, containerKeys: string[]) => {
        const collapsed = !!collapsedCats[sub.id];
        const cat = sub.category;
        const rolled = collapsed ? subUnread(sub) : null;
        const calls = collapsed ? foldedCallsOf(sub.items) : null;
        const dropInto = !!activeId && overId === sub.key && !activeId.startsWith('sub:');
        const keys = sub.items.map(i => i.key);
        const menuTitle = cat.name;
        return (
            <SortableSection
                key={sub.key}
                id={sub.key}
                disabled={!canManage}
                isDragging={activeId === sub.key}
                dropLine={getDropLine(sub.key, containerKeys)}
                dropLabel={dropLabel}
            >
                {(setHeaderRef, headerDragProps) => (
                    // Indented with a guide line (concept): consecutive blocks
                    // join into one continuous rule.
                    <div className="ml-2.5 pl-2.5 border-l border-solid border-cl-border" data-subcategory-id={sub.id}>
                        <div
                            ref={canManage ? setHeaderRef : undefined}
                            {...(canManage ? headerDragProps : {})}
                            role="button"
                            tabIndex={0}
                            aria-expanded={!collapsed}
                            aria-label={`${cat.name}, sub-category${rolled ? (rolled.kind === 'mention' ? `, ${rolled.count} mentions` : ', unread') : ''}`}
                            className={`group flex items-center gap-1.5 w-full px-2 py-[2px] mt-1.5 ${canManage ? 'min-h-[26px]' : 'min-h-[23px]'} rounded-md relative transition-colors outline-none focus-visible:ring-1 focus-visible:ring-cl-lume/60 ${
                                dropInto ? 'bg-cl-lume/10 ring-1 ring-cl-lume/30' : 'hover:bg-cl-raise/40'
                            } ${canManage ? 'cursor-grab active:cursor-grabbing select-none touch-none' : 'cursor-pointer'}`}
                            data-unread-anchor={collapsed && unreadModel.has(categoryKey(sub.id)) ? categoryKey(sub.id) : undefined}
                            onContextMenu={(e) => {
                                e.stopPropagation();
                                ctx.open(e, buildCategoryMenu(cat), menuTitle);
                            }}
                            onClick={() => toggleCategory(sub.id)}
                            onKeyDown={(e) => {
                                // Keys pressed on the header's own buttons ("+", "...") belong to them.
                                if (e.target !== e.currentTarget) return;
                                if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggleCategory(sub.id); }
                                else if (e.key === 'ArrowRight' && collapsed) { e.preventDefault(); toggleCategory(sub.id); }
                                else if (e.key === 'ArrowLeft' && !collapsed) { e.preventDefault(); toggleCategory(sub.id); }
                                else if (isMenuKey(e)) { e.preventDefault(); ctx.open(anchorOf(e.currentTarget), buildCategoryMenu(cat), menuTitle); }
                            }}
                        >
                            <span className="shrink-0 text-cl-faint group-hover:text-cl-text transition-colors w-3 h-3 flex items-center justify-center">
                                {collapsed ? <ChevronRight size={12} /> : <ChevronDown size={12} />}
                            </span>
                            {/* No icon picked = the default the create/edit dialog shows
                                (CornerDownRight). The sidebar used to draw nothing, so the
                                default "wasn't applied" (owner, 2026-11-16). */}
                            {cat.icon_name ? (
                                <ChannelIconRenderer
                                    name={cat.icon_name}
                                    size={13}
                                    className="shrink-0 block text-cl-faint group-hover:text-cl-muted transition-colors"
                                />
                            ) : (
                                <CornerDownRight
                                    size={13}
                                    aria-hidden="true"
                                    data-testid="subcat-default-icon"
                                    className="shrink-0 block text-cl-faint group-hover:text-cl-muted transition-colors"
                                />
                            )}
                            <span
                                data-testid="subcat-label"
                                className={`truncate text-[13px] leading-none font-normal transition-colors ${collapsed ? 'text-cl-faint' : 'text-cl-muted'} group-hover:text-cl-text`}
                            >
                                {cat.name}
                            </span>
                            {rolled && (
                                <span
                                    aria-hidden="true"
                                    className={`shrink-0 ml-1 w-[7px] h-[7px] rounded-full ${rolled.kind === 'mention' ? 'bg-cl-flash' : rolled.kind === 'unread' ? 'bg-cl-lume' : 'bg-cl-faint'}`}
                                />
                            )}
                            <span className="flex-1" />
                            {calls && <FoldedCallsMark live={calls.live} />}
                            {rolled && rolled.count > 0 && (
                                <span
                                    aria-hidden="true"
                                    className="shrink-0 text-[10px] text-cl-faint group-hover:opacity-0 transition-opacity"
                                    style={{ fontFamily: 'var(--cl-font-mono)' }}
                                >
                                    {rolled.count > 99 ? '99+' : rolled.count}
                                </span>
                            )}
                            {canManage && (
                                <HoverActions
                                    // Out of the layout until hover / focus (categoryHeadingStyle.ts).
                                    className={CATEGORY_HEADER_ACTIONS_CLASS}
                                    actions={[
                                        {
                                            icon: <Plus />, label: i18n.t('Add to this sub-category'),
                                            onClick: (e: React.MouseEvent) => ctx.open(buttonAnchor(e.currentTarget as HTMLElement), buildAddMenu(cat), cat.name),
                                        },
                                        {
                                            icon: <MoreVertical />, label: i18n.t('Sub-category options'),
                                            onClick: (e: React.MouseEvent) => { e.stopPropagation(); ctx.open(e, buildCategoryMenu(cat), menuTitle); },
                                        },
                                    ]}
                                />
                            )}
                        </div>
                        {!collapsed && (
                            <SortableContext items={keys} strategy={verticalListSortingStrategy}>
                                {sub.items.map(leaf => renderLeaf(leaf, keys))}
                            </SortableContext>
                        )}
                        {calls?.mine.map(ch => renderCallRow(ch))}
                    </div>
                )}
            </SortableSection>
        );
    };

    const renderItem = (item: TreeItem, containerKeys: string[]) =>
        (item.kind === 'subcategory' ? renderSub(item, containerKeys) : renderLeaf(item, containerKeys));

    // ── Active drag overlay (ghost item) ─────────────────────────────────
    const activeParsed = activeId ? parseItemKey(activeId) : null;
    const activeChannel = activeParsed?.kind === 'channel'
        ? localChannels.find(c => c.channel_id === activeParsed.id) ?? null
        : null;
    const activeDivider = activeParsed?.kind === 'divider'
        ? localDividers.find(d => d.divider_id === activeParsed.id) ?? null
        : null;
    const activeCat = activeId?.startsWith('cat:')
        ? localCategories.find(c => c.category_id === activeId.slice(4)) ?? null
        : activeParsed?.kind === 'subcategory'
            ? localCategories.find(c => c.category_id === activeParsed.id) ?? null
            : null;

    const hasBanner = !!(server.banner_attachment && server.banner_key_b64 && server.banner_nonce_b64);
    if (loading && channels.length === 0 && categories.length === 0) {
        // The banner is drawn WHILE the channels load (owner 2026-12-14: a first visit to a server felt slow, mostly the
        // banner): its image is read from the warm cache or starts loading now, in parallel with the channel request,
        // instead of starting only after the list lands. Same box as the masthead below, so nothing shifts when it swaps.
        return (
            <div className="flex flex-col h-full w-full overflow-hidden min-w-0">
                {hasBanner && (
                    <div className="shrink-0 w-full" data-testid="server-masthead-loading">
                        <div className="relative w-full overflow-hidden srv-banner-fade" style={{ aspectRatio: '5 / 2', minHeight: 72 }}>
                            <ServerIcon serverId={server.server_id} name={server.name} attachmentId={server.banner_attachment}
                                keyB64={server.banner_key_b64} nonceB64={server.banner_nonce_b64} token={token}
                                banner
                                animate
                                className="w-full h-full object-cover" />
                        </div>
                        <h2 className="m-0 px-3 pt-2 pb-2 text-[18px] font-semibold leading-tight truncate" style={{ fontFamily: 'var(--cl-font-display)', color: 'var(--cl-text)' }}>{server.name}</h2>
                    </div>
                )}
                <div className="flex-1 flex items-center justify-center" role="status" aria-label={i18n.t('Loading channels')}>
                    <div className="w-5 h-5 border-2 border-white/20 border-t-cl-lume rounded-full animate-spin" />
                </div>
            </div>
        );
    }

    const isEmpty = channels.length === 0 && categories.length === 0 && localDividers.length === 0;
    const topLevelKeys = [
        ...tree.top.map(i => i.key),
        ...tree.categories.flatMap(c => [`cat:${c.category.category_id}`, ...c.after.map(i => i.key)]),
    ];
    const editingCategory = categoryDialog?.mode === 'edit' ? categoryDialog.category : null;

    // The masthead's name row: the server menu's button (the NAME) and the Moderation shield. Under the banner on a banner server, over
    // the identity strip's lower edge otherwise.
    const titleRowContent = (
        <>
            {/* The server menu (UX round 2026-12-02): the NAME opens everything about this server that is yours. */}
            <h2 className="flex-1 min-w-0 m-0 leading-tight">
                <button
                    ref={serverMenuBtnRef}
                    type="button"
                    className="srv-menu-trigger"
                    aria-haspopup="menu"
                    aria-expanded={serverMenu.isOpen}
                    data-testid="server-menu-open"
                    title={server.name}
                    aria-label={i18n.t('{serverName}, server menu', { serverName: server.name })}
                    onClick={(e) => (serverMenu.isOpen ? serverMenu.close() : openServerMenu(e.currentTarget))}
                    style={{ fontFamily: 'var(--cl-font-display)', textShadow: 'var(--cl-title-halo, 0 1px 10px rgb(var(--cl-shade-rgb) / 0.7))' }}
                >
                    <span className="srv-menu-name">{server.name}</span>
                    <ChevronDown size={16} aria-hidden="true" className="srv-menu-chev" data-open={serverMenu.isOpen || undefined} />
                </button>
            </h2>
            <div className="flex items-center gap-0.5 shrink-0">
                {onOpenModInbox && (
                    <button
                        type="button"
                        className={`msgbar-btn mi-shield${serverLockdown.on ? ' is-lockdown-ring' : ''}`}
                        title={shieldTitle(serverLockdown.on)}
                        aria-label={shieldLabel(modInboxCount, serverLockdown.on)}
                        data-testid="mod-inbox-open"
                        data-lockdown={serverLockdown.on ? 'on' : undefined}
                        onClick={onOpenModInbox}
                    >
                        <ShieldAlert size={15} />
                        {modInboxCount > 0 && <span className="mi-shield-badge" aria-hidden="true">{badgeText(modInboxCount)}</span>}
                    </button>
                )}
            </div>
        </>
    );

    return (
        <div className="flex flex-col h-full w-full overflow-hidden min-w-0">
            {/* ── Masthead — the server's flag. Banner servers fly their photo with the name row under it; bannerless ones get the
                   identity strip with the name row over its lower edge. ── */}
            {hasBanner ? (
                // A banner server: the picture on its own, whole (cropped to 2.5:1 when the owner set it, height following the width), and
                // the name row UNDER it. Nothing is laid over the picture: at 1000 wide the banner is ~79 px tall and the name on top of it
                // hid whatever the owner put in the picture (owner, after-gallery 2026-12-03).
                <div className="shrink-0 w-full" data-testid="server-masthead">
                    {/* srv-banner-fade: the picture's bottom 30% fades out into the name row (owner 2026-12-07: the fade back, less drawn out). */}
                    <div className="relative w-full overflow-hidden srv-banner-fade" data-testid="server-banner" style={{ aspectRatio: '5 / 2', minHeight: 72 }}>
                        <ServerIcon
                            serverId={server.server_id}
                            name={server.name}
                            attachmentId={server.banner_attachment}
                            keyB64={server.banner_key_b64}
                            nonceB64={server.banner_nonce_b64}
                            token={token}
                            banner
                            className="w-full h-full object-cover"
                            animate
                        />
                    </div>
                    <div className="flex items-end justify-between px-3 pt-2 pb-2 gap-1.5" data-testid="server-title-row">
                        {titleRowContent}
                    </div>
                </div>
            ) : (
                // A bannerless server: the lume-glow + watermark identity strip (same placeholder language as the DM context card), with
                // the name row over its lower edge. Actions are QUIET flat icons (msgbar vocabulary), not solid kit capsules.
                <div className="relative shrink-0 w-full overflow-hidden h-[92px]" data-testid="server-masthead">
                    <div
                        className="absolute inset-0 flex items-center justify-center"
                        style={{ background: 'radial-gradient(150px 100px at 50% 135%, var(--cl-lume-tint), transparent 72%), var(--cl-sink)' }}
                    >
                        <img src={cipherlineMark} alt="" width={34} style={{ opacity: 0.14, marginBottom: 18 }} />
                    </div>
                    {/* Gradient so the title blends naturally into the list below */}
                    <div className="absolute inset-x-0 bottom-0 h-14 bg-gradient-to-t from-cl-deep via-cl-deep/70 to-transparent pointer-events-none" />
                    <div className="absolute inset-x-0 bottom-0 flex items-end justify-between px-3 pb-2 gap-1.5" data-testid="server-title-row">
                        {titleRowContent}
                    </div>
                </div>
            )}

            <DndContext
                sensors={sensors}
                // dnd-kit's own recommendation for sortable lists. The default
                // `rectIntersection` requires the dragged rect to literally
                // overlap a droppable's rect, which leaves a dead zone past
                // the last item in a list (and in any gap between sections) —
                // that dead zone was the reason a channel could never be
                // dropped at the very BOTTOM of the uncategorized list.
                // `closestCenter` always resolves to the nearest droppable's
                // center, so there is no boundary with no valid target.
                collisionDetection={collisionDetection}
                // Re-measure drop targets while dragging: the end-of-list drop
                // zone grows once a drag starts, shifting everything below it,
                // and rects measured only at drag start then point one row off
                // (a channel released on a sub-category's channel landed in
                // the parent category instead).
                measuring={{ droppable: { strategy: MeasuringStrategy.Always } }}
                onDragStart={onDragStart}
                onDragOver={onDragOver}
                onDragMove={onDragOver}
                onDragEnd={onDragEnd}
                onDragCancel={({ active }) => { const person = parseParticipantDragId(String(active.id)); if (person) { callsActions?.personDragEnd(person, null); return; } setActiveId(null); setOverId(null); setOverRefused(false); setDropLabel(null); dragStartOrderRef.current = null; restoreBackup(); }}
            >
                {/* The pills overlay the scroller's edges, so they live in a
                    positioned wrapper OUTSIDE it: they never scroll with the list
                    and never change its layout. */}
                <div className="relative flex-1 min-h-0 flex flex-col">
                <div
                    ref={setListEl}
                    tabIndex={-1}
                    className="flex-1 min-h-0 overflow-y-auto overflow-x-hidden px-2 custom-scrollbar cl-behind-calldock outline-none"
                    // In a call the controls lie over the list's end as frosted glass (index.css "Call strip").
                    style={{ paddingBottom: 'calc(16px + var(--cl-calldock-h, 0px))' }}
                    onContextMenu={(e) => {
                        if (!canManage) return;
                        // Blank space BELOW the list: a new channel / divider goes there,
                        // under the last category (owner, 2026-12-16). Anywhere else
                        // (the gaps between rows) keeps the old spot, above the categories.
                        const below = e.target === e.currentTarget && tree.categories.length > 0
                            && e.clientY > lastRowBottom(e.currentTarget);
                        const placement: Placement | undefined = below ? { container: null, after: null } : undefined;
                        createMenu.open(e, [
                            { icon: <Hash />,   label: i18n.t('Create Channel'),
                              onSelect: () => setChannelDialog({ mode: 'create', defaultCategoryId: null, defaultKind: 'text', placement }) },
                            { icon: <Volume2 />, label: i18n.t('Create Call'),
                              onSelect: () => setChannelDialog({ mode: 'create', defaultCategoryId: null, defaultKind: 'huddle', placement }) },
                            { icon: <Folder />, label: i18n.t('Create Category'),
                              onSelect: () => setCategoryDialog({ mode: 'create' }) },
                            { icon: <Minus />, label: i18n.t('Add Divider'),
                              onSelect: () => setDividerDialog({ mode: 'create', container: null, placement }) },
                        ]);
                    }}
                >
                    {/* One box around everything: its height is what the unread arrow watches (useOffscreenUnread), and a call
                        opening or people coming and going moves the rows below it. */}
                    <div>
                    {isEmpty ? (
                        <MascotEmpty
                            title={i18n.t('No channels yet')}
                            sub={canManage
                                ? 'Every channel is end-to-end encrypted. Raise the first one.'
                                : 'Wait for an admin to add some — they’ll be encrypted like everything else.'}
                        >
                            {canManage && (
                                <ClButton
                                    size="sm"
                                    onClick={() => setChannelDialog({ mode: 'create', defaultCategoryId: null, defaultKind: 'text' })}
                                >
                                    <Plus size={12} /> {' '}{i18n.t('Create your first channel')}</ClButton>
                            )}
                        </MascotEmpty>
                    ) : (
                        <>
                            {/* The top level, in one order: uncategorized channels +
                                dividers above the categories, then each category followed
                                by the uncategorized items placed after it. */}
                            <SortableContext
                                items={topLevelKeys}
                                // A dragged channel / divider does not shove category
                                // sections around (its drop line shows where it lands);
                                // a dragged category reorders with the usual shift.
                                strategy={activeId && !activeId.startsWith('cat:') ? noShiftStrategy : verticalListSortingStrategy}
                            >
                                {tree.top.map(leaf => renderLeaf(leaf, topLevelKeys))}
                                {canManage && (
                                    <UncategorizedDropzone dragActive={!!activeId} overHere={overId === UNCATEGORIZED_END_ID} refused={overRefused} label={dropLabel} />
                                )}
                                {tree.categories.map(({ category: cat, items, after }) => {
                                    const collapsed = !!collapsedCats[cat.category_id];
                                    const catKey  = `cat:${cat.category_id}`;
                                    const itemKeys = items.map(i => i.key);
                                    const calls = collapsed ? foldedCallsOf(items) : null;
                                    // A channel / divider in the header's top strip lands
                                    // ABOVE the category (drop line); lower down, inside it.
                                    const dropInto = !!activeId && !activeId.startsWith('cat:') && overId === catKey && overPlace !== 'before';
                                    return (
                                        <React.Fragment key={cat.category_id}>
                                        <SortableSection
                                            id={catKey}
                                            disabled={!canManage}
                                            isDragging={activeId === catKey}
                                            dropLine={getDropLine(catKey, topLevelKeys)}
                                            dropLabel={dropLabel}
                                        >
                                            {(setHeaderRef, headerDragProps) => (
                                                <div className="pt-4">
                                                    {/* Padding, not margin: the gap above the header is
                                                        part of the section's drop target (a margin would
                                                        collapse out of it), so a channel dragged into the
                                                        gap lands ABOVE this category. */}
                                                    {/* Entire header row is the drag activator */}
                                                    <div
                                                        ref={canManage ? setHeaderRef : undefined}
                                                        {...(canManage ? headerDragProps : {})}
                                                        role="button"
                                                        tabIndex={0}
                                                        aria-expanded={!collapsed}
                                                        aria-label={(categoryDividerLook(cat) ? i18n.t('{catName}, divider category', { catName: cat.name }) : i18n.t('{catName}, category', { catName: cat.name }))}
                                                        className={`group flex items-center gap-2 w-full px-2 py-px ${canManage ? 'min-h-[24px]' : 'min-h-[18px]'} rounded relative transition-colors outline-none focus-visible:ring-1 focus-visible:ring-cl-lume/60 ${
                                                            dropInto ? 'bg-cl-lume/10' : 'hover:bg-cl-raise/40'
                                                        } ${canManage ? 'cursor-grab active:cursor-grabbing select-none touch-none' : 'cursor-pointer'}`}
                                                        // A COLLAPSED category stands in for the unread channels it hides
                                                        // (the off-screen pill's jump expands it); see offscreenUnread.ts.
                                                        data-unread-anchor={collapsed && unreadModel.has(categoryKey(cat.category_id)) ? categoryKey(cat.category_id) : undefined}
                                                        onContextMenu={(e) => {
                                                            e.stopPropagation();
                                                            // Members get Mark as Read + Copy ID; managers the rest.
                                                            ctx.open(e, buildCategoryMenu(cat), cat.name);
                                                        }}
                                                        onClick={() => toggleCategory(cat.category_id)}
                                                        onKeyDown={(e) => {
                                                            // Keys pressed on the header's own buttons ("+", "...") belong to them.
                                                            if (e.target !== e.currentTarget) return;
                                                            if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggleCategory(cat.category_id); }
                                                            else if (isMenuKey(e)) { e.preventDefault(); ctx.open(anchorOf(e.currentTarget), buildCategoryMenu(cat), cat.name); }
                                                        }}
                                                    >
                                                        {/* Ordinary label (the TOP level, never quieter than a
                                                            sub-category) or, for a divider category, the divider. */}
                                                        <CategoryHeading
                                                            category={cat}
                                                            collapsed={collapsed}
                                                            rolled={collapsed ? rolledUnread(channelsIn(items)) : null}
                                                            muted={mute.isMuted(cat.category_id)}
                                                        />
                                                        {calls && <FoldedCallsMark live={calls.live} />}
                                                        {canManage && (
                                                            <HoverActions
                                                                // Out of the layout until hover / focus (categoryHeadingStyle.ts).
                                                                className={CATEGORY_HEADER_ACTIONS_CLASS}
                                                                actions={[
                                                                    {
                                                                        icon: <Plus />, label: i18n.t('Add to this category'),
                                                                        onClick: (e: React.MouseEvent) => ctx.open(buttonAnchor(e.currentTarget as HTMLElement), buildAddMenu(cat), cat.name),
                                                                    },
                                                                    {
                                                                        icon: <MoreVertical />, label: i18n.t('Category options'),
                                                                        onClick: (e: React.MouseEvent) => { e.stopPropagation(); ctx.open(e, buildCategoryMenu(cat), cat.name); },
                                                                    },
                                                                ]}
                                                            />
                                                        )}
                                                    </div>
                                                    {!collapsed && (
                                                        <div>
                                                            <SortableContext items={itemKeys} strategy={verticalListSortingStrategy}>
                                                                {items.map(item => renderItem(item, itemKeys))}
                                                            </SortableContext>
                                                        </div>
                                                    )}
                                                    {calls?.mine.map(ch => renderCallRow(ch))}
                                                </div>
                                            )}
                                        </SortableSection>
                                        {after.length > 0 && (
                                            // Uncategorized items below a category: a hair of space only
                                            // (a wide gap read as a glitch, owner 2026-12-23).
                                            <div className="mt-1" data-top-level-after={cat.category_id}>
                                                {after.map(leaf => renderLeaf(leaf, topLevelKeys))}
                                            </div>
                                        )}
                                        </React.Fragment>
                                    );
                                })}
                                {canManage && tree.categories.length > 0 && (
                                    <ListEndDropzone dragActive={!!activeId} overHere={overId === LIST_END_ID} refused={overRefused} label={dropLabel} />
                                )}
                            </SortableContext>
                        </>
                    )}
                    </div>
                </div>
                {offscreen.above && (
                    <div className="absolute top-2 inset-x-0 z-40 flex justify-center pointer-events-none">
                        <span className="pointer-events-auto flex">
                            <OffscreenUnreadPill direction="above" summary={offscreen.above} onJump={offscreen.jump} />
                        </span>
                    </div>
                )}
                {offscreen.below && (
                    <div className="absolute inset-x-0 z-40 flex justify-center pointer-events-none" style={{ bottom: 'calc(8px + var(--cl-calldock-h, 0px))' }}>
                        <span className="pointer-events-auto flex">
                            <OffscreenUnreadPill direction="below" summary={offscreen.below} onJump={offscreen.jump} />
                        </span>
                    </div>
                )}
                </div>

                {/* Drag overlay — ghost of the item being dragged */}
                <DragOverlay dropAnimation={null}>
                    <MovingPersonChip />
                    {activeChannel && (isCall(activeChannel) ? (
                        // The line alone: who is in the call stays in the list.
                        <div className="opacity-80 pointer-events-none shadow-2xl bg-cl-deep rounded-[9px]">
                            <div className={channelRowCls(activeChannel.channel_id, false)}>
                                {activeChannel.icon_name ? <ChannelIconRenderer name={activeChannel.icon_name} size={16} className="shrink-0 text-cl-faint" /> : <Volume2 size={16} className="shrink-0 text-cl-faint" />}
                                <span className="truncate flex-1">{activeChannel.name}</span>
                            </div>
                        </div>
                    ) : (
                        <div className="opacity-80 pointer-events-none shadow-2xl">
                            {renderChannelRow(activeChannel)}
                        </div>
                    ))}
                    {activeDivider && (
                        <div className="opacity-80 pointer-events-none shadow-2xl bg-cl-deep rounded-md">
                            <ChannelDividerVisual divider={activeDivider} />
                        </div>
                    )}
                    {activeCat && (
                        <div className="pointer-events-none">
                            <div
                                className={`opacity-80 shadow-2xl px-2 py-0.5 text-[12px] font-medium text-cl-muted bg-cl-deep rounded border ${
                                    overRefused ? 'border-cl-flash' : 'border-cl-border'
                                }`}
                            >
                                {activeCat.name}
                            </div>
                            {overRefused && (
                                <div
                                    className="mt-1 inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[11px] font-semibold text-cl-flash-text bg-cl-deep border border-cl-flash/40 shadow-lg whitespace-nowrap"
                                    data-testid="drag-refused-hint"
                                >
                                    <Ban size={11} aria-hidden="true" />
                                    {i18n.t('Sub-categories go inside a category')}</div>
                            )}
                        </div>
                    )}
                </DragOverlay>
            </DndContext>

            {/* Inline dialogs */}
            {appDialog && token && (
                <React.Suspense fallback={null}>
                    <AppSettingsDialog
                        serverId={server.server_id}
                        token={token}
                        key={`${appDialog.installId}:${appDialog.tab ?? ''}:${appDialog.action ?? ''}`}
                        installId={appDialog.installId}
                        initialTab={appDialog.tab}
                        initialAction={appDialog.action ?? null}
                        parentCategoryId={appDialog.categoryId}
                        parentCategoryName={categoryName(appDialog.categoryId)}
                        ownerUserId={server.owner_user_id}
                        currentUserId={userId ?? null}
                        myPermissions={myPermissions}
                        onClose={() => setAppDialog(null)}
                        onChanged={() => onChannelsChanged?.()}
                    />
                </React.Suspense>
            )}
            {channelDialog && (
                <ChannelSettingsDialog
                    serverId={server.server_id}
                    token={token}
                    channel={channelDialog.mode === 'edit' ? channelDialog.channel : null}
                    defaultCategoryId={channelDialog.mode === 'create' ? channelDialog.defaultCategoryId : undefined}
                    defaultKind={channelDialog.mode === 'create' ? channelDialog.defaultKind : undefined}
                    categories={categories}
                    canManage={true}
                    ownerUserId={server.owner_user_id}
                    currentUserId={userId ?? null}
                    myPermissions={myPermissions}
                    channels={channels}
                    onClose={() => setChannelDialog(null)}
                    onSaved={() => { setChannelDialog(null); onChannelsChanged?.(); }}
                    onCreated={onChannelCreated}
                    onNavigateToCreated={navigateToCreated}
                    onCreatedKeepOpen={() => onChannelsChanged?.()}
                    onDelete={onDeleteChannelApi ? (ch) => { setChannelDialog(null); void deleteChannelOptimistic(ch); } : undefined}
                    optimism={optimism}
                />
            )}
            {categoryDialog && (
                <CategoryFormDialog
                    serverId={server.server_id}
                    token={token}
                    category={editingCategory}
                    initialTab={categoryDialog.mode === 'edit' ? categoryDialog.initialTab : undefined}
                    parentCategoryId={categoryDialog.mode === 'create' ? (categoryDialog.parentCategoryId ?? null) : null}
                    kind={editingCategory?.kind ?? 'text'}
                    ownerUserId={server.owner_user_id}
                    currentUserId={userId ?? null}
                    myPermissions={myPermissions}
                    categories={categories}
                    channels={channels}
                    onClose={() => setCategoryDialog(null)}
                    onSaved={(saved) => {
                        // Show it now; the server:channels_changed echo reconciles.
                        onApplyCategories?.(list => (list.some(c => c.category_id === saved.category_id)
                            ? list.map(c => (c.category_id === saved.category_id ? { ...c, ...saved } : c))
                            : [...list, saved]));
                        onChannelsChanged?.();
                    }}
                    onDelete={onDeleteCategoryApi ? (cat) => { void requestDeleteCategory(cat); } : undefined}
                />
            )}
            {dividerDialog && (
                <DividerFormDialog
                    divider={dividerDialog.mode === 'edit' ? dividerDialog.divider : null}
                    containerName={dividerDialog.mode === 'create' ? categoryName(dividerDialog.container) : categoryName(dividerDialog.divider.parent_category_id)}
                    onClose={() => setDividerDialog(null)}
                    onSubmit={(v) => {
                        if (dividerDialog.mode === 'create') createDivider(dividerDialog.container, v, dividerDialog.placement);
                        else updateDivider(dividerDialog.divider, v);
                    }}
                    onDelete={dividerDialog.mode === 'edit' ? () => deleteDivider(dividerDialog.divider) : undefined}
                />
            )}

            {subcatRefusal && (
                <ConfirmDialog
                    title={i18n.t('That spot is outside a category')}
                    message={i18n.t('Sub-categories have to be under a category. Drop it onto a category, or between the channels inside one.')}
                    confirmDisabled
                    tone="default"
                    icon={<CornerDownRight size={18} strokeWidth={2.2} />}
                    onConfirm={() => setSubcatRefusal(false)}
                    onCancel={() => setSubcatRefusal(false)}
                />
            )}

            {categoryDelete && (
                <CategoryDeleteDialog
                    name={categoryDelete.cat.name}
                    isSub={categoryDelete.isSub}
                    only={categoryDelete.only}
                    contents={categoryDelete.contents}
                    onCancel={() => setCategoryDelete(null)}
                    onConfirm={(choice) => {
                        const { cat, contents } = categoryDelete;
                        setCategoryDelete(null);
                        if (choice === 'everything') deleteCategoryWithContentsNow(cat, contents);
                        else deleteCategoryNow(cat);
                    }}
                />
            )}

            {moveAsk && (
                <ConfirmDialog
                    title={moveAsk.title}
                    message={moveAsk.lines.map(l => <div key={l}>{l}</div>)}
                    confirmLabel={i18n.t('Move it')}
                    tone="default"
                    icon={<Volume2 size={18} strokeWidth={2.2} />}
                    onConfirm={() => { moveAsk.commit(); setMoveAsk(null); }}
                    onCancel={() => { restoreBackup(); setMoveAsk(null); }}
                />
            )}

            {pendingConfirm && (
                <ConfirmDialog
                    {...pendingConfirm}
                    onConfirm={() => { pendingConfirm.onConfirm(); setPendingConfirm(null); }}
                    onCancel={() => setPendingConfirm(null)}
                />
            )}

            {ctx.menu}
            {createMenu.menu}
            {serverMenu.menu}
        </div>
    );
};

const MemoBody = React.memo(ServerChannelListBody);

type FnProp = (...args: unknown[]) => unknown;
/**
 * The list, drawn again only when its own data changes. The Dashboard around it draws on every message, presence change
 * and join, and hands over new inline functions each time; with 200 channels and 50 live calls each of those redraws cost
 * a dropped frame or more. So every function prop gets ONE identity here and always runs the latest version. An absent
 * function stays absent (the menus leave its row out).
 */
export const ServerChannelList: React.FC<Props> = (props) => {
    const latest = useRef(props);
    useLayoutEffect(() => { latest.current = props; });
    const [stable] = useState(() => new Map<string, FnProp>());
    const own = Object.fromEntries(Object.entries(props).map(([key, value]) => {
        if (typeof value !== 'function') return [key, value];
        let fn = stable.get(key);
        if (!fn) stable.set(key, fn = (...args) => (latest.current as unknown as Record<string, FnProp | undefined>)[key]?.(...args));
        return [key, fn];
    })) as unknown as Props;
    return <MemoBody {...own} />;
};

export default ServerChannelList;
