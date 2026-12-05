import { BookOpen, Tags, Trophy, Bell, IdCard, HardDrive, UserPlus, ShieldAlert, Settings, LogOut } from 'lucide-react';
import type { ContextMenuItem } from '../../primitives/ContextMenu';
import { SERVER_PAGE_TITLE } from './serverPages';

/**
 * The server menu (UX round 2026-12-02): what opens when you click the server's NAME at the top of the channel list. One place for
 * everything about this server that is yours, so nothing hides behind a sliders button or a right-click any more. The right-click
 * menu on the server icon is a separate, unchanged shortcut (screen 21, approved as is).
 *
 * Everyone: Server guide, Roles, Leaderboard & my activity, then this server's Notifications, My profile here (nickname) and
 * Storage (the old sliders button's three tabs), Invite people, Leave server. Moderators also get Moderation and Server settings.
 * A row is offered only when the caller passed what it does, so a permission the member lacks never shows a dead row. UX only:
 * the server checks every action again.
 */
export interface ServerMenuActions {
    onGuide: () => void;
    onRoles: () => void;
    onActivity: () => void;
    onNotifications?: () => void;
    onProfile?: () => void;
    onStorage?: () => void;
    /** Only when this member may create invites. */
    onInvite?: () => void;
    /** Only for people who can use the moderation screen (today: the Mod inbox). */
    onModeration?: () => void;
    /** Only for people who can open Server settings. */
    onServerSettings?: () => void;
    /** Leave this server. The owner cannot: for them the row says so, disabled, like the right-click menu. */
    onLeave?: () => void;
    isOwner: boolean;
}

/** The menu is wider than the right-click default (220): "Leaderboard & my activity" must read in full, at every window size. */
export const SERVER_MENU_WIDTH = 296;

export const SERVER_MENU_LABEL = {
    notifications: 'Notifications',
    profile: 'My profile here',
    storage: 'Storage',
    invite: 'Invite people',
    moderation: 'Moderation',
    settings: 'Server settings',
    leave: 'Leave server',
    ownerLeave: 'Owner — cannot leave',
} as const;

// eslint-disable-next-line react-refresh/only-export-components -- a pure row builder (rows carry icons), not a component
export function buildServerMenuItems(a: ServerMenuActions): ContextMenuItem[] {
    const mine: ContextMenuItem[] = [
        ...(a.onNotifications ? [{ icon: <Bell />, label: SERVER_MENU_LABEL.notifications, onSelect: a.onNotifications }] : []),
        ...(a.onProfile ? [{ icon: <IdCard />, label: SERVER_MENU_LABEL.profile, onSelect: a.onProfile }] : []),
        ...(a.onStorage ? [{ icon: <HardDrive />, label: SERVER_MENU_LABEL.storage, onSelect: a.onStorage }] : []),
    ];
    const staff: ContextMenuItem[] = [
        ...(a.onModeration ? [{ icon: <ShieldAlert />, label: SERVER_MENU_LABEL.moderation, onSelect: a.onModeration }] : []),
        ...(a.onServerSettings ? [{ icon: <Settings />, label: SERVER_MENU_LABEL.settings, onSelect: a.onServerSettings }] : []),
    ];
    return [
        { icon: <BookOpen />, label: SERVER_PAGE_TITLE.guide, onSelect: a.onGuide },
        { icon: <Tags />, label: SERVER_PAGE_TITLE.roles, onSelect: a.onRoles },
        { icon: <Trophy />, label: SERVER_PAGE_TITLE.activity, onSelect: a.onActivity },
        ...(mine.length ? [{ divider: true as const }, ...mine] : []),
        ...(a.onInvite ? [{ divider: true as const }, { icon: <UserPlus />, label: SERVER_MENU_LABEL.invite, onSelect: a.onInvite }] : []),
        ...(staff.length ? [{ divider: true as const }, ...staff] : []),
        ...leaveRow(a),
    ];
}

function leaveRow(a: ServerMenuActions): ContextMenuItem[] {
    if (a.isOwner) return [{ divider: true }, { icon: <LogOut />, label: SERVER_MENU_LABEL.ownerLeave, disabled: true, onSelect: () => {} }];
    if (a.onLeave) return [{ divider: true }, { icon: <LogOut />, label: SERVER_MENU_LABEL.leave, danger: true, onSelect: a.onLeave }];
    return [];
}
