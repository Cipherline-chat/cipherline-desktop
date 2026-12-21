/**
 * Per-member effective actions for `members.actions` (contract §5.2, §6.3) and `actions.changed` (§6.4).
 *
 * Every client enforces an action on an event by the author's rights, so the app needs the actions of EVERY member that
 * authored an event, not only its own. The API serves them as `GET /miniapps/installs/:id/member-grants` ->
 * `{ grants: { user_id, actions[] }[] }` (member ids). This module caches that table for the open install (a minute at
 * most), maps member ids to the per-app AppUserIds the frame knows, and diffs a refresh into `actions.changed` rows.
 *
 * Until the API serves the member table (it answers the older role table, a 404 or an error) the answer is the member's
 * own actions only and every other author holds nothing: the SDK fails closed, exactly as before this existed.
 */
import type { AppUserId } from '../contract';
import type { MemberGrantRow } from '../api';

export const GRANTS_TTL_MS = 60_000;

export interface GrantsDeps {
    load: () => Promise<MemberGrantRow[] | null>;
    toUserIds: (ids: AppUserId[]) => Promise<Map<AppUserId, string>>;
    toAppUserIds: (ids: string[]) => Promise<Map<string, AppUserId>>;
    /** This member's own id pair and the actions the install's `/me` gave at open (used while the table is unavailable). */
    own: { appUserId: AppUserId; userId: () => string | null; actions: () => readonly string[] };
    now?: () => number;
    ttlMs?: number;
}

export interface ActionRow { id: AppUserId; actions: string[] }

export interface MemberGrants {
    /** Actions held by each asked member (an id not in the table holds none). */
    actionsFor(ids: AppUserId[]): Promise<ActionRow[]>;
    /** Re-read the table now; the rows whose actions differ from the previous read (empty on the first read or when unserved). */
    refresh(): Promise<ActionRow[]>;
    /** True once the API has served a member table for this install. */
    served(): boolean;
}

const sameSet = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every(x => b.includes(x));

export function createMemberGrants(d: GrantsDeps): MemberGrants {
    const now = d.now ?? (() => Date.now());
    const ttl = d.ttlMs ?? GRANTS_TTL_MS;
    let table: Map<string, string[]> | null = null;
    let at = 0;
    let loaded = false;
    let inflight: Promise<void> | null = null;

    const read = (): Promise<void> => {
        inflight ??= d.load()
            .then(rows => { table = rows ? new Map(rows.map(r => [r.user_id, [...new Set(r.actions)]])) : null; })
            .catch(() => { /* keep the last table */ })
            // One attempt per TTL either way, so an API that does not serve the table is not asked on every request.
            .finally(() => { loaded = true; at = now(); inflight = null; });
        return inflight;
    };
    const fresh = async () => { if (!loaded || now() - at > ttl) await read(); };

    const own = (): ActionRow => ({ id: d.own.appUserId, actions: [...d.own.actions()] });

    return {
        served: () => table !== null,
        async actionsFor(ids) {
            await fresh();
            const out: ActionRow[] = [];
            const others = ids.filter(i => i !== d.own.appUserId);
            if (ids.includes(d.own.appUserId)) {
                const uid = d.own.userId();
                out.push(table && uid && table.has(uid) ? { id: d.own.appUserId, actions: [...table.get(uid)!] } : own());
            }
            if (!others.length || !table) return out;
            const users = await d.toUserIds(others);
            for (const id of others) {
                const u = users.get(id);
                // A member the API does not know (left, or never could view the channel) holds nothing.
                out.push({ id, actions: u && table.get(u) ? [...table.get(u)!] : [] });
            }
            return out;
        },
        async refresh() {
            const before = table;
            await read();
            if (!before || !table) return [];
            const changed: string[] = [];
            for (const [u, acts] of table) if (!sameSet(acts, before.get(u) ?? [])) changed.push(u);
            for (const u of before.keys()) if (!table.has(u)) changed.push(u);
            if (!changed.length) return [];
            const map = await d.toAppUserIds(changed);
            const rows: ActionRow[] = [];
            for (const u of changed) {
                const id = map.get(u);
                if (id) rows.push({ id, actions: [...(table.get(u) ?? [])] });
            }
            return rows;
        },
    };
}
