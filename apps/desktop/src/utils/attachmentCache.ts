/**
 * Local persistent cache for attachment ciphertext, keyed by attachment UUID.
 *
 * TWO LAYERS OF PROTECTION:
 *
 *   1. The attachment is already end-to-end encrypted with a per-message key
 *      (`file_key_b64`) that lives only inside the E2EE message envelope.
 *
 *   2. Before we write to IndexedDB we additionally wrap the ciphertext with
 *      AES-256-GCM using a *blob-cache key* that the main process derives from
 *      the device master key, which is itself stored via Electron `safeStorage`
 *      (DPAPI on Windows, Keychain on macOS, libsecret/kwallet on Linux). The
 *      result: a malware process running as the same OS user that reads the raw
 *      IndexedDB files gets doubly-encrypted bytes with no viable path to the
 *      key without also hijacking the OS keystore.
 *
 * The key this cache holds is deliberately NOT the device master key. It is
 * HKDF(master, "cl-blob-cache") — see `blobCacheKey.ts` for why this one key is
 * still handed to the renderer at all (these are whole blobs, up to the 2 GiB
 * paid cap, so routing them through IPC would copy every byte twice) and for
 * what that scoping does and does not buy. HKDF is one-way, so a copy of this
 * key opens the blob caches and nothing else — not the encrypted key/value
 * store, not the Signal identity, not any backup container.
 *
 * If safeStorage is unavailable (Linux without a keyring, sandbox edge cases)
 * `wrapBlob` FALLS BACK to storing the E2EE ciphertext unwrapped — still
 * protected by the per-message key, just without the additional at-rest layer.
 */

import { wrapBlob, unwrapBlob, getBlobCacheKey } from './blobCacheKey';
import { withSniffedImageType } from './imageSniff';
import { storeMayOpen, storeOpened, storeSafetyBridge, type StoreSafetyBridge } from './storeSafety';

const DB_NAME = 'cipherline';
const STORE = 'attachments_enc';
/** Stores decrypted avatar / icon / banner blobs, wrapped with the blob-cache key. */
const AVATAR_STORE = 'avatars_dec';
/** Encrypted key/value store backing `secureLocalStore.ts` (added in VERSION 3). */
export const KV_STORE = 'kv_enc';
/**
 * VERSION 4 — the two BLOB stores are dropped and recreated on upgrade.
 *
 * Their contents were wrapped with the device MASTER key. That key no longer
 * crosses the context bridge (see `blobCacheKey.ts`); these blobs are now
 * wrapped with HKDF(master, "cl-blob-cache") instead, so pre-existing records
 * are undecryptable. Both are pure caches — a miss re-downloads from MinIO and
 * re-decrypts — so dropping them costs one cold fetch and nothing else, and it
 * is better than leaving bytes on disk that will never open again.
 *
 * `kv_enc` is deliberately NOT touched. Its records hold the data that actually
 * matters (session pointers, settings, message history) and its format and key
 * derivation are unchanged by this work — main reads exactly the bytes the
 * renderer used to write. Dropping it here would be indistinguishable from
 * total data loss to the user.
 */
const VERSION = 4;

let dbPromise: Promise<IDBDatabase> | null = null;

// ── IndexedDB ─────────────────────────────────────────────────────────────
/**
 * Forget the cached connection so the next openDb() opens afresh. Used by
 * secureLocalStore between boot-load retries: a connection that failed
 * mid-read may be the broken thing, and a failed open already clears itself.
 * A connection that did open is closed (close() lets running transactions
 * finish first). Never deletes or clears anything.
 */
export function dropDbConnection(): void {
    const p = dbPromise;
    dbPromise = null;
    p?.then(db => { try { db.close(); } catch { /* already closed */ } }, () => { /* failed open */ });
}

/**
 * Open (and upgrade) the shared `cipherline` IndexedDB. Exported so
 * `secureLocalStore` can transact against the `kv_enc` store using the same
 * connection + schema version — keeping all object-store creation in one place.
 *
 * On the desktop every open is checked with the host first (utils/storeSafety.ts):
 * a store the engine emptied must not pass for a new one.
 */
export function openDb(): Promise<IDBDatabase> {
    if (dbPromise) return dbPromise;
    const safety = storeSafetyBridge();
    dbPromise = safety ? openChecked(safety) : openRaw();
    return dbPromise;
}

async function openChecked(safety: StoreSafetyBridge): Promise<IDBDatabase> {
    try {
        await storeMayOpen(safety);
        let created = false;
        const db = await openRaw(() => { created = true; });
        try { await storeOpened(safety, created); } catch (e) { db.close(); throw e; }
        return db;
    } catch (e) {
        dbPromise = null;
        throw e;
    }
}

function openRaw(onCreated?: () => void): Promise<IDBDatabase> {
    return new Promise((resolve, reject) => {
        if (typeof indexedDB === 'undefined') {
            reject(new Error('IndexedDB unavailable in this environment'));
            return;
        }
        const req = indexedDB.open(DB_NAME, VERSION);
        req.onupgradeneeded = (ev) => {
            const db = req.result;
            const from = (ev as IDBVersionChangeEvent).oldVersion;
            if (from === 0) onCreated?.();
            // v3 → v4: drop the two blob caches, whose records were wrapped
            // under the old master key and can no longer be opened. Deleting
            // and recreating inside onupgradeneeded is atomic with the version
            // change, so there is no window where a half-cleared store is
            // visible. Guarded on oldVersion so a fresh install (oldVersion 0)
            // just creates them and an existing v4 is left alone.
            if (from > 0 && from < 4) {
                if (db.objectStoreNames.contains(STORE)) db.deleteObjectStore(STORE);
                if (db.objectStoreNames.contains(AVATAR_STORE)) db.deleteObjectStore(AVATAR_STORE);
                // KV_STORE is NOT dropped — see the VERSION comment.
            }
            if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE);
            if (!db.objectStoreNames.contains(AVATAR_STORE)) db.createObjectStore(AVATAR_STORE);
            if (!db.objectStoreNames.contains(KV_STORE)) db.createObjectStore(KV_STORE);
        };
        req.onsuccess = () => {
            const db = req.result;
            db.onclose = () => { dbPromise = null; };
            db.onversionchange = () => { db.close(); dbPromise = null; };
            resolve(db);
        };
        req.onerror = () => { dbPromise = null; reject(req.error); };
    });
}

function run<T>(storeName: string, mode: IDBTransactionMode, op: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
    return openDb().then(db =>
        new Promise<T>((resolve, reject) => {
            const tx = db.transaction(storeName, mode);
            const store = tx.objectStore(storeName);
            const req = op(store);
            req.onsuccess = () => resolve(req.result);
            req.onerror = () => reject(req.error);
            tx.onerror = () => reject(tx.error);
        })
    );
}

// ── Public API ────────────────────────────────────────────────────────────
/** Store the encrypted attachment blob for the given id. Overwrites any prior. */
export async function putEncryptedAttachment(attachmentId: string, blob: Blob): Promise<void> {
    const wrapped = await wrapBlob(blob);
    await run<IDBValidKey>(STORE, 'readwrite', store => store.put(wrapped, attachmentId));
}

/** Retrieve and unwrap the cached encrypted blob, or null on miss / failure. */
export async function getEncryptedAttachment(attachmentId: string): Promise<Blob | null> {
    try {
        const stored = await run<Blob | undefined>(STORE, 'readonly', store => store.get(attachmentId) as IDBRequest<Blob | undefined>);
        if (!stored) return null;
        return await unwrapBlob(stored);
    } catch (e) {
        console.warn('[attachmentCache] read/unwrap failed', e);
        return null;
    }
}

/** Existence check without materializing the blob. */
export async function hasEncryptedAttachment(attachmentId: string): Promise<boolean> {
    try {
        const count = await run<number>(STORE, 'readonly', store => store.count(attachmentId));
        return count > 0;
    } catch {
        return false;
    }
}

/** Remove a cached entry (called on unsave and retention-sweep eviction). */
export async function deleteEncryptedAttachment(attachmentId: string): Promise<void> {
    try {
        await run<undefined>(STORE, 'readwrite', store => store.delete(attachmentId) as IDBRequest<undefined>);
    } catch (e) {
        console.warn('[attachmentCache] delete failed', e);
    }
}

// ── Avatar / icon / banner persistent cache ───────────────────────────────
//
// Stores the *decrypted* image blob, re-wrapped with the OS master key for
// at-rest protection.  Cache key is the attachment UUID; on a cache hit the
// blob URL is created directly — no network call, no E2EE decrypt needed.
// Because attachment IDs are immutable UUIDs, no explicit invalidation is
// required: changing an avatar uploads a new attachment and the old entry is
// simply never accessed again (the old entry is evicted by pruneAvatarCache).
//
// P2-REND-16: Each entry is stored as { data: Blob, lastAccess: number } so
// pruneAvatarCache can evict by age and LRU count. Existing entries written
// by older code are raw Blobs; getAvatarBlob handles both formats transparently
// and upgrades them to the new format on access.

interface AvatarEntry {
    data: Blob;
    lastAccess: number;
    /** Which prune budget the entry counts against. Absent = an avatar or
     *  icon. 'emoji' = a custom server emoji (serverEmojiLoader), so a server
     *  with hundreds of emojis cannot evict everyone's avatars. 'banner' = a
     *  profile banner: ~3x an avatar's bytes, and only ever seen one profile
     *  card at a time, so it gets its own smaller count and cannot push the
     *  avatars that paint every chat row out of the cache either. */
    kind?: AvatarBlobKind;
    /** The DISPLAY copy (wrapped like `data`): the picture shrunk to the size lists draw it at (utils/downscaleImage).
     *  Restoring a picture after a restart reads this small blob and nothing else, instead of the full-size original
     *  plus a decode and a re-encode every launch (~40 ms each at 4x CPU, for every avatar on screen). */
    t?: Blob;
    /** The edge `t` was made for (it depends on the screen's pixel ratio). Present without `t` = the original is
     *  already the display copy (small, or animated): no shrinking needed. Absent = not worked out yet. */
    te?: number;
}

/** Prune class of a cached blob — see AvatarEntry.kind. */
export type AvatarBlobKind = 'emoji' | 'banner';

/** How stale `lastAccess` may get before a read refreshes it. */
export const AVATAR_TOUCH_INTERVAL_MS = 12 * 60 * 60 * 1000;

/** Persist a decrypted avatar/icon/banner blob so the next session can skip
 *  the MinIO download + decrypt.  Fire-and-forget — callers should not await.
 *
 *  Never writes PLAINTEXT. Unlike `attachments_enc` (whose payload is still
 *  E2EE ciphertext, so `wrapBlob`'s unwrapped fallback leaves it protected by
 *  the per-message key), this store holds the DECRYPTED image: with no
 *  blob-cache key (no OS keyring, locked keystore) the raw fallback would put
 *  the picture on disk in the clear. So without a key this is a no-op — the
 *  image stays a memory-only cache for the session and is re-downloaded next
 *  launch. */
export async function putAvatarBlob(
    attachmentId: string,
    blob: Blob,
    opts?: { kind?: AvatarBlobKind; display?: { blob: Blob | null; edge: number } },
): Promise<void> {
    const key = await getBlobCacheKey();
    if (!key) return;
    const wrapped = await wrapBlob(blob, key);
    const entry: AvatarEntry = { data: wrapped, lastAccess: Date.now() };
    if (opts?.kind) entry.kind = opts.kind;
    if (opts?.display) {
        entry.te = opts.display.edge;
        // The same blob = the original is already the display copy: store it once.
        if (opts.display.blob && opts.display.blob !== blob) entry.t = await wrapBlob(opts.display.blob, key);
    }
    await run<IDBValidKey>(AVATAR_STORE, 'readwrite', store => store.put(entry, attachmentId));
}

/** A picture read back for DISPLAY: `display` false = the original, still to be shrunk (an entry from before display
 *  copies existed, or made for another pixel ratio); the caller then writes the copy with `putAvatarDisplay`. */
export interface AvatarDisplayRead { blob: Blob; display: boolean }

/**
 * Read several pictures for display in ONE IndexedDB transaction (a transaction each was most of the cost of a
 * restored avatar). Order of `attachmentIds` is kept in the result. Misses, unreadable records (no key, locked
 * keystore, corrupt) are simply absent: a miss, loaded the normal way. Never throws.
 *
 * `edge` = the display edge the caller wants (utils/downscaleImage targetEdgeForDpr); null = the caller shows the
 * original (banners, emojis): `display` is then always true.
 */
export async function readAvatarsForDisplay(attachmentIds: string[], edge: number | null): Promise<Map<string, AvatarDisplayRead>> {
    const out = new Map<string, AvatarDisplayRead>();
    if (!attachmentIds.length) return out;
    let stored: Array<AvatarEntry | Blob | undefined>;
    try {
        const db = await openDb();
        stored = await new Promise((resolve, reject) => {
            const tx = db.transaction(AVATAR_STORE, 'readonly');
            const st = tx.objectStore(AVATAR_STORE);
            const res: Array<AvatarEntry | Blob | undefined> = new Array(attachmentIds.length);
            attachmentIds.forEach((id, i) => {
                const r = st.get(id) as IDBRequest<AvatarEntry | Blob | undefined>;
                r.onsuccess = () => { res[i] = r.result; };
            });
            tx.oncomplete = () => resolve(res);
            tx.onerror = () => reject(tx.error);
            tx.onabort = () => reject(tx.error);
        });
    } catch (e) {
        console.warn('[attachmentCache] avatar batch read failed', e);
        return out;
    }
    const key = await getBlobCacheKey().catch(() => null);
    const now = Date.now();
    const stale: Array<[string, AvatarEntry]> = [];
    await Promise.all(attachmentIds.map(async (id, i) => {
        const v = stored[i];
        if (!v) return;
        const entry: AvatarEntry = v instanceof Blob ? { data: v, lastAccess: 0 } : v;
        try {
            const ready = edge === null || entry.te === edge;
            const raw = ready && edge !== null && entry.t ? entry.t : entry.data;
            const blob = await withSniffedImageType(await unwrapBlob(raw, key));
            out.set(id, { blob, display: ready });
            if (!(now - entry.lastAccess < AVATAR_TOUCH_INTERVAL_MS)) stale.push([id, { ...entry, lastAccess: now }]);
        } catch { /* unreadable: a miss */ }
    }));
    // The same LRU touch as getAvatarBlob, in one write for the whole batch.
    if (stale.length) {
        openDb().then(db => {
            const tx = db.transaction(AVATAR_STORE, 'readwrite');
            for (const [id, e] of stale) tx.objectStore(AVATAR_STORE).put(e, id);
        }).catch(() => {});
    }
    // Keep the caller's order.
    return new Map(attachmentIds.filter(id => out.has(id)).map(id => [id, out.get(id)!]));
}

/** Add the display copy (made after a read that returned `display: false`) to an existing entry. Fire-and-forget. */
export async function putAvatarDisplay(attachmentId: string, display: Blob | null, edge: number, original: Blob): Promise<void> {
    const key = await getBlobCacheKey();
    if (!key) return;
    const t = display && display !== original ? await wrapBlob(display, key) : undefined;
    const db = await openDb();
    await new Promise<void>((resolve, reject) => {
        const tx = db.transaction(AVATAR_STORE, 'readwrite');
        const st = tx.objectStore(AVATAR_STORE);
        const r = st.get(attachmentId) as IDBRequest<AvatarEntry | Blob | undefined>;
        r.onsuccess = () => {
            const v = r.result;
            if (!v) return; // evicted meanwhile: nothing to add to
            const entry: AvatarEntry = v instanceof Blob ? { data: v, lastAccess: Date.now() } : { ...v };
            entry.te = edge;
            if (t) entry.t = t; else delete entry.t;
            st.put(entry, attachmentId);
        };
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
    });
}

/**
 * The ids of the cached avatars and icons (not emojis, not banners), most recently used first, at most `limit`.
 * Reads entry handles only (a Blob read from IndexedDB is a reference: no picture bytes are loaded here).
 */
export async function listCachedAvatarIds(limit: number): Promise<string[]> {
    try {
        const db = await openDb();
        const rows: Array<[string, number]> = [];
        await new Promise<void>((resolve, reject) => {
            const tx = db.transaction(AVATAR_STORE, 'readonly');
            const req = tx.objectStore(AVATAR_STORE).openCursor();
            req.onsuccess = () => {
                const c = req.result;
                if (!c) { resolve(); return; }
                const v = c.value as AvatarEntry | Blob;
                const kind = v instanceof Blob ? undefined : v.kind;
                if (!kind && typeof c.key === 'string') rows.push([c.key, v instanceof Blob ? 0 : v.lastAccess]);
                c.continue();
            };
            req.onerror = () => reject(req.error);
            tx.onerror = () => reject(tx.error);
        });
        rows.sort((a, b) => b[1] - a[1]);
        return rows.slice(0, limit).map(r => r[0]);
    } catch {
        return [];
    }
}

/** Retrieve a previously cached decrypted avatar blob, or null on miss / failure. */
export async function getAvatarBlob(attachmentId: string): Promise<Blob | null> {
    try {
        const stored = await run<AvatarEntry | Blob | undefined>(
            AVATAR_STORE, 'readonly',
            store => store.get(attachmentId) as IDBRequest<AvatarEntry | Blob | undefined>,
        );
        if (!stored) return null;
        // Backwards-compat: old entries are raw Blobs (pre-P2-REND-16).
        const rawBlob = stored instanceof Blob ? stored : (stored as AvatarEntry).data;
        // Update lastAccess so pruner can evict LRU entries (fire-and-forget).
        // Only when it is stale: the pruner works in days (90-day age, 500-entry
        // LRU), and every refresh is a readwrite transaction that RE-WRITES the
        // whole wrapped image blob — at boot that was one blob rewrite per
        // avatar on screen, every launch.
        const lastAccess = stored instanceof Blob ? 0 : (stored as AvatarEntry).lastAccess;
        if (!(Date.now() - lastAccess < AVATAR_TOUCH_INTERVAL_MS)) {
            const entry: AvatarEntry = { data: rawBlob, lastAccess: Date.now() };
            const kind = stored instanceof Blob ? undefined : (stored as AvatarEntry).kind;
            if (kind) entry.kind = kind;
            run<IDBValidKey>(AVATAR_STORE, 'readwrite', store => store.put(entry, attachmentId)).catch(() => {});
        }
        // The wrap does not carry the type, so unwrap yields `type: ''`. Restore it
        // from the bytes: the still gate (utils/animatedImage) reads it to decide
        // whether an avatar can animate, and an untyped GIF used to play natively.
        return await withSniffedImageType(await unwrapBlob(rawBlob));
    } catch (e) {
        console.warn('[attachmentCache] avatar read/unwrap failed', e);
        return null;
    }
}

/** Remove a cached avatar entry (for superseded attachment IDs). */
export async function deleteAvatarBlob(attachmentId: string): Promise<void> {
    try {
        await run<undefined>(AVATAR_STORE, 'readwrite', store => store.delete(attachmentId) as IDBRequest<undefined>);
    } catch (e) {
        console.warn('[attachmentCache] avatar delete failed', e);
    }
}

/** Default prune budgets, per class. Exported so tests pin the contract. */
export const AVATAR_CACHE_BUDGET = {
    maxAgeMs: 90 * 24 * 60 * 60 * 1000,
    /** Avatars + server/group icons: ~25-60 KB each (512² JPEG) → ≤ ~90 MB. Was 500, which a single 550-member
     *  server already exceeded, so every restart evicted and re-downloaded part of the member list (2026-12-15). */
    avatars: 1500,
    /** Custom emojis: a few KB each (256 KiB hard cap server-side). */
    emojis: 2000,
    /** Profile banners: ~60-170 KB each (1200×480 / legacy 1500×600 JPEG)
     *  → ≤ ~25 MB. Covers every friend plus the people you actually click. */
    banners: 150,
    /** Total bytes the whole store may hold after a prune (all classes together).
     *  The count caps above allow ~120 MB in the worst case; this bounds it at 64 MB,
     *  evicting least-recently-used first. Evicted pictures are simply fetched again. */
    maxBytes: 64 * 1024 * 1024,
} as const;

/**
 * P2-REND-16: Evict avatar cache entries older than maxAgeMs, keeping at
 * most maxCount avatar entries, maxEmojiCount custom-emoji entries and
 * maxBannerCount profile-banner entries (evicting LRU first within each
 * class). Called by the retention sweep. Defaults: AVATAR_CACHE_BUDGET.
 */
export async function pruneAvatarCache(
    maxAgeMs: number = AVATAR_CACHE_BUDGET.maxAgeMs,
    maxCount: number = AVATAR_CACHE_BUDGET.avatars,
    maxEmojiCount: number = AVATAR_CACHE_BUDGET.emojis,
    maxBannerCount: number = AVATAR_CACHE_BUDGET.banners,
    maxBytes: number = AVATAR_CACHE_BUDGET.maxBytes,
): Promise<void> {
    try {
        const db = await openDb();
        const entries: Array<{ id: IDBValidKey; lastAccess: number; kind: AvatarBlobKind | undefined; size: number }> = [];

        await new Promise<void>((resolve, reject) => {
            const tx = db.transaction(AVATAR_STORE, 'readonly');
            const req = tx.objectStore(AVATAR_STORE).openCursor();
            req.onsuccess = () => {
                const cursor = req.result;
                if (!cursor) { resolve(); return; }
                const val = cursor.value as AvatarEntry | Blob;
                const lastAccess = val instanceof Blob ? 0 : (val as AvatarEntry).lastAccess;
                const kind = val instanceof Blob ? undefined : (val as AvatarEntry).kind;
                const blob = val instanceof Blob ? val : (val as AvatarEntry).data;
                const thumb = val instanceof Blob ? undefined : (val as AvatarEntry).t;
                const size = (blob instanceof Blob ? blob.size : 0) + (thumb instanceof Blob ? thumb.size : 0);
                entries.push({ id: cursor.key, lastAccess, kind, size });
                cursor.continue();
            };
            req.onerror = () => reject(req.error);
            tx.onerror = () => reject(tx.error);
        });

        const now = Date.now();
        const expired = entries.filter(e => now - e.lastAccess > maxAgeMs);
        const fresh = entries.filter(e => now - e.lastAccess <= maxAgeMs);
        fresh.sort((a, b) => b.lastAccess - a.lastAccess); // newest first
        const overCount = [
            ...fresh.filter(e => e.kind !== 'emoji' && e.kind !== 'banner').slice(maxCount),
            ...fresh.filter(e => e.kind === 'emoji').slice(maxEmojiCount),
            ...fresh.filter(e => e.kind === 'banner').slice(maxBannerCount),
        ];

        // Byte cap on whatever the count caps kept, least-recently-used first.
        const overCountIds = new Set(overCount.map(e => e.id));
        let bytes = 0;
        const overBytes: typeof fresh = [];
        for (const e of fresh) { // newest first: keep until the budget is spent
            if (overCountIds.has(e.id)) continue;
            bytes += e.size;
            if (bytes > maxBytes) { bytes -= e.size; overBytes.push(e); }
        }

        const toDelete = [...expired, ...overCount, ...overBytes];
        await Promise.allSettled(toDelete.map(e =>
            run<undefined>(AVATAR_STORE, 'readwrite', store => store.delete(e.id) as IDBRequest<undefined>),
        ));

        if (toDelete.length > 0) {
            console.log(`[attachmentCache] pruned ${toDelete.length} avatar cache entries`);
        }
    } catch (e) {
        console.warn('[attachmentCache] avatar prune failed', e);
    }
}
