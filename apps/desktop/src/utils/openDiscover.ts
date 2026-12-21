/**
 * Ask the app to open Discover on a tab, optionally pointed at one server (apps-store plan 2.2: "From Server Settings,
 * Discover opens already pointed at that server"). Server Settings → Apps → "Browse apps" calls this; Dashboard listens.
 * A window event, like the other cross-tree requests (requestOpenAppDm, requestAgePrompt), so the caller needs no props.
 */
export type DiscoverTab = 'servers' | 'apps' | 'bots';
export interface OpenDiscoverDetail { tab: DiscoverTab; serverId?: string | null }

export const OPEN_DISCOVER_EVENT = 'cl:open-discover';

export function requestOpenDiscover(detail: OpenDiscoverDetail): void {
    window.dispatchEvent(new CustomEvent<OpenDiscoverDetail>(OPEN_DISCOVER_EVENT, { detail }));
}

export function isDiscoverTab(v: unknown): v is DiscoverTab {
    return v === 'servers' || v === 'apps' || v === 'bots';
}
