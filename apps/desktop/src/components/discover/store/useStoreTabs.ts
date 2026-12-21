/**
 * Which Discover tabs this account has (apps-store plan 2.2). Each tab shows only when its feature is open to the
 * account, using the same answers the rest of the app already uses:
 *   - Servers: Discover's own probe (useDiscoveryVisible, passed in).
 *   - Apps: the in-chat apps probe (useMiniappsUsable).
 *   - Bots: the bot platform is usable here AND the bot store answers (it is testers-only on its own switch, so a
 *     bot-enabled account can still be outside it; asking once avoids a tab that only says "not available").
 * UX only: every route checks again on the server.
 */
import { useEffect, useState } from 'react';
import { appsApi } from '../../../utils/apps/appsApi';
import { useMiniappsUsable } from '../../../miniapps/usable';
import { useAppsUsable } from '../../apps/useApps';
import type { DiscoverTab } from '../../../utils/openDiscover';

const botStoreCache = new Map<string, Promise<boolean>>();

/** One ask per token, shared by every caller; a network failure is forgotten so the next mount asks again. */
export function askBotStore(token: string): Promise<boolean> {
    let p = botStoreCache.get(token);
    if (!p) {
        p = appsApi.directoryCategories(token).then(() => true, (e: unknown) => {
            const status = (e as { status?: number | null })?.status ?? null;
            if (status === null) botStoreCache.delete(token); // offline: ask again later
            return false;
        });
        botStoreCache.set(token, p);
    }
    return p;
}

/** Tests only. */
export function resetBotStoreCache(): void { botStoreCache.clear(); }

export function useBotStoreVisible(token: string | null): boolean {
    const botsOn = useAppsUsable();
    const [state, setState] = useState<{ token: string | null; ok: boolean }>({ token: null, ok: false });
    useEffect(() => {
        if (!token || !botsOn) return;
        let live = true;
        void askBotStore(token).then((ok) => { if (live) setState({ token, ok }); });
        return () => { live = false; };
    }, [token, botsOn]);
    return botsOn && !!token && state.token === token && state.ok;
}

export interface StoreTabs { servers: boolean; apps: boolean; bots: boolean }

export function useStoreTabs(token: string | null, serversVisible: boolean): StoreTabs {
    const apps = useMiniappsUsable(token).enabled;
    const bots = useBotStoreVisible(token);
    return { servers: serversVisible, apps, bots };
}

/** The tab to show: the asked one if it exists, else the first that does (Servers, Apps, Bots). */
export function pickTab(tabs: StoreTabs, want: DiscoverTab | null | undefined): DiscoverTab | null {
    if (want && tabs[want]) return want;
    return tabs.servers ? 'servers' : tabs.apps ? 'apps' : tabs.bots ? 'bots' : null;
}

export const anyStoreTab = (tabs: StoreTabs): boolean => tabs.servers || tabs.apps || tabs.bots;
