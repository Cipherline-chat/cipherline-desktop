// `session.list { heads }` and `session.create { spectators }` (contract §14, 2026-12-14): additions an app asks for, invisible to one that does not.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Miniapps } from '@cipherline/shared';
import type { InstallMe } from '../api';
import type { MiniappManifest } from '../contract';
import type { MiniappsPlatformHost } from '../host';

const ids: Record<string, string> = { me: 'm'.repeat(26), ann: 'n'.repeat(26) };
const created: unknown[] = [];
const rows = [{ session_id: 'session-0001', install_id: 'inst', mode: 'private', created_by: 'ann', spectators: false, head_seq: 41, players: ['me', 'ann'] }];
const api = {
    members: async (_t: string, _i: string, q: string[]) => ({ members: Object.entries(ids).filter(([u, a]) => q.includes(u) || q.includes(a)).map(([user_id, app_user_id]) => ({ user_id, app_user_id })) }),
    sessions: async () => ({ sessions: rows }),
    createSession: async (_t: string, _i: string, b: { players: string[]; spectators?: boolean }) => { created.push(b); return { ...rows[0], created_by: 'me', spectators: b.spectators, head_seq: 0 }; },
    memberGrants: async () => null,
};
vi.mock('../api', () => ({ miniappsApi: api }));
vi.mock('axios', () => ({ default: { get: async () => ({ data: [] }) } }));
const { createHostHandlers } = await import('../runtime/handlers');
const { _resetRecordsForTests } = await import('../runtime/records');

const open = () => createHostHandlers({
    view: { installId: 'inst', channelId: 'ch', serverId: 's', appId: 'cl.test', releaseId: 'r', sessionId: 'inst', layout: 'center' },
    manifest: { id: 'cl.test', name: 'T', version: '1', capabilities: [], actions: [], sessions: { shared: true, private: { min: 2, max: 2, spectators: true } } } as unknown as MiniappManifest,
    me: { app_user_id: ids.me, actions: [], can_manage: true, settings: {} } as unknown as InstallMe,
    settings: {}, token: 'T', host: {} as MiniappsPlatformHost, api: api as never, locale: 'en', theme: () => ({ mode: 'dark', tokens: {} }) as never, serverOffsetMs: () => 0,
    memberName: (u: string) => u, rosterIds: () => [], sendCard: async () => '', newId: () => 'x', ui: {} as never, openRecord: async () => ({ ok: false, reason: 'bad' }) as never,
} as never).handlers;

beforeEach(() => { created.length = 0; _resetRecordsForTests(); });

describe('session fields an app asks for', () => {
    it('a list without `heads` is exactly the old shape, so an app built before it still accepts it', async () => {
        const list = await open()['session.list']({});
        expect(Miniapps.validateParams('session.list', undefined)).toEqual([]); // how every app built so far asks
        expect(Miniapps.validate(Miniapps.SessionInfoSchema, (list as unknown[])[0])).toEqual([]);
        expect((list as Array<Record<string, unknown>>)[0]).not.toHaveProperty('head_seq');
    });
    it('with `heads` each row carries the newest number, and the app is told it may ask', async () => {
        const h = open();
        const list = await h['session.list']({ heads: true });
        expect(list).toEqual([expect.objectContaining({ id: 'session-0001', head_seq: 41 })]);
        expect(Miniapps.validateResult('session.list', list)).toEqual([]);
        expect(((await h['app.ready']({})) as { features: string[] }).features).toEqual(expect.arrayContaining(['session.list.heads', 'session.create.spectators']));
    });
    it('nobody may watch a private session unless its creator asked for it', async () => {
        const h = open();
        await h['session.create']({ mode: 'private', players: [ids.ann] });
        await h['session.create']({ mode: 'private', players: [ids.ann], spectators: true });
        expect(created).toEqual([{ players: ['me', 'ann'], spectators: false }, { players: ['me', 'ann'], spectators: true }]);
        expect(Miniapps.validateParams('session.create', { mode: 'private', players: [ids.ann], spectators: true })).toEqual([]);
        expect(Miniapps.validateParams('session.create', { mode: 'private', players: [ids.ann], spectators: 'yes' })).not.toEqual([]);
    });
});
