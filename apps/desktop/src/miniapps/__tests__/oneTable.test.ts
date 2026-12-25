// One open table per person, across the game apps (owner 2026-12-24).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const opened = vi.fn(() => true);
vi.mock('../cards/openMiniapp', () => ({ openMiniapp: (...a: unknown[]) => (opened as (...x: unknown[]) => boolean)(...a) }));
vi.mock('../host', () => ({ miniappsHost: () => ({}) }));
vi.mock('../runtime/installData', () => ({ loadInstall: vi.fn(async (_t: string, id: string) => ({ me: { app_id: 'cl.partynight', channel_id: 'c', app_user_id: `me-in-${id}` } })) }));
let cards: Record<string, unknown> = {};
vi.mock('../runtime/rooms', () => ({
    toRoomInfos: vi.fn(async (_s: unknown, rows: Array<{ session_id: string }>) => rows.map(r => ({ card: cards[r.session_id] ?? null }))),
    openRoomCard: vi.fn(async (scope: { sessionId: string }) => cards[scope.sessionId] ?? null),
}));
vi.mock('../api', () => ({
    miniappsApi: { rooms: vi.fn(), myRooms: vi.fn(), endRoom: vi.fn(async () => ({})), leaveRoom: vi.fn(async () => ({})) },
}));
vi.mock('../runtime/records', () => ({ prefetchKeys: vi.fn(async () => {}) }));
let servers = [{ serverId: 's', name: 'Home' }];
vi.mock('../mentions/host', () => ({ mentionsLinks: () => ({
    servers: () => servers,
    apps: (id: string) => (id === 's' ? [
        { installId: 'flip', appId: 'cl.boardnight', name: 'Table Flip' }, { installId: 'party', appId: 'cl.partynight', name: 'Party Box' }, { installId: 'kiosk', appId: 'cl.kiosk', name: 'Kiosk' },
    ] : []),
}) }));

import { miniappsApi } from '../api';
import { _resetOneTableForTests, ANSWER_MS, asksBefore, CACHE_MS, currentOneTable, holds, mayTakeTable } from '../rooms/oneTable';

const row = (session_id: string, me = 'owner') => ({ session_id, me, can_manage: true });
let tables: ReturnType<typeof row>[] = [];
beforeEach(() => {
    servers = [{ serverId: 's', name: 'Home' }];
    _resetOneTableForTests();
    tables = [row('t1')];
    cards = { t1: { title: 'Ann vs Bob', data: { s: ['me-in-flip', 'bob'], r: 1 } } };
    vi.mocked(miniappsApi.rooms).mockImplementation(async (_t, id) => ({ rooms: id === 'flip' ? tables : [], next: null }) as never);
    // An API without the route (the tests of "everywhere" below give it one).
    vi.mocked(miniappsApi.myRooms).mockRejectedValue(Object.assign(new Error('Cannot GET'), { status: 404 }));
    vi.mocked(miniappsApi.leaveRoom).mockImplementation(async () => { tables = []; return {}; });
    vi.mocked(miniappsApi.endRoom).mockImplementation(async () => { tables = []; return {}; });
});
afterEach(() => vi.clearAllMocks());

const take = (how: 'create' | 'join' = 'join') => mayTakeTable({ token: 't', serverId: 's', installId: 'party', how });
const asked = () => vi.waitFor(() => { const a = currentOneTable(); if (!a) throw new Error('not asked yet'); return a; });

describe('which tables count', () => {
    it('is one I opened or sit at; not one over days, one that is over, or one I watch', () => {
        const at = (owner: boolean, data: unknown) => holds({ owner, member: 'me', card: data });
        expect(at(false, { s: ['me', 'x'], r: 1 })).toEqual({ playing: true, others: true });
        expect(at(true, { s: [] })).toEqual({ playing: false, others: false });
        expect(at(false, { s: ['x'] })).toBeNull();
        expect(at(true, { s: ['me', 'x'], d: 1 })).toBeNull();
        expect(at(true, { s: ['me'], x: 1 })).toBeNull();
    });
    it('walking in to watch, or into a game over days or a finished one, asks nothing', () => {
        expect([{ w: 1 }, { d: 1 }, { x: 1 }].map(c => asksBefore('join', c))).toEqual([false, false, false]);
        expect(asksBefore('join', { s: [] })).toBe(true);
    });
});

describe('a table in another game', () => {
    it('is asked about, and Cancel keeps me where I am', async () => {
        const p = take();
        const a = await asked();
        expect(a.held).toMatchObject({ appName: 'Table Flip', title: 'Ann vs Bob', playing: true });
        a.answer('cancel');
        expect(await p).toBe(false);
        expect(miniappsApi.leaveRoom).not.toHaveBeenCalled();
    });
    it('is left when I say so, and then I go on', async () => {
        const p = take('create');
        (await asked()).answer('leave');
        expect(await p).toBe(true);
        expect(miniappsApi.leaveRoom).toHaveBeenCalledWith('t', 't1');
    });
    it('is opened again with "Back to my game"', async () => {
        const p = take();
        (await asked()).answer('back');
        expect(await p).toBe(false);
        expect(opened).toHaveBeenCalledWith('s', 'flip', null, 't1');
    });
    it('that only waits for players closes without a word when I walk in elsewhere', async () => {
        cards = { t1: { title: 'Mine', data: { s: ['me-in-flip'] } } };
        expect(await take('join')).toBe(true);
        expect(miniappsApi.endRoom).toHaveBeenCalledWith('t', 't1');
    });
    it('does not stop anybody when it is played over days', async () => {
        cards = { t1: { title: 'Chess by post', data: { s: ['me-in-flip', 'bob'], r: 1, d: 1 } } };
        expect(await take('create')).toBe(true);
        expect(currentOneTable()).toBeNull();
    });
});

describe('my open tables everywhere (GET me/rooms)', () => {
    const mine = (over: Record<string, unknown> = {}) => ({
        server_id: 'far', channel_id: 'c', install_id: 'party-far', app_id: 'cl.partynight', app_user_id: 'me-far', session_id: 'p9',
        me: 'owner' as const, can_manage: true, members: 1, card: null, ...over,
    });
    let open: ReturnType<typeof mine>[] = [];
    beforeEach(() => {
        servers = [{ serverId: 's', name: 'Home' }, { serverId: 'far', name: 'Far Club' }];
        open = [mine()];
        cards = { p9: { title: 'Quiz', data: { s: ['me-far'], r: 1 } } };
        vi.mocked(miniappsApi.myRooms).mockImplementation(async () => ({ rooms: open }) as never);
        vi.mocked(miniappsApi.leaveRoom).mockImplementation(async () => { open = []; return {}; });
        vi.mocked(miniappsApi.endRoom).mockImplementation(async () => { open = []; return {}; });
    });

    it('is asked once, names the other server, and Back opens it there', async () => {
        const p = take('create');
        const a = await asked();
        expect(a.held).toMatchObject({ serverName: 'Far Club', appName: 'Party Box', title: 'Quiz', room: 'p9', playing: true });
        a.answer('back');
        expect(await p).toBe(false);
        expect(opened).toHaveBeenCalledWith('far', 'party-far', null, 'p9');
        expect(miniappsApi.myRooms).toHaveBeenCalledTimes(1);
        expect(miniappsApi.rooms).not.toHaveBeenCalled();
    });
    it('names no server for a table of this one, and leaves out the app being played (it asks itself), and apps that are no game', async () => {
        open = [mine({ server_id: 's', install_id: 'party' }), mine({ app_id: 'cl.watchparty', install_id: 'watch' })];
        expect(await take('create')).toBe(true);
        open = [mine({ server_id: 's', install_id: 'flip', app_id: 'cl.boardnight' })];
        vi.spyOn(Date, 'now').mockReturnValue(Date.now() + CACHE_MS + 1);
        const p = take('create');
        const a = await asked();
        expect(a.held).toMatchObject({ serverName: null, appName: 'Table Flip' });
        a.answer('cancel');
        await p;
        vi.mocked(Date.now).mockRestore();
    });
    it('is left when I say so: the server is asked again and then I go on', async () => {
        const p = take('create');
        (await asked()).answer('leave');
        expect(await p).toBe(true);
        expect(miniappsApi.endRoom).not.toHaveBeenCalledWith('t', 't1');
        expect(miniappsApi.myRooms).toHaveBeenCalledTimes(2);
    });
    it('closed on another device asks nothing a moment later', async () => {
        const first = take('create');
        (await asked()).answer('cancel');
        await first;
        open = [];
        vi.spyOn(Date, 'now').mockReturnValue(Date.now() + CACHE_MS + 1);
        expect(await take('create')).toBe(true);
        expect(currentOneTable()).toBeNull();
        vi.mocked(Date.now).mockRestore();
    });
    it('that this device cannot read still counts when I opened it, and is not closed quietly under somebody else', async () => {
        cards = {};
        open = [mine({ members: 3 })];
        const p = take('join');
        const a = await asked();
        expect(a.held).toMatchObject({ title: 'A table', others: true });
        a.answer('cancel');
        expect(await p).toBe(false);
        expect(miniappsApi.endRoom).not.toHaveBeenCalled();
    });
    it('that the server does not answer in time never stops play', async () => {
        vi.useFakeTimers();
        try {
            vi.mocked(miniappsApi.myRooms).mockImplementation(() => new Promise(() => {}));
            const p = take('create');
            await vi.advanceTimersByTimeAsync(ANSWER_MS + 1);
            expect(await p).toBe(true);
        } finally { vi.useRealTimers(); }
    });
});
