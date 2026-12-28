import { BookOpen, Tags, Trophy, Bell, IdCard, HardDrive, UserPlus, ShieldAlert, Settings, LogOut, Rocket } from 'lucide-react';
import type React from 'react';
import type { ContextMenuItem } from '../../primitives/ContextMenu';
import { SERVER_PAGE_TITLE } from './serverPages';
import { t } from '../../../i18n';

/**
 * The server menu (UX round 2026-12-02): what opens when you click the server's NAME at the top of the channel list. One place for
 * everything about this server that is yours, so nothing hides behind a sliders button or a right-click any more. The right-click
 * menu on the server icon is a separate, unchanged shortcut (screen 21, approved as is).
 *
 * Everyone: Server guide, Roles, Leaderboard, then this server's Notifications, My profile here (nickname) and
 * Storage (the old sliders button's three tabs), Invite people, Leave server. Moderators also get Moderation and Server settings.
 * A row is offered only when the caller passed what it does, so a permission the member lacks never shows a dead row. UX only:
 * the server checks every action again.
 */
export interface ServerMenuActions {
    /** Each page row is offered only when its feature is on and has something to show (owner 2026-12-06); staff set them up in Server settings. */
    onGuide?: () => void;
    onRoles?: () => void;
    onActivity?: () => void;
    onNotifications?: () => void;
    onProfile?: () => void;
    onStorage?: () => void;
    /** Only when this member may create invites. */
    onInvite?: () => void;
    /** Always there, for every member of every server (owner rule 2026-12-28). Never make this conditional. */
    onBoost: () => void;
    /** Only for people who can use the moderation screen (today: the Mod inbox). */
    onModeration?: () => void;
    /** Only for people who can open Server settings. */
    onServerSettings?: () => void;
    /** The "!" shown on Server settings while something there is stopped and waiting for this person. */
    settingsMark?: React.ReactNode;
    /** Leave this server. The owner cannot: for them the row says so, disabled, like the right-click menu. */
    onLeave?: () => void;
    isOwner: boolean;
}

/** The menu is wider than the right-click default (220): every page name must read in full, at every window size. */
export const SERVER_MENU_WIDTH = 296;

export const SERVER_MENU_LABEL = {
    get notifications() { return t('Notifications'); },
    get profile() { return t('My profile here'); },
    get storage() { return t('Storage'); },
    get invite() { return t('Invite people'); },
    get boost() { return t('Boost server'); },
    get moderation() { return t('Moderation'); },
    get settings() { return t('Server settings'); },
    get leave() { return t('Leave server'); },
    get ownerLeave() { return t('Owner — cannot leave'); },
} as const;

// eslint-disable-next-line react-refresh/only-export-components -- a pure row builder (rows carry icons), not a component
export function buildServerMenuItems(a: ServerMenuActions): ContextMenuItem[] {
    const mine: ContextMenuItem[] = [
        ...(a.onNotifications ? [{ icon: <Bell />, label: SERVER_MENU_LABEL.notifications, onSelect: a.onNotifications }] : []),
        ...(a.onProfile ? [{ icon: <IdCard />, label: SERVER_MENU_LABEL.profile, onSelect: a.onProfile }] : []),
        ...(a.onStorage ? [{ icon: <HardDrive />, label: SERVER_MENU_LABEL.storage, onSelect: a.onStorage }] : []),
    ];
    const pages: ContextMenuItem[] = [
        ...(a.onGuide ? [{ icon: <BookOpen />, label: SERVER_PAGE_TITLE.guide, onSelect: a.onGuide }] : []),
        ...(a.onRoles ? [{ icon: <Tags />, label: SERVER_PAGE_TITLE.roles, onSelect: a.onRoles }] : []),
        ...(a.onActivity ? [{ icon: <Trophy />, label: SERVER_PAGE_TITLE.activity, onSelect: a.onActivity }] : []),
    ];
    const staff: ContextMenuItem[] = [
        ...(a.onModeration ? [{ icon: <ShieldAlert />, label: SERVER_MENU_LABEL.moderation, onSelect: a.onModeration }] : []),
        ...(a.onServerSettings ? [{ icon: <Settings />, label: SERVER_MENU_LABEL.settings, accessory: a.settingsMark, onSelect: a.onServerSettings }] : []),
    ];
    return [
        ...pages,
        ...(mine.length ? [...(pages.length ? [{ divider: true as const }] : []), ...mine] : []),
        ...(pages.length || mine.length ? [{ divider: true as const }] : []),
        ...(a.onInvite ? [{ icon: <UserPlus />, label: SERVER_MENU_LABEL.invite, onSelect: a.onInvite }] : []),
        { icon: <Rocket />, label: SERVER_MENU_LABEL.boost, onSelect: a.onBoost },
        ...(staff.length ? [{ divider: true as const }, ...staff] : []),
        ...leaveRow(a),
    ];
}

function leaveRow(a: ServerMenuActions): ContextMenuItem[] {
    if (a.isOwner) return [{ divider: true }, { icon: <LogOut />, label: SERVER_MENU_LABEL.ownerLeave, disabled: true, onSelect: () => {} }];
    if (a.onLeave) return [{ divider: true }, { icon: <LogOut />, label: SERVER_MENU_LABEL.leave, danger: true, onSelect: a.onLeave }];
    return [];
}
