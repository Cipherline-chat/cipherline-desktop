import { useState, useEffect } from 'react';
import axios from 'axios';
import { apiUrl } from '../utils/apiPath';
import { cipherlineMediaUrl } from '../utils/safeMediaUrl';
import { importKeyFromBase64, decryptBlob } from '../utils/crypto';
import { loadAvatarKey, saveAvatarKey, deleteAvatarKey } from '../utils/avatarKeyStore';
import { useHydrationGeneration } from '../contexts/HydrationContext';
import { getAvatarBlob, putAvatarBlob, deleteAvatarBlob, type AvatarBlobKind } from '../utils/attachmentCache';
import { primeStill } from '../utils/animatedImage';
import { registerSessionMediaCleaner } from '../utils/sessionMedia';
import { downscaleStill, targetEdgeForDpr } from '../utils/downscaleImage';
import { PrioritySemaphore, TokenBucket } from '../utils/avatarWarmQueue';

// ── Session-level memory cache ─────────────────────────────────────────────
// Survives component mount/unmount cycles for the lifetime of the app session.
// Prevents redundant network+decrypt on every re-render or message arrival.
const avatarMemoryCache = new Map<string, string>();
/** Byte size of each cached avatar Blob — the bytes live in the BROWSER
 *  process until the URL is revoked. Diagnostics only (memoryReport.ts). */
const avatarBytes = new Map<string, number>();
/** Decrypted blob type per URL, so views can tell an animated-capable image
 *  (GIF / WebP) without re-reading it. See utils/animatedImage.ts. */
const avatarMimeByUrl = new Map<string, string>();
/** The type of a decrypted image URL. Our own blob URLs are looked up; a `data:` URL
 *  (the https proxy path) carries its own. null = unknown, which the still gate
 *  treats as possibly animated (never as static). */
export const avatarUrlMime = (url: string | null | undefined): string | null => {
    if (!url) return null;
    const known = avatarMimeByUrl.get(url);
    if (known) return known;
    const m = /^data:([^;,]+)/i.exec(url);
    return m ? m[1].toLowerCase() : null;
};
/**
 * Register a decrypted blob under `id` and return its object URL. For a GIF /
 * animated WebP the first frame is made BEFORE the URL is handed out, so the
 * first render of every view already has its still (no flash of the animation,
 * no extra download or decrypt: it is the blob already in hand).
 */
const cacheAvatarUrl = async (id: string, blob: Blob, kind?: AvatarBlobKind): Promise<string> => {
    // Avatars and icons are drawn at <=124 CSS px but stored at up to 512 px;
    // the browser decodes (and keeps decoded) the whole bitmap per distinct
    // image. Keep a display-size copy in memory instead. The ORIGINAL stays in
    // the encrypted IndexedDB cache for the full-size views (`useFullAvatar`).
    // Banners are shown wide and are not touched; animated images and anything
    // that fails are returned unchanged (utils/downscaleImage).
    const shown = kind
        ? blob
        : await downscaleStill(blob, targetEdgeForDpr(typeof window !== 'undefined' ? window.devicePixelRatio : 1));
    const url = URL.createObjectURL(shown);
    avatarMimeByUrl.set(url, shown.type);
    await primeStill(url, shown);
    avatarMemoryCache.set(id, url);
    avatarBytes.set(id, shown.size);
    return url;
};
/**
 * Drop every decrypted avatar from memory and REVOKE its object URL. Called (via `registerSessionMediaCleaner`) when
 * a session ends (utils/sessionMedia): a signed-out account's pictures must not
 * stay readable in the renderer, and every URL minted here was otherwise never
 * revoked. Mounted avatars lose their picture, as with the other session caches.
 */
export function clearAvatarMemoryCache(): void {
    for (const url of avatarMemoryCache.values()) { try { URL.revokeObjectURL(url); } catch { /* already gone */ } }
    avatarMemoryCache.clear();
    avatarBytes.clear();
    avatarMimeByUrl.clear();
}
registerSessionMediaCleaner(clearAvatarMemoryCache);
/** Session avatar cache footprint, for the Performance log. */
export function avatarCacheStats(): { entries: number; bytes: number } {
    let bytes = 0;
    for (const b of avatarBytes.values()) bytes += b;
    return { entries: avatarMemoryCache.size, bytes };
}

// ── In-flight request deduplication ───────────────────────────────────────
// When multiple components request the same attachment simultaneously (e.g. the
// same user appears in many messages), only one network+decrypt pass runs; all
// callers share the same Promise and receive the resolved URL together.
const inFlightRequests = new Map<string, Promise<string | null>>();

// Background warm loads are tracked separately — see preloadAvatar for why the
// two lanes must not share one dedup map.
const backgroundInFlight = new Map<string, Promise<string | null>>();

// ── Retry schedule for a load that came back empty ────────────────────────
// A null result is not proof there's no avatar: the key fetch or the blob
// download can fail on a network blip, a cold API pod, or a 5xx — and the
// hook's effect has no reason to re-run afterwards, so that row keeps its
// placeholder for the entire session. This bites hardest on the home deck,
// which is the first screen painted after boot and mounts a dozen-plus
// avatars at once while every other boot request is in flight; the same
// avatars then render fine in the sidebar, which mounts later.
//
// Bounded and cheap: two retries, and only for attachments this viewer is
// already entitled to (the friend gate zeroes `attachmentId` before it ever
// reaches here, so a stranger's avatar costs zero requests, retried or not).
// The last attempt sits past the boot burst on purpose; the two early ones
// used to land inside the very window that caused the first failure.
const RETRY_DELAYS_MS = [1_200, 4_000, 12_000];

// ── Preload scheduling ─────────────────────────────────────────────────────
// The 6-at-a-time cap is now PROCESS-WIDE, not per call. It used to be a local
// worker pool inside preloadAvatars, which bounds one invocation and nothing
// else: Home's deck warm, ChatPane's member warm and the background warmer each
// spun their own six, so the real ceiling was 18+. Foreground preloads (someone
// is looking at the surface that is waiting) jump the queue ahead of background
// warming.
const MAX_CONCURRENT_PRELOADS = 6;
const preloadSemaphore = new PrioritySemaphore(MAX_CONCURRENT_PRELOADS);

// And concurrency is the wrong knob for the thing that actually hurts. Each
// cold avatar spends two requests from the API's `default` bucket — 300 per
// 60 s, per user, FIXED window with a 60 s block — so six workers at ~250 ms an
// avatar (~48 req/s) drain the whole account's API budget in under seven
// seconds and 429 it off everything, not just avatars.
//
// So background warming is rate-limited where the cost is: 6 immediately, then
// one more every 1.6 s (~37 avatars/min => ~75 req/min, a quarter of the
// budget, leaving the rest for messages, presence and the user's own clicks).
// Crucially the gate is claimed only when a load is about to go to the NETWORK
// — a hit in memory or IndexedDB costs nothing and is never paced, so a
// returning user whose avatars are already cached warms at full speed for zero
// requests. Foreground preloads are never paced: they are demand, not a bet.
const WARM_NETWORK_BURST = 6;
const WARM_NETWORK_REFILL_MS = 1_600;
const warmNetworkBudget = new TokenBucket(WARM_NETWORK_BURST, WARM_NETWORK_REFILL_MS);

// ── Boot warm from the PERSISTENT blob cache ───────────────────────────────
// A separate, network-free lane — see warmAvatarsFromDiskCache below for why it
// deliberately does not reuse the machinery above.
/**
 * Cap on one boot warm. Every entry is an AES-GCM unwrap plus a blob URL, and
 * the whole point is to be finished before the user opens anything — so this is
 * sized to "the people you actually see", not to the whole cache. It is
 * deliberately BELOW `pruneAvatarCache`'s 500-entry blob cap: the identity
 * store can legitimately hold 500 ids, and decrypting all of them at boot would
 * spend CPU — and, because every hit becomes a retained object URL, resident
 * memory — on rows that will never mount this session.
 */
const MAX_DISK_WARM = 200;
/** IndexedDB reads are cheap but not free; keep the boot burst off one core. */
const DISK_WARM_CONCURRENCY = 6;

/** Exported for tests only — the numbers above are the contract. */
export const __preloadTuning = {
    MAX_CONCURRENT_PRELOADS,
    WARM_NETWORK_BURST,
    WARM_NETWORK_REFILL_MS,
    MAX_DISK_WARM,
} as const;

/** Exported for tests only — lets a suite observe the shared semaphore. */
export function __preloadInFlightCount(): number { return preloadSemaphore.activeCount; }

/**
 * Exported for tests only. The session caches are module state, so without this
 * a suite's second scenario silently inherits the first one's warm cache and a
 * "0 requests" assertion passes for the wrong reason.
 */
export function __resetAvatarCaches(): void {
    avatarMemoryCache.clear();
    avatarBytes.clear();
    inFlightRequests.clear();
    backgroundInFlight.clear();
    warmNetworkClaims = 0;
}

// Counts how many times a background load actually reached the point of
// spending requests. Exported so a test can pin WHERE the gate sits: a warm
// that hits memory or IndexedDB must not claim it.
let warmNetworkClaims = 0;
/** Exported for tests only. */
export function __warmNetworkClaims(): number { return warmNetworkClaims; }
function claimWarmNetworkBudget(): Promise<void> {
    warmNetworkClaims++;
    return warmNetworkBudget.take();
}

// ── Core download/decrypt pipeline ────────────────────────────────────────
// Shared by the hook and the standalone preload utilities. Handles all three
// cache tiers and stores results in avatarMemoryCache on success.
/** Exported for tests only - the hook and the preloaders are the callers. */
export async function loadAvatarToCache(
    attachmentId: string,
    token: string,
    inlineKey?: { keyB64: string; nonceB64: string } | null,
    opts?: {
        skipLocalKey?: boolean;
        /** Awaited immediately before the first REQUEST-SPENDING step, i.e. only
         *  once both caches have missed. Background warming passes the rate
         *  gate here so a cached avatar is never paced. */
        beforeNetwork?: () => Promise<void>;
        /** Prune class for the persisted blob (see attachmentCache). Banners
         *  pass 'banner' so they get their own budget. */
        kind?: AvatarBlobKind;
    },
): Promise<string | null> {
    // Tier 2: IndexedDB persistent cache — fast path across sessions.
    try {
        const cachedBlob = await getAvatarBlob(attachmentId);
        if (cachedBlob) {
            return await cacheAvatarUrl(attachmentId, cachedBlob, opts?.kind);
        }
    } catch {
        // IDB unavailable or corrupt entry — fall through to network.
    }

    // Tier 3: network download + client-side decrypt.
    //
    // Everything below this line spends at least one request from the account's
    // shared `default` throttle budget (the download; two when the key also has
    // to be fetched), so this is where a background warm asks permission. A hit
    // above never reaches it.
    if (opts?.beforeNetwork) await opts.beforeNetwork();

    // The presigned download URL and the decryption key are INDEPENDENT
    // lookups, and used to run back to back: key round trip, then URL round
    // trip, then the media GET — three serial round trips for every cold
    // avatar or banner that is not in the local key store (a friend's banner
    // never is; its key only arrives by a live profile_update). The URL
    // request now leaves at once and the key resolves alongside it, so a cold
    // load is two round trips. Same requests, same gates — the server still
    // authorises each one separately.
    const urlPromise = axios.get(
        apiUrl`/attachments/${attachmentId}/download`,
        { headers: { Authorization: `Bearer ${token}` } },
    );
    // A key failure returns early below; never leave this rejection unhandled.
    urlPromise.catch(() => {});

    // 1. Resolve the decryption key.
    let keyData: { keyB64: string; nonceB64: string } | null = null;
    let keyFromLocalCache = false;
    if (inlineKey?.keyB64 && inlineKey?.nonceB64) {
        keyData = { keyB64: inlineKey.keyB64, nonceB64: inlineKey.nonceB64 };
    } else {
        if (!opts?.skipLocalKey) {
            try { keyData = await loadAvatarKey(attachmentId); } catch { /* ignore */ }
            keyFromLocalCache = !!keyData;
        }
        if (!keyData) {
            try {
                const keyRes = await axios.get(
                    apiUrl`/attachments/${attachmentId}/key`,
                    { headers: { Authorization: `Bearer ${token}` } },
                );
                keyData = {
                    keyB64:   keyRes.data.file_key_b64,
                    nonceB64: keyRes.data.file_nonce_b64,
                };
                await saveAvatarKey(attachmentId, keyData.keyB64, keyData.nonceB64);
            } catch {
                // 403 / 404 — no avatar to render; fallback applies upstream.
                return null;
            }
        }
    }

    // 2. Presigned download URL (already in flight) + download + decrypt.
    try {
        const urlRes = await urlPromise;
        const blobRes = await axios.get(urlRes.data.download_url, { responseType: 'blob' });
        const cryptoKey = await importKeyFromBase64(keyData.keyB64);
        const decryptedBlob = await decryptBlob(
            blobRes.data, cryptoKey, keyData.nonceB64, urlRes.data.mime_type,
        );
        putAvatarBlob(attachmentId, decryptedBlob, opts?.kind ? { kind: opts.kind } : undefined).catch(e =>
            console.warn('[useEncryptedAvatar] IndexedDB persist failed', e),
        );
        return await cacheAvatarUrl(attachmentId, decryptedBlob, opts?.kind);
    } catch {
        // A stale or corrupt LOCALLY cached key fails decrypt every time, and
        // every retry used to reuse it - a permanent blank. Purge it and go
        // once more with the key the server holds.
        if (keyFromLocalCache) {
            await deleteAvatarKey(attachmentId).catch(() => {});
            deleteAvatarBlob(attachmentId).catch(() => {});
            return loadAvatarToCache(attachmentId, token, inlineKey, { ...opts, skipLocalKey: true });
        }
        return null;
    }
}

/**
 * Forget a cached avatar that turned out to be unusable (the <img> failed to
 * decode it). Drops the session URL and the persisted blob so the next load
 * goes back to the network instead of re-serving the same bad bytes.
 */
export function evictAvatar(attachmentId: string): void {
    const url = avatarMemoryCache.get(attachmentId);
    if (url) { avatarMemoryCache.delete(attachmentId); avatarBytes.delete(attachmentId); try { URL.revokeObjectURL(url); } catch { /* already gone */ } }
    deleteAvatarBlob(attachmentId).catch(() => {});
}

export interface PreloadOptions {
    /** Background warming: yields its slot to foreground work and, when the
     *  load actually has to go to the network, waits for the rate budget. */
    background?: boolean;
    /** Prune class for the persisted blob — 'banner' for profile banners. */
    kind?: AvatarBlobKind;
}

/** Synchronous memory-cache lookup: the decrypted blob URL, or null. */
export function peekAvatarUrl(attachmentId: string | null | undefined): string | null {
    return attachmentId ? (avatarMemoryCache.get(attachmentId) ?? null) : null;
}

/**
 * Pre-warm the session-level avatar memory cache for a single attachment.
 * Resolves once the avatar is cached (or silently on failure).
 *
 * ── Why background loads get their OWN in-flight map ────────────────────────
 * `inFlightRequests` is what the hook joins when an avatar mounts, and joining
 * is normally free. It is not free across the priority boundary: a background
 * warm can be parked inside the rate budget for seconds by design, so letting
 * a just-mounted avatar join one would hand a visible element the background
 * lane's latency — a priority inversion, and precisely the multi-second stall
 * this whole change exists to delete.
 *
 * So: background work joins a foreground load (strictly better — sooner, and
 * already paid for), but foreground work never joins a background one. The
 * cost is that an avatar the user opens WHILE it is being warmed can be
 * fetched twice, ~2 extra requests, once. That is the right way round.
 */
export async function preloadAvatar(
    attachmentId: string,
    token: string,
    opts?: PreloadOptions,
): Promise<void> {
    if (!attachmentId || !token) return;
    if (
        attachmentId.startsWith('http') ||
        attachmentId.startsWith('data:') ||
        attachmentId.startsWith('blob:')
    ) return;
    if (avatarMemoryCache.has(attachmentId)) return;

    const background = opts?.background === true;

    // Foreground work in flight is always the best thing to join.
    const foreground = inFlightRequests.get(attachmentId);
    if (foreground) { await foreground; return; }

    if (background) {
        const queued = backgroundInFlight.get(attachmentId);
        if (queued) { await queued; return; }
        // The rate-budget wait happens with NO slot held. It used to run inside
        // the slot (as loadAvatarToCache's `beforeNetwork`), so once the burst
        // was spent all six shared slots sat parked on the 1.6 s refill, and a
        // foreground preload of an avatar on screen queued behind them: after a
        // cold start a whole channel's pictures appeared about one every few
        // seconds (owner report 2026-12-11). Now a background warm holds a slot
        // only to read IndexedDB and, later, to do the real network load.
        const started = (async (): Promise<string | null> => {
            // 1. Free tier first: IndexedDB. Never paced, never spends requests.
            const cached = await preloadSemaphore.run(true, async () => {
                // A foreground load may have landed this while we waited for a
                // slot; re-check rather than spend the requests again.
                if (avatarMemoryCache.has(attachmentId)) return true;
                try {
                    const blob = await getAvatarBlob(attachmentId);
                    if (blob) { await cacheAvatarUrl(attachmentId, blob); return true; }
                } catch { /* IDB unavailable or corrupt entry: go to the network */ }
                return false;
            });
            if (cached) return null;

            // 2. Wait for the rate budget holding nothing.
            await claimWarmNetworkBudget();

            // 3. Foreground may have started or finished it meanwhile.
            if (avatarMemoryCache.has(attachmentId)) return null;
            const fg = inFlightRequests.get(attachmentId);
            if (fg) return fg;

            return preloadSemaphore.run(true, async () => {
                if (avatarMemoryCache.has(attachmentId)) return null;
                return loadAvatarToCache(attachmentId, token, undefined, { kind: opts?.kind });
            });
        })()
            .catch(() => null)
            .finally(() => { backgroundInFlight.delete(attachmentId); });
        backgroundInFlight.set(attachmentId, started);
        await started;
        return;
    }

    const promise = preloadSemaphore
        .run(false, () => loadAvatarToCache(attachmentId, token, undefined, opts?.kind ? { kind: opts.kind } : undefined))
        .catch(() => null)
        .finally(() => { inFlightRequests.delete(attachmentId); });
    inFlightRequests.set(attachmentId, promise);
    await promise;
}

/**
 * Re-fill the session memory cache from the PERSISTENT blob cache, and from
 * nowhere else.
 *
 * ── Why this is separate from preloadAvatar ────────────────────────────────
 * This function makes NO network request, under any condition, by construction
 * rather than by scheduling: it calls `getAvatarBlob` directly instead of going
 * through `loadAvatarToCache`, so there is no branch in it that can reach the
 * key fetch or the presigned download. That matters for three reasons. It
 * cannot spend the account's shared 300-req/min budget, so it needs no rate
 * pacing and can run immediately at boot instead of waiting for idle. It cannot
 * widen the friend gate, because a gate that already let this device DECRYPT
 * and cache the blob has nothing left to decide. And a miss here is simply a
 * miss — the row's own `useEncryptedAvatar` will fetch it later, gated and
 * paced exactly as it is today.
 *
 * This is the second half of surviving a restart. The persisted identity cache
 * tells a freshly-mounted row WHICH attachment to ask for; this is what makes
 * the answer available synchronously, so `useEncryptedAvatar`'s `useState`
 * initialiser hits a warm cache on the first render and the avatar paints solid
 * instead of cross-fading in. `restartFirstPaint.test.ts` pins both halves
 * apart, because the id alone measurably does not do it.
 *
 * @returns how many avatars were actually restored from disk.
 */
export async function warmAvatarsFromDiskCache(attachmentIds: string[]): Promise<number> {
    const queue = [...new Set(attachmentIds.filter(Boolean))]
        .filter(id => !avatarMemoryCache.has(id) && !id.startsWith('http') && !id.startsWith('data:') && !id.startsWith('blob:'))
        .slice(0, MAX_DISK_WARM);
    if (!queue.length) return 0;

    let next = 0;
    let restored = 0;
    const worker = async (): Promise<void> => {
        for (;;) {
            const i = next++;
            if (i >= queue.length) return;
            const id = queue[i];
            try {
                // A foreground load may have landed this while we queued.
                if (avatarMemoryCache.has(id)) continue;
                const blob = await getAvatarBlob(id);
                if (!blob) continue;
                if (avatarMemoryCache.has(id)) continue;
                await cacheAvatarUrl(id, blob);
                restored++;
            } catch {
                // Unreadable record (keystore locked, corrupt entry) — a miss,
                // handled by the normal load path. Never fatal at boot.
            }
        }
    };
    await Promise.all(
        Array.from({ length: Math.min(DISK_WARM_CONCURRENCY, queue.length) }, worker),
    );
    return restored;
}

/**
 * Pre-warm the avatar cache for a batch of attachment IDs.
 * Hard-capped at `timeoutMs` so a slow network never stalls a caller.
 * Failures are swallowed individually — one bad avatar won't block the rest.
 *
 * Foreground lane: the caller is about to paint these. Still bounded to 6
 * concurrent loads, but by the process-wide semaphore rather than a private
 * worker pool, so two of these running at once is six in flight, not twelve.
 */
export async function preloadAvatars(
    attachmentIds: string[],
    token: string,
    timeoutMs = 5000,
): Promise<void> {
    const unique = [...new Set(attachmentIds.filter(Boolean))];
    if (!unique.length) return;

    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
        await Promise.race([
            Promise.allSettled(unique.map(id => preloadAvatar(id, token))),
            new Promise<void>(resolve => { timer = setTimeout(resolve, timeoutMs); }),
        ]);
    } finally {
        if (timer !== undefined) clearTimeout(timer);
    }
}

/**
 * Background lane: a bet on what the user will open next, not something on
 * screen. Yields to foreground preloads and, for the ones that miss both
 * caches, spends the rate budget described at WARM_NETWORK_BURST.
 *
 * Deliberately has NO timeout. `preloadAvatars`' 5 s cap exists because a
 * caller was blocking a render on it; nothing blocks on this one, and cutting
 * it short would just abandon the queue the pacing spread out on purpose.
 * Resolves when the batch is done; callers fire and forget.
 */
export async function preloadAvatarsBackground(
    attachmentIds: string[],
    token: string,
    opts?: { kind?: AvatarBlobKind },
): Promise<void> {
    const unique = [...new Set(attachmentIds.filter(Boolean))];
    if (!unique.length) return;
    await Promise.allSettled(unique.map(id => preloadAvatar(id, token, { background: true, kind: opts?.kind })));
}

/**
 * Decrypts an encrypted-attachment image and returns a blob URL for <img>.
 *
 * Three-tier caching strategy:
 *   1. **Memory cache** — within-session, instant (Map lookup).
 *   2. **IndexedDB cache** — across sessions; stores the decrypted blob
 *      re-wrapped with the OS master key (DPAPI / Keychain / libsecret).
 *      On hit: unwrap → createObjectURL, no network call needed.
 *   3. **Network** — presigned MinIO download + client-side AES-256-GCM
 *      decrypt.  Result is stored in both caches for future use.
 *
 * Two key-source modes:
 *   1. **Local-cache + server-fallback** (default): looks up the key via
 *      `loadAvatarKey()` then falls back to `GET /attachments/:id/key`. This
 *      is the original path used by user / group avatars whose keys are
 *      either E2EE-broadcast to friends or stored against the attachment
 *      record.
 *   2. **Inline key** (pass `inlineKey={{ keyB64, nonceB64 }}`): skips both
 *      lookups and uses the provided key directly. Used by server icons,
 *      whose keys live on the Server row itself (icons are public-by-design;
 *      see Server entity for the privacy rationale).
 */
export function useEncryptedAvatar(
    attachmentId: string | null | undefined,
    token: string | null,
    inlineKey?: { keyB64: string; nonceB64: string } | null,
    opts?: { kind?: AvatarBlobKind },
) {
    const kind = opts?.kind;
    // Retry signal. A failed avatar load used to be permanent: the effect below
    // is keyed on [attachmentId, token], so one bad request during the
    // cold-start window (API not up yet, token mid-refresh, no network after a
    // wake) left that avatar blank for the rest of the session and the only
    // cure was a manual refresh. Re-hydration bumps this number, the effect
    // re-runs, and the blank ones get another go. Successful loads short-
    // circuit on avatarMemoryCache below, so a bump costs them nothing.
    const hydrationGeneration = useHydrationGeneration();

    const [avatarUrl, setAvatarUrl] = useState<string | null>(() =>
        attachmentId ? (avatarMemoryCache.get(attachmentId) ?? null) : null
    );

    useEffect(() => {
        if (!attachmentId || !token) {
            setAvatarUrl(null);
            return;
        }

        // Legacy: base64 data URI or local blob — use directly.
        if (attachmentId.startsWith('data:') || attachmentId.startsWith('blob:')) {
            setAvatarUrl(attachmentId);
            return;
        }
        // Legacy: plain HTTP URLs are rejected — insecure and a zero-click IP beacon.
        if (attachmentId.startsWith('http:')) return;
        // Legacy: remote HTTPS URL. Only the Cipherline media host is fetched.
        // This value is chosen by ANOTHER user and fetched with no click, and
        // net:fetch-binary still makes the request from this machine, so any
        // other host would learn this viewer's IP and when they are online.
        // The API now accepts only attachment ids here; this guards values
        // already stored and any server that still serves one.
        if (attachmentId.startsWith('https:')) {
            const mediaUrl = cipherlineMediaUrl(attachmentId);
            if (!mediaUrl) { setAvatarUrl(null); return; }
            let cancelled = false;
            window.electronAPI?.fetchBinary(mediaUrl).then(res => {
                if (!cancelled && res) setAvatarUrl(`data:${res.mimeType};base64,${res.b64}`);
            }).catch(() => {});
            return () => { cancelled = true; };
        }

        // Tier 1: memory cache hit — synchronous, no async gap.
        const memCached = avatarMemoryCache.get(attachmentId);
        if (memCached) {
            setAvatarUrl(memCached);
            return;
        }

        let isMounted = true;
        let retryTimer: ReturnType<typeof setTimeout> | null = null;
        let attempt = 0;

        const load = () => {
            // Deduplicate: reuse an in-flight promise if one already exists for this
            // attachment ID (e.g. same avatar in a long message list all mounting at once).
            let promise = inFlightRequests.get(attachmentId);
            if (!promise) {
                promise = loadAvatarToCache(attachmentId, token, inlineKey, kind ? { kind } : undefined)
                    .catch(err => {
                        // Constant format string: the id is an argument, never part of the format.
                        console.error('[useEncryptedAvatar] failed to load %s', attachmentId, err);
                        return null;
                    })
                    .finally(() => {
                        inFlightRequests.delete(attachmentId);
                    });
                inFlightRequests.set(attachmentId, promise);
            }

            promise.then(url => {
                if (!isMounted) return;
                if (url) { setAvatarUrl(url); return; }
                // Empty result — retry on the schedule above before settling for
                // the placeholder. See RETRY_DELAYS_MS for why.
                if (attempt < RETRY_DELAYS_MS.length) {
                    retryTimer = setTimeout(load, RETRY_DELAYS_MS[attempt++]);
                    return;
                }
                setAvatarUrl(null);
            });
        };
        load();

        return () => {
            isMounted = false;
            if (retryTimer) clearTimeout(retryTimer);
        };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [attachmentId, token, inlineKey?.keyB64, inlineKey?.nonceB64, hydrationGeneration]);

    // A memory hit is answered in the SAME render that asks for it. The
    // initialiser above covers the first mount; this covers an id that
    // ARRIVES later (a profile card whose banner id comes from the profile
    // fetch) or changes on a reused row. Through the effect alone that render
    // committed the placeholder first and swapped the picture in one commit
    // later — a one-frame flash of the default banner/silhouette for an image
    // that was already decrypted in memory.
    const memHit = attachmentId && token ? avatarMemoryCache.get(attachmentId) : undefined;
    return memHit ?? avatarUrl;
}

/**
 * The ORIGINAL-size picture of an avatar, for the views that show it large
 * (the profile lightbox). The shared cache holds a display-size copy, so this
 * reads the full image back from the encrypted IndexedDB cache on demand into
 * its own object URL, revoked when `enabled` goes false or the view unmounts.
 * Falls back to the cached URL when there is no stored original (or it IS the
 * original: animated and already-small images are never downscaled).
 */
export function useFullAvatar(attachmentId: string | null | undefined, enabled: boolean): string | null {
    const cached = attachmentId ? (avatarMemoryCache.get(attachmentId) ?? null) : null;
    const [full, setFull] = useState<{ id: string; url: string } | null>(null);
    useEffect(() => {
        if (!enabled || !attachmentId) return;
        let live = true;
        let made: string | null = null;
        getAvatarBlob(attachmentId).then(blob => {
            if (!blob) return;
            if (!live) return;
            made = URL.createObjectURL(blob);
            setFull({ id: attachmentId, url: made });
        }).catch(() => {});
        return () => {
            live = false;
            if (made) { try { URL.revokeObjectURL(made); } catch { /* gone */ } }
            setFull(null);
        };
    }, [attachmentId, enabled]);
    return enabled && full && full.id === attachmentId ? full.url : cached;
}
