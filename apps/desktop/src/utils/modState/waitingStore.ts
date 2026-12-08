/**
 * The member's OWN join requests: the ones no moderator has decided yet, and the ones a moderator turned down in the last day
 * (`GET /v1/join-requests/mine` returns both, kept live by `server:join_decision`). Published by SafetyHost so the rail can draw a dashed
 * "waiting" tile (or a greyed "turned down" one) and its page can open from it, and so the invite card and the join dialog say where you
 * stand instead of offering Join again. A tiny external store (no React, no network): memberStateStore's shape stays as it was. Nothing
 * here grants anything; the server decides who joins.
 *
 * A turned-down request stays for the API's one-day window (audit 2026-12-07: it used to be a toast that a member who was away never
 * saw). `seen` = they opened its page and pressed "Got it": the rail tile goes, the invite card and the join dialog still say so.
 */
export interface WaitingEntry {
    id: string; serverId: string; serverName: string; since: number | null;
    /** Absent while a moderator has not decided. */
    status?: 'denied';
    decidedAt?: number | null;
    seen?: boolean;
}

export const isDenied = (e: WaitingEntry | null | undefined): boolean => e?.status === 'denied';

/**
 * How long after a decline the API refuses a new ask (403 JOIN_RECENTLY_DECLINED) and keeps listing it in `join-requests/mine`.
 * Mirrors `REASK_WAIT_HOURS` in apps/api/src/servers/safety/join-gate.service.ts.
 */
export const REASK_WAIT_MS = 24 * 3_600_000;

/** When a turned-down request stops counting (epoch ms): from then the API takes a new ask. Null while undecided or with no decision time. */
export const declineEndsAt = (e: WaitingEntry): number | null =>
    (isDenied(e) && typeof e.decidedAt === 'number' && Number.isFinite(e.decidedAt) ? e.decidedAt + REASK_WAIT_MS : null);

let entries: readonly WaitingEntry[] = [];
const listeners = new Set<() => void>();

export const waitingStore = {
    get: (): readonly WaitingEntry[] => entries,
    subscribe: (fn: () => void): (() => void) => { listeners.add(fn); return () => { listeners.delete(fn); }; },
    set(next: readonly WaitingEntry[]): void {
        if (next.length === entries.length && next.every((n, i) => n.id === entries[i].id && n.serverName === entries[i].serverName
            && n.status === entries[i].status && !!n.seen === !!entries[i].seen)) return;
        entries = next;
        for (const l of [...listeners]) l();
    },
    remove(id: string): void { waitingStore.set(entries.filter((e) => e.id !== id)); },
    /** A moderator turned this request down: it stays, as a turned-down request, until the API's one-day window ends. */
    markDenied(id: string, at: number = Date.now()): void {
        waitingStore.set(entries.map((e) => (e.id === id ? { ...e, status: 'denied' as const, decidedAt: at } : e)));
    },
    /** Drop turned-down requests whose wait is over: the API takes a new ask from that moment and stops listing them. */
    dropEndedDenials(now: number = Date.now()): void {
        waitingStore.set(entries.filter((e) => { const end = declineEndsAt(e); return end === null || end > now; }));
    },
    /** They read the turned-down page: the rail tile goes (the card and the dialog keep saying it). */
    markSeen(id: string): void { waitingStore.set(entries.map((e) => (e.id === id ? { ...e, seen: true } : e))); },
    reset(): void { waitingStore.set([]); },
};

/**
 * The waiting-room entry to SHOW for a server, or null. Someone who is an active member of the server is never "in the waiting room", even
 * when a stale pending request is still in the store (they joined by an invite while it was open). The server closes such a request too;
 * this is the second lock, so a missed event or an old API cannot strand a member behind the waiting page.
 */
export function visibleWaitingEntry(entry: WaitingEntry | null, memberServerIds: Iterable<string>): WaitingEntry | null {
    if (!entry) return null;
    for (const id of memberServerIds) if (id === entry.serverId) return null;
    return entry;
}

const isId =(v: unknown): v is string => typeof v === 'string' && /^[0-9a-f-]{36}$/i.test(v);

const time = (v: unknown): number | null => { const t = typeof v === 'string' ? Date.parse(v) : NaN; return Number.isFinite(t) ? t : null; };

/**
 * `GET /v1/join-requests/mine` rows -> entries: pending ones, and turned-down ones (the API sends those for a day). `seenIds` marks the
 * turned-down ones they already read. Anything malformed, approved, cancelled or expired is dropped; when a server has both, the newer
 * request wins (the API orders newest first).
 */
export function parseWaiting(rows: unknown, seenIds: ReadonlySet<string> = new Set()): WaitingEntry[] {
    if (!Array.isArray(rows)) return [];
    const out: WaitingEntry[] = [];
    const servers = new Set<string>();
    for (const r of rows as Array<Record<string, unknown>>) {
        if (!r || (r.status !== 'pending' && r.status !== 'denied') || !isId(r.id) || !isId(r.server_id) || servers.has(r.server_id)) continue;
        servers.add(r.server_id);
        const name = typeof r.server_name === 'string' && r.server_name.trim() ? r.server_name.slice(0, 100) : 'a server';
        const base: WaitingEntry = { id: r.id, serverId: r.server_id, serverName: name, since: time(r.created_at) };
        out.push(r.status === 'denied' ? { ...base, status: 'denied', decidedAt: time(r.decided_at), ...(seenIds.has(r.id) ? { seen: true } : {}) } : base);
    }
    return out;
}
