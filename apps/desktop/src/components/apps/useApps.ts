/** Bot platform T8: React's view of the apps client store (utils/apps/appsClient.ts). */
import { useEffect, useState, useSyncExternalStore } from 'react';
import { appsApi } from '../../utils/apps/appsApi';
import { appsSession, appsUsable, appsVersion, listEphemerals, listPending, subscribeApps, type EphemeralMessage, type PendingInteraction } from '../../utils/apps/appsClient';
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
 * off here). Re-reads the server app list while mounted once the copy is older than 45 seconds (utils/apps/serverBots).
 */
export function useServerBots(serverId: string | null | undefined): Map<string, ServerBot> | null {
    const usable = useAppsUsable();
    const v = useSyncExternalStore(subscribeServerBots, serverBotsVersion, serverBotsVersion);
    // `v` re-runs this after an invalidation (install / remove), so the list is read again at once.
    useEffect(() => { if (usable && serverId) ensureServerBots(serverId); }, [serverId, usable, v]);
    useEffect(() => {
        if (!usable || !serverId) return;
        const id = setInterval(() => { if (!document.hidden) ensureServerBots(serverId); }, 30_000);
        return () => clearInterval(id);
    }, [serverId, usable]);
    return usable ? peekServerBots(serverId) : null;
}

/** True once the server says this bot's program is not connected. Asked every 30 s while on screen (a bot chat). */
export function useBotOffline(appId: string | null | undefined): boolean {
    const [offline, setOffline] = useState<{ appId: string; value: boolean } | null>(null);
    useEffect(() => {
        if (!appId) return;
        let live = true;
        const read = async () => {
            const token = appsSession()?.token;
            if (!token || document.hidden) return;
            try {
                const p = await appsApi.publicProfile(token, appId);
                if (live) setOffline({ appId, value: p.online === false });
            } catch { /* keep the last answer */ }
        };
        void read();
        const id = setInterval(() => void read(), 30_000);
        return () => { live = false; clearInterval(id); };
    }, [appId]);
    return !!appId && offline?.appId === appId && offline.value;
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

/** A row only this member sees: a bot's private reply, or a command of theirs still waiting or failed. */
export type PrivateItem = { id: string; at: number } & ({ reply: EphemeralMessage } | { pending: PendingInteraction });

/** A command that ended badly keeps its place in the feed; a waiting one stays at the bottom until it has an answer. */
export const isSettled = (p: PendingInteraction): boolean => p.status === 'failed' || p.status === 'no_response';

/** The private rows that have a time of their own, so the feed can draw them among the messages. */
export function usePrivateItems(channelId: string | null): PrivateItem[] {
    useAppsVersion();
    if (!channelId) return [];
    return [
        ...listEphemerals(channelId).map((e) => ({ id: e.id, at: e.at, reply: e })),
        ...listPending(channelId).filter(isSettled).map((p) => ({ id: p.id, at: p.startedAt, pending: p })),
    ];
}
