/**
 * The "Moderate" section of every server-member menu: Warn / Time out / Kick /
 * Ban / Mod history. ONE builder, so the member-list right-click, the chat
 * message-author right-click and the profile card's three-dots menu offer the
 * same rows under the same permission checks and open the same dialog
 * (ModerateMemberDialog, which carries the confirmation and the server-key flow).
 *
 * The permission test is a UX mirror only; the API enforces every action.
 */
import { Ban, Clock, Flag, Gavel, History } from 'lucide-react';
import { Permissions, hasPermission } from '@cipherline/shared';
import type { ContextMenuItem } from '../../primitives/ContextMenu';
import type { ModAction } from './moderateModel';
import { t } from '../../../i18n';

export interface ModerationTarget {
    userId: string;
    displayName: string;
    avatarUrl?: string | null;
}

export interface ModerationMenuArgs {
    /** The viewer's permission bits in this server. */
    perms: bigint;
    /** The viewer's own user id. */
    viewerUserId: string | null | undefined;
    /** This server's owner (never moderated). */
    ownerUserId: string | null | undefined;
    target: ModerationTarget;
    /** Opens the shared dialog preselected on `action`. */
    openAction: (action: ModAction, target: ModerationTarget) => void;
    /** "Mod history" row is offered only when given. */
    onOpenModHistory?: (memberId: string) => void;
}

const has = (perms: bigint, bit: bigint) =>
    hasPermission(perms, bit) || hasPermission(perms, Permissions.ADMINISTRATOR);

/** Which of the moderation capabilities this viewer holds. */
export function moderationCaps(perms: bigint) {
    return {
        canKick: has(perms, Permissions.KICK_MEMBERS),
        canBan: has(perms, Permissions.BAN_MEMBERS),
        canTimeout: has(perms, Permissions.MUTE_MEMBERS),
    };
}

/** Whether to show the section at all for this target. */
export function canModerateTarget(
    perms: bigint,
    viewerUserId: string | null | undefined,
    ownerUserId: string | null | undefined,
    targetUserId: string,
): boolean {
    if (!viewerUserId || targetUserId === viewerUserId || targetUserId === ownerUserId) return false;
    const c = moderationCaps(perms);
    return c.canKick || c.canBan || c.canTimeout;
}

/** The divider, the "Moderate" label and the action rows; empty when nothing is allowed. */
export function buildModerationMenuItems(a: ModerationMenuArgs): ContextMenuItem[] {
    if (!canModerateTarget(a.perms, a.viewerUserId, a.ownerUserId, a.target.userId)) return [];
    const { canKick, canBan, canTimeout } = moderationCaps(a.perms);
    const { displayName } = a.target;
    const go = (action: ModAction) => () => a.openAction(action, a.target);
    return [
        { divider: true as const },
        { custom: <div className="mk-menu-label" role="presentation">{t('Moderate')}</div> },
        // Warn is offered to every MUTE_MEMBERS holder (the dialog explains if the server has no cases table yet).
        ...(canTimeout ? [{ icon: <Flag />, label: t('Warn…'), onSelect: go('warn') }] : []),
        ...(canTimeout ? [{ icon: <Clock />, label: t('Time out…'), onSelect: go('timeout') }] : []),
        ...(canKick ? [{ icon: <Gavel />, label: t('Kick {displayName}…', { displayName }), danger: true, onSelect: go('kick') }] : []),
        ...(canBan ? [{ icon: <Ban />, label: t('Ban {displayName}…', { displayName }), danger: true, onSelect: go('ban') }] : []),
        ...(a.onOpenModHistory ? [{ icon: <History />, label: t('Mod history'), onSelect: () => a.onOpenModHistory!(a.target.userId) }] : []),
    ];
}
