import { openInviteKeysAfterJoin } from '../utils/inviteKeySecret';
import { APPS_WS_EVENT, type AppsWsDetail } from '../utils/apps/appsEvents';
import { applyBotVoiceEvent } from '../utils/botVoice/botRoster';
import { acceptWithGates } from '../utils/safety';
import { MINIAPPS_FEATURE_HEADERS } from '../miniapps/api';
import { shareInflight } from '../utils/inflightShare';
import { useState, useEffect, useCallback, useRef } from 'react';
import axios from 'axios';
import { API_BASE } from '../constants';
import { takeBootFetch } from '../utils/bootFetch';
import { apiUrl } from '../utils/apiPath';
import { secureLocalStore } from '../utils/secureLocalStore';
import type { CallNamingSettings, CallMediaByUser, DividerStyle } from '@cipherline/shared';
import { isQuietRenameRefusal } from '../utils/callNaming';
import { applyCallMediaSeed, callMediaEntriesFromCalls } from '../utils/callMediaPresence';
import { fetchWithRetry } from '../utils/fetchWithRetry';
import { huddleJoinHeaders } from '../utils/callJoinFlow';
import { removeParticipantFromCall, addSpawnedCall } from '../utils/joinView';
import { keepGuestCallInSnapshot, mergeGuestCallRoster, dropGuestCall, type GuestCallRef } from '../utils/guestCallRoster';
import { leaveRequestBody } from '../utils/endCallOnLeave';
import { applyHuddleCallsLoadFailure, huddleCallsLoadFailureReason, participantEventNeedsReload } from '../utils/huddleCallsLoad';
import type { DiscordTemplatePreview, DiscordTemplateImportRequest } from '../utils/discordTemplate';
import type { GuildImportRequest, GuildPreview } from '../utils/discordImport/types';
import { t } from '../i18n';

/**
 * Local cache for the server list and each server's channels/categories.
 *
 * Unlike messages, none of this was cached at all — every launch re-fetched it,
 * and `GET /servers/:id/channels` is not cheap (it resolves permissions for
 * every channel). So the sidebar sat empty until the network round-trips
 * landed, on every single boot. These caches paint immediately and are
 * replaced by the network result when it arrives (stale-while-revalidate).
 *
 * Keyed with the userId INSIDE the key on purpose: secureLocalStore encrypts
 * per-account records under a per-user subkey derived from a userId found in
 * the key (see ownerFor). Without it these would land master-tier, readable by
 * any other account on the device — and which servers you're in is exactly the
 * social-graph metadata that's supposed to stay on-device and per-account.
 *
 * NOTE ON STALENESS: cached channels carry `my_permissions`, which can be out
 * of date for the moment before revalidation. That is safe by design — the
 * client's permission checks are UX-only mirrors and the server enforces every
 * gate independently (see CLAUDE.md). Never let anything load-bearing depend
 * on these values being fresh.
 */
const serversCacheKey = (userId: string) => `cipherline_servers_${userId}`;
/**
 * The icon attachment ids of the servers cached from last session (rail order),
 * read synchronously. Dashboard warms these from the on-disk avatar cache before
 * the loading screen lifts, so the rail's icons paint solid on the first frame
 * instead of the 2-letter abbreviations swapping to pictures one by one.
 */
/** Last session's server list for this account, or [] (none, or a corrupt cache: the network fetch is the source of truth). */
function readCachedServers(userId: string | null | undefined): ServerInfo[] {
    if (!userId) return [];
    try {
        const cached = secureLocalStore.getItem(serversCacheKey(userId));
        if (!cached) return [];
        const parsed = JSON.parse(cached);
        return Array.isArray(parsed) ? parsed : [];
    } catch { return []; }
}

export function readCachedServerIconIds(userId: string): string[] {
    try {
        const cached = secureLocalStore.getItem(serversCacheKey(userId));
        if (!cached) return [];
        const parsed = JSON.parse(cached);
        if (!Array.isArray(parsed)) return [];
        const out: string[] = [];
        for (const s of parsed) {
            const id = s && typeof s === 'object' ? (s as { icon_attachment?: unknown }).icon_attachment : null;
            if (typeof id === 'string' && id) out.push(id);
        }
        return out;
    } catch { return []; }
}
const channelsCacheKey = (userId: string, serverId: string) =>
    `cipherline_srv_channels_${userId}_${serverId}`;

export interface ServerInfo {
    server_id: string;
    name: string;
    description: string | null;
    /** Encrypted attachment id; key+nonce are stored ALONGSIDE on the server
     *  (icons are public-by-design, see Server entity comment for the privacy
     *  rationale). Null when no icon has been uploaded. */
    icon_attachment: string | null;
    icon_key_b64: string | null;
    icon_nonce_b64: string | null;
    banner_attachment: string | null;
    banner_key_b64: string | null;
    banner_nonce_b64: string | null;
    owner_user_id: string;
    created_at: string;
    /** Server-wide default notification level set by an admin.
     *  'all' = all messages; 'mentions' = @mentions only.
     *  Defaults to 'all' if absent (older API). */
    default_notification_level?: 'all' | 'mentions';
    /** Channel where system events (join/leave/kick/ban) are posted.
     *  Null or absent = system messages disabled. */
    system_channel_id?: string | null;
    /** Message card styles in this server's channels (Server Settings →
     *  Overview): 'on' | 'no_animation' | 'off'. Absent / null = 'on'
     *  (older API, or never changed). Clients honour it in channels only. */
    message_styles?: import('@cipherline/shared').ServerMessageStyles | null;
    /** Server guide on/off (owner 2026-12-06, "server guide should be optional"). false = off: members don't get "Server guide"
     *  in the server menu (managers still do, to turn it back on). Absent / null / true = on (older API, or never changed).
     *  Read it through `guideIsOn` / `guideInMenu` in components/server/menu/serverGuideModel.ts. */
    guide_enabled?: boolean | null;
    /** What kind of pause the caller is under here (timeout / hold / quarantine), told to THEM only. Raw wire value; parsed by utils/modState/memberState.ts. */
    restriction?: unknown;
    /** LEGACY. Used to mark a server in a 60-day lapsed-owner deletion grace
     *  period. That policy was retired 2026-10-04 (every plan may own servers);
     *  the API now always sends null and nothing renders it. */
    owner_lapsed_at?: string | null;
}

export interface ChannelInfo {
    channel_id: string;
    server_id: string;
    /** 'app': an in-chat app's channel (contract §11.1); only sent to clients that advertise `X-CL-Features: miniapps1`. */
    kind: 'text' | 'voice' | 'huddle' | 'app';
    name: string;
    /** App channels only: the install that lives here, its app id and where it runs (contract §10). */
    miniapp_install_id?: string | null;
    miniapp_app_id?: string | null;
    miniapp_platforms?: string[] | null;
    /** The app may notify: its row's menu offers "Notifications" (contract §25.3). */
    miniapp_notify?: boolean;
    /** Description / topic, plaintext metadata. */
    topic: string | null;
    /** Optional emoji rendered before the channel name (legacy). */
    icon_emoji: string | null;
    /** Lucide-icon identifier (preferred when set). */
    icon_name: string | null;
    position: number;
    /** Category the channel is grouped under in the sidebar — null = uncategorized. */
    parent_category_id: string | null;
    active_call_session_id: string | null;
    /** Max participants allowed across all active calls under this Huddle. Null = unlimited. */
    member_limit: number | null;
    /** Max concurrent active calls under this Huddle. Null = unlimited. */
    max_calls: number | null;
    /** Calls channels only: the "Call names" setting (always a full object
     *  from a current API; absent from an older one — read it through
     *  `callNamingOf`, which fills the defaults). */
    call_naming?: CallNamingSettings;
    /** Calls channels only: a call here ENDS FOR EVERYONE when the person who
     *  started it leaves on purpose ("End call when the starter leaves",
     *  Calls channel settings). Server-owned; absent from an older API = off.
     *  Read it through `endsWhenStarterLeaves` (utils/endCallOnLeave). */
    end_call_when_starter_leaves?: boolean;
    /** Text channels: seconds a member must wait between messages (0 / absent =
     *  off). Server-enforced; this is for display. Read it through
     *  `slowmodeSecondsOf` (utils/channelModeration). */
    slowmode_seconds?: number;
    /** Text channels: age-restricted (NSFW). The API refuses the channel's
     *  history until the account confirmed 18+. */
    age_restricted?: boolean;
    /** Present on an age-restricted channel: has THIS account confirmed 18+?
     *  Read it through `isChannelAgeGated`. */
    age_gate_confirmed?: boolean;
    /** Resolved effective permissions for the current user in this channel.
     *  Serialised as a decimal BigInt string by the API — parse with BigInt(ch.my_permissions).
     *  Present only for server channels; undefined for locally-constructed channel objects. */
    my_permissions?: string;
    /** Calls channels only: may I START a new call here? Absent from an API
     *  that predates START_CALLS — see utils/startCallsGate.ts. */
    can_start_call?: boolean;
    /** Highest registered Sender-Key epoch for this (text) channel — 0 means
     *  no one has ever minted a key for it yet; undefined for non-API-sourced
     *  channel objects. Drives the mint-vs-wait decision in Dashboard's
     *  channel-key bootstrap (src/utils/channelKeyDistribution.ts). */
    latest_epoch?: number;
    /** Whether EVERY member of the server can see this channel ('all') or
     *  only some ('restricted' — the member sidebar then asks the server who,
     *  via utils/channelViewerCache). Absent from an older API, which is
     *  treated as 'all' (no filtering). */
    view_scope?: 'all' | 'restricted';
}

export interface CategoryInfo {
    category_id: string;
    server_id: string;
    name: string;
    position: number;
    /** 'text' = left sidebar panel; 'huddle' = right context panel. */
    kind: 'text' | 'huddle';
    /** Lucide icon identifier for the category header. Null = kind default. */
    icon_name: string | null;
    /** Sub-categories: the parent (top-level) category; null/absent = a
     *  top-level category. Only sent to clients that ask for the tree
     *  (`GET .../categories?tree=1`); one level of nesting. */
    parent_category_id?: string | null;
    /** @deprecated Retired (free emoji icons); ignored. Sub-categories use `icon_name`. */
    icon_emoji?: string | null;
    /** DIVIDER CATEGORY (top-level only): its header is drawn as a labelled
     *  divider in this style ('label' | 'header' | 'pill' | 'text'). null /
     *  absent = an ordinary category. */
    header_style?: string | null;
    /** The divider colour of a divider category (`#rrggbb`); null = default gold. */
    header_color?: string | null;
}

/** A decorative divider in the channel list (purely visual; no permissions).
 *  `parent_category_id` is its container (null = the top of the list). */
export interface DividerInfo {
    divider_id: string;
    server_id: string;
    parent_category_id: string | null;
    /** Which list: the text channel list (default / absent) or the Calls panel. */
    list_kind?: 'text' | 'calls';
    position: number;
    /** A newer server's unknown style draws as `line`. */
    style: DividerStyle;
    label: string | null;
    /** @deprecated Retired (free emoji icons); ignored. */
    emoji?: string | null;
    /** `#rrggbb`; label styles only. Null = the default (Glow gold). */
    color: string | null;
}

/**
 * One active call under a Huddle (server channel of kind='huddle').
 * Lifetime: spawned on click, destroyed when the last participant leaves.
 * `participants` is a live mirror of the server's per-call presence.
 */
export interface HuddleCallInfo {
    call_id: string;
    huddle_id: string;
    name: string;
    spawner_user_id: string;
    spawned_at: string;
    participants: string[];
    /** Speaking bots in the call (bot user ids), listed like members but never counted as people. */
    bots?: string[];
    /** Display only, never from the server: a stable React key for a call this
     *  client drew before the server had it (see utils/joinView.ts). */
    render_key?: string;
    /** Camera / screen-share flags as of the snapshot this call came from
     *  (seed or list). SNAPSHOT ONLY — the live value is the
     *  utils/callMediaPresence store, which every renderer reads; this field
     *  is never updated by WS events. Optional: older APIs omit it. */
    media?: CallMediaByUser;
}

export interface ServerMemberInfo {
    user_id: string;
    nickname: string | null;
    joined_at: string;
}

/** How long a `huddle:participant` join for an unknown call waits before the
 *  map is checked again (see applyHuddleParticipant). */
const UNKNOWN_CALL_RECHECK_MS = 1500;

export function useServers(token: string | null, userId?: string | null, deviceId?: string | null) {
    // Last session's list is the FIRST render's list (home-interactive 2026-12-18): the rail is drawn in the first
    // build, not one render later from the cache effect below (which stays, for a userId that arrives later).
    const [servers, setServers] = useState<ServerInfo[]>(() => readCachedServers(userId));
    // Latest list for synchronous reads (removeServerLocal must return the
    // removed entry without relying on a setState updater having run).
    const serversRef = useRef<ServerInfo[]>([]);
    serversRef.current = servers;
    const [loading, setLoading] = useState(false);
    const [serversError, setServersError] = useState<string | null>(null);
    const [channels, setChannels] = useState<Record<string, ChannelInfo[]>>({});
    // P2-REND-18: per-server loading flag so fast switching between servers
    // doesn't clear the flag while a request for the new server is in flight.
    const [channelsLoading, setChannelsLoading] = useState<Record<string, boolean>>({});
    const [categories, setCategories] = useState<Record<string, CategoryInfo[]>>({});
    /** Channel-list dividers per server (already filtered server-side to the
     *  containers this member can see). */
    const [dividers, setDividers] = useState<Record<string, DividerInfo[]>>({});
    // What loadChannels last saw in state, so a revalidation of a list already on screen can run silently (see loadChannels).
    const channelListsRef = useRef({ channels, categories, dividers });
    channelListsRef.current = { channels, categories, dividers };
    /** Active Huddle calls keyed by huddle (channel) id. Updated reactively
     *  via the four `huddle:*` WS events; see useRealtime. */
    const [huddleCalls, setHuddleCalls] = useState<Record<string, HuddleCallInfo[]>>({});
    // Latest map for synchronous reads outside a setState updater (the
    // unknown-call check in applyHuddleParticipant).
    const huddleCallsRef = useRef<Record<string, HuddleCallInfo[]>>({});
    huddleCallsRef.current = huddleCalls;
    /**
     * Resolved server-level permission bitfield for the calling user, keyed
     * by server_id. Fetched from `GET /v1/servers/:id/me/permissions`.
     * Use with `hasPermission` from `@cipherline/shared` — do NOT hardcode
     * owner checks on the frontend; use this instead.
     */
    const [myPermissions, setMyPermissions] = useState<Record<string, bigint>>({});

    const loadServers = useCallback(async () => {
        if (!token) return;
        setLoading(true);
        setServersError(null);
        try {
            // The first call takes the request started at session restore (utils/bootFetch.ts).
            const res = await takeBootFetch('servers', token, () => axios.get(`${API_BASE}/servers`, {
                headers: { Authorization: `Bearer ${token}` },
            }));
            const fetched = res.data ?? [];
            setServers(fetched);
            if (userId) {
                try {
                    secureLocalStore.setItem(serversCacheKey(userId), JSON.stringify(fetched));
                } catch { /* quota — cache is an optimisation, never required */ }
            }
        // eslint-disable-next-line @typescript-eslint/no-explicit-any -- caught value is dynamic (axios / DOMException / Error); fields are read defensively
        } catch (err: any) {
            console.error('[useServers] Failed to load servers:', err);
            // P2-REND-18: surface error so callers can show a retry prompt.
            setServersError(err?.message ?? t('Failed to load servers'));
        } finally {
            setLoading(false);
        }
    }, [token, userId]);

    /**
     * Optimistic leave: take a server off the rail NOW. Returns the removed
     * entry (with its index) so a failed leave can put it back exactly where it
     * was via `restoreServerLocal`. The server stays authoritative — the caller
     * reconciles with `loadServers()` afterwards.
     */
    const removeServerLocal = useCallback((serverId: string): { server: ServerInfo; index: number } | null => {
        const prev = serversRef.current;
        const index = prev.findIndex(s => s.server_id === serverId);
        if (index < 0) return null;
        const removed = { server: prev[index], index };
        setServers(cur => cur.filter(s => s.server_id !== serverId));
        return removed;
    }, []);

    /** Undo `removeServerLocal` (leave failed). No-op if it is already back. */
    const restoreServerLocal = useCallback((entry: { server: ServerInfo; index: number } | null) => {
        if (!entry) return;
        setServers(prev => {
            if (prev.some(s => s.server_id === entry.server.server_id)) return prev;
            const next = [...prev];
            next.splice(Math.min(entry.index, next.length), 0, entry.server);
            return next;
        });
    }, []);

    /**
     * Paint the server list from cache the moment a userId is known, so the
     * rail isn't empty while the network fetch above is in flight. Never
     * clobbers a result that already landed — if `servers` is non-empty the
     * fresh data won the race and the cache is stale by definition.
     */
    useEffect(() => {
        const cached = readCachedServers(userId);
        if (cached.length > 0) setServers(prev => (prev.length > 0 ? prev : cached));
    }, [userId]);

    /**
     * Fetch the calling user's resolved server-level permissions and cache
     * them in `myPermissions[serverId]`. Called when a server is selected.
     * Non-fatal: a failure leaves the previous value (or 0n if first load).
     */
    const loadMyPermissions = useCallback(async (serverId: string) => {
        if (!token) return;
        try {
            const res = await axios.get(apiUrl`/servers/${serverId}/me/permissions`, {
                headers: { Authorization: `Bearer ${token}` },
            });
            const bits = BigInt(res.data?.permissions ?? '0');
            setMyPermissions(prev => (prev[serverId] === bits ? prev : { ...prev, [serverId]: bits }));
        } catch (err) {
            console.error('[useServers] Failed to load permissions for', serverId, err);
        }
    }, [token]);

    /** GET the dividers this member may see. Never throws: an API that
     *  predates dividers (404) is "no dividers" ([]); any other failure is
     *  null = keep whatever is already shown. */
    const fetchDividers = useCallback(async (serverId: string): Promise<DividerInfo[] | null> => {
        if (!token) return null;
        try {
            const res = await axios.get(apiUrl`/servers/${serverId}/dividers?list=all`, {
                headers: { Authorization: `Bearer ${token}` },
            });
            return Array.isArray(res.data) ? res.data as DividerInfo[] : [];
        } catch (err) {
            return axios.isAxiosError(err) && err.response?.status === 404 ? [] : null;
        }
    }, [token]);

    const loadChannels = useCallback(async (serverId: string): Promise<ChannelInfo[] | null> => {
        if (!token) return null;
        // Paint this server's channels from cache first so opening a server is
        // instant instead of waiting on a permission-resolving round-trip.
        // Only fills a gap — never overwrites a list already in state, which
        // would be fresher than the cache by definition.
        if (userId) {
            try {
                const cached = secureLocalStore.getItem(channelsCacheKey(userId, serverId));
                if (cached) {
                    const parsed = JSON.parse(cached);
                    if (Array.isArray(parsed?.channels)) {
                        setChannels(prev => (prev[serverId] ? prev : { ...prev, [serverId]: parsed.channels }));
                        setCategories(prev => (prev[serverId] ? prev : { ...prev, [serverId]: parsed.categories ?? [] }));
                        setDividers(prev => (prev[serverId] ? prev : { ...prev, [serverId]: parsed.dividers ?? [] }));
                    }
                }
            } catch { /* corrupt cache — the fetch below is the source of truth */ }
        }
        // A list already in state is revalidated silently: the loading flag only drives an empty-list skeleton (ServerChannelList) and
        // the leave-the-open-channel guard, which fires on the fresh list anyway, so flipping it true then false cost two full
        // Dashboard commits per server click for nothing. Likewise a refetch that returns the same lists replaces nothing (no commit).
        const hadList = !!channelListsRef.current.channels[serverId];
        // P2-REND-18: flag per serverId to avoid clearing another server's spinner.
        if (!hadList) setChannelsLoading(prev => ({ ...prev, [serverId]: true }));
        try {
            // Load channels, categories, and own permissions in parallel.
            const [chRes, catRes, divRes] = await Promise.all([
                // Shared with the key sweep's list fetch (Dashboard.requestMissingChannelKeys)
                // when both fire for the same server at once - one request, not two.
                shareInflight(`ch:${token}:${serverId}`, () => axios.get(apiUrl`/servers/${serverId}/channels`, {
                    headers: { Authorization: `Bearer ${token}`, ...MINIAPPS_FEATURE_HEADERS },
                })),
                // `tree=1`: this build draws sub-categories (without it the API
                // flattens them for older clients).
                axios.get(apiUrl`/servers/${serverId}/categories?tree=1`, {
                    headers: { Authorization: `Bearer ${token}` },
                }).catch(() => ({ data: [] })), // tolerate older API instances
                fetchDividers(serverId),
                loadMyPermissions(serverId),     // fire-and-forget into myPermissions
            ]);
            const fetchedChannels: ChannelInfo[] = chRes.data ?? [];
            const fetchedCategories: CategoryInfo[] = catRes.data ?? [];
            const same = (a: unknown, b: unknown) => { try { return JSON.stringify(a) === JSON.stringify(b); } catch { return false; } };
            setChannels(prev => (same(prev[serverId], fetchedChannels) ? prev : { ...prev, [serverId]: fetchedChannels }));
            setCategories(prev => (same(prev[serverId], fetchedCategories) ? prev : { ...prev, [serverId]: fetchedCategories }));
            if (divRes) setDividers(prev => (same(prev[serverId], divRes) ? prev : { ...prev, [serverId]: divRes }));
            const fetchedDividers: DividerInfo[] = divRes ?? [];
            if (userId) {
                try {
                    secureLocalStore.setItem(
                        channelsCacheKey(userId, serverId),
                        JSON.stringify({ channels: fetchedChannels, categories: fetchedCategories, dividers: fetchedDividers }),
                    );
                } catch { /* quota — cache is an optimisation, never required */ }
            }
            // Callers that need to act on the fresh list immediately (e.g.
            // minting keys for a just-created server's channels) would
            // otherwise have to wait a render for the `channels` state to
            // reflect this — returning it directly avoids that race.
            return fetchedChannels;
        } catch (err) {
            console.error('[useServers] Failed to load channels for', serverId, err);
            return null;
        } finally {
            if (!hadList) setChannelsLoading(prev => (prev[serverId] ? { ...prev, [serverId]: false } : prev));
        }
    }, [token, userId, loadMyPermissions, fetchDividers]);

    /**
     * Apply a change to one server's channel list RIGHT NOW (state + the
     * persisted cache), without a round-trip. Used by the channel create /
     * rename / delete flows to show the result the moment the server has
     * accepted it (or, optimistically, before) instead of after a full
     * refetch of the list. The refetch still happens afterwards as a
     * reconcile, so this only has to be right for the common case.
     */
    const applyChannelsLocal = useCallback((serverId: string, update: (list: ChannelInfo[]) => ChannelInfo[]) => {
        setChannels(prev => {
            const base = prev[serverId];
            if (!base) return prev;
            const next = update(base);
            if (next === base) return prev;
            if (userId) {
                try {
                    const cached = secureLocalStore.getItem(channelsCacheKey(userId, serverId));
                    const parsed = cached ? JSON.parse(cached) : {};
                    secureLocalStore.setItem(
                        channelsCacheKey(userId, serverId),
                        JSON.stringify({ channels: next, categories: parsed?.categories ?? [], dividers: parsed?.dividers ?? [] }),
                    );
                } catch { /* cache is an optimisation, never required */ }
            }
            return { ...prev, [serverId]: next };
        });
    }, [userId]);

    /**
     * Pull the live list of calls under one Huddle. Called when the user
     * opens a server (any `kind='huddle'` channel found prompts a fetch),
     * when the user navigates between servers, and on reconnect.
     *
     * Only a 403 / 404 empties the channel. Any other failure (network drop,
     * timeout, 429, 5xx) leaves the roster we have: emptying it on those is
     * what made a live call vanish during a reconnect storm (owner report
     * 2026-11-23, see utils/huddleCallsLoad.ts).
     *
     * Concurrent loads of the same channel share one request: a reconnect
     * asks for the same channel from several places within a second, and
     * every extra copy spent the route's rate-limit budget for nothing.
     */
    const loadHuddleCalls = useCallback(async (huddleId: string) => {
        if (!token) return;
        try {
            const res = await shareInflight(`huddle-calls:${token}:${huddleId}`, () => axios.get(apiUrl`/huddles/${huddleId}/calls`, {
                headers: { Authorization: `Bearer ${token}` },
                timeout: 15000,
            }));
            setHuddleCalls(prev => ({ ...prev, [huddleId]: res.data ?? [] }));
            // Partial seed: replaces media only for the calls this list covers.
            applyCallMediaSeed(callMediaEntriesFromCalls(Array.isArray(res.data) ? res.data : []));
        } catch (err) {
            setHuddleCalls(prev => {
                const next = applyHuddleCallsLoadFailure(prev, huddleId, err);
                if (next === prev && (prev[huddleId]?.length ?? 0) > 0) {
                    console.warn(`[Huddles] calls list failed (${huddleCallsLoadFailureReason(err)}); keeping the roster we have`);
                }
                return next;
            });
        }
    }, [token]);

    /**
     * Replace the whole huddle-call map from the cross-server presence seed
     * (`GET /v1/voice-participants`).
     *
     * REPLACE, not merge — same reasoning as `setVoiceParticipants` in
     * Dashboard's `seedVoicePresence`: a call that ended since the last seed
     * must lose its entry, and a merge would strand it forever. The snapshot is
     * authoritative across every server the caller can see, so there is nothing
     * a merge would preserve that is still true.
     *
     * The one thing the snapshot deliberately drops is a call with zero
     * participants. Those are transient by construction (`leaveCall` destroys a
     * call the moment its last participant leaves) and an empty call is not
     * presence — it must not badge the rail or fill the Home deck.
     */
    const applyHuddleCallsSnapshot = useCallback((next: Record<string, HuddleCallInfo[]>, guest: GuestCallRef | null = null) => {
        // The one row the snapshot can never hold: the call a moved-in guest is
        // in, in a channel they cannot see (utils/guestCallRoster).
        setHuddleCalls(prev => keepGuestCallInSnapshot(next, prev, guest));
    }, []);

    /**
     * Roster of the call a moved-in guest is in. The server answers a guest with
     * that one call and refuses them once they are out of it. Unlike
     * loadHuddleCalls this never clears on failure: the guest is still in the
     * call, and a stale roster beats an empty one. `isCurrent` drops an answer
     * that lands after they left, which would otherwise bring the roster back.
     */
    const loadGuestCallRoster = useCallback(async (guest: GuestCallRef, isCurrent: () => boolean = () => true) => {
        if (!token) return;
        try {
            const res = await fetchWithRetry(() => axios.get(apiUrl`/huddles/${guest.huddleId}/calls`, {
                headers: { Authorization: `Bearer ${token}` },
                timeout: 15000,
            }));
            if (!isCurrent()) return;
            const rows: HuddleCallInfo[] = Array.isArray(res.data) ? res.data : [];
            setHuddleCalls(prev => mergeGuestCallRoster(prev, guest, rows));
            applyCallMediaSeed(callMediaEntriesFromCalls(rows.filter(r => r.call_id === guest.callId)));
        } catch (e) {
            console.warn('[GuestCall] could not load the call roster:', (e as Error)?.message ?? e);
        }
    }, [token]);

    /** The guest is out of the call: the server stops sending its events now. */
    const dropGuestCallRoster = useCallback((guest: GuestCallRef) => {
        setHuddleCalls(prev => dropGuestCall(prev, guest));
    }, []);

    /**
     * Apply a `huddle:call_spawned` WS event to local state. Idempotent —
     * if the call_id already exists in the bucket the spawn is dropped.
     */
    const applyHuddleSpawn = useCallback((huddleId: string, call: Omit<HuddleCallInfo, 'huddle_id' | 'participants'> & { participants?: string[] }) => {
        setHuddleCalls(prev => addSpawnedCall(prev, huddleId, call));
    }, []);

    /** Apply a `huddle:call_destroyed` WS event. */
    const applyHuddleDestroy = useCallback((huddleId: string, callId: string) => {
        setHuddleCalls(prev => {
            const bucket = prev[huddleId];
            if (!bucket) return prev;
            const next = bucket.filter(c => c.call_id !== callId);
            return { ...prev, [huddleId]: next };
        });
    }, []);

    /** Apply a `huddle:call_renamed` WS event. */
    const applyHuddleRename = useCallback((huddleId: string, callId: string, name: string) => {
        setHuddleCalls(prev => {
            const bucket = prev[huddleId];
            if (!bucket) return prev;
            const next = bucket.map(c => c.call_id === callId ? { ...c, name } : c);
            return { ...prev, [huddleId]: next };
        });
    }, []);

    /** Apply a `huddle:participant` WS event (join or leave).
     *
     *  A join for a call we do not have means our map lost a live call, and
     *  the event alone cannot rebuild it: re-read that one channel (see
     *  participantEventNeedsReload). */
    const applyHuddleParticipant = useCallback((
        huddleId: string,
        callId: string,
        userId: string,
        action: 'join' | 'leave',
    ) => {
        if (participantEventNeedsReload(huddleCallsRef.current, huddleId, callId, action)) {
            // Checked again a moment later, not acted on now: the server sends
            // `call_spawned` right before the spawner's join, and when both land
            // in one batch the spawn is not in the ref until the next render.
            // Re-reading on every spawn would cost one GET per viewer per call.
            setTimeout(() => {
                if (participantEventNeedsReload(huddleCallsRef.current, huddleId, callId, action)) {
                    void loadHuddleCalls(huddleId);
                }
            }, UNKNOWN_CALL_RECHECK_MS);
        }
        setHuddleCalls(prev => {
            const bucket = prev[huddleId];
            if (!bucket) return prev;
            const next = bucket.map(c => {
                if (c.call_id !== callId) return c;
                const set = new Set(c.participants);
                if (action === 'join') set.add(userId); else set.delete(userId);
                return { ...c, participants: Array.from(set) };
            });
            return { ...prev, [huddleId]: next };
        });
    }, [loadHuddleCalls]);

    // Voice bots joining / leaving a call, for everyone who can see it (utils/botVoice/botRoster).
    useEffect(() => {
        const onWs = (ev: Event) => {
            const detail = (ev as CustomEvent<AppsWsDetail>).detail;
            if (detail?.event === 'huddle:bot_voice') setHuddleCalls(prev => applyBotVoiceEvent(prev, detail.data));
        };
        window.addEventListener(APPS_WS_EVENT, onWs);
        return () => window.removeEventListener(APPS_WS_EVENT, onWs);
    }, []);

    /** POST a spawn-call request. Returns LiveKit connection details on success. */
    const spawnHuddleCall = useCallback(async (huddleId: string) => {
        if (!token) return null;
        const res = await axios.post(
            apiUrl`/huddles/${huddleId}/calls`,
            {},
            { headers: huddleJoinHeaders(token, deviceId), timeout: 15000 },
        );
        return res.data as {
            call_id: string;
            huddle_id: string;
            server_id: string;
            name: string;
            spawner_user_id: string;
            spawned_at: string;
            livekit_token: string;
            livekit_url: string;
            e2ee_key_b64: string;
            /** Present (true) when voice bots may join this call: connect in per-person key mode. */
            bot_voice?: boolean;
        };
    }, [token, deviceId]);

    /** POST a join-call request for an existing call. */
    const joinHuddleCall = useCallback(async (callId: string) => {
        if (!token) return null;
        const res = await axios.post(
            apiUrl`/huddles/calls/${callId}/join`,
            {},
            { headers: huddleJoinHeaders(token, deviceId), timeout: 15000 },
        );
        return res.data as {
            call_id: string;
            huddle_id: string;
            livekit_token: string;
            livekit_url: string;
            e2ee_key_b64: string;
            /** Present (true) when voice bots may join this call: connect in per-person key mode. */
            bot_voice?: boolean;
        };
    }, [token, deviceId]);

    /** Force-move another member into an existing call (needs MANAGE_CALL_MEMBERS).
     *  The server derives the source call itself — we only say who and where
     *  to. Throws on rejection so the caller can roll back its optimistic
     *  update and surface the server's message. */
    const moveMemberToCall = useCallback(async (callId: string, userId: string) => {
        if (!token) return null;
        const res = await axios.post(
            apiUrl`/huddles/calls/${callId}/move`,
            { user_id: userId },
            { headers: { Authorization: `Bearer ${token}` }, timeout: 15000 },
        );
        return res.data as { ok: true; call_id: string; source_call_id: string };
    }, [token]);

    /** Force-move a member into a Calls channel with no active call — the
     *  server spawns one first. */
    const moveMemberToNewCall = useCallback(async (huddleId: string, userId: string) => {
        if (!token) return null;
        const res = await axios.post(
            apiUrl`/huddles/${huddleId}/move`,
            { user_id: userId },
            { headers: { Authorization: `Bearer ${token}` }, timeout: 15000 },
        );
        return res.data as { ok: true; call_id: string; source_call_id: string };
    }, [token]);

    /** POST a leave-call request.
     *
     *  Retried (network errors, 5xx, 429): leave is idempotent server-side,
     *  and a leave that silently failed once used to strand the user in the
     *  call for everyone — themselves included — because the server never
     *  emitted their `huddle:participant` leave (owner report 2026-10-08,
     *  during a Postgres connection-exhaustion window). The server's
     *  reconciler is the backstop if every attempt fails. */
    const leaveHuddleCall = useCallback(async (callId: string, opts?: { deliberate?: boolean }) => {
        if (!token) return;
        // Take ourselves out of the call's card NOW, on every leave path
        // (Leave, switching calls, undoing a superseded join) — not when the
        // server's `huddle:participant` leave event arrives. When that event
        // was slow or lost the leaver kept seeing themselves in the call
        // "from the outside". Everyone else still follows the server.
        if (userId) {
            setHuddleCalls(prev => removeParticipantFromCall(prev, callId, userId));
        }
        try {
            // `deliberate: true` ONLY when the user chose to leave (Leave, or
            // switching calls). It is what lets the server end the call for
            // everyone when its channel has "End call when the starter leaves" on; every other leave
            // (an undone join, a failed connect) sends the body-less leave it
            // always did. Idempotent, so the retry cannot end a call twice.
            const body = leaveRequestBody(opts?.deliberate);
            // x-device-id makes the leave device-scoped server-side: a leave
            // is only trusted from the device that joined (or once LiveKit no
            // longer lists the account), so a late leave from another device
            // of ours cannot remove the one still in the call.
            const res = await fetchWithRetry(() => axios.post(
                apiUrl`/huddles/calls/${callId}/leave`,
                body,
                { headers: huddleJoinHeaders(token, deviceId), timeout: 15000 },
            ), { attempts: 4, baseDelayMs: 1000 });
            // Eagerly remove the call card when the server confirms it was
            // destroyed (last participant left). The WS event will also come
            // in and be a no-op since the call is already gone from state.
            const { destroyed } = (res.data ?? {}) as { destroyed?: boolean };
            if (destroyed) {
                setHuddleCalls(prev => {
                    const next = { ...prev };
                    for (const huddleId of Object.keys(next)) {
                        const bucket = next[huddleId];
                        if (bucket.some(c => c.call_id === callId)) {
                            next[huddleId] = bucket.filter(c => c.call_id !== callId);
                        }
                    }
                    return next;
                });
            }
        } catch { /* non-fatal */ }
    }, [token, userId, deviceId]);

    /** PATCH a rename. */
    const renameHuddleCall = useCallback(async (callId: string, name: string) => {
        if (!token) return;
        try {
            await axios.patch(
                apiUrl`/huddles/calls/${callId}`,
                { name },
                { headers: { Authorization: `Bearer ${token}` } },
            );
        } catch (err) {
            // The channel's "Call names" setting refused it (names locked, or
            // only managers may rename) — the menu offered Rename from a
            // stale copy of the setting. A quiet no-op, not an error.
            if (isQuietRenameRefusal(err)) return;
            throw err;
        }
    }, [token]);

    /** Categories (as a tree) AND dividers - the two halves of the channel
     *  list's structure, always reloaded together. */
    const reloadCategories = useCallback(async (serverId: string) => {
        if (!token) return;
        try {
            const [res, divs] = await Promise.all([
                axios.get(apiUrl`/servers/${serverId}/categories?tree=1`, {
                    headers: { Authorization: `Bearer ${token}` },
                }),
                fetchDividers(serverId),
            ]);
            setCategories(prev => ({ ...prev, [serverId]: res.data ?? [] }));
            if (divs) setDividers(prev => ({ ...prev, [serverId]: divs }));
        } catch (err) {
            console.error('[useServers] Failed to reload categories for', serverId, err);
        }
    }, [token, fetchDividers]);

    /** Optimistic local edits to the categories / dividers of one server (the
     *  sub-category + divider create/edit/delete/drag flows); the
     *  `server:channels_changed` echo reconciles. */
    const applyCategoriesLocal = useCallback((serverId: string, update: (list: CategoryInfo[]) => CategoryInfo[]) => {
        setCategories(prev => (prev[serverId] ? { ...prev, [serverId]: update(prev[serverId]) } : prev));
    }, []);
    const applyDividersLocal = useCallback((serverId: string, update: (list: DividerInfo[]) => DividerInfo[]) => {
        setDividers(prev => ({ ...prev, [serverId]: update(prev[serverId] ?? []) }));
    }, []);

    const createServer = useCallback(async (name: string): Promise<ServerInfo | null> => {
        if (!token) return null;
        try {
            const res = await axios.post(
                `${API_BASE}/servers`,
                { name },
                { headers: { Authorization: `Bearer ${token}` } },
            );
            const server = res.data as ServerInfo;
            // Reload the full list so the nav rail gets the canonical shape from
            // the DB (avoids undefined fields if the API response changes shape).
            await loadServers();
            return server;
        } catch (err) {
            console.error('[useServers] createServer failed:', err);
            throw err;
        }
    }, [token, loadServers]);

    /**
     * Import a Discord server template, step 1: the API fetches and maps the
     * template (the client never contacts discord.com) and returns a preview.
     * Errors propagate — the import UI maps their `code` to copy.
     */
    const previewDiscordTemplate = useCallback(async (link: string): Promise<DiscordTemplatePreview> => {
        if (!token) throw new Error('Not signed in');
        const res = await axios.post(
            `${API_BASE}/server-templates/discord/preview`,
            { link },
            { headers: { Authorization: `Bearer ${token}` } },
        );
        return res.data as DiscordTemplatePreview;
    }, [token]);

    /** Step 2: build the server from the template (one server-side transaction). */
    const importDiscordTemplate = useCallback(async (req: DiscordTemplateImportRequest): Promise<ServerInfo | null> => {
        if (!token) return null;
        const res = await axios.post(
            `${API_BASE}/server-templates/discord/import`,
            req,
            { headers: { Authorization: `Bearer ${token}` } },
        );
        const server = res.data as ServerInfo;
        await loadServers();
        return server;
    }, [token, loadServers]);

    /** "Import from Discord" (live guild), step 1: the API maps the snapshot the desktop read with the user's own bot. */
    const previewDiscordGuild = useCallback(async (guild: Record<string, unknown>): Promise<GuildPreview> => {
        if (!token) throw new Error('Not signed in');
        const res = await axios.post(
            `${API_BASE}/server-templates/discord/preview-guild`,
            { guild },
            { headers: { Authorization: `Bearer ${token}` } },
        );
        return res.data as GuildPreview;
    }, [token]);

    /** Step 2: build the NEW server in one server-side transaction. */
    const importDiscordGuild = useCallback(async (req: GuildImportRequest): Promise<ServerInfo> => {
        if (!token) throw new Error('Not signed in');
        const res = await axios.post(
            `${API_BASE}/server-templates/discord/import-guild`,
            req,
            { headers: { Authorization: `Bearer ${token}` } },
        );
        const server = res.data as ServerInfo;
        await loadServers();
        return server;
    }, [token, loadServers]);

    const joinServer = useCallback(async (code: string): Promise<{ server_id: string } | null> => {
        if (!token) return null;
        try {
            // Through the server's join gates: a puzzle is solved off-thread, a queued join is reported
            // as an error carrying the plain message (the invite prompt shows the full waiting screen).
            const outcome = await acceptWithGates(
                (body) => axios.post(apiUrl`/invites/${code}/accept`, body, { headers: { Authorization: `Bearer ${token}` } }),
                window.electronAPI?.solvePow,
            );
            if (outcome.kind !== 'joined') {
                const message = outcome.kind === 'pending'
                    ? t('Your request to join {value} was sent. A moderator needs to approve it; we will tell you when they do.', { value: outcome.serverName ?? 'this server' })
                    : outcome.message;
                throw Object.assign(new Error(message), { response: { data: { message } } });
            }
            // Reload servers list so the new server appears in the rail
            await loadServers();
            await openInviteKeysAfterJoin(token, (outcome.data as { server_id?: string })?.server_id, code);
            return outcome.data as { server_id: string };
        } catch (err) {
            console.error('[useServers] joinServer failed:', err);
            throw err;
        }
    }, [token, loadServers]);

    // Load servers list on mount / token change
    useEffect(() => {
        loadServers();
    }, [loadServers]);

    return {
        servers,
        loading,
        serversError,
        channels,
        channelsLoading,
        categories,
        dividers,
        huddleCalls,
        myPermissions,
        loadServers,
        removeServerLocal,
        restoreServerLocal,
        loadChannels,
        applyChannelsLocal,
        loadMyPermissions,
        reloadCategories,
        applyCategoriesLocal,
        applyDividersLocal,
        loadHuddleCalls,
        loadGuestCallRoster,
        dropGuestCallRoster,
        applyHuddleCallsSnapshot,
        applyHuddleSpawn,
        applyHuddleDestroy,
        applyHuddleRename,
        applyHuddleParticipant,
        spawnHuddleCall,
        joinHuddleCall,
        leaveHuddleCall,
        moveMemberToCall,
        moveMemberToNewCall,
        renameHuddleCall,
        createServer,
        previewDiscordTemplate,
        importDiscordTemplate,
        previewDiscordGuild,
        importDiscordGuild,
        joinServer,
    };
}
