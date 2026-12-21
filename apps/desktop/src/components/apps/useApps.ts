/** Bot platform T8: React's view of the apps client store (utils/apps/appsClient.ts). */
import { useEffect, useSyncExternalStore } from 'react';
import { appsUsable, appsVersion, subscribeApps } from '../../utils/apps/appsClient';
import { ensureServerBots, peekServerBots, serverBotsVersion, subscribeServerBots, type ServerBot } from '../../utils/apps/serverBots';
import { pickerDirectory, pickerDirectoryVersion, subscribePickerDirectory, type PickerDirectory } from '../../utils/apps/pickerDirectory';
import { activeAppDmId, appDmsVersion, subscribeAppDms } from '../../utils/apps/appDms';

/** Re-renders whenever anything in the apps store changes; returns the store version. */
export function useAppsVersion(): number {
    return useSyncExternalStore(subscribeApps, appsVersion, appsVersion);
}

/** True when bot UI may show (server allows it for this account, and this host has the crypto bridge). */
export function useAppsUsable(): boolean {
    useAppsVersion();
    return appsUsable();
}

/** Bot menus (contract 9.5.d): the lists a user / role / channel menu offers, published by the open server's chat. */
export function usePickerDirectory(serverId: string | null | undefined): PickerDirectory | null {
    useSyncExternalStore(subscribePickerDirectory, pickerDirectoryVersion, pickerDirectoryVersion);
    return pickerDirectory(serverId);
}

/**
 * Bot status line + bio (contract 9.5.f): the bots of a server keyed by bot user id (null until read, or when bots are
 * off here). Re-reads the server app list while mounted once the copy is older than 3 minutes (utils/apps/serverBots).
 */
export function useServerBots(serverId: string | null | undefined): Map<string, ServerBot> | null {
    const usable = useAppsUsable();
    const v = useSyncExternalStore(subscribeServerBots, serverBotsVersion, serverBotsVersion);
    // `v` re-runs this after an invalidation (install / remove), so the list is read again at once.
    useEffect(() => { if (usable && serverId) ensureServerBots(serverId); }, [serverId, usable, v]);
    useEffect(() => {
        if (!usable || !serverId) return;
        const id = setInterval(() => ensureServerBots(serverId), 60_000);
        return () => clearInterval(id);
    }, [serverId, usable]);
    return usable ? peekServerBots(serverId) : null;
}

/** Re-renders on any bot DM change (list, messages, block state, which DM is open). */
export function useAppDmsVersion(): number {
    useAppsVersion();
    return useSyncExternalStore(subscribeAppDms, appDmsVersion, appDmsVersion);
}

/** The bot DM on screen, or null. */
export function useActiveAppDm(): string | null {
    useAppDmsVersion();
    return activeAppDmId();
}
