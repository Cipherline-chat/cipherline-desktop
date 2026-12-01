import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
    RouteGate, EpochArbitrationCache, PullFollowups, PullSpacer,
    ARBITRATION_REFETCH_MS, REFRESH_COALESCE_MS, REPULL_LIMIT, REPULL_WINDOW_MS, KEY_PULL_MIN_SPACING_MS,
    KEY_EPOCHS_PACE_LIMIT, KEY_EPOCHS_PACE_WINDOW_MS,
    type KeyEpochsRow,
} from './channelKeyPullTraffic';
import { KeyAskLimiter, KeyAskQueue, KEY_REQUEST_BATCH_PACE_LIMIT, KEY_REQUEST_BATCH_PACE_WINDOW_MS, type QueuedAsk } from './channelKeyPrefetch';
import { distributorRefreshNeeds } from './channelKeyDistributorCheck';

const throttled = (retryAfterS?: number) => Object.assign(new Error('429'), {
    response: { status: 429, headers: retryAfterS !== undefined ? { 'retry-after': String(retryAfterS) } : {} },
});

describe('RouteGate', () => {
    it('admits up to the limit per sliding window, then says how long to wait', () => {
        let t = 0;
        const g = new RouteGate({ limit: 3, windowMs: 10_000, now: () => t });
        expect([g.tryTake(), g.tryTake(), g.tryTake(), g.tryTake()]).toEqual([true, true, true, false]);
        t = 9_999;
        expect(g.tryTake()).toBe(false);
        t = 10_000;
        expect(g.tryTake()).toBe(true);
    });
    it('a 429 blocks the route for at least its Retry-After; other errors do not', () => {
        let t = 0;
        const g = new RouteGate({ limit: 100, windowMs: 60_000, now: () => t });
        g.onError(new Error('network'));
        expect(g.tryTake()).toBe(true);
        g.onError(throttled(20));
        expect(g.waitMs()).toBeGreaterThanOrEqual(20_000);
        t = 19_000;
        expect(g.tryTake()).toBe(false);
        t = 31_000; // past Retry-After + the back-off jitter cap (+50 %)
        expect(g.tryTake()).toBe(true);
    });
    it('the key-epochs budget sits under the API bucket (60 / 60 s, per user, all devices)', () => {
        expect(KEY_EPOCHS_PACE_LIMIT).toBeLessThan(60);
        expect(KEY_EPOCHS_PACE_WINDOW_MS).toBe(60_000);
    });
});

describe('EpochArbitrationCache', () => {
    const rows = (fps: Record<string, string | null>): KeyEpochsRow[] => {
        const by = new Map<string, { epoch: number; fingerprint_b64: string | null }[]>();
        for (const [k, v] of Object.entries(fps)) {
            const [c, e] = k.split(':');
            if (!by.has(c)) by.set(c, []);
            by.get(c)!.push({ epoch: Number(e), fingerprint_b64: v });
        }
        return [...by].map(([channel_id, epochs]) => ({ channel_id, epochs }));
    };
    function make(server: Record<string, string | null>, opts: { fail?: () => unknown } = {}) {
        let t = 1_000_000;
        const fetch = vi.fn(async () => { if (opts.fail) { const e = opts.fail(); if (e) throw e; } return rows(server); });
        const gate = new RouteGate({ limit: 45, windowMs: 60_000, now: () => t });
        const cache = new EpochArbitrationCache({ fetch, gate, now: () => t });
        return { cache, fetch, gate, at: (ms: number) => { t = ms; }, now: () => t };
    }

    it('one read per pull round, shared by every conflict in it, and counted as consulted for all of them', async () => {
        const m = make({ 'a:2': 'fpA', 'b:2': null });
        const look = m.cache.round('s');
        expect(await look('a', 2)).toEqual({ fingerprint: 'fpA', consulted: true });
        expect(await look('b', 2)).toEqual({ fingerprint: null, consulted: true });
        expect(m.fetch).toHaveBeenCalledTimes(1);
    });
    it('an answer from an earlier read is never acted on (a retired epoch can be re-minted with a new key)', async () => {
        const server: Record<string, string | null> = { 'a:2': 'fpA' };
        const m = make(server);
        const t0 = m.now();
        await m.cache.round('s')('a', 2);
        // retired and re-minted within the refetch window: the old answer is not handed out
        server['a:2'] = 'fpNEW';
        m.at(t0 + 1_000);
        expect(await m.cache.round('s')('a', 2)).toEqual({ fingerprint: null, consulted: false });
        m.at(t0 + ARBITRATION_REFETCH_MS);
        expect(await m.cache.round('s')('a', 2)).toEqual({ fingerprint: 'fpNEW', consulted: true });
        expect(m.fetch).toHaveBeenCalledTimes(2);
    });
    it('a read REPLACES the server map: an epoch the server no longer lists is gone', async () => {
        const server: Record<string, string | null> = { 'a:2': 'fpA', 'b:2': 'fpB' };
        const m = make(server);
        await m.cache.round('s')('a', 2);
        delete server['b:2'];
        m.at(m.now() + ARBITRATION_REFETCH_MS);
        expect(await m.cache.round('s')('b', 2)).toEqual({ fingerprint: null, consulted: true });
    });
    it('an unknown fingerprint is re-read at most every ARBITRATION_REFETCH_MS; inside it the answer is NOT consulted', async () => {
        const server: Record<string, string | null> = { 'b:2': null };
        const m = make(server);
        const t0 = m.now();
        expect((await m.cache.round('s')('b', 2)).consulted).toBe(true);
        m.at(t0 + ARBITRATION_REFETCH_MS - 1);
        expect(await m.cache.round('s')('b', 2)).toEqual({ fingerprint: null, consulted: false });
        expect(m.cache.retryInMs('s')).toBe(1);
        server['b:2'] = 'fpB';
        m.at(t0 + ARBITRATION_REFETCH_MS);
        expect(await m.cache.round('s')('b', 2)).toEqual({ fingerprint: 'fpB', consulted: true });
        expect(m.fetch).toHaveBeenCalledTimes(2);
    });
    it('a throttled or failed read is NOT consulted (never evidence that arbitration passed an envelope over)', async () => {
        let fail: unknown = throttled(30);
        const m = make({ 'a:2': 'fpA' }, { fail: () => fail });
        expect(await m.cache.round('s')('a', 2)).toEqual({ fingerprint: null, consulted: false });
        // the route is blocked by the 429: no read inside the back-off, however many pulls
        m.at(m.now() + ARBITRATION_REFETCH_MS);
        expect(await m.cache.round('s')('a', 2)).toEqual({ fingerprint: null, consulted: false });
        expect(m.fetch).toHaveBeenCalledTimes(1);
        expect(m.cache.retryInMs('s')).toBeGreaterThan(20_000);
        fail = null;
        m.at(m.now() + 60_000);
        expect(await m.cache.round('s')('a', 2)).toEqual({ fingerprint: 'fpA', consulted: true });
    });
    it('concurrent rounds share one in-flight read', async () => {
        let release!: () => void;
        const m = make({ 'a:2': null });
        m.fetch.mockImplementationOnce(() => new Promise(r => { release = () => r(rows({ 'a:2': 'fpA' })); }));
        const p1 = m.cache.round('s')('a', 2);
        const p2 = m.cache.round('s')('a', 2);
        release();
        expect(await p1).toEqual({ fingerprint: 'fpA', consulted: true });
        expect(await p2).toEqual({ fingerprint: 'fpA', consulted: true });
        expect(m.fetch).toHaveBeenCalledTimes(1);
    });
    it("the sweep's own read feeds it: a pull round that began before it uses it, without reading again", async () => {
        const m = make({});
        const look = m.cache.round('s');
        m.cache.noteRead('s', rows({ 'a:2': 'fpA', 'b:2': null }));
        expect(await look('a', 2)).toEqual({ fingerprint: 'fpA', consulted: true });
        expect(await look('b', 2)).toEqual({ fingerprint: null, consulted: true });
        // a round that begins after it, inside the refetch window, is not consulted (and reads nothing)
        expect(await m.cache.round('s')('a', 2)).toEqual({ fingerprint: null, consulted: false });
        expect(m.fetch).not.toHaveBeenCalled();
    });
    it('servers are independent; clear() forgets everything (account switch)', async () => {
        const m = make({ 'a:2': 'fpA' });
        await m.cache.round('s1')('a', 2);
        await m.cache.round('s2')('a', 2);
        expect(m.fetch).toHaveBeenCalledTimes(2);
        m.cache.clear();
        await m.cache.round('s1')('a', 2);
        expect(m.fetch).toHaveBeenCalledTimes(3);
    });
});

describe('PullFollowups', () => {
    beforeEach(() => { vi.useFakeTimers({ now: 0 }); });
    afterEach(() => { vi.useRealTimers(); });

    function make(opts: { viewers?: (c: string) => Promise<unknown>; roster?: () => Promise<unknown> } = {}) {
        const calls = { roster: 0, viewers: [] as string[], repull: 0 };
        const f = new PullFollowups({
            refreshRoster: async () => { calls.roster++; return opts.roster ? opts.roster() : null; },
            refreshViewers: async (_s, c) => { calls.viewers.push(c); return opts.viewers ? opts.viewers(c) : null; },
            repull: () => { calls.repull++; },
        });
        return { f, calls };
    }

    it('requests within the coalescing window share ONE refresh run and ONE re-pull', async () => {
        const { f, calls } = make();
        f.request('s', { roster: true, channels: ['a'] });
        await vi.advanceTimersByTimeAsync(300);
        f.request('s', { roster: true, channels: ['a', 'b'] });
        expect(f.isRefreshing('s', { channelId: 'b' })).toBe(true);
        expect(f.isRefreshing('s', 'roster')).toBe(true);
        await vi.advanceTimersByTimeAsync(REFRESH_COALESCE_MS);
        expect(calls).toEqual({ roster: 1, viewers: ['a', 'b'], repull: 1 });
        expect(f.isRefreshing('s', { channelId: 'a' })).toBe(false);
    });
    it('a target already in flight is not refreshed again; new targets run right after; one re-pull covers both', async () => {
        let release!: () => void;
        const { f, calls } = make({ viewers: (c) => (c === 'a' ? new Promise<void>(r => { release = r; }) : Promise.resolve()) });
        f.request('s', { roster: false, channels: ['a'] });
        await vi.advanceTimersByTimeAsync(REFRESH_COALESCE_MS);
        f.request('s', { roster: false, channels: ['a', 'b'] });
        expect(f.isRefreshing('s', { channelId: 'a' })).toBe(true);
        release();
        await vi.advanceTimersByTimeAsync(10);
        expect(calls.viewers).toEqual(['a', 'b']);
        // one re-pull covers both runs (the second run's is folded into the one already scheduled)
        expect(calls.repull).toBe(1);
    });
    it('with refreshViewersMany, a round makes ONE batched call for all its channels (not one per channel)', async () => {
        const batches: string[][] = [];
        const single: string[] = [];
        const f = new PullFollowups({
            refreshRoster: async () => null,
            refreshViewers: async (_s, c) => { single.push(c); return null; },
            refreshViewersMany: async (_s, cids) => { batches.push([...cids]); return cids.map(() => ({ status: 'fulfilled', value: null }) as const); },
            repull: () => undefined,
        });
        f.request('s', { roster: false, channels: ['a', 'b', 'c'] });
        await vi.advanceTimersByTimeAsync(REFRESH_COALESCE_MS);
        expect(batches).toEqual([['a', 'b', 'c']]);
        expect(single).toEqual([]);
        expect(f.refreshedSince('s', { channelId: 'b' }, 0)).toBe(true);
    });
    it('a batch result that rejects ONE channel marks only that one unrefreshed and backs off on its Retry-After', async () => {
        let repulls = 0;
        const f = new PullFollowups({
            refreshRoster: async () => null,
            refreshViewers: async () => null,
            refreshViewersMany: async (_s, cids) => cids.map(c => (c === 'b'
                ? ({ status: 'rejected', reason: throttled(7) }) as const
                : ({ status: 'fulfilled', value: null }) as const)),
            repull: () => { repulls++; },
        });
        f.request('s', { roster: false, channels: ['a', 'b'] });
        await vi.advanceTimersByTimeAsync(REFRESH_COALESCE_MS);
        expect(f.refreshedSince('s', { channelId: 'a' }, 0)).toBe(true);
        expect(f.refreshedSince('s', { channelId: 'b' }, 0)).toBe(false);
        await vi.advanceTimersByTimeAsync(6_900);
        expect(repulls).toBe(0);
        await vi.advanceTimersByTimeAsync(200);
        expect(repulls).toBe(1);
    });
    it('a batch call that throws outright counts as every channel failing (never as refreshed)', async () => {
        const f = new PullFollowups({
            refreshRoster: async () => null,
            refreshViewers: async () => null,
            refreshViewersMany: async () => { throw throttled(3); },
            repull: () => undefined,
        });
        f.request('s', { roster: false, channels: ['a', 'b'] });
        await vi.advanceTimersByTimeAsync(REFRESH_COALESCE_MS);
        expect(f.refreshedSince('s', { channelId: 'a' }, 0)).toBe(false);
        expect(f.refreshedSince('s', { channelId: 'b' }, 0)).toBe(false);
    });
    it('a failed refresh waits (Retry-After, at least the back-off) before its re-pull', async () => {
        const { f, calls } = make({ viewers: async () => { throw throttled(7); } });
        f.request('s', { roster: false, channels: ['a'] });
        await vi.advanceTimersByTimeAsync(REFRESH_COALESCE_MS + 6_900);
        expect(calls.repull).toBe(0);
        await vi.advanceTimersByTimeAsync(200);
        expect(calls.repull).toBe(1);
    });
    it('repullAfter keeps the EARLIEST scheduled re-pull and never exceeds REPULL_LIMIT per window', async () => {
        const { f, calls } = make();
        f.repullAfter('s', 5_000);
        f.repullAfter('s', 1_000);
        f.repullAfter('s', 3_000);
        await vi.advanceTimersByTimeAsync(1_000);
        expect(calls.repull).toBe(1);
        await vi.advanceTimersByTimeAsync(10_000);
        expect(calls.repull).toBe(1);
        for (let i = 0; i < REPULL_LIMIT * 3; i++) { f.repullAfter('s', 0); await vi.advanceTimersByTimeAsync(1); }
        expect(calls.repull).toBeLessThanOrEqual(REPULL_LIMIT);
        await vi.advanceTimersByTimeAsync(REPULL_WINDOW_MS);
        expect(calls.repull).toBeLessThanOrEqual(REPULL_LIMIT + 1);
    });
    it('refreshedSince: only a SUCCESSFUL round that STARTED at or after the hold counts, however long it took', async () => {
        let release!: () => void;
        const { f } = make({ viewers: (c) => (c === 'slow' ? new Promise<void>(r => { release = r; }) : Promise.resolve()) });
        const heldAt = Date.now();
        f.request('s', { roster: true, channels: ['slow'] });
        await vi.advanceTimersByTimeAsync(REFRESH_COALESCE_MS);
        expect(f.refreshedSince('s', 'roster', heldAt)).toBe(false);         // the round is still running
        await vi.advanceTimersByTimeAsync(15_000);                            // ...for longer than the roster's freshness
        release();
        await vi.advanceTimersByTimeAsync(1);
        expect(f.refreshedSince('s', 'roster', heldAt)).toBe(true);
        expect(f.refreshedSince('s', { channelId: 'slow' }, heldAt)).toBe(true);
        expect(f.refreshedSince('s', 'roster', Date.now())).toBe(false);     // a later hold needs a later round
    });
    it('refreshedSince: a FAILED round is no evidence', async () => {
        const { f } = make({ roster: async () => { throw throttled(1); } });
        const heldAt = Date.now();
        f.request('s', { roster: true, channels: [] });
        await vi.advanceTimersByTimeAsync(REFRESH_COALESCE_MS + 10);
        expect(f.refreshedSince('s', 'roster', heldAt)).toBe(false);
    });
    it('clear() cancels what is scheduled (account switch)', async () => {
        const { f, calls } = make();
        f.request('s', { roster: true, channels: ['a'] });
        f.repullAfter('t', 100);
        f.clear();
        await vi.advanceTimersByTimeAsync(10_000);
        expect(calls).toEqual({ roster: 0, viewers: [], repull: 0 });
    });
});

describe('PullSpacer', () => {
    it('the first pull of a server starts at once; the next one no sooner than the spacing', async () => {
        let t = 0;
        const slept: number[] = [];
        const s = new PullSpacer({ now: () => t, sleep: async (ms) => { slept.push(ms); t += ms; } });
        await s.wait('a');
        await s.wait('b');
        expect(slept).toEqual([]);
        t += 200;
        await s.wait('a');
        expect(slept).toEqual([KEY_PULL_MIN_SPACING_MS - 200]);
        t += 5_000;
        await s.wait('a');
        expect(slept).toHaveLength(1);
    });
});

describe('batch key-request pacing (keyRequestBatch: 10 per 10 s)', () => {
    it('the limiter paces batch starts under the batch bucket, separately from the 60/min single route', () => {
        let t = 0;
        const l = new KeyAskLimiter({ now: () => t });
        for (let i = 0; i < KEY_REQUEST_BATCH_PACE_LIMIT; i++) { expect(l.batchWaitMs()).toBe(0); l.recordBatch(); l.record(); t += 150; }
        expect(l.batchWaitMs()).toBeGreaterThan(0);
        expect(l.waitMs(false)).toBe(0); // the single route still has room
        t = KEY_REQUEST_BATCH_PACE_WINDOW_MS;
        expect(l.batchWaitMs()).toBe(0);
        expect(KEY_REQUEST_BATCH_PACE_LIMIT).toBeLessThan(10);
    });

    it('a sweep over 20 servers never puts more than the pace limit of batch POSTs in any 10 s window', async () => {
        vi.useFakeTimers({ now: 0 });
        try {
            const starts: number[] = [];
            const limiter = new KeyAskLimiter();
            const q = new KeyAskQueue({
                limiter,
                send: async () => { limiter.record(); return 'sent'; },
                sendMany: async (asks: QueuedAsk[]) => { limiter.record(); starts.push(Date.now()); return asks.map(() => 'sent' as const); },
            });
            for (let s = 0; s < 20; s++) for (let c = 0; c < 3; c++) q.enqueue({ serverId: `s${s}`, channelId: `s${s}-c${c}`, priority: 'keyless' });
            await vi.advanceTimersByTimeAsync(60_000);
            await q.whenIdle();
            expect(starts).toHaveLength(20);
            for (let i = 0; i < starts.length; i++) {
                expect(starts.filter(x => x >= starts[i] && x < starts[i] + 10_000).length).toBeLessThanOrEqual(KEY_REQUEST_BATCH_PACE_LIMIT);
            }
        } finally {
            vi.useRealTimers();
        }
    });
});

describe('distributorRefreshNeeds', () => {
    const viewers = (ids: string[], fresh = false) => ({ viewers: { all: false as const, ids: new Set(ids) }, fresh });
    const roster = (ids: string[], fresh = false) => ({ memberIds: new Set(ids), fresh });
    const base = { distributorUserId: 'd', selfUserId: 'me', channel: { view_scope: 'restricted' as const } };
    it('names exactly the stale data that gave the negative', () => {
        expect(distributorRefreshNeeds({ ...base, roster: roster(['d']), viewers: viewers([]) })).toEqual({ roster: false, viewers: true });
        expect(distributorRefreshNeeds({ ...base, roster: roster([]), viewers: viewers(['d']) })).toEqual({ roster: true, viewers: false });
        expect(distributorRefreshNeeds({ ...base, roster: roster([]), viewers: viewers([]) })).toEqual({ roster: true, viewers: true });
    });
    it('fresh data, a public channel, or no data never needs a refresh', () => {
        expect(distributorRefreshNeeds({ ...base, roster: roster([], true), viewers: viewers([], true) })).toEqual({ roster: false, viewers: false });
        expect(distributorRefreshNeeds({ ...base, channel: { view_scope: 'all' }, roster: roster(['d']), viewers: viewers([]) })).toEqual({ roster: false, viewers: false });
        expect(distributorRefreshNeeds({ ...base, roster: null, viewers: null })).toEqual({ roster: false, viewers: false });
    });
});
