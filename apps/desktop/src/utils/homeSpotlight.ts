/**
 * homeSpotlight — the pure rules behind the "Live Spotlight" Home (owner pick,
 * 2026-12-12): which call gets the big card, when the "Bring your people"
 * checklist and the server directory show, and the small local caches that let
 * Home paint complete on the first frame.
 *
 * Privacy: everything here is counts, ids and names the client already holds.
 * No message content, nothing sent anywhere. The Discover cache holds PUBLIC
 * listing cards (what anyone browsing Discover sees), encrypted at rest like
 * every other secureLocalStore value.
 */
import secureLocalStore from './secureLocalStore';
import { sortCalls, type CallRankContext, type RankableCall } from './homeCallsList';
import type { PublicListing } from '../components/discover/discoveryApi';

// ── Calls ────────────────────────────────────────────────────────────────────

/** How many other calls the "Also live" card lists before "N more calls". */
export const ALSO_LIVE_ROWS = 2;

/**
 * The call that gets the big card, and the rest in order. Same ranking as the
 * old "Happening now" list (utils/homeCallsList): your own call first, then the
 * call with the most of your friends, then the biggest. The caller keeps the
 * order stable across presence churn (nextCallOrder), so the hero never jumps
 * because someone's mic blipped.
 */
export function spotlightSplit<T extends RankableCall>(ordered: readonly T[]): { hero: T | null; rest: T[] } {
    if (ordered.length === 0) return { hero: null, rest: [] };
    return { hero: ordered[0], rest: ordered.slice(1) };
}

/** Convenience for callers without a kept order (tests, one-off renders). */
export function rankForSpotlight<T extends RankableCall>(calls: readonly T[], ctx: CallRankContext): { hero: T | null; rest: T[] } {
    return spotlightSplit(sortCalls(calls, ctx));
}

/** Whole minutes since a call started, or null when we don't know (voice channels have no start). */
export function minutesLive(startedAt: number | null, now: number): number | null {
    if (startedAt === null || !Number.isFinite(startedAt)) return null;
    return Math.max(0, Math.floor((now - startedAt) / 60_000));
}

// ── Onboarding ───────────────────────────────────────────────────────────────

/** The server everyone is invited into at signup. There is no flag on the
 *  server row for it, so it is matched by name, and never when you own it
 *  (the owner's own account is a real member of a real server). A look-alike
 *  name only changes whether a stranger sees the server directory, which is
 *  harmless either way. */
export const OFFICIAL_SERVER_NAMES = ['cipherline official'];
export function isOfficialServer(server: { name: string; owner_user_id?: string | null }, userId: string): boolean {
    if (server.owner_user_id && server.owner_user_id === userId) return false;
    return OFFICIAL_SERVER_NAMES.includes(server.name.trim().toLowerCase());
}

export interface OnboardingInput {
    userId: string;
    friendsCount: number;
    servers: ReadonlyArray<{ name: string; owner_user_id?: string | null }>;
    /** The person closed the checklist with "Hide". */
    hidden: boolean;
    /** Lists are still the empty defaults (nothing cached, network not back):
     *  say nothing rather than flash "Welcome" at an old account. */
    loaded: boolean;
}

export interface OnboardingView {
    /** "Bring your people" checklist at the top of Home. */
    checklist: boolean;
    /** Server directory below it (owner 2026-12-12: no server, or only the official one). */
    directory: boolean;
    hasFriend: boolean;
    hasOwnServer: boolean;
    hasRealServer: boolean;
}

export function onboardingView(i: OnboardingInput): OnboardingView {
    const real = i.servers.filter(s => !isOfficialServer(s, i.userId));
    const hasRealServer = real.length > 0;
    const hasOwnServer = real.some(s => !!s.owner_user_id && s.owner_user_id === i.userId);
    const hasFriend = i.friendsCount > 0;
    if (!i.loaded) return { checklist: false, directory: false, hasFriend, hasOwnServer, hasRealServer };
    return {
        // Only while the account is still new in the ways that matter: no
        // friend yet, or no server of its own beyond the official one. An
        // established account never sees it, even with a step left undone.
        checklist: !i.hidden && (!hasFriend || !hasRealServer),
        directory: !hasRealServer,
        hasFriend, hasOwnServer, hasRealServer,
    };
}

export const onboardingHiddenKey = (userId: string) => `cipherline_home_onboarding_hidden_${userId}`;

// ── Discover cache ───────────────────────────────────────────────────────────

/** Home's Discover cards, last seen. Public listing data; capped. */
export const homeDiscoverKey = (userId: string) => `cipherline_home_discover_${userId}`;
const DISCOVER_CACHE_MAX = 12;

export function readHomeDiscover(userId: string): PublicListing[] | null {
    if (!userId) return null;
    try {
        const raw = secureLocalStore.getItem(homeDiscoverKey(userId));
        if (!raw) return null;
        const parsed = JSON.parse(raw);
        if (!Array.isArray(parsed)) return null;
        return parsed.filter(isListing).slice(0, DISCOVER_CACHE_MAX);
    } catch { return null; }
}

export function writeHomeDiscover(userId: string, items: readonly PublicListing[]): void {
    if (!userId) return;
    try { secureLocalStore.setItem(homeDiscoverKey(userId), JSON.stringify(items.slice(0, DISCOVER_CACHE_MAX))); } catch { /* cache only */ }
}

function isListing(v: unknown): v is PublicListing {
    const l = v as PublicListing;
    return !!l && typeof l.slug === 'string' && typeof l.name === 'string' && typeof l.server_id === 'string'
        && typeof l.tagline === 'string' && Array.isArray(l.tags);
}

// ── First paint ──────────────────────────────────────────────────────────────

/**
 * The avatar ids Home paints in its first screen, most visible first: the
 * conversations and friends it lists. Dashboard warms these from the on-disk
 * avatar cache BEFORE the loading screen lifts (bounded), so the first frame
 * of Home has real pictures instead of placeholders fading into them.
 */
export function homeFirstPaintAvatarIds(input: {
    conversations: ReadonlyArray<{ avatar_url?: string | null; other_user_id?: string | null }>;
    friends: ReadonlyArray<{ user_id?: string; avatar_url?: string | null }>;
    /** Server rail icons (attachment ids). Always on screen, so they go first. */
    serverIcons?: ReadonlyArray<string>;
    max?: number;
}): string[] {
    const out: string[] = [];
    const seen = new Set<string>();
    const add = (id: string | null | undefined) => {
        if (!id || seen.has(id)) return;
        seen.add(id); out.push(id);
    };
    for (const id of input.serverIcons ?? []) add(id);
    const friendAvatar = new Map<string, string>();
    for (const f of input.friends) if (f.user_id && f.avatar_url) friendAvatar.set(f.user_id, f.avatar_url);
    for (const c of input.conversations.slice(0, 24)) add(c.avatar_url ?? (c.other_user_id ? friendAvatar.get(c.other_user_id) : null));
    for (const f of input.friends) add(f.avatar_url);
    return out.slice(0, input.max ?? 80);
}

/** How long the loading screen may wait for those avatars. Past this, Home opens anyway. */
export const HOME_AVATAR_WARM_BUDGET_MS = 350;
