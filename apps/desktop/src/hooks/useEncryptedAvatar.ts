import { recordTimingRow } from '../utils/freezeLog';
import { useState, useEffect } from 'react';
import axios from 'axios';
import { apiUrl } from '../utils/apiPath';
import { cipherlineMediaUrl } from '../utils/safeMediaUrl';
import { importKeyFromBase64, decryptBlob } from '../utils/crypto';
import { loadAvatarKey, saveAvatarKey, deleteAvatarKey } from '../utils/avatarKeyStore';
import { useHydrationGeneration } from '../contexts/HydrationContext';
import { getAvatarBlob, putAvatarBlob, deleteAvatarBlob, readAvatarsForDisplay, putAvatarDisplay, listCachedAvatarIds, type AvatarBlobKind } from '../utils/attachmentCache';
import { primeStill, markStill } from '../utils/animatedImage';
import { peekAvatarSeed, clearAvatarSeed } from '../utils/avatarSeed';
import { registerSessionMediaCleaner } from '../utils/sessionMedia';
import { downscaleStill, targetEdgeForDpr } from '../utils/downscaleImage';
import { PrioritySemaphore, TokenBucket } from '../utils/avatarWarmQueue';
import { acquireAvatarNet, noteAvatarNetError, __resetAvatarNetGate } from '../utils/avatarNetGate';

// ── Session-level memory cache ─────────────────────────────────────────────
// Survives component mount/unmount cycles for the lifetime of the app session.
// Prevents redundant network+decrypt on every re-render or message arrival.
const avatarMemoryCache = new Map<string, string>();
/** Memory first, then last session's painted-copy picture (utils/avatarSeed.ts). A seed is a canvas-made single frame,
 *  so it is its own still: the still gate must not hold it back as a possibly animated WebP. */
const shownNow = (id: string): string | null => {
    const mem = avatarMemoryCache.get(id);
    if (mem) return mem;
    const s = peekAvatarSeed(id);
    if (s) markStill(s);
    return s;
};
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
/** The edge avatars are kept at in memory and in the on-disk display copy (depends on the screen's pixel ratio). */
const displayEdge = (): number => targetEdgeForDpr(typeof window !== 'undefined' ? window.devicePixelRatio : 1);

/**
 * The copy that is actually shown. Avatars and icons are drawn at <=124 CSS px but stored at up to 512 px; the
 * browser decodes (and keeps decoded) the whole bitmap per distinct image, so memory holds a display-size copy. The
 * ORIGINAL stays in the encrypted IndexedDB cache for the full-size views (`useFullAvatar`). Banners (any `kind`) are
 * shown wide and are not touched; animated images and anything that fails come back unchanged (utils/downscaleImage).
 */
const toDisplay = (blob: Blob, kind?: AvatarBlobKind): Promise<Blob> => (kind ? Promise.resolve(blob) : downscaleStill(blob, displayEdge()));

/**
 * Register a display blob under `id` and return its object URL. For a GIF / animated WebP the first frame is made
 * BEFORE the URL is handed out, so the first render of every view already has its still (no flash of the animation,
 * no extra download or decrypt: it is the blob already in hand).
 */
const registerDisplayUrl = async (id: string, shown: Blob): Promise<string> => {
    const url = URL.createObjectURL(shown);
    avatarMimeByUrl.set(url, shown.type);
    await primeStill(url, shown);
    avatarMemoryCache.set(id, url);
    avatarBytes.set(id, shown.size);
    return url;
};

/**
 * Put pictures back in memory from the encrypted on-disk cache, NO network, in one IndexedDB transaction for the
 * whole batch. A picture whose entry already has its display copy (made the first time it was downloaded or
 * restored) costs a small read and an unwrap: no decode, no shrink, no re-encode. An older entry is shrunk once here
 * and its display copy written back, so the next launch is cheap too. Returns id -> URL for the ones restored.
 */
async function restoreFromDisk(ids: string[], kind?: AvatarBlobKind, opts?: { /** Read disk even for ids in memory (an explicit load). */ fresh?: boolean }): Promise<Map<string, string>> {
    const out = new Map<string, string>();
    const want = opts?.fresh ? ids : ids.filter(id => !avatarMemoryCache.has(id));
    if (!opts?.fresh) for (const id of ids) { const u = avatarMemoryCache.get(id); if (u) out.set(id, u); }
    if (!want.length) return out;
    const edge = displayEdge();
    const read = await readAvatarsForDisplay(want, kind ? null : edge);
    for (const [id, r] of read) {
        try {
            const existing = opts?.fresh ? undefined : avatarMemoryCache.get(id);
            if (existing) { out.set(id, existing); continue; }
            if (r.display) { out.set(id, await registerDisplayUrl(id, r.blob)); continue; }
            const shown = await toDisplay(r.blob, kind);
            out.set(id, await registerDisplayUrl(id, shown));
            putAvatarDisplay(id, shown, edge, r.blob).catch(() => {});
        } catch { /* unusable record: a miss, loaded the normal way */ }
    }
    return out;
}
/**
 * Drop every decrypted avatar from memory and REVOKE its object URL. Called (via `registerSessionMediaCleaner`) when
 * a session ends (utils/sessionMedia): a signed-out account's pictures must not
 * stay readable in the renderer, and every URL minted here was otherwise never
 * revoked. Mounted avatars lose their picture, as with the other session caches.
 */
export function clearAvatarMemoryCache(): void {
    for (const url of avatarMemoryCache.values()) { try { URL.revokeObjectURL(url); } catch { /* already gone */ } }
    avatarMemoryCache.clear();
    clearAvatarSeed();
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
// ── Mounted-avatar loads: bounded, and skipped if the row is gone ──────────
// Every on-screen avatar loads through the hook below. A big server (or a long
// chat) mounts dozens at once; unbounded, they fire 2-3 requests each in one
// burst, trip the account's API throttle, and every picture waits out the
// block. At most MOUNTED_LOAD_CONCURRENCY cold loads run at a time, and a load
// still waiting for its turn is dropped if every row that wanted it has since
// unmounted (scrolled away / switched channel): nobody is looking at it.
const MOUNTED_LOAD_CONCURRENCY = 8;
const mountedSemaphore = new PrioritySemaphore(MOUNTED_LOAD_CONCURRENCY);
const mountedWanted = new Map<string, number>();

const WARM_NETWORK_BURST = 6;
const WARM_NETWORK_REFILL_MS = 1_600;
const warmNetworkBudget = new TokenBucket(WARM_NETWORK_BURST, WARM_NETWORK_REFILL_MS);

// ── Boot warm from the PERSISTENT blob cache ───────────────────────────────
// A separate, network-free lane — see warmAvatarsFromDiskCache below for why it
// deliberately does not reuse the machinery above.
/**
 * Cap on one disk warm, = the avatar class of the on-disk cache (attachmentCache AVATAR_CACHE_BUDGET.avatars), so a
 * restart can put back every picture this device has. Was 400 when each restored picture cost a full-size read, a
 * decode and a re-encode (~95 ms at 4x CPU): a 1,000-member server could not be covered. With the stored display copy
 * one costs a small read and an unwrap, batched, and the retained memory is the display copy (~3-15 KB each).
 */
const MAX_DISK_WARM = 1500;
/** Pictures per IndexedDB transaction, and how many batches run at once. */
const DISK_WARM_BATCH = 40;
const DISK_WARM_CONCURRENCY = 2;

/** Exported for tests only — the numbers above are the contract. */
export const __preloadTuning = {
    MAX_CONCURRENT_PRELOADS,
    WARM_NETWORK_BURST,
    WARM_NETWORK_REFILL_MS,
    MAX_DISK_WARM,
    MOUNTED_LOAD_CONCURRENCY,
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
    mountedWanted.clear();
    warmNetworkClaims = 0;
    __resetAvatarNetGate();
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
        /** 'warm' = nobody is looking at it yet (member warm, background lane): it yields the shared request gate to
         *  pictures that are on screen. Default 'visible'. */
        netPriority?: 'visible' | 'warm';
        /** How many times this load already went again after an API 429 (internal). */
        throttledRetries?: number;
    },
): Promise<string | null> {
    // Tier 2: IndexedDB persistent cache — fast path across sessions (the small display copy, see restoreFromDisk).
    try {
        const hit = (await restoreFromDisk([attachmentId], opts?.kind, { fresh: true })).get(attachmentId);
        if (hit) return hit;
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
    // The shared gate: a sustained rate under the API's per-route bucket, and a wait while that bucket is blocking us.
    await acquireAvatarNet(opts?.netPriority ?? 'visible');
    const goAgainAfterThrottle = () => (opts?.throttledRetries ?? 0) < 2
        ? loadAvatarToCache(attachmentId, token, inlineKey, { ...opts, throttledRetries: (opts?.throttledRetries ?? 0) + 1 })
        : null;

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
            } catch (e) {
                // 429: the gate now holds every cold load until the block lifts; this one goes again after it.
                if (noteAvatarNetError(e)) return goAgainAfterThrottle();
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
        const shown = await toDisplay(decryptedBlob, opts?.kind);
        // The original (full-size views) AND the display copy (what the next launch restores), one record.
        putAvatarBlob(attachmentId, decryptedBlob, opts?.kind ? { kind: opts.kind } : { display: { blob: shown, edge: displayEdge() } }).catch(e =>
            console.warn('[useEncryptedAvatar] IndexedDB persist failed', e),
        );
        return await registerDisplayUrl(attachmentId, shown);
    } catch (e) {
        if (noteAvatarNetError(e)) return goAgainAfterThrottle();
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
    /** Prune class for the persisted blob — 'banner' for profile banners and server banners. */
    kind?: AvatarBlobKind;
    /** The key + nonce when they live on the row itself (server icons and banners). Without it the
     *  load asks `GET /attachments/:id/key`, which a server image does not need and a stranger's is refused. */
    inlineKey?: { keyB64: string; nonceB64: string } | null;
}

/** Synchronous memory-cache lookup: the decrypted blob URL, or null. */
export function peekAvatarUrl(attachmentId: string | null | undefined): string | null {
    return attachmentId ? shownNow(attachmentId) : null;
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
                    if ((await restoreFromDisk([attachmentId], opts?.kind)).has(attachmentId)) return true;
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
                return loadAvatarToCache(attachmentId, token, opts?.inlineKey, { kind: opts?.kind, netPriority: 'warm' });
            });
        })()
            .catch(() => null)
            .finally(() => { backgroundInFlight.delete(attachmentId); });
        backgroundInFlight.set(attachmentId, started);
        await started;
        return;
    }

    const promise = preloadSemaphore
        .run(false, () => loadAvatarToCache(attachmentId, token, opts?.inlineKey, opts?.kind ? { kind: opts.kind } : undefined))
        .catch(() => null)
        .finally(() => { inFlightRequests.delete(attachmentId); });
    inFlightRequests.set(attachmentId, promise);
    await promise;
}

const DECODE_AHEAD = 48;
/** Decode an image off the main thread so the browser holds the bitmap ready. Never throws, never waits more than a moment. */
function decodeAhead(url: string): Promise<void> {
    if (typeof Image === 'undefined') return Promise.resolve();
    const img = new Image();
    img.src = url;
    return Promise.race([
        img.decode().catch(() => undefined),
        new Promise<void>(r => setTimeout(r, 300)),
    ]).then(() => undefined);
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
export async function warmAvatarsFromDiskCache(
    attachmentIds: string[],
    opts?: { kind?: AvatarBlobKind; /** How many of the first restored to decode ahead (default DECODE_AHEAD). */ decodeAhead?: number },
): Promise<number> {
    const queue = [...new Set(attachmentIds.filter(Boolean))]
        .filter(id => !avatarMemoryCache.has(id) && !id.startsWith('http') && !id.startsWith('data:') && !id.startsWith('blob:'))
        .slice(0, MAX_DISK_WARM);
    if (!queue.length) return 0;
    const decodeMax = opts?.decodeAhead ?? DECODE_AHEAD;

    // In order, a batch at a time: the first ids are the ones the caller is about to draw.
    const batches: string[][] = [];
    for (let i = 0; i < queue.length; i += DISK_WARM_BATCH) batches.push(queue.slice(i, i + DISK_WARM_BATCH));
    let next = 0;
    let restored = 0;
    const decodes: Promise<void>[] = [];
    const worker = async (): Promise<void> => {
        for (;;) {
            const i = next++;
            if (i >= batches.length) return;
            try {
                // `kind` matters for banners: a kind-less copy is shrunk to avatar size, and the memory cache is keyed
                // by id only, so a shrunk copy warmed here would stand in for the real banner.
                const got = await restoreFromDisk(batches[i], opts?.kind);
                restored += got.size;
                // Decode the first pictures NOW (off the main thread) so the first row that draws one paints a ready
                // bitmap, not a decode on the paint path.
                for (const url of got.values()) if (decodes.length < decodeMax) decodes.push(decodeAhead(url));
            } catch {
                // Unreadable records (keystore locked, corrupt entry) — misses, handled by the normal load path.
            }
        }
    };
    await Promise.all(Array.from({ length: Math.min(DISK_WARM_CONCURRENCY, batches.length) }, worker));
    await Promise.all(decodes);
    return restored;
}

/**
 * After a restart: put EVERY picture the on-disk cache holds back in memory, `priority` ids first (what the first
 * screen draws), then the rest most recently used first. No network. Afterwards any surface that mounts (a server's
 * chat, its member list, Home) finds its pictures in memory on its first render and paints them solid.
 */
export async function restoreCachedAvatars(
    priority: string[],
    opts?: { decodeAhead?: number; /** Awaited between the priority ids and the rest (the caller's idle wait). */ idleRest?: () => Promise<void>; isCancelled?: () => boolean },
): Promise<number> {
    const first = await warmAvatarsFromDiskCache(priority, { decodeAhead: opts?.decodeAhead });
    if (opts?.idleRest) await opts.idleRest();
    if (opts?.isCancelled?.()) return first;
    const rest = await listCachedAvatarIds(MAX_DISK_WARM);
    return first + await warmAvatarsFromDiskCache(rest, { decodeAhead: 0 });
}

/** A server's icon or banner: the attachment plus the key that sits on the server row. */
export interface ServerImageRef { attachmentId: string; keyB64: string; nonceB64: string }

/** The servers' icon and banner refs, banners first (the big picture is what a switch waits on). Rows without a
 *  complete id + key + nonce are skipped: they draw the lettered fallback and have nothing to load. */
export function serverImageRefs(servers: ReadonlyArray<{
    icon_attachment?: string | null; icon_key_b64?: string | null; icon_nonce_b64?: string | null;
    banner_attachment?: string | null; banner_key_b64?: string | null; banner_nonce_b64?: string | null;
}> | null | undefined): { banners: ServerImageRef[]; icons: ServerImageRef[] } {
    const banners: ServerImageRef[] = [];
    const icons: ServerImageRef[] = [];
    for (const s of servers ?? []) {
        if (s.banner_attachment && s.banner_key_b64 && s.banner_nonce_b64) banners.push({ attachmentId: s.banner_attachment, keyB64: s.banner_key_b64, nonceB64: s.banner_nonce_b64 });
        if (s.icon_attachment && s.icon_key_b64 && s.icon_nonce_b64) icons.push({ attachmentId: s.icon_attachment, keyB64: s.icon_key_b64, nonceB64: s.icon_nonce_b64 });
    }
    return { banners, icons };
}

/**
 * Put the servers' banners and icons back in the memory cache from the on-disk cache, with NO network request, so the
 * first render of a server's masthead (and the rail) paints the picture solid instead of the placeholder and a
 * cross-fade a moment later. Banners keep their full size (kind 'banner'). Never throws.
 */
export async function warmServerImagesFromDisk(servers: Parameters<typeof serverImageRefs>[0]): Promise<number> {
    const { banners, icons } = serverImageRefs(servers);
    try {
        const b = await warmAvatarsFromDiskCache(banners.map(r => r.attachmentId), { kind: 'banner' });
        const i = await warmAvatarsFromDiskCache(icons.map(r => r.attachmentId));
        return b + i;
    } catch { return 0; }
}

/**
 * Background lane for the server images the disk cache did not have (first run, pruned, new server). The key is the
 * one on the server row, so a cold image costs ONE API request (the presigned URL), paced like every other warm.
 */
export async function preloadServerImagesBackground(servers: Parameters<typeof serverImageRefs>[0], token: string): Promise<void> {
    const { banners, icons } = serverImageRefs(servers);
    await Promise.allSettled([
        ...banners.map(r => preloadAvatar(r.attachmentId, token, { background: true, kind: 'banner', inlineKey: { keyB64: r.keyB64, nonceB64: r.nonceB64 } })),
        ...icons.map(r => preloadAvatar(r.attachmentId, token, { background: true, inlineKey: { keyB64: r.keyB64, nonceB64: r.nonceB64 } })),
    ]);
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
    // Whatever the disk has, in batched reads first (no network, no pacing); only the misses go down the paced lane.
    await warmAvatarsFromDiskCache(unique, { kind: opts?.kind, decodeAhead: 0 }).catch(() => 0);
    const misses = unique.filter(id => !avatarMemoryCache.has(id));
    await Promise.allSettled(misses.map(id => preloadAvatar(id, token, { background: true, kind: opts?.kind })));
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
        attachmentId ? shownNow(attachmentId) : null
    );

    useEffect(() => {
        // No token yet (start-up, before the session is restored) is no reason to hide a picture that is already
        // decrypted in memory: blanking it here drew the lettered fallback over every warmed avatar until the token
        // arrived (avatars-instant, 2026-12-19). Only the network tiers below need the token.
        if (!attachmentId || !token) {
            setAvatarUrl(attachmentId && !attachmentId.startsWith('http') ? shownNow(attachmentId) : null);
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
        mountedWanted.set(attachmentId, (mountedWanted.get(attachmentId) ?? 0) + 1);

        const load = () => {
            // Deduplicate: reuse an in-flight promise if one already exists for this
            // attachment ID (e.g. same avatar in a long message list all mounting at once).
            let promise = inFlightRequests.get(attachmentId);
            if (!promise) {
                promise = (async () => {
                    // Warm hits (memory / IndexedDB) need no slot: only a load that
                    // may go to the network waits its turn.
                    await mountedSemaphore.acquire();
                    try {
                        if (!(mountedWanted.get(attachmentId) ?? 0) && !avatarMemoryCache.has(attachmentId)) return null;
                        return await loadAvatarToCache(attachmentId, token, inlineKey, kind ? { kind } : undefined);
                    } finally { mountedSemaphore.release(); }
                })()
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
            const left = (mountedWanted.get(attachmentId) ?? 1) - 1;
            if (left > 0) mountedWanted.set(attachmentId, left); else mountedWanted.delete(attachmentId);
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
    const shownUrl = memHit ?? avatarUrl;
    // Diagnostics: when the FIRST picture of the session was on screen (Performance log row `startup:first-picture`).
    useEffect(() => { if (shownUrl) markFirstPicture(); }, [shownUrl]);
    return shownUrl;
}

let firstPictureMarked = false;
/** Once per page load: ms since navigation start to the first avatar/picture shown. Diagnostics only. */
function markFirstPicture(): void {
    if (firstPictureMarked) return;
    firstPictureMarked = true;
    try { recordTimingRow('startup:first-picture', performance.now()); } catch { /* diagnostics only */ }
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
