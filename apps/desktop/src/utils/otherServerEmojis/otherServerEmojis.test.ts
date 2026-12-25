import { beforeEach, describe, expect, it, vi } from 'vitest';

const axiosGet = vi.fn();
vi.mock('axios', () => {
    const isAxiosError = (e: unknown) => !!(e && typeof e === 'object' && 'isAxiosError' in e);
    return { default: { get: (...a: unknown[]) => axiosGet(...a), isAxiosError }, isAxiosError };
});
const refreshServerEmojis = vi.fn();
vi.mock('../../hooks/useServerEmojis', () => ({ refreshServerEmojis: (...a: unknown[]) => refreshServerEmojis(...a) }));

const prefetchServerEmojis = vi.fn();
vi.mock('../serverEmojiLoader', () => ({ prefetchServerEmojis: (...a: unknown[]) => prefetchServerEmojis(...a) }));

const put = vi.fn(async () => {});
const has = vi.fn(() => true);
vi.mock('../personalEmoji/service', () => ({ personalEmojis: () => ({ store: { put, has } }) }));

import { emojiListCache } from '../emojiListCache';
import { ensureOtherServerEmojis, parseEmojiIndex, resetOtherServerEmojis } from './index';
import { checkCarryBytes, serverEmojiAsPersonal } from './carry';
import { parseHiddenServers, withHidden } from './hidden';
import { PERSONAL_EMOJI_MAX_BYTES, personalEmojiIdFromBytes } from '../personalEmoji/token';

const S1 = '11111111-1111-4111-8111-111111111111';
const S2 = '22222222-2222-4222-8222-222222222222';
const row = (server_id: string, name: string) => ({
    emoji_id: `${server_id.slice(0, 8)}-${name}`, server_id, name, attachment_id: `att-${name}`, key_b64: 'k', nonce_b64: 'n',
    animated: false, created_by: null, created_at: '2026-12-12T00:00:00Z',
});
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);

beforeEach(() => {
    axiosGet.mockReset(); prefetchServerEmojis.mockReset(); refreshServerEmojis.mockReset(); put.mockClear(); has.mockReset(); has.mockReturnValue(true);
    emojiListCache.clear(); resetOtherServerEmojis();
});

describe('parseEmojiIndex', () => {
    it('groups rows by server and drops malformed rows and rows claiming another server', () => {
        const m = parseEmojiIndex({ servers: [
            { server_id: S1, emojis: [row(S1, 'a'), { name: 'broken' }, row(S2, 'smuggled')] },
            { server_id: 42, emojis: [] },
            null,
        ] });
        expect([...m.keys()]).toEqual([S1]);
        expect(m.get(S1)!.map(e => e.name)).toEqual(['a']);
    });
    it('anything that is not the expected shape is an empty map', () => {
        expect(parseEmojiIndex(null).size).toBe(0);
        expect(parseEmojiIndex({ servers: 'x' }).size).toBe(0);
    });
});

describe('ensureOtherServerEmojis', () => {
    it('one GET /v1/emojis fills every listed server, a server missing from the answer gets an empty list', async () => {
        axiosGet.mockResolvedValue({ data: { servers: [{ server_id: S1, emojis: [row(S1, 'a')] }] } });
        await ensureOtherServerEmojis('tok', [S1, S2]);
        expect(axiosGet).toHaveBeenCalledTimes(1);
        expect(String(axiosGet.mock.calls[0][0])).toMatch(/\/emojis$/);
        expect(emojiListCache.get(S1)!.map(e => e.name)).toEqual(['a']);
        expect(emojiListCache.get(S2)).toEqual([]);
        // Fresh: a second open asks nothing.
        await ensureOtherServerEmojis('tok', [S1, S2]);
        expect(axiosGet).toHaveBeenCalledTimes(1);
    });
    it('also fetches the images in the background, so they are there when the picker opens', async () => {
        axiosGet.mockResolvedValue({ data: { servers: [{ server_id: S1, emojis: [row(S1, 'a')] }] } });
        await ensureOtherServerEmojis('tok', [S1]);
        expect(prefetchServerEmojis).toHaveBeenCalledWith(S1, emojiListCache.get(S1), 'tok');
    });
    it('an API without the route (404) falls back to each server list, and remembers that', async () => {
        axiosGet.mockRejectedValue({ isAxiosError: true, response: { status: 404 } });
        refreshServerEmojis.mockImplementation(async (id: string) => { emojiListCache.set(id, [row(id, 'x')]); });
        await ensureOtherServerEmojis('tok', [S1, S2]);
        expect(refreshServerEmojis.mock.calls.map(c => c[0]).sort()).toEqual([S1, S2]);
        resetOtherServerEmojis();
        // reset restores the index route; a stale load with lists held fetches nothing per server again.
        axiosGet.mockResolvedValue({ data: { servers: [] } });
        await ensureOtherServerEmojis('tok', [S1]);
        expect(axiosGet).toHaveBeenCalledTimes(2);
    });
    it('a network error never rejects and leaves the cache as it was', async () => {
        emojiListCache.set(S1, [row(S1, 'kept')]);
        axiosGet.mockRejectedValue(new Error('offline'));
        await expect(ensureOtherServerEmojis('tok', [S1])).resolves.toBeUndefined();
        expect(emojiListCache.get(S1)!.map(e => e.name)).toEqual(['kept']);
    });
    it('no token or no servers: no request', async () => {
        await ensureOtherServerEmojis(null, [S1]);
        await ensureOtherServerEmojis('tok', []);
        expect(axiosGet).not.toHaveBeenCalled();
    });
});

describe('carry: another server\'s emoji as a personal one', () => {
    const ref = { serverId: S1, attachmentId: 'att', keyB64: 'k', nonceB64: 'n' };
    it('files the bytes under their content-hash id and returns the p_ id', async () => {
        const res = await serverEmojiAsPersonal(ref, 'party', 'tok', { load: async () => 'blob:x', fetchBytes: async () => PNG });
        expect(res).toEqual({ ok: true, id: await personalEmojiIdFromBytes(PNG), name: 'party' });
        expect(put).toHaveBeenCalledWith(expect.stringMatching(/^p_[0-9a-f]{32}$/), PNG, { mime: 'image/png', animated: false, name: 'party' });
    });
    it('an image that cannot be loaded, is not an image, or is too big is refused', async () => {
        expect(await serverEmojiAsPersonal(ref, 'a_b', 'tok', { load: async () => null })).toEqual({ ok: false, reason: 'unavailable' });
        expect(await serverEmojiAsPersonal(ref, 'a_b', 'tok', { load: async () => 'blob:x', fetchBytes: async () => new Uint8Array([1, 2, 3]) })).toEqual({ ok: false, reason: 'unavailable' });
        const big = new Uint8Array(PERSONAL_EMOJI_MAX_BYTES + 1); big.set(PNG);
        expect(checkCarryBytes(big)).toEqual({ ok: false, reason: 'too_large' });
        expect(put).not.toHaveBeenCalled();
    });
    it('a legacy name that is not a valid emoji name is normalised', async () => {
        const res = await serverEmojiAsPersonal(ref, 'Party Time!', 'tok', { load: async () => 'blob:x', fetchBytes: async () => PNG });
        expect(res).toMatchObject({ ok: true, name: 'party_time' });
    });
    it('the store refusing the image is reported, not a silent p_ id with no bytes', async () => {
        has.mockReturnValue(false);
        expect(await serverEmojiAsPersonal(ref, 'party', 'tok', { load: async () => 'blob:x', fetchBytes: async () => PNG })).toEqual({ ok: false, reason: 'unavailable' });
    });
});

describe('hidden servers list', () => {
    it('parses only server ids, de-duplicated; anything else is an empty list', () => {
        expect(parseHiddenServers(JSON.stringify([S1, S1, 'nope', 3, S2]))).toEqual([S1, S2]);
        expect(parseHiddenServers('{bad json')).toEqual([]);
        expect(parseHiddenServers(null)).toEqual([]);
    });
    it('hide puts it first, show removes it, and hiding twice keeps one copy', () => {
        expect(withHidden([S1], S2, true)).toEqual([S2, S1]);
        expect(withHidden([S2, S1], S2, true)).toEqual([S2, S1]);
        expect(withHidden([S2, S1], S2, false)).toEqual([S1]);
    });
});
