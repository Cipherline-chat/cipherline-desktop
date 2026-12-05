import { describe, it, expect } from 'vitest';
import { KeyedSingleFlight } from './keyedSingleFlight';
import { createKeyedCoalescer } from './keyedCoalescer';
import { KeyAskQueue, KEY_ASK_IN_FLIGHT_HOLD_MS, type KeyAskLimiter, type KeyAskOutcome, type QueuedAsk } from './channelKeyPrefetch';

const tick = async (n = 200) => { for (let i = 0; i < n; i++) await Promise.resolve(); };
const deferred = () => { let resolve!: () => void; const p = new Promise<void>(r => { resolve = r; }); return { p, resolve }; };

describe('KeyedSingleFlight', () => {
    it('runs one at a time per key and ONE trailing rerun for any number of calls made meanwhile', async () => {
        const f = new KeyedSingleFlight();
        const gates = [deferred(), deferred(), deferred()];
        let started = 0; let live = 0; let peak = 0;
        const fn = async () => { const g = gates[started++]; live++; peak = Math.max(peak, live); await g.p; live--; };
        const first = f.run('s', false, fn);
        for (let i = 0; i < 9; i++) void f.run('s', false, fn);
        await tick();
        expect(started).toBe(1);
        gates[0].resolve(); await tick();
        expect(started).toBe(2);           // the trailing rerun
        gates[1].resolve(); await tick();
        await first;
        expect(started).toBe(2);           // not 10
        expect(peak).toBe(1);
    });
    it('keys are independent, and a failing run does not wedge the key', async () => {
        const f = new KeyedSingleFlight();
        let a = 0; let b = 0;
        await Promise.all([f.run('a', false, async () => { a++; }), f.run('b', false, async () => { b++; })]);
        expect([a, b]).toEqual([1, 1]);
        await f.run('a', false, async () => { throw new Error('boom'); });
        await f.run('a', false, async () => { a++; });
        expect(a).toBe(2);
    });
    it('the rerun is background only if every call it stands for was, and uses the newest fn', async () => {
        const f = new KeyedSingleFlight();
        const g = deferred();
        const seen: string[] = [];
        void f.run('s', true, async (bg) => { seen.push(`old:${bg}`); await g.p; });
        void f.run('s', true, async (bg) => { seen.push(`mid:${bg}`); });
        void f.run('s', false, async (bg) => { seen.push(`new:${bg}`); });
        await tick(); g.resolve(); await tick();
        expect(seen).toEqual(['old:true', 'new:false']);
    });
});

describe('a burst of role changes to one member', () => {
    /** Ten events 20 ms apart (a 0.2 s burst), each leading to a sweep over 20 keyless channels. */
    async function burst(singleFlight: boolean, queueCountsInFlight: boolean): Promise<number> {
        let posts = 0;
        // The planner's 60 s per-channel dedup (keyRequestDedupRef): stamped when a send finishes, like finishKeyAsk.
        const lastAsked = new Set<string>();
        const sendLatency = deferredLatency();
        const limiter = { waitMs: () => 0, batchWaitMs: () => 0, record: () => {}, recordBatch: () => {}, isBlocked: () => false } as unknown as KeyAskLimiter;
        const q = new KeyAskQueue({
            limiter,
            send: async (a: QueuedAsk): Promise<KeyAskOutcome> => { posts++; await sendLatency.wait(); lastAsked.add(a.channelId); return 'sent'; },
            sendMany: async (asks: QueuedAsk[]) => { posts++; await sendLatency.wait(); asks.forEach(a => lastAsked.add(a.channelId)); return asks.map(() => 'sent' as const); },
            now: () => 0, sleep: async () => {},
        });
        const asked = (cid: string) => (queueCountsInFlight ? q.has(cid) : (q as unknown as { items: Map<string, unknown> }).items.has(cid));
        const sweep = async () => {
            await sendLatency.wait(); // the pull + channel list round trip
            for (let i = 0; i < 20; i++) { const cid = `c${i}`; if (!asked(cid) && !lastAsked.has(cid)) q.enqueue({ serverId: 's', channelId: cid, priority: 'keyless' }); }
        };
        const flight = new KeyedSingleFlight();
        const run = () => (singleFlight ? flight.run('s', false, sweep) : sweep());
        // Each event reaches the sweep directly (the old behaviour for every trigger that is not the coalesced one).
        for (let i = 0; i < 10; i++) { void run(); await sendLatency.advance(20); }
        await sendLatency.advance(2000);
        await q.whenIdle();
        return posts;
    }
    function deferredLatency() {
        // A tiny virtual clock: wait() resolves 150 virtual ms after it was called.
        let now = 0; const waiters: { at: number; r: () => void }[] = [];
        return {
            wait: () => new Promise<void>(r => { waiters.push({ at: now + 150, r }); }),
            advance: async (ms: number) => {
                const end = now + ms;
                for (;;) {
                    waiters.sort((a, b) => a.at - b.at);
                    const w = waiters[0];
                    if (!w || w.at > end) break;
                    waiters.shift(); now = Math.max(now, w.at); w.r(); await tick();
                }
                now = end; await tick();
            },
        };
    }
    it('without the fix, parallel sweeps file the same channels over and over', async () => {
        expect(await burst(false, false)).toBeGreaterThanOrEqual(5);
    });
    it('with one sweep in flight per server and in-flight asks counted as queued: at most 2 POSTs (the sweep and its trailing rerun)', async () => {
        const n = await burst(true, true);
        expect(n).toBeLessThanOrEqual(2);
        expect(n).toBeGreaterThanOrEqual(1);
    });
    it('the coalescer plus single flight: 10 events inside the window cost ONE sweep', async () => {
        let sweeps = 0;
        const flight = new KeyedSingleFlight();
        const timers: { fn: () => void; at: number }[] = []; let now = 0;
        const co = createKeyedCoalescer((sid) => { void flight.run(sid, false, async () => { sweeps++; }); }, {
            delayMs: 800, maxWaitMs: 3000, now: () => now,
            setTimer: (fn, ms) => { const t = { fn, at: now + ms }; timers.push(t); return t; },
            clearTimer: (h) => { const i = timers.indexOf(h as never); if (i >= 0) timers.splice(i, 1); },
        });
        for (let i = 0; i < 10; i++) { co.push('s'); now += 100; }
        now += 900; timers.splice(0).forEach(t => t.fn()); await tick();
        expect(sweeps).toBe(1);
    });
});

describe('KeyAskQueue.has', () => {
    it('is true while an ask is being sent, not only while it waits', async () => {
        const g = deferred();
        const limiter = { waitMs: () => 0, batchWaitMs: () => 0, record: () => {}, recordBatch: () => {}, isBlocked: () => false } as unknown as KeyAskLimiter;
        const q = new KeyAskQueue({ limiter, send: async () => { await g.p; return 'sent' as const; }, now: () => 0, sleep: async () => {} });
        q.enqueue({ serverId: 's', channelId: 'c', priority: 'keyless' });
        await tick();
        expect(q.size).toBe(0);
        expect(q.has('c')).toBe(true);
        g.resolve(); await q.whenIdle();
        expect(q.has('c')).toBe(false);
    });
    it('a send that never settles stops hiding the channel after the hold, so a later sweep can ask again', async () => {
        let now = 1_000;
        const limiter = { waitMs: () => 0, batchWaitMs: () => 0, record: () => {}, recordBatch: () => {}, isBlocked: () => false } as unknown as KeyAskLimiter;
        const q = new KeyAskQueue({ limiter, send: () => new Promise<KeyAskOutcome>(() => {}), now: () => now, sleep: async () => {} });
        q.enqueue({ serverId: 's', channelId: 'c', priority: 'keyless' });
        await tick();
        expect(q.has('c')).toBe(true);
        now += KEY_ASK_IN_FLIGHT_HOLD_MS - 1;
        expect(q.has('c')).toBe(true);
        now += 1;
        expect(q.has('c')).toBe(false);
        expect(q.enqueue({ serverId: 's', channelId: 'c', priority: 'keyless' })).toBe('added');
    });
});
