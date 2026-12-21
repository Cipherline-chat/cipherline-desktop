import { secureLocalStore } from './secureLocalStore';

/**
 * Per-conversation message persistence.
 *
 * HISTORY: all DM history lived in ONE record (`cipherline_msgs_<uid>`) and all
 * channel history in another. Every write was a full snapshot of everything,
 * so persisting one new message meant re-serializing the entire history. The
 * coalescing writer removed the per-message cost, but the *shape* still means
 * one 20MB re-encrypt to record a one-line message, and one all-or-nothing
 * record whose corruption loses every conversation at once.
 *
 * This module keeps the monolithic `Record<id, Msg[]>` INTERFACE — every
 * caller still hands over / receives the same map it always did — while
 * storing one record per conversation underneath:
 *
 *     cipherline_msgs_<uid>_<conversationId>
 *     cipherline_channel_msgs_<uid>_<channelId>
 *
 * Keeping the interface is deliberate: the call sites include the backup/restore
 * vault path, where a subtle behaviour change produces backups that look fine
 * and turn out to be incomplete only when someone tries to restore one.
 *
 * KEY SHAPE: the userId stays embedded because secureLocalStore derives the
 * per-account encryption subkey from a userId found in the key (see ownerFor).
 * `cipherline_msgs_<uid>_<cid>` contains `_<uid>_`, so it still resolves to the
 * per-account tier. The prefixes also still match DEFERRED_PREFIXES, so message
 * records stay out of the boot-blocking hydrate.
 *
 * READS ARE ASYNC on purpose — they await secureLocalStore.hydrateMessages()
 * internally so no caller can read history before phase 2 has landed and
 * conclude the device has none. That mistake is not hypothetical: it would make
 * SignInHistoryPrompt offer to pull history from another device onto a device
 * that already has it, overwriting it.
 *
 * `hydrateMessages()` ALONE IS NOT ENOUGH, and used to be all we awaited. It
 * guards exactly one thing: the deferred phase-2 decrypt on a COLD START. After
 * any in-session account switch it is a no-op — `onUserChanged` latches
 * `messagesHydrated = true` when it loads the new account eagerly, and that
 * latch survives the next sign-out, so on the way back in `hydrateMessages()`
 * returns instantly while the account's records are not in memory yet. So these
 * reads await `whenAccountReady()` too, and re-check `isAccountReady(userId)`
 * after it (the awaited account can change underneath us).
 */

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- untyped REST/WS payload or third-party shape; modelling it is tracked typing debt
export type ThreadMap = Record<string, any[]>;
export type MessageKind = 'dm' | 'channel';

const legacyKey = (kind: MessageKind, userId: string) =>
    kind === 'dm' ? `cipherline_msgs_${userId}` : `cipherline_channel_msgs_${userId}`;

/** Trailing underscore matters — it's what stops the legacy key (which has no
 *  suffix) from being picked up as if it were a per-thread record. */
const threadPrefix = (kind: MessageKind, userId: string) => `${legacyKey(kind, userId)}_`;

/**
 * What we last wrote per storage key, so saveAll can skip threads that haven't
 * changed and delete ones that disappeared. Reference equality is the right
 * test: React state updates replace the arrays that changed and keep the
 * identity of the ones that didn't.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- untyped REST/WS payload or third-party shape; modelling it is tracked typing debt
const lastWritten = new Map<string, any[]>();

/**
 * `lastWritten` is ALSO the in-memory copy of every thread record, so
 * secureLocalStore does not need to keep the record's JSON text once it is on
 * disk (it was a second, often two-byte, copy of the whole history — 23 MB for
 * a 30k-message account, measured). Every write and read below vouches for the
 * record with markDetachable(); the store then drops the text and, on the rare
 * read that needs it, asks for it back here.
 *
 * Holds because `lastWritten` is only ever replaced alongside a write
 * (saveAll / mergeThreads / replaceAll), a read that parsed the stored value
 * (loadAll's seed), or a removeItem — and because these arrays are never mutated
 * in place (saveAll's reference-equality change detection already depends on
 * that; a mutated array would never be persisted at all).
 */
const regenerateThread = (key: string): string | null => {
    const m = CHUNK_KEY_RE.exec(key);
    if (m) {
        const msgs = lastWritten.get(m[1]);
        if (!msgs) return null;
        const i = Number(m[2]);
        return JSON.stringify(msgs.slice(i * CHUNK_SIZE, (i + 1) * CHUNK_SIZE));
    }
    const msgs = lastWritten.get(key);
    return msgs ? JSON.stringify(msgs) : null;
};
// Optional calls: detaching is purely a memory optimisation, and a store that
// does not offer it (a partial test double) simply keeps the text, as before.
type DetachingStore = {
    registerDetachableSource?: (prefix: string, regenerate: (key: string) => string | null) => void;
    markDetachable?: (key: string) => void;
    isDetached?: (key: string) => boolean;
};
const detaching = secureLocalStore as unknown as DetachingStore;
const markDetachable = (key: string): void => { detaching.markDetachable?.(key); };
const isDetached = (key: string): boolean => detaching.isDetached?.(key) ?? false;
detaching.registerDetachableSource?.('cipherline_msgs_', regenerateThread);
detaching.registerDetachableSource?.('cipherline_channel_msgs_', regenerateThread);

/**
 * LONG-THREAD LAYOUT (speed audit item #2, 2026-12-18).
 *
 * A thread of up to CHUNK_SIZE messages is ONE record at `<threadKey>` exactly
 * as before. Past that it is stored as fixed-size position chunks plus a tiny
 * manifest:
 *
 *     <threadKey>~k0, <threadKey>~k1, ...   messages [i*N, (i+1)*N)
 *     <threadKey>~m                         {"v":1,"n":<chunk count>}
 *
 * A new message therefore rewrites only the LAST chunk (and the manifest when
 * a chunk is added), not the whole history: 16 ms -> ~3 ms of JSON.stringify
 * per write at 3,000 messages and 60 ms -> ~3 ms at 10,000, and the sealed
 * IPC payload shrinks the same way. An edit or reaction rewrites only the
 * chunk holding it (changed chunks are found by comparing message object
 * identity, which React state updates preserve for untouched messages).
 *
 * Crash safety: chunks are written first, the manifest second, and the old
 * single record is removed last. The loader trusts a manifest over a single
 * record, so a crash anywhere leaves either the old complete record or the new
 * complete set. A chunked thread never converts back (hysteresis), so there is
 * no second transition that could leave a stale manifest winning.
 * `~` never appears in a conversation / channel id (UUIDs).
 */
const CHUNK_SIZE = 500;
const CHUNK_KEY_RE = /^(.*)~k(\d+)$/;
const SUFFIX_RE = /~(?:m|k\d+)$/;
const manifestKey = (key: string) => `${key}~m`;
const chunkKey = (key: string, i: number) => `${key}~k${i}`;
/** The thread's own key for any storage key of it (chunk, manifest or the single record). */
export function baseThreadKey(storageKey: string): string {
    return storageKey.replace(SUFFIX_RE, '');
}
/** thread key -> chunk count, for threads stored in the chunked layout. */
const chunked = new Map<string, number>();


/**
 * RAM: JSON.parse allocates a fresh string for every value, so a 30,000-message channel holds the same
 * conversation id, server id, sender ids and sender name 30,000 times over. Pointing each repeat at one
 * shared string halves the parsed history (16 -> 8 MB at 30k messages, ~276 B per message, measured) and
 * changes nothing a reader can see: strings are immutable and compare by value. Runs per chunk inside the
 * load that already yields, ~1.5 us per message, so the history is ready no later than before.
 */
const INTERN_KEYS = ['conversation_id', 'channel_id', 'server_id', 'sender_user_id', 'sender_device_id', 'sender_username', 'status', 'recipient_id', 'kind'] as const;
const INTERN_MAX = 4096;
const internPool = new Map<string, string>();
const intern = (v: string): string => {
    const p = internPool.get(v);
    if (p !== undefined) return p;
    if (internPool.size < INTERN_MAX) internPool.set(v, v);
    return v;
};
export function internMessageStrings(msgs: unknown): void {
    if (!Array.isArray(msgs)) return;
    for (const m of msgs) {
        if (!m || typeof m !== 'object') continue;
        const o = m as Record<string, unknown>;
        for (const k of INTERN_KEYS) { const v = o[k]; if (typeof v === 'string' && v.length > 3) o[k] = intern(v); }
        const c = o.content as Record<string, unknown> | null | undefined;
        if (c && typeof c === 'object' && typeof c.type === 'string') c.type = intern(c.type);
    }
}

/** The chunk count from a thread's manifest; undefined = no usable manifest (read the single record). */
function manifestCount(key: string): number | undefined {
    const mraw = secureLocalStore.getItem(manifestKey(key));
    if (mraw === null || mraw === undefined) return undefined;
    try {
        const n = Number((JSON.parse(mraw) as { n?: unknown }).n);
        if (Number.isInteger(n) && n >= 0) return n;
    } catch (e) { console.error(`[messageStore] manifest of ${key} is unreadable`, e); }
    return undefined;
}

/** Parse chunk `i` of a chunked thread into `out` (in place). Returns the characters parsed. */
function readChunkInto(key: string, i: number, out: ThreadMap[string]): number {
    const raw = secureLocalStore.getItem(chunkKey(key, i));
    if (!raw) { console.error(`[messageStore] chunk ${i} of ${key} is missing`); return 0; }
    try {
        const part = JSON.parse(raw);
        internMessageStrings(part);
        if (Array.isArray(part)) for (const m of part) out.push(m);
    } catch (e) { console.error(`[messageStore] chunk ${i} of ${key} is unreadable`, e); }
    return raw.length;
}

/** Read a thread from storage in whichever layout it is in. null = no readable record. */
function readThread(key: string): { msgs: ThreadMap[string]; n: number | undefined } | null {
    const n = manifestCount(key);
    if (n !== undefined) {
        const out: ThreadMap[string] = [];
        for (let i = 0; i < n; i++) readChunkInto(key, i, out);
        return { msgs: out, n };
    }
    return readSingle(key);
}

/**
 * readThread for the start-up load: the same result, but it hands the main thread back whenever
 * LOAD_YIELD_CHARS of JSON have been parsed since the last yield (`budget` is shared across the
 * whole load). One 30,000-message channel is ~12 MB / 60 chunks: parsed in one go that was a
 * ~110 ms task on the dev box (~450 ms on a weak PC) right as the dashboard first paints.
 */
async function readThreadYielding(key: string, budget: { chars: number }): Promise<{ msgs: ThreadMap[string]; n: number | undefined } | null> {
    const n = manifestCount(key);
    if (n === undefined) {
        const raw = secureLocalStore.getItem(key);
        budget.chars += raw?.length ?? 0;
        return parseSingle(key, raw);
    }
    const out: ThreadMap[string] = [];
    for (let i = 0; i < n; i++) {
        budget.chars += readChunkInto(key, i, out);
        if (budget.chars >= LOAD_YIELD_CHARS && i + 1 < n) { budget.chars = 0; await yieldToEventLoop(); }
    }
    return { msgs: out, n };
}

function readSingle(key: string): { msgs: ThreadMap[string]; n: number | undefined } | null {
    return parseSingle(key, secureLocalStore.getItem(key));
}

function parseSingle(key: string, raw: string | null | undefined): { msgs: ThreadMap[string]; n: number | undefined } | null {
    if (!raw) return null;
    try {
        const msgs = JSON.parse(raw);
        internMessageStrings(msgs);
        return Array.isArray(msgs) ? { msgs, n: undefined } : null;
    } catch (e) {
        console.error(`[messageStore] dropping unreadable thread ${key}`, e);
        return null;
    }
}

/** True when every record of the thread has its text held by lastWritten (see regenerateThread). */
function isThreadDetached(key: string): boolean {
    const n = chunked.get(key);
    if (n === undefined) return isDetached(key);
    if (n === 0) return false;
    for (let i = 0; i < n; i++) if (!isDetached(chunkKey(key, i))) return false;
    return true;
}

function markThreadDetachable(key: string): void {
    const n = chunked.get(key);
    if (n === undefined) { markDetachable(key); return; }
    for (let i = 0; i < n; i++) markDetachable(chunkKey(key, i));
}

/** Remove every record of a thread (single record, manifest, chunks). */
function removeThreadRecords(key: string): void {
    secureLocalStore.removeItem(key);
    for (const k of secureLocalStore.keysWithPrefix(`${key}~`)) secureLocalStore.removeItem(k);
    chunked.delete(key);
}

const sameChunk = (prev: ThreadMap[string], next: ThreadMap[string], i: number): boolean => {
    const lo = i * CHUNK_SIZE;
    const hi = Math.min(next.length, lo + CHUNK_SIZE);
    if (Math.min(prev.length, lo + CHUNK_SIZE) !== hi) return false;
    for (let j = lo; j < hi; j++) if (prev[j] !== next[j]) return false;
    return true;
};

/**
 * Persist one thread, writing only what changed. Returns the storage keys it
 * touched (the caller flushes those durably). Throws before updating
 * lastWritten if a write fails, so the persist effect retries.
 */
function persistThread(key: string, msgs: ThreadMap[string]): string[] {
    const cn = chunked.get(key);
    const touched: string[] = [];
    if (cn === undefined && msgs.length <= CHUNK_SIZE) {
        secureLocalStore.setItem(key, JSON.stringify(msgs));
        lastWritten.set(key, msgs);
        noteWrite(key);
        markDetachable(key);
        return [key];
    }
    const prev = lastWritten.get(key);
    const prevN = cn ?? 0;
    const n = Math.ceil(msgs.length / CHUNK_SIZE);
    const written: number[] = [];
    for (let i = 0; i < n; i++) {
        if (cn !== undefined && prev && i < prevN && sameChunk(prev, msgs, i)) continue;
        secureLocalStore.setItem(chunkKey(key, i), JSON.stringify(msgs.slice(i * CHUNK_SIZE, (i + 1) * CHUNK_SIZE)));
        touched.push(chunkKey(key, i));
        written.push(i);
    }
    if (cn === undefined || n !== prevN) {
        secureLocalStore.setItem(manifestKey(key), JSON.stringify({ v: 1, n }));
        touched.push(manifestKey(key));
    }
    if (cn === undefined && secureLocalStore.getItem(key) !== null) {
        secureLocalStore.removeItem(key);
        touched.push(key);
    }
    for (let i = n; i < prevN; i++) {
        secureLocalStore.removeItem(chunkKey(key, i));
        touched.push(chunkKey(key, i));
    }
    chunked.set(key, n);
    lastWritten.set(key, msgs);
    noteWrite(key);
    for (const i of written) markDetachable(chunkKey(key, i));
    return touched;
}

/**
 * Monotonic write counter + the sequence number of the last write to each
 * thread key. This exists ONLY because loadAll() now yields (see YIELD_BATCH):
 * the read loop used to be one synchronous pass, so nothing could be persisted
 * part-way through it. Now a message can arrive and be written during a yield,
 * and for a thread the loop has ALREADY parsed the returned snapshot would be
 * stale. Dashboard hands that snapshot straight to setMessagesState, and the
 * next saveAll would then write the stale array back over the newer record —
 * losing a message whose only copy is local, because the server deletes the
 * envelope once it is ACKed.
 *
 * Same never-clobber discipline secureLocalStore.hydrateMessages() applies for
 * the identical reason; see the comment at its per-key guard.
 */
let writeSeq = 0;
const lastWriteSeq = new Map<string, number>();

function noteWrite(key: string): void {
    lastWriteSeq.set(key, ++writeSeq);
}

/**
 * How many threads are parsed / re-serialised before the loop hands the main
 * thread back. Mirrors secureLocalStore's HYDRATE_BATCH, and for the same
 * reason: these loops run in the Dashboard's mount effect, just after first
 * paint and while the Screen Lock overlay (when configured) is the focused UI
 * and taking keystrokes. A single unyielded pass over every conversation is
 * one long task, and Windows marks a window "Not Responding" when input is
 * delivered to a thread that doesn't service it — so the freeze is most
 * visible to exactly the users who are typing a PIN at that moment.
 *
 * Batching does not reduce the total work; it splits it into tasks short
 * enough that input keeps being processed throughout.
 */
const YIELD_BATCH = 8;
/** Characters of stored JSON parsed between yields during loadAll (~1-2 ms of JSON.parse on the dev box). */
const LOAD_YIELD_CHARS = 256 * 1024;

/**
 * Thrown when history was asked for while the account's namespace is not in
 * memory. Distinct from "there is no history" ON PURPOSE — callers that gate a
 * destructive offer on emptiness must be able to tell the two apart, and the
 * type system is the only thing that makes the difference impossible to ignore.
 */
export class HistoryNotReadableError extends Error {
    constructor(userId: string) {
        super(`local history for ${userId} is not readable yet`);
        this.name = 'HistoryNotReadableError';
    }
}

/**
 * Wait for `userId`'s records to be in memory, and say whether they are.
 * See the module docstring for why `hydrateMessages()` alone does not do this.
 */
async function awaitReadable(userId: string): Promise<boolean> {
    await secureLocalStore.hydrateMessages();
    await secureLocalStore.whenAccountReady();
    // Phase 2 is latched per account-generation, so re-await it after the
    // rebind: an in-session sign-in loads history inside whenAccountReady(),
    // but a cold start still needs the deferred decrypt.
    await secureLocalStore.hydrateMessages();
    // Belt and braces: the account can change while we are awaiting.
    return secureLocalStore.isAccountReady(userId);
}

/** Hand the main thread back so queued input/paint work can run. Prefers the
 *  scheduler API (yields without a full timer round-trip) where present. */
function yieldToEventLoop(): Promise<void> {
    const s = (globalThis as { scheduler?: { yield?: () => Promise<void> } }).scheduler;
    if (typeof s?.yield === 'function') return s.yield();
    return new Promise<void>(resolve => setTimeout(resolve, 0));
}

/** Remember a full map as the current on-disk truth (post-load / post-replace). */
function seed(kind: MessageKind, userId: string, map: ThreadMap): void {
    const prefix = threadPrefix(kind, userId);
    for (const k of [...lastWritten.keys()]) if (k.startsWith(prefix)) lastWritten.delete(k);
    for (const [id, msgs] of Object.entries(map)) lastWritten.set(prefix + id, msgs);
}

/**
 * One-time split of the legacy single-record blob into per-thread records.
 *
 * Idempotent and crash-safe by construction. An existing per-thread record is
 * never overwritten (a half-finished earlier migration must not clobber writes
 * made since), and the legacy record is only tombstoned after every thread has
 * been written into the in-memory map. If the process dies before the flush,
 * the tombstone never reaches disk, the legacy record is still there, and the
 * next boot simply migrates again.
 *
 * Yields between batches (see YIELD_BATCH). That preserves both invariants:
 * the never-overwrite guard is re-checked immediately before each write, so a
 * value written during a yield still wins, and the legacy record is still only
 * removed after the whole loop. It DOES introduce a re-entrancy window, so
 * concurrent callers share one in-flight run via `migrationsInFlight` rather
 * than both walking the same blob.
 */
const migrationsInFlight = new Map<string, Promise<void>>();

function migrateLegacy(kind: MessageKind, userId: string): Promise<void> {
    const flightKey = `${kind}:${userId}`;
    const existing = migrationsInFlight.get(flightKey);
    if (existing) return existing;
    const run = doMigrateLegacy(kind, userId).finally(() => {
        migrationsInFlight.delete(flightKey);
    });
    migrationsInFlight.set(flightKey, run);
    return run;
}

async function doMigrateLegacy(kind: MessageKind, userId: string): Promise<void> {
    const legacy = secureLocalStore.getItem(legacyKey(kind, userId));
    if (!legacy) return;
    const prefix = threadPrefix(kind, userId);
    try {
        // The monolith is parsed in one call — JSON.parse cannot be chunked —
        // so this single statement stays a long task on a large blob. The
        // per-thread re-serialise loop below is the part that can yield, and
        // on a real vault it is the larger half of the cost.
        const parsed = JSON.parse(legacy) as ThreadMap;
        if (parsed && typeof parsed === 'object') {
            const threads = Object.entries(parsed);
            for (let i = 0; i < threads.length; i++) {
                const [id, msgs] = threads[i];
                if (Array.isArray(msgs) && secureLocalStore.getItem(prefix + id) === null) {
                    secureLocalStore.setItem(prefix + id, JSON.stringify(msgs));
                }
                if ((i + 1) % YIELD_BATCH === 0 && i + 1 < threads.length) await yieldToEventLoop();
            }
        }
        secureLocalStore.removeItem(legacyKey(kind, userId));
    } catch (e) {
        // Unparseable legacy blob: leave it exactly where it is rather than
        // deleting data we failed to understand. Per-thread records (if any)
        // still load below; a human can recover the record from disk.
        console.error('[messageStore] legacy history blob is unreadable — leaving it in place', e);
    }
}

/**
 * Every thread for this account, in the same shape the old single record held.
 * Awaits deferred hydration, migrates the legacy blob if present, then reads
 * the per-thread records.
 */
export async function loadAll(kind: MessageKind, userId: string): Promise<ThreadMap> {
    // Throws rather than returning `{}`: an empty map here is handed straight to
    // React state and to `exportLocalHistory`, where it reads as "this account
    // has no conversations" — and a backup written from that would be an empty
    // vault over a good one. "Not readable" is not "empty".
    if (!(await awaitReadable(userId))) throw new HistoryNotReadableError(userId);
    await migrateLegacy(kind, userId);

    const prefix = threadPrefix(kind, userId);
    const out: ThreadMap = {};
    // Captured BEFORE the first read: any thread written after this point was
    // written during one of our yields and must win over what we parse.
    const startSeq = writeSeq;
    const keys = [...new Set(secureLocalStore.keysWithPrefix(prefix).map(baseThreadKey))];
    const budget = { chars: 0 };
    for (let i = 0; i < keys.length; i++) {
        const key = keys[i];
        // A detached record IS lastWritten (see regenerateThread): hand that
        // back rather than serialising it only to parse it again.
        const held = isThreadDetached(key) ? lastWritten.get(key) : undefined;
        if (held) {
            out[key.slice(prefix.length)] = held;
            continue;
        }
        // A single unreadable thread must cost that thread only — the whole
        // point of splitting the record was to stop one bad byte taking
        // every conversation with it.
        const r = await readThreadYielding(key, budget);
        if (r) {
            out[key.slice(prefix.length)] = r.msgs;
            // A save of this thread during one of the yields above already set its layout (and wins below):
            // never put back the chunk count read before it.
            if ((lastWriteSeq.get(key) ?? 0) <= startSeq) {
                if (r.n !== undefined) chunked.set(key, r.n); else chunked.delete(key);
            }
        }
        // Yield between batches so a many-conversation account doesn't turn
        // this into one multi-second task on the renderer's main thread.
        if (((i + 1) % YIELD_BATCH === 0 || budget.chars >= LOAD_YIELD_CHARS) && i + 1 < keys.length) { budget.chars = 0; await yieldToEventLoop(); }
    }

    // Never hand back a snapshot older than a write that landed mid-load.
    // `lastWritten` holds the exact array saveAll persisted, so preferring it
    // keeps reference identity too — which is what saveAll's change detection
    // uses, so the newer thread isn't needlessly rewritten either.
    for (const [key, seq] of lastWriteSeq) {
        if (seq <= startSeq || !key.startsWith(prefix)) continue;
        const newer = lastWritten.get(key);
        if (newer) out[key.slice(prefix.length)] = newer;
        else delete out[key.slice(prefix.length)]; // removed mid-load
    }

    internPool.clear();
    seed(kind, userId, out);
    // Every thread in `out` now has its parsed copy in lastWritten, matching
    // what the store holds for it — the JSON text can leave memory.
    for (const id of Object.keys(out)) markThreadDetachable(prefix + id);
    return out;
}

/**
 * One thread, read-only, for a start-up fast path (the channel the user most likely opens first). Does NOT
 * seed the change-detection snapshot and does not touch layout bookkeeping, so a later loadAll() is unaffected
 * and nothing here can write. Returns null when the thread is absent or unreadable.
 */
export async function loadThread(kind: MessageKind, userId: string, id: string): Promise<ThreadMap[string] | null> {
    if (!(await awaitReadable(userId))) return null;
    await migrateLegacy(kind, userId);
    const key = threadPrefix(kind, userId) + id;
    const held = isThreadDetached(key) ? lastWritten.get(key) : undefined;
    if (held) return held;
    const r = await readThreadYielding(key, { chars: 0 });
    return r ? r.msgs : null;
}

/**
 * Persist a full map, writing ONLY the threads whose contents changed and
 * removing ones that disappeared (a retention sweep prunes threads by handing
 * back a smaller map — that has to delete, not just stop mentioning them).
 */
export function saveAll(kind: MessageKind, userId: string, map: ThreadMap): void {
    const prefix = threadPrefix(kind, userId);

    for (const [id, msgs] of Object.entries(map)) {
        const key = prefix + id;
        if (lastWritten.get(key) === msgs) continue;   // referentially unchanged
        try {
            persistThread(key, msgs);
        } catch (e) {
            console.error(`[messageStore] failed to persist thread ${id}`, e);
        }
    }

    for (const key of [...lastWritten.keys()]) {
        if (!key.startsWith(prefix)) continue;
        if (Object.prototype.hasOwnProperty.call(map, key.slice(prefix.length))) continue;
        removeThreadRecords(key);
        lastWritten.delete(key);
        noteWrite(key);
    }
}

/**
 * Persist ONLY the named threads, yielding to the event loop between them.
 *
 * For the retention sweep's commit, which can have hundreds of pruned threads
 * to write after a wake (everything that crossed its window while the machine
 * slept): saveAll wrote them all in ONE task - a JSON.stringify per thread, a
 * 1 s+ freeze (`retention:sweep` in beta diagnostics). Same write per thread as
 * saveAll, but `yieldIfDue` is awaited between threads so a time-sliced caller
 * (sweepCommit.makeSliceYield) hands the thread back every few ms.
 *
 * Two differences from saveAll, both deliberate:
 *   - it never deletes anything (the caller names what changed; threads that
 *     vanished are the persist effect's business);
 *   - because state can move on while it yields, `isCurrent` is asked before
 *     each write, and a thread that has changed since is SKIPPED - writing the
 *     stale pruned copy would clobber a newer message the persist effect
 *     already stored. The skipped thread is picked up by the persist effect and
 *     the next sweep, never lost.
 */
export async function saveThreadsSliced(
    kind: MessageKind,
    userId: string,
    entries: ReadonlyArray<readonly [string, ThreadMap[string]]>,
    opts: {
        yieldIfDue?: () => Promise<void>;
        isCurrent?: (id: string, msgs: ThreadMap[string]) => boolean;
    } = {},
): Promise<{ written: number; skipped: number }> {
    const prefix = threadPrefix(kind, userId);
    let written = 0;
    let skipped = 0;
    for (const [id, msgs] of entries) {
        if (opts.yieldIfDue) await opts.yieldIfDue();
        if (opts.isCurrent && !opts.isCurrent(id, msgs)) { skipped++; continue; }
        const key = prefix + id;
        if (lastWritten.get(key) === msgs) continue;   // referentially unchanged
        try {
            persistThread(key, msgs);
            written++;
        } catch (e) {
            console.error(`[messageStore] failed to persist thread ${id}`, e);
        }
    }
    return { written, skipped };
}

/**
 * Merge `incoming` messages into this account's ON-DISK threads, one thread
 * record per conversation it touches, and return the storage keys written.
 *
 * For the DM pull loop, which must have a message on disk before it ACKs the
 * envelope (the ACK deletes the server's copy — see utils/dmInbound.ts). It
 * cannot use saveAll: that takes a FULL map and deletes every thread missing
 * from it, and the pull only has the conversations in its batch.
 *
 * The base is the thread as currently stored, never React state: state can be
 * empty or partial (e.g. before the boot restore has loaded history), and
 * merging onto it would write a thread holding only the new messages over the
 * real one. Reads therefore wait for the namespace exactly like loadAll, and
 * THROW `HistoryNotReadableError` rather than merge onto a cold, empty view.
 *
 * `merge` must be idempotent (dmInbound.applyIncomingDmMessages is): the same
 * batch can be merged again after a failed flush.
 */
export async function mergeThreads(
    kind: MessageKind,
    userId: string,
    incoming: ThreadMap,
    merge: (threads: ThreadMap, incoming: ThreadMap) => ThreadMap,
): Promise<string[]> {
    if (!(await awaitReadable(userId))) throw new HistoryNotReadableError(userId);
    await migrateLegacy(kind, userId);
    const prefix = threadPrefix(kind, userId);
    const written: string[] = [];
    for (const [id, msgs] of Object.entries(incoming)) {
        if (!Array.isArray(msgs) || msgs.length === 0) continue;
        const key = prefix + id;
        let base: ThreadMap[string] = [];
        // A detached record's stored value IS lastWritten (see
        // regenerateThread) — merge onto it directly instead of serialising
        // and re-parsing the whole thread for every pulled batch.
        const held = isThreadDetached(key) ? lastWritten.get(key) : undefined;
        if (held) {
            base = held;
        } else {
            // An unreadable record is treated exactly as loadAll treats it —
            // dropped, so the thread starts over — rather than thrown on: a
            // throw here would fail the whole batch's persist, so no envelope
            // in it (for ANY conversation) could ever be ACKed again.
            const r = readThread(key);
            if (r) {
                base = r.msgs;
                // What is on disk: lets persistThread rewrite only the chunks that differ.
                if (r.n !== undefined) { chunked.set(key, r.n); lastWritten.set(key, r.msgs); }
            }
        }
        const next = merge({ [id]: base }, { [id]: msgs })[id] ?? base;
        written.push(...persistThread(key, next));
    }
    return written;
}

/**
 * Replace everything for this account — the restore path. Existing threads are
 * cleared first so a restore is a true replace: a conversation that isn't in
 * the vault must not survive underneath it.
 */
export function replaceAll(kind: MessageKind, userId: string, map: ThreadMap): void {
    clearAll(kind, userId);
    const prefix = threadPrefix(kind, userId);
    for (const [id, msgs] of Object.entries(map)) {
        if (!Array.isArray(msgs)) continue;
        persistThread(prefix + id, msgs);
    }
}

/**
 * Delete a single conversation's history. Under the old layout this meant
 * read-everything → delete one key → rewrite everything; now it's one record.
 * Also migrates first, so deleting on a device that hasn't split yet doesn't
 * leave the conversation alive inside the legacy blob.
 */
export async function removeThread(kind: MessageKind, userId: string, id: string): Promise<void> {
    // A removeItem() against a namespace that is not loaded writes a TOMBSTONE,
    // and a tombstone blocks the record from ever being decrypted back into
    // memory for this account. Refuse rather than delete blind.
    if (!(await awaitReadable(userId))) throw new HistoryNotReadableError(userId);
    await migrateLegacy(kind, userId);
    const key = threadPrefix(kind, userId) + id;
    removeThreadRecords(key);
    lastWritten.delete(key);
    noteWrite(key);
}

/** Delete every thread for this account, plus any legacy record. */
export function clearAll(kind: MessageKind, userId: string): void {
    const prefix = threadPrefix(kind, userId);
    for (const key of secureLocalStore.keysWithPrefix(prefix)) {
        secureLocalStore.removeItem(key);
        noteWrite(key);
    }
    for (const key of [...lastWritten.keys()]) {
        if (key.startsWith(prefix)) { lastWritten.delete(key); noteWrite(key); }
    }
    for (const key of [...chunked.keys()]) if (key.startsWith(prefix)) chunked.delete(key);
    secureLocalStore.removeItem(legacyKey(kind, userId));
}

/**
 * Does this account have ANY stored history? Used to decide whether to offer a
 * history sync from another device, so a false negative overwrites real data —
 * hence the readiness gate and the legacy check.
 *
 * THROWS `HistoryNotReadableError` when the account's namespace is not in
 * memory. It must never answer `false` from a cold namespace: `false` is the
 * answer that unlocks a destructive offer, and "we can't see it" is not
 * evidence that it isn't there.
 */
export async function hasAny(kind: MessageKind, userId: string): Promise<boolean> {
    if (!(await awaitReadable(userId))) throw new HistoryNotReadableError(userId);
    if (secureLocalStore.getItem(legacyKey(kind, userId)) !== null) return true;
    if (secureLocalStore.keysWithPrefix(threadPrefix(kind, userId)).length > 0) return true;
    // A thread IndexedDB would not hand back this launch is still history on
    // this device (secureLocalStore: UNREADABLE RECORDS). Its writes are held,
    // so nothing could overwrite it, but `false` would still offer to fill a
    // device that is not empty.
    return isUnreadableUnder(threadPrefix(kind, userId)) || isUnreadableUnder(legacyKey(kind, userId));
}

/** The storage key of one thread (what mergeThreads returns for it). */
export function threadKey(kind: MessageKind, userId: string, id: string): string {
    return threadPrefix(kind, userId) + id;
}

/** Optional for the same reason as the detaching calls above (partial test doubles). */
const isUnreadableUnder = (prefix: string): boolean =>
    (secureLocalStore as unknown as { hasUnreadableWithPrefix?: (p: string) => boolean }).hasUnreadableWithPrefix?.(prefix) ?? false;

/** How much history is resident (threads / messages), for the Performance log. */
export function historyStats(): { threads: number; messages: number } {
    let messages = 0;
    for (const msgs of lastWritten.values()) messages += msgs.length;
    return { threads: lastWritten.size, messages };
}

/** Test seam — drops the in-memory "what we last wrote" tracking. */
export function _resetForTest(): void {
    lastWritten.clear();
    lastWriteSeq.clear();
    chunked.clear();
    writeSeq = 0;
    migrationsInFlight.clear();
}
