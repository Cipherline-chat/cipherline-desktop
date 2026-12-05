/**
 * The member's OWN join requests that no moderator has decided yet (`GET /v1/join-requests/mine`, kept live by `server:join_decision`), published
 * by SafetyHost so the rail can draw a dashed "waiting" tile and the waiting-room page can open from it. A tiny external store (no React, no
 * network): memberStateStore's shape stays as it was. Nothing here grants anything; the server decides who joins.
 */
export interface WaitingEntry { id: string; serverId: string; serverName: string; since: number | null }

let entries: readonly WaitingEntry[] = [];
const listeners = new Set<() => void>();

export const waitingStore = {
    get: (): readonly WaitingEntry[] => entries,
    subscribe: (fn: () => void): (() => void) => { listeners.add(fn); return () => { listeners.delete(fn); }; },
    set(next: readonly WaitingEntry[]): void {
        if (next.length === entries.length && next.every((n, i) => n.id === entries[i].id && n.serverName === entries[i].serverName)) return;
        entries = next;
        for (const l of [...listeners]) l();
    },
    remove(id: string): void { waitingStore.set(entries.filter((e) => e.id !== id)); },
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

/** `GET /v1/join-requests/mine` rows -> pending entries; anything malformed or already decided is dropped. */
export function parseWaiting(rows: unknown): WaitingEntry[] {
    if (!Array.isArray(rows)) return [];
    const out: WaitingEntry[] = [];
    for (const r of rows as Array<Record<string, unknown>>) {
        if (!r || r.status !== 'pending' || !isId(r.id) || !isId(r.server_id)) continue;
        const name = typeof r.server_name === 'string' && r.server_name.trim() ? r.server_name.slice(0, 100) : 'a server';
        const t = typeof r.created_at === 'string' ? Date.parse(r.created_at) : NaN;
        out.push({ id: r.id, serverId: r.server_id, serverName: name, since: Number.isFinite(t) ? t : null });
    }
    return out;
}
