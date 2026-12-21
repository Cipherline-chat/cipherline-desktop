import { describe, expect, it, vi } from 'vitest';
import { createMemberGrants, GRANTS_TTL_MS } from '../runtime/grants';
import type { AppUserId } from '../contract';

const A = 'a'.repeat(26) as AppUserId; // me
const B = 'b'.repeat(26) as AppUserId;
const C = 'c'.repeat(26) as AppUserId;
const pair: Record<string, AppUserId> = { me: A, bob: B, cat: C };
const toUser = (id: AppUserId) => Object.entries(pair).find(([, v]) => v === id)?.[0];

function make(rows: Array<{ user_id: string; actions: string[] }> | null | Error, extra: { now?: () => number } = {}) {
    let current = rows;
    const load = vi.fn(async () => { if (current instanceof Error) throw current; return current; });
    const g = createMemberGrants({
        load,
        toUserIds: async ids => new Map(ids.flatMap(i => (toUser(i) ? [[i, toUser(i)!] as [AppUserId, string]] : []))),
        toAppUserIds: async ids => new Map(ids.flatMap(u => (pair[u] ? [[u, pair[u]!] as [string, AppUserId]] : []))),
        own: { appUserId: A, userId: () => 'me', actions: () => ['events.create'] },
        ...extra,
    });
    return { g, load, set: (r: typeof rows) => { current = r; } };
}

describe('members.actions grants cache', () => {
    it('answers every asked member from the API table (contract §5.2)', async () => {
        const { g } = make([{ user_id: 'me', actions: ['events.create'] }, { user_id: 'bob', actions: ['events.create', 'events.manage'] }, { user_id: 'cat', actions: [] }]);
        const rows = await g.actionsFor([B, C, A]);
        expect(rows).toEqual(expect.arrayContaining([
            { id: B, actions: ['events.create', 'events.manage'] },
            { id: C, actions: [] },
            { id: A, actions: ['events.create'] },
        ]));
        expect(rows).toHaveLength(3);
        expect(g.served()).toBe(true);
    });

    it('a member the API does not list holds nothing; an id that maps to nobody holds nothing', async () => {
        const { g } = make([{ user_id: 'me', actions: [] }]);
        expect(await g.actionsFor([B, 'z'.repeat(26) as AppUserId])).toEqual([{ id: B, actions: [] }, { id: 'z'.repeat(26), actions: [] }]);
    });

    it('falls back to the own actions only when the API does not serve the member table (role table, 404, error)', async () => {
        for (const rows of [null, new Error('404')] as const) {
            const { g } = make(rows as never);
            expect(await g.actionsFor([A, B])).toEqual([{ id: A, actions: ['events.create'] }]);
            expect(g.served()).toBe(false);
        }
    });

    it('reads the table once per minute, not per request', async () => {
        let t = 0;
        const { g, load } = make([{ user_id: 'bob', actions: ['x'] }], { now: () => t });
        await g.actionsFor([B]); await g.actionsFor([B]); await g.actionsFor([C]);
        expect(load).toHaveBeenCalledTimes(1);
        t = GRANTS_TTL_MS + 1;
        await g.actionsFor([B]);
        expect(load).toHaveBeenCalledTimes(2);
    });

    it('an unserved table is not asked again on every request either', async () => {
        const { g, load } = make(null);
        await g.actionsFor([A]); await g.actionsFor([A]); await g.actionsFor([A]);
        expect(load).toHaveBeenCalledTimes(1);
    });

    it('refresh returns only the rows that changed, as AppUserIds, and nothing on the first read', async () => {
        const { g, set } = make([{ user_id: 'bob', actions: ['x'] }, { user_id: 'cat', actions: ['y'] }]);
        expect(await g.refresh()).toEqual([]);
        set([{ user_id: 'bob', actions: ['x', 'z'] }, { user_id: 'cat', actions: ['y'] }]);
        expect(await g.refresh()).toEqual([{ id: B, actions: ['x', 'z'] }]);
        set([{ user_id: 'bob', actions: ['x', 'z'] }]);
        expect(await g.refresh()).toEqual([{ id: C, actions: [] }]);
        expect(await g.refresh()).toEqual([]);
    });

    it('a failing refresh keeps the last table and reports no change', async () => {
        const { g, set } = make([{ user_id: 'bob', actions: ['x'] }]);
        await g.refresh();
        set(new Error('offline') as never);
        expect(await g.refresh()).toEqual([]);
        expect(await g.actionsFor([B])).toEqual([{ id: B, actions: ['x'] }]);
    });
});
