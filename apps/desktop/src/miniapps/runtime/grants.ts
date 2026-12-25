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
    /** Without `users`: the whole table, `truncated` when the server has more members than it sends at once (§20.4).
     *  With `users` (≤ 100): exactly those members. */
    load: (users?: string[]) => Promise<MemberGrantRow[] | { grants: MemberGrantRow[]; truncated: boolean } | null>;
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
    /** The server holds more members than one table carries: people missing from it are asked for by name. */
    let truncated = false;
    /** Looked up by name (a truncated table only): user id → their actions, none for somebody the server does not list. */
    const extra = new Map<string, string[]>();
    let at = 0;
    let loaded = false;
    let inflight: Promise<void> | null = null;

    const toMap = (rows: MemberGrantRow[]) => new Map(rows.map(r => [r.user_id, [...new Set(r.actions)]]));
    /** Asks for exactly these members, 100 at a time, and files what comes back (and the silence about the others). */
    const lookUp = async (users: string[]): Promise<void> => {
        for (let i = 0; i < users.length; i += 100) {
            const batch = users.slice(i, i + 100);
            const r = await d.load(batch);
            if (!r) return;
            const got = toMap(Array.isArray(r) ? r : r.grants);
            for (const u of batch) extra.set(u, got.get(u) ?? []);
        }
    };
    const actionsOfUser = (u: string): string[] | undefined => table?.get(u) ?? extra.get(u);

    const read = (): Promise<void> => {
        inflight ??= d.load()
            .then(async r => {
                if (!r) { table = null; truncated = false; extra.clear(); return; }
                table = toMap(Array.isArray(r) ? r : r.grants);
                truncated = !Array.isArray(r) && r.truncated;
                // Everybody looked up by name before is looked up again, so a change in their rights is noticed too.
                const again = [...extra.keys()].filter(u => !table!.has(u));
                extra.clear();
                if (truncated && again.length) await lookUp(again);
            })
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
            const self = ids.includes(d.own.appUserId) ? d.own.userId() : null;
            const users = others.length && table ? await d.toUserIds(others) : new Map<AppUserId, string>();
            if (table && truncated) {
                const missing = [...new Set([...users.values(), ...(self ? [self] : [])])].filter(u => actionsOfUser(u) === undefined);
                // Unanswered stays "nothing" for this call and is asked again next time.
                if (missing.length) await lookUp(missing).catch(() => { /* fails closed */ });
            }
            if (ids.includes(d.own.appUserId)) {
                const mine = self ? actionsOfUser(self) : undefined;
                out.push(mine && (table?.has(self!) || mine.length) ? { id: d.own.appUserId, actions: [...mine] } : own());
            }
            if (!others.length || !table) return out;
            for (const id of others) {
                const u = users.get(id);
                // A member the API does not know (left, or never could view the channel) holds nothing.
                out.push({ id, actions: [...((u ? actionsOfUser(u) : undefined) ?? [])] });
            }
            return out;
        },
        async refresh() {
            const before = table ? new Map([...table, ...extra]) : null;
            await read();
            if (!before || !table) return [];
            const after = new Map([...table, ...extra]);
            const changed: string[] = [];
            for (const [u, acts] of after) {
                // Somebody first seen in a truncated table's second look is not a change.
                if (truncated && !before.has(u)) continue;
                if (!sameSet(acts, before.get(u) ?? [])) changed.push(u);
            }
            // A truncated table says nothing about who is missing from it.
            if (!truncated) for (const u of before.keys()) if (!after.has(u)) changed.push(u);
            if (!changed.length) return [];
            const map = await d.toAppUserIds(changed);
            const rows: ActionRow[] = [];
            for (const u of changed) {
                const id = map.get(u);
                if (id) rows.push({ id, actions: [...(after.get(u) ?? [])] });
            }
            return rows;
        },
    };
}
