/** The bots' half of a right-click "Apps" menu: user commands on a person, message commands on a message. */
import { useCallback, useEffect } from 'react';
import { AppWindow } from 'lucide-react';
import { Bots } from '@cipherline/shared';
import { cachedPalette, loadPalette } from '../../utils/apps/appsClient';
import { contextCommands, runMessageCommand, runUserCommand, type ContextCommand, type ContextTarget, type SharedMessage } from '../../utils/apps/contextCommands';
import { t } from '../../i18n';
import type { ContextMenuItem } from '../primitives/ContextMenu';
import { useAppsUsable, useAppsVersion } from './useApps';

const short = (s: string) => (s.length > 18 ? `${s.slice(0, 17)}…` : s);

const rows = (list: ContextCommand[], pick: (c: ContextCommand) => void): ContextMenuItem[] =>
    list.map((c) => ({ label: c.command.name, accessory: short(c.app.name), onSelect: () => pick(c) }));

/** One "Apps" row: what is already there (mini apps) followed by the bot rows. null = nothing to offer. */
export function withBotRows(item: ContextMenuItem | null, botRows: ContextMenuItem[]): ContextMenuItem | null {
    if (!botRows.length) return item;
    const own = item && 'submenu' in item ? item.submenu ?? [] : [];
    return {
        icon: <AppWindow />,
        label: t('Apps'),
        flyoutWidth: 'auto',
        onSelect: () => {},
        submenu: [...own, ...(own.length ? [{ divider: true } as ContextMenuItem] : []), ...botRows],
    };
}

/**
 * Keeps this channel's command list loaded so a menu can be drawn at once. `channelId` must be a TEXT channel (the
 * command runs there); null = no bot rows.
 */
export function useBotContextMenu(serverId: string | null | undefined, channelId: string | null | undefined) {
    const usable = useAppsUsable();
    const v = useAppsVersion();
    useEffect(() => {
        // `v`: a changed command list is dropped from the cache, so read it again.
        if (usable && serverId && channelId && !cachedPalette(serverId, channelId)) loadPalette(serverId, false, channelId).catch(() => undefined);
    }, [usable, serverId, channelId, v]);

    const target = useCallback((): { t: ContextTarget; list: (type: Bots.ApplicationCommandType) => ContextCommand[] } | null => {
        if (!usable || !serverId || !channelId) return null;
        // Refreshes an old list for the next time; this menu uses what is held.
        loadPalette(serverId, false, channelId).catch(() => undefined);
        const apps = cachedPalette(serverId, channelId) ?? [];
        return { t: { serverId, channelId }, list: (type) => contextCommands(apps, type) };
    }, [usable, serverId, channelId]);

    const userRows = useCallback((userId: string, name: string): ContextMenuItem[] => {
        const x = target();
        if (!x) return [];
        return rows(x.list(Bots.ApplicationCommandType.User), (c) => void runUserCommand(x.t, c, userId, name));
    }, [target]);

    const messageRows = useCallback((accountId: string, shared: SharedMessage | null): ContextMenuItem[] => {
        const x = target();
        if (!x || !shared) return [];
        return rows(x.list(Bots.ApplicationCommandType.Message), (c) => runMessageCommand(accountId, x.t, c, shared));
    }, [target]);

    return { userRows, messageRows };
}
