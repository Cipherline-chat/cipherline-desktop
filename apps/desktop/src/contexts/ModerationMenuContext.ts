import { createContext, useContext } from 'react';
import type { ContextMenuItem } from '../components/primitives/ContextMenu';

/**
 * The "Moderate" menu section for any server member, from anywhere under the
 * Dashboard (chat message-author menu, profile card menu, mention card...).
 * The Dashboard host owns the permission lookup and the one dialog, and builds
 * rows with the same builder the member list uses (moderationMenu.tsx).
 */
export interface ModerationMenuApi {
    /** Rows to append to a user menu (divider + label + actions); [] when the viewer may not moderate this member. */
    items: (serverId: string | null | undefined, userId: string, displayName: string, avatarUrl?: string | null) => ContextMenuItem[];
}

export const ModerationMenuContext = createContext<ModerationMenuApi | null>(null);

export function useModerationMenu(): ModerationMenuApi | null {
    return useContext(ModerationMenuContext);
}
