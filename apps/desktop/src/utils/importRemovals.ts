/**
 * Removed imported history (Discord import). The server hard-deletes imported
 * rows (a claimant's "delete all my imported messages", a cancelled import),
 * and the history fold deliberately never drops a cached row the server no
 * longer returns, so a device that was not looking at that channel (or was
 * offline) kept them forever. Three paths feed the same pruning here:
 *
 *   1. the live `channel:import_removed` event (in-memory threads at once);
 *   2. a PENDING list, persisted per account via secureLocalStore, for an
 *      event that found no loaded thread: applied when the cached threads are
 *      hydrated, then cleared;
 *   3. GET /servers/:sid/imports/removed, fetched once per server per session
 *      and on reconnect, for a device that missed the event entirely.
 *
 * Only rows carrying a server `import_mark` whose import / author id matches
 * are ever dropped: "absent from the server" alone is NOT deletion (imported
 * rows also expire after 30 days and local history must survive that).
 *
 * A marker is time-bounded: it says "rows of this id created on the server at
 * or before `deleted_at` are gone". An import author row is upserted per
 * (server, author hash), so a LATER import by the same author brings new rows
 * (new `created_at`) that must be kept. The cached row's `timestamp` is the
 * server's `created_at` of the row (GET /channels/:cid/messages maps
 * `timestamp: m.created_at`), which for an imported row is the INSERT time; the
 * original Discord time lives only inside the encrypted content.
 */

export interface ImportRemoval {
    import_id?: string;
    import_author_id?: string;
    /** Epoch ms: rows created on the server at or before this are removed. */
    deleted_at: number;
    /** Epoch ms the removal was learned (expiry of the notice itself). */
    at: number;
}

export const IMPORT_REMOVALS_MAX = 200;
export const IMPORT_REMOVALS_TTL_MS = 60 * 24 * 60 * 60 * 1000;

export const importRemovalsKey = (userId: string): string => `cipherline_import_removals_${userId}`;

interface MarkedRow { import_mark?: { import_id?: string | null; import_author_id?: string | null } | null; timestamp?: unknown }
type RemovalIds = { import_id?: string | null; import_author_id?: string | null; deleted_at: number };

/** A server ISO time (or epoch ms) as epoch ms; null when unusable. */
export function toEpochMs(v: unknown): number | null {
    if (typeof v === 'number') return Number.isFinite(v) ? v : null;
    if (typeof v !== 'string') return null;
    const t = Date.parse(v);
    return Number.isFinite(t) ? t : null;
}

const isId = (v: unknown): v is string => typeof v === 'string' && v.length > 0 && v.length <= 64;

/** Validate, expire (> 60 days) and cap (newest 200) a list. */
export function normalizeRemovals(list: unknown, now: number): ImportRemoval[] {
    if (!Array.isArray(list)) return [];
    const out: ImportRemoval[] = [];
    for (const e of list) {
        if (!e || typeof e !== 'object') continue;
        const r = e as Record<string, unknown>;
        const at = typeof r.at === 'number' && Number.isFinite(r.at) ? r.at : null;
        if (at === null || now - at > IMPORT_REMOVALS_TTL_MS) continue;
        const deletedAt = typeof r.deleted_at === 'number' && Number.isFinite(r.deleted_at) ? r.deleted_at : null;
        if (deletedAt === null) continue;
        const entry: ImportRemoval = { at, deleted_at: deletedAt };
        if (isId(r.import_id)) entry.import_id = r.import_id.toLowerCase();
        if (isId(r.import_author_id)) entry.import_author_id = r.import_author_id.toLowerCase();
        if (!entry.import_id && !entry.import_author_id) continue;
        out.push(entry);
    }
    return out.sort((a, b) => b.at - a.at).slice(0, IMPORT_REMOVALS_MAX);
}

export function parseRemovals(raw: string | null | undefined, now: number): ImportRemoval[] {
    if (!raw) return [];
    try { return normalizeRemovals(JSON.parse(raw), now); } catch { return []; }
}

/** Add entries (deduped by id pair), keeping the list normalized. */
export function addRemovals(list: ImportRemoval[], add: RemovalIds[], now: number): ImportRemoval[] {
    const next: unknown[] = [...list];
    for (const a of add) next.push({ import_id: a.import_id ?? undefined, import_author_id: a.import_author_id ?? undefined, deleted_at: a.deleted_at, at: now });
    // One entry per id pair, keeping the LATEST deleted_at (it covers the most rows).
    const best = new Map<string, ImportRemoval>();
    for (const e of normalizeRemovals(next, now)) {
        const k = `${e.import_id ?? ''}|${e.import_author_id ?? ''}`;
        const have = best.get(k);
        if (!have || e.deleted_at > have.deleted_at) best.set(k, e);
    }
    return [...best.values()].sort((a, b) => b.at - a.at);
}

/** The GET imports/removed body -> markers ({ authors: [{id, deleted_at}], imports: [{id, deleted_at}] }). */
export function removalsFromServer(r: { authors?: unknown; imports?: unknown } | null | undefined): Array<{ import_id?: string; import_author_id?: string; deleted_at: number }> {
    const out: Array<{ import_id?: string; import_author_id?: string; deleted_at: number }> = [];
    const each = (list: unknown, key: 'import_id' | 'import_author_id') => {
        for (const e of Array.isArray(list) ? list : []) {
            const id = (e as { id?: unknown } | null)?.id;
            const t = toEpochMs((e as { deleted_at?: unknown } | null)?.deleted_at);
            if (isId(id) && t !== null) out.push({ [key]: id, deleted_at: t });
        }
    };
    each(r?.authors, 'import_author_id');
    each(r?.imports, 'import_id');
    return out;
}

/**
 * Does this row carry a server import mark that one of the removals names, AND was it
 * created on the server at or before that removal? Unmarked rows never match; a row
 * without a usable server time is kept.
 */
export function isRemovedImportRow(m: MarkedRow, removals: ReadonlyArray<RemovalIds>): boolean {
    const mark = m?.import_mark;
    if (!mark) return false;
    const iid = typeof mark.import_id === 'string' ? mark.import_id.toLowerCase() : null;
    const aid = typeof mark.import_author_id === 'string' ? mark.import_author_id.toLowerCase() : null;
    const created = toEpochMs(m.timestamp);
    if (created === null) return false;
    return removals.some(r =>
        created <= r.deleted_at
        && ((!!r.import_id && iid === r.import_id.toLowerCase()) || (!!r.import_author_id && aid === r.import_author_id.toLowerCase())));
}

/**
 * Drop removed imported rows from every thread. Returns the SAME object when
 * nothing changed (cheap for React state); unchanged threads keep identity.
 */
export function pruneRemovedImportRows<T extends MarkedRow>(
    threads: Record<string, T[]>,
    removals: ReadonlyArray<RemovalIds>,
): Record<string, T[]> {
    if (removals.length === 0) return threads;
    let out: Record<string, T[]> | null = null;
    for (const [cid, thread] of Object.entries(threads)) {
        if (!Array.isArray(thread)) continue;
        const kept = thread.filter(m => !isRemovedImportRow(m, removals));
        if (kept.length === thread.length) continue;
        out = out ?? { ...threads };
        out[cid] = kept;
    }
    return out ?? threads;
}

export interface RemovalStore {
    getItem(key: string): string | null;
    setItem(key: string, value: string): void;
    removeItem(key: string): void;
}

export function loadPendingRemovals(store: RemovalStore, userId: string, now: number): ImportRemoval[] {
    try { return parseRemovals(store.getItem(importRemovalsKey(userId)), now); } catch { return []; }
}

export function savePendingRemovals(store: RemovalStore, userId: string, list: ImportRemoval[]): void {
    try {
        if (list.length === 0) store.removeItem(importRemovalsKey(userId));
        else store.setItem(importRemovalsKey(userId), JSON.stringify(list));
    } catch { /* best effort: the catch-up fetch re-derives the same list */ }
}
