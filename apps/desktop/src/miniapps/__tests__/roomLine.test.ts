// What an invite card in chat says about its room: what is true now, or nothing until that is known (contract §19.4).
// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { miniappsApi } from '../api';
import { dispatchMiniappWs } from '../runtime/wsBus';
import { refreshRoom, roomLine, roomView, subscribeRoom, _resetRoomStoreForTests, type RoomRef, type RoomView } from '../cards/roomStore';

const h = vi.hoisted(() => ({ card: vi.fn(async (): Promise<{ title: string; subtitle?: string } | null> => null) }));
vi.mock('../runtime/rooms', () => ({ openRoomCard: h.card }));
vi.mock('../runtime/installData', () => ({ loadInstall: vi.fn(async () => ({ me: { channel_id: 'app' } })) }));
vi.mock('../host', () => ({ miniappsHost: () => ({}) }));

const row = { session_id: 'r1', install_id: 'i1', me: 'none', faces: [], members: 1, max_members: 8, card: {} } as unknown as NonNullable<RoomView['row']>;
const view = (v: Partial<RoomView>): RoomView => ({ status: 'live', row, card: null, removed: false, ...v });
const ref: RoomRef = { token: 't', installId: 'i1', serverId: 's1', room: 'r1', code: 'c' };
const OLD = 'Checkers, needs one more';

describe('the line under a room card\'s name', () => {
    it('is the room\'s own, and never the sentence of long ago while the room can be read', () => {
        expect(roomLine(view({ card: { title: 'T', subtitle: 'Playing checkers, move 8' } }), OLD, true)).toBe('Playing checkers, move 8');
        expect(roomLine(view({ card: { title: 'T' } }), OLD, true)).toBe('');
        expect(roomLine(view({}), OLD, true)).toBe('');
        expect(roomLine(view({ status: 'loading', row: null }), OLD, true)).toBe('');
    });
    it('is the message\'s when the room cannot be asked, and nothing once it is gone', () => {
        expect(roomLine(view({ status: 'unavailable', row: null }), OLD, true)).toBe(OLD);
        expect(roomLine(view({}), OLD, false)).toBe(OLD);
        for (const status of ['ended', 'stale'] as const) expect(roomLine(view({ status, card: { title: 'T', subtitle: 'x' } }), OLD, true)).toBe('');
    });
});

describe('a key that comes late', () => {
    beforeEach(() => { vi.useFakeTimers(); _resetRoomStoreForTests(); h.card.mockReset(); vi.spyOn(miniappsApi, 'room').mockResolvedValue(row as never); });
    afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });
    it('fills the line in seconds, without asking the server again', async () => {
        h.card.mockResolvedValueOnce(null).mockResolvedValueOnce(null).mockResolvedValue({ title: 'T', subtitle: 'Playing' });
        const off = subscribeRoom(ref, () => undefined);
        await refreshRoom(ref);
        expect(roomView(ref)).toMatchObject({ status: 'live', card: null });
        await vi.advanceTimersByTimeAsync(4_600);
        expect(roomView(ref).card?.subtitle).toBe('Playing');
        expect(miniappsApi.room).toHaveBeenCalledTimes(1);
        off();
    });
    it('gives up after a few tries, and at once when nobody looks', async () => {
        h.card.mockResolvedValue(null);
        const off = subscribeRoom(ref, () => undefined);
        await refreshRoom(ref);
        await vi.advanceTimersByTimeAsync(60_000);
        expect(h.card).toHaveBeenCalledTimes(4);
        await refreshRoom(ref, 0);
        off();
        await vi.advanceTimersByTimeAsync(60_000);
        expect(h.card).toHaveBeenCalledTimes(5);
    });
});

describe('a card seen again', () => {
    beforeEach(() => { vi.useFakeTimers(); _resetRoomStoreForTests(); h.card.mockReset(); vi.spyOn(miniappsApi, 'room').mockResolvedValue(row as never); });
    afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });
    const seen = async () => { h.card.mockResolvedValue({ title: 'T', subtitle: 'Draw It, Guess It, not started yet' }); const off = subscribeRoom(ref, () => {}); await refreshRoom(ref, 0); off(); };

    it('keeps what it said when that was a moment ago', async () => {
        await seen();
        vi.advanceTimersByTime(5_000);
        subscribeRoom(ref, () => {});
        expect(roomView(ref)).toMatchObject({ status: 'live', card: { subtitle: 'Draw It, Guess It, not started yet' } });
    });
    it('does not claim it when the room changed since, or it is long ago: it loads', async () => {
        await seen();
        dispatchMiniappWs('miniapp:room', { install_id: 'i1', session_id: 'r1' });
        const off = subscribeRoom(ref, () => {});
        expect(roomView(ref)).toMatchObject({ status: 'loading', row: null, card: null });
        await refreshRoom(ref, 0);
        expect(roomView(ref).status).toBe('live');
        off();
        vi.advanceTimersByTime(61_000);
        subscribeRoom(ref, () => {});
        expect(roomView(ref).status).toBe('loading');
    });
});
