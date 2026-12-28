/**
 * Public-profile session cache + hover-intent prefetch for the profile card.
 *
 * ── Why ─────────────────────────────────────────────────────────────────────
 * "When opening people's profiles, their profile picture and banner take a
 * while to load." Measured in `components/profileOpenLatency.test.ts`, the
 * time was not in the image pipeline's caches (those are keyed by attachment
 * id and hit fine) but in WHEN the card was allowed to ask them:
 *
 *   - `ProfileModal` refetched `GET /auth/users/:id` on EVERY open and showed a
 *     skeleton in the avatar slot until it answered — even for an avatar that
 *     was already decrypted in memory because it was the thing just clicked.
 *     ~105 ms of skeleton per open, every open, in the latency model.
 *   - The banner's attachment id is only in that response, so its load could
 *     not start until the round trip finished — then paid two more serial API
 *     round trips (key, then download URL) and the media GET: ~430 ms cold.
 *   - Nothing ran before the click.
 *
 * This module removes the first and third, and gives the second a head start:
 *
 *   1. **Session cache** of the last response per user. A re-open renders the
 *      card from it immediately (stale-while-revalidate: it still refetches
 *      unless the copy is younger than FRESH_MS, and the fresh answer replaces
 *      it). Memory only, never persisted — bios and presence have no business
 *      on disk; the attachment IDS alone persist, in `peerIdentityCache`.
 *   2. **Ids everywhere they are already known.** Every response recorded here
 *      writes the avatar and banner ids into `peerIdentityCache`, and the
 *      friends list does the same at boot, so the card can start (or paint
 *      from cache) both images on the click instead of after the fetch.
 *   3. **Hover-intent prefetch** (`scheduleProfilePrefetch`): resting the
 *      pointer on a clickable avatar for HOVER_DWELL_MS fetches the profile
 *      and warms both images; pressing the button starts it with no dwell at
 *      all (the click lands ~100 ms later and joins the request in flight).
 *
 * ── Cost discipline ─────────────────────────────────────────────────────────
 * Every API request comes out of the account's shared `default` throttle
 * budget (300 / 60 s FIXED window — overspending it 429s the whole app, not
 * just profiles; see `useEncryptedAvatar`'s WARM_NETWORK_* notes). Hover
 * prefetch is a BET, so it is bounded three ways:
 *   - the dwell filters a pointer that is just passing over a list;
 *   - at most MAX_CONCURRENT_PREFETCH run at once, and an excess hover is
 *     DROPPED rather than queued (a queued bet fires late, when it is wrong);
 *   - a token bucket (PREFETCH_BURST, then one per PREFETCH_REFILL_MS) caps
 *     the sustained rate at ~24 profiles/min → ≤ ~72 req/min worst case (all
 *     cold: profile + key + URL), under a quarter of the budget.
 * A prefetch whose every answer is already in memory costs nothing and takes
 * no token. A press (`immediate`) is demand, not a bet: the card is about to
 * make exactly these requests anyway, so it skips the bucket and the cap.
 *
 * ── Privacy ─────────────────────────────────────────────────────────────────
 * Nothing new crosses a trust boundary. The requests are the ones opening the
 * card already makes; the server authorises each one (`getPublicProfile`'s
 * presence gate, the attachment friend/co-member gate) exactly as before, and
 * the images still decrypt client-side. The cache is per VIEWER — responses
 * depend on who asks (the presence gate) — and is dropped on an account
 * switch (`bindProfileCacheViewer`).
 */
import axios from 'axios';
import { apiUrl } from './apiPath';
import { TokenBucket } from './avatarWarmQueue';
import { preloadAvatar, peekAvatarUrl } from '../hooks/useEncryptedAvatar';
import {
    rememberUserAvatarId,
    rememberUserBannerId,
    rememberUserName,
    lookupUserAvatarId,
    lookupUserBannerId,
} from './peerIdentityCache';
import { noteBot } from './apps/botRegistry';
import type { ProfileBadge } from './profileBadges';
import type { UserStatus } from '../hooks/useUserStatus';
import { t } from '../i18n';

/** `GET /v1/auth/users/:id` — the public profile the card renders. */
export interface PublicProfile {
    user_id: string;
    username: string;
    discriminator: number | null;
    /** Present when this account is a bot. */
    bot?: { application_id: string; name: string } | null;
    avatar_url: string | null;
    banner_url: string | null;
    bio: string | null;
    status: UserStatus;
    custom_status_text: string | null;
    custom_status_emoji: string | null;
    /** ISO instant the custom status clears; absent on older servers. */
    custom_status_expires_at?: string | null;
    last_seen_at: string | null;
    /** Present on phones only (newer servers; same gate as `status`). */
    on_mobile?: boolean;
    /** Paying (or comped) account. Server-derived; absent on older servers. */
    is_pro?: boolean;
    /** True on Ultra (only ever with `is_pro`). Absent on an older server. */
    is_ultra?: boolean;
    /** Month ("YYYY-MM", UTC) the current Pro period began; month precision
     *  only. Null for a comped/undated account or a non-Pro one, absent on an
     *  older server. Drives the Pro badge's "member since" tooltip. */
    pro_since?: string | null;
    /** Admin-granted custom profile badges. Absent on an older server. */
    badges?: ProfileBadge[];
    /** IANA zone behind "local time"; friends-gateable (null when unset OR hidden from you). */
    time_zone?: string | null;
    /** Fields the owner restricted to friends. Only ever populated when YOU
     *  are allowed to see them (a friend, or yourself); drives the lock icon. */
    friends_only_fields?: string[];
    /** Profile customisation (all absent on an older server). Theme, decoration,
     *  effect and egg showcase are always public; widgets follow the `widgets`
     *  visibility field (null = none, or hidden from you). */
    profile_theme?: { primary: string; accent: string } | null;
    avatar_decoration?: string | null;
    profile_effect?: string | null;
    /** Retired 2026-10-24: newer servers always send []. */
    egg_showcase?: string[];
    /** Per-item knobs for the current decoration (d) / effect (e); null = defaults. */
    cosmetic_options?: import('./profileCosmetics').CosmeticOptions | null;
    /** Verified Steam (Steam OpenID), behind the `links` visibility. Null = none, or hidden from you. */
    steam?: { steam_id: string } | null;
    widgets?: { games: string[] } | null;
    /** Steam + socials (handles only; `links` visibility field). Null = none, or hidden from you. */
    links?: Array<{ platform: string; handle: string }> | null;
    /** Profile extras (all absent on an older server). `level` is server-computed and
     *  cosmetic-only. `showcase` lists only the blocks YOU may see, in order; `interests`
     *  is present only when that block is shown. `friends_since` is 'YYYY-MM' (friends only). */
    level?: number;
    /** The points behind `level` (public, same inputs); absent on an older server. */
    level_points?: number;
    /** Unlocked achievements (public); absent on an older server. */
    achievement_count?: number;
    high_five_count?: number;
    /** VIEWER-specific (absent on your own card and on an older server): you already high-fived them inside the 24 h window. */
    high_fived_today?: boolean;
    /** ISO time that window reopens; present only with `high_fived_today`. */
    high_five_again_at?: string | null;
    showcase?: { blocks: string[]; top_achievements: string[] };
    interests?: string[] | null;
    friends_since?: string | null;
}

/** A cached response younger than this satisfies an open with no refetch. */
const FRESH_MS = 30_000;
/** Users held in memory. A profile is a few hundred bytes. */
const MAX_ENTRIES = 300;
/** Pointer rest before a hover counts as intent. */
const HOVER_DWELL_MS = 120;
const MAX_CONCURRENT_PREFETCH = 2;
/**
 * ONE budget for every BACKGROUND profile read (the hover prefetch and the
 * chat's lazy name resolver). `GET /auth/users/:id` is throttled at 60/min per
 * account, counted per route, and a user-opened card must always fit under it:
 * burst 10 + 30/min sustained = at most 40 in the first minute, so >= 20/min
 * stay free for opens. The resolver used to fire one un-throttled request per
 * unknown name and spent the whole 60/min, so the card the owner then opened
 * got a 429 ("Could not load profile").
 */
const PREFETCH_BURST = 10;
const PREFETCH_REFILL_MS = 2_000;
/** Pause of ALL background lookups after any 429 when the server sends no Retry-After. */
const BG_PAUSE_DEFAULT_MS = 10_000;
const BG_PAUSE_MAX_MS = 60_000;
/** Resolver lookups waiting for a slot; beyond this a lookup is refused as busy (the caller retries later). */
const BG_QUEUE_MAX = 200;

/** Exported for tests — the numbers are the contract. */
export const __profilePrefetchTuning = {
    FRESH_MS, MAX_ENTRIES, HOVER_DWELL_MS, MAX_CONCURRENT_PREFETCH, PREFETCH_BURST, PREFETCH_REFILL_MS,
    BG_PAUSE_DEFAULT_MS, BG_PAUSE_MAX_MS, BG_QUEUE_MAX,
    RETRY_429_MS: 1_200, RETRY_429_MAX: 2,
} as const;

/** Why a profile could not be had: the account is gone, or the route is momentarily rate-limited. */
export class ProfileUnavailableError extends Error {
    readonly reason: 'gone' | 'busy';
    constructor(reason: 'gone' | 'busy') { super(`profile unavailable: ${reason}`); this.reason = reason; }
}

/** The line a profile card shows for a failed load. */
export function profileErrorText(e: unknown): string {
    if (e instanceof ProfileUnavailableError) {
        return e.reason === 'gone' ? t('This account no longer exists.') : t('Too many lookups at once. Give it a moment and try again.');
    }
    return t('Could not load profile.');
}

const httpStatus = (e: unknown): number | null =>
    (e as { response?: { status?: number } } | null)?.response?.status ?? null;
const sleep = (ms: number) => new Promise<void>(r => setTimeout(r, ms));

interface Entry { profile: PublicProfile; fetchedAt: number }

const cache = new Map<string, Entry>();
const inflight = new Map<string, Promise<PublicProfile>>();
let viewer: string | null = null;
/** Bumped on every viewer change; a response from an older generation is dropped. */
let generation = 0;
let activePrefetches = 0;
let prefetchBudget = new TokenBucket(PREFETCH_BURST, PREFETCH_REFILL_MS);
/** Background lane (resolver) lookups on the wire right now; shares MAX_CONCURRENT_PREFETCH with hover bets. */
let activeDisplay = 0;
/** Ids whose in-flight request belongs to the background lane (a failed 'busy' one is re-run by an open). */
const displayInflight = new Set<string>();
interface DisplayJob { userId: string; token: string; gen: number; resolve: (p: PublicProfile) => void; reject: (e: unknown) => void }
const displayQueue = new Map<string, DisplayJob>();
let bgPausedUntil = 0;
let pumpTimer: ReturnType<typeof setTimeout> | null = null;

/** A 429 on the profile route: hold every background lookup (not opens) for Retry-After. */
function noteRateLimited(e: unknown): void {
    const ra = Number((e as { response?: { headers?: Record<string, string> } } | null)?.response?.headers?.['retry-after']);
    const ms = Number.isFinite(ra) && ra > 0 ? ra * 1000 : BG_PAUSE_DEFAULT_MS;
    bgPausedUntil = Math.max(bgPausedUntil, Date.now() + Math.min(ms, BG_PAUSE_MAX_MS));
}
const bgPaused = (): boolean => Date.now() < bgPausedUntil;

/**
 * Scope the cache to the signed-in account. A different viewer (or none)
 * drops everything — the response to "who is this?" depends on who asks.
 */
export function bindProfileCacheViewer(userId: string | null | undefined): void {
    const next = userId ?? null;
    if (next === viewer) return;
    viewer = next;
    generation++;
    cache.clear();
    inflight.clear();
    for (const j of displayQueue.values()) j.reject(new Error('profile cache rebound'));
    displayQueue.clear();
}

/** The cached profile (any age), or null. Synchronous — for first paint. */
export function peekProfile(userId: string | null | undefined): PublicProfile | null {
    return userId ? (cache.get(userId)?.profile ?? null) : null;
}

/** Whether the cached copy is young enough to skip a revalidation. */
export function isProfileFresh(userId: string, maxAgeMs = FRESH_MS): boolean {
    const e = cache.get(userId);
    return !!e && Date.now() - e.fetchedAt < maxAgeMs;
}

/** Drop one user's cached profile (e.g. your own, right after editing it). */
export function invalidateProfile(userId: string | null | undefined): void {
    if (userId) cache.delete(userId);
}

/**
 * Your own profile was just edited: drop the cached copy and point the id
 * cache at the new images, so viewing your own card next shows the new
 * picture/banner rather than the old one for a round trip. `patch` is the
 * PATCH /auth/profile body — a key that is absent was not changed.
 */
export function noteProfileEdited(
    userId: string | null | undefined,
    patch: { avatar_url?: string | null; banner_url?: string | null; [k: string]: unknown },
): void {
    if (!userId) return;
    invalidateProfile(userId);
    if ('avatar_url' in patch) rememberUserAvatarId(userId, patch.avatar_url ?? null);
    if ('banner_url' in patch) rememberUserBannerId(userId, patch.banner_url ?? null);
}

/**
 * Record a profile response obtained elsewhere (the DM partner panel fetches
 * the same route) so the card opens from it. Also feeds the id cache.
 */
export function primeProfile(profile: Partial<PublicProfile> & { user_id: string }): void {
    if (!profile?.user_id) return;
    const full: PublicProfile = {
        username: '', discriminator: null, avatar_url: null, banner_url: null, bio: null,
        status: 'offline', custom_status_text: null, custom_status_emoji: null, last_seen_at: null,
        ...profile,
    };
    store(full);
}

function store(profile: PublicProfile): void {
    const uid = profile.user_id;
    cache.delete(uid);
    cache.set(uid, { profile, fetchedAt: Date.now() });
    if (cache.size > MAX_ENTRIES) {
        const oldest = cache.keys().next();
        if (!oldest.done) cache.delete(oldest.value);
    }
    // The ids are what make the NEXT open (and the next boot) start both images
    // on the click. `undefined` (an older server that omits the field) is
    // "learned nothing"; null is "they have none".
    rememberUserAvatarId(uid, profile.avatar_url);
    rememberUserBannerId(uid, profile.banner_url);
    rememberUserName(uid, profile.username);
    noteBot(uid, profile.bot);
}

/**
 * Fetch (or reuse) a user's public profile. Concurrent callers share ONE
 * request — the hover prefetch, the press and the card itself all join it.
 * Rejects on failure; the cache keeps whatever it had.
 */
export function fetchProfile(
    userId: string,
    token: string,
    opts?: { maxAgeMs?: number },
): Promise<PublicProfile> {
    // '__system__' is the synthetic sender of system rows, not an account: the
    // server answers 404 (it used to 500). Don't even ask.
    if (userId === '__system__') return Promise.reject(new Error('no profile for the system sender'));
    const maxAgeMs = opts?.maxAgeMs ?? 0;
    const cached = cache.get(userId);
    if (cached && maxAgeMs > 0 && Date.now() - cached.fetchedAt < maxAgeMs) return Promise.resolve(cached.profile);
    const pending = inflight.get(userId);
    if (pending) {
        // Joined a background request that was refused as rate-limited: an open is
        // demand, so run its own (retrying) request instead of inheriting the failure.
        if (displayInflight.has(userId)) {
            return pending.catch((e) => (e instanceof ProfileUnavailableError && e.reason === 'busy'
                ? fetchProfile(userId, token, opts) : Promise.reject(e)));
        }
        return pending;
    }
    const gen = generation;
    const p: Promise<PublicProfile> = requestProfile(userId, token, gen, __profilePrefetchTuning.RETRY_429_MAX)
        .finally(() => { if (inflight.get(userId) === p) inflight.delete(userId); });
    inflight.set(userId, p);
    return p;
}

async function requestProfile(userId: string, token: string, gen: number, retries429: number): Promise<PublicProfile> {
    for (let attempt = 0; ; attempt++) {
        try {
            const res = await axios.get(apiUrl`/auth/users/${userId}`, { headers: { Authorization: `Bearer ${token}` } });
            const profile = res.data as PublicProfile;
            // The server answers 200 with NO body for an id that has no user row.
            if (!profile || typeof profile !== 'object') throw new ProfileUnavailableError('gone');
            if (profile.user_id !== userId) throw new Error('unexpected profile response');
            if (gen === generation) store(profile);
            return profile;
        } catch (e) {
            const status = httpStatus(e);
            if (status === 404) throw new ProfileUnavailableError('gone');
            if (status === 429) {
                noteRateLimited(e);
                // The route is 60/min per account. Wait out the window rather than show an error box.
                if (attempt >= retries429) throw new ProfileUnavailableError('busy');
                const ra = Number((e as { response?: { headers?: Record<string, string> } }).response?.headers?.['retry-after']);
                await sleep(Number.isFinite(ra) && ra > 0 ? Math.min(ra, 5) * 1000 : __profilePrefetchTuning.RETRY_429_MS * (attempt + 1));
                continue;
            }
            throw e;
        }
    }
}

/**
 * BACKGROUND profile read for chat display (the lazy name resolver): same
 * cache and in-flight dedupe as `fetchProfile`, so a resolved sender is already
 * cached when their card opens. Unlike an open it is queued behind the shared
 * background budget (PREFETCH_BURST / PREFETCH_REFILL_MS), shares the
 * MAX_CONCURRENT_PREFETCH cap with hover bets, makes ONE attempt (no 429 retry
 * loop; the caller backs off) and is held entirely while a 429 pause is on.
 * Rejects `ProfileUnavailableError('gone')` for a missing account (final),
 * `'busy'` for a 429 or a full queue, anything else for a transient failure.
 */
export function fetchProfileForDisplay(userId: string, token: string): Promise<PublicProfile> {
    if (userId === '__system__') return Promise.reject(new ProfileUnavailableError('gone'));
    const cached = cache.get(userId);
    if (cached) return Promise.resolve(cached.profile);
    const pending = inflight.get(userId);
    if (pending) return pending;
    const queued = displayQueue.get(userId);
    if (queued) return new Promise((resolve, reject) => { const { resolve: r0, reject: j0 } = queued; queued.resolve = (v) => { r0(v); resolve(v); }; queued.reject = (e) => { j0(e); reject(e); }; });
    if (displayQueue.size >= BG_QUEUE_MAX) return Promise.reject(new ProfileUnavailableError('busy'));
    return new Promise<PublicProfile>((resolve, reject) => {
        displayQueue.set(userId, { userId, token, gen: generation, resolve, reject });
        pumpDisplayQueue();
    });
}

function pumpDisplayQueue(): void {
    if (pumpTimer) { clearTimeout(pumpTimer); pumpTimer = null; }
    const wake = (ms: number) => { pumpTimer = setTimeout(() => { pumpTimer = null; pumpDisplayQueue(); }, ms + 5); };
    while (displayQueue.size > 0) {
        if (bgPaused()) return wake(bgPausedUntil - Date.now());
        if (activePrefetches + activeDisplay >= MAX_CONCURRENT_PREFETCH) return; // a finishing lookup pumps again
        const job = displayQueue.values().next().value as DisplayJob;
        const hit = cache.get(job.userId);
        if (hit) { displayQueue.delete(job.userId); job.resolve(hit.profile); continue; } // an open got there first
        if (inflight.has(job.userId)) { // join an open's request rather than ask twice
            displayQueue.delete(job.userId);
            inflight.get(job.userId)!.then(job.resolve, job.reject);
            continue;
        }
        if (!prefetchBudget.tryTake()) return wake(PREFETCH_REFILL_MS);
        displayQueue.delete(job.userId);
        activeDisplay++;
        displayInflight.add(job.userId);
        const p: Promise<PublicProfile> = requestProfile(job.userId, job.token, job.gen, 0)
            .finally(() => {
                if (inflight.get(job.userId) === p) inflight.delete(job.userId);
                displayInflight.delete(job.userId);
                activeDisplay--;
                pumpDisplayQueue();
            });
        inflight.set(job.userId, p);
        p.then(job.resolve, job.reject);
    }
}

/** Start (or join) the image loads for a profile. Foreground lane: someone is pointing at it. */
function warmImages(avatarId: string | null | undefined, bannerId: string | null | undefined, token: string): Promise<unknown> {
    const jobs: Promise<void>[] = [];
    if (avatarId) jobs.push(preloadAvatar(avatarId, token));
    if (bannerId) jobs.push(preloadAvatar(bannerId, token, { kind: 'banner' }));
    return Promise.allSettled(jobs);
}

/** True when opening this profile right now would need nothing from the network. */
function fullyWarm(userId: string): boolean {
    if (!isProfileFresh(userId)) return false;
    const p = cache.get(userId)!.profile;
    return (!p.avatar_url || !!peekAvatarUrl(p.avatar_url)) && (!p.banner_url || !!peekAvatarUrl(p.banner_url));
}

/**
 * Profile + both images, ready for the card. `demand` = a press is about to
 * open it (no budget, no cap); otherwise a hover bet (bounded, may be dropped).
 * Resolves when done or dropped; never rejects.
 */
export async function prefetchProfileMedia(userId: string, token: string, demand = false): Promise<void> {
    if (!userId || !token) return;
    if (fullyWarm(userId)) return;
    if (!demand) {
        if (bgPaused()) return;
        if (activePrefetches + activeDisplay >= MAX_CONCURRENT_PREFETCH) return;
        if (!prefetchBudget.tryTake()) return;
    }
    activePrefetches += demand ? 0 : 1;
    try {
        // Ids already known (friends list, earlier fetches, last session) start
        // their images NOW, alongside the profile request rather than after it.
        const knownAvatar = lookupUserAvatarId(userId);
        const knownBanner = lookupUserBannerId(userId);
        const early = warmImages(knownAvatar, knownBanner, token);
        let profile: PublicProfile | null = null;
        try {
            profile = await fetchProfile(userId, token, { maxAgeMs: FRESH_MS });
        } catch {
            profile = null;
        }
        const late = profile
            ? warmImages(
                profile.avatar_url !== knownAvatar ? profile.avatar_url : null,
                profile.banner_url !== knownBanner ? profile.banner_url : null,
                token,
            )
            : Promise.resolve();
        await Promise.allSettled([early, late]);
    } finally {
        activePrefetches -= demand ? 0 : 1;
        if (!demand) pumpDisplayQueue();
    }
}

/**
 * Hover intent: prefetch after HOVER_DWELL_MS unless cancelled first (pointer
 * left). `immediate` = a press: start now, as demand. Returns the cancel.
 */
export function scheduleProfilePrefetch(
    userId: string | null | undefined,
    token: string | null | undefined,
    opts?: { immediate?: boolean },
): () => void {
    if (!userId || !token) return () => {};
    if (opts?.immediate) {
        void prefetchProfileMedia(userId, token, true);
        return () => {};
    }
    const timer = setTimeout(() => { void prefetchProfileMedia(userId, token, false); }, HOVER_DWELL_MS);
    return () => clearTimeout(timer);
}

/** Tests only — module state is shared by every suite in a file. */
export function __resetProfileCache(): void {
    cache.clear();
    inflight.clear();
    viewer = null;
    generation++;
    activePrefetches = 0;
    activeDisplay = 0;
    displayInflight.clear();
    displayQueue.clear();
    bgPausedUntil = 0;
    if (pumpTimer) { clearTimeout(pumpTimer); pumpTimer = null; }
    prefetchBudget = new TokenBucket(PREFETCH_BURST, PREFETCH_REFILL_MS);
}

/** Tests only. */
export function __activePrefetchCount(): number { return activePrefetches; }
