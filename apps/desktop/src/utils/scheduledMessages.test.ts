import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const get = vi.fn();
const post = vi.fn();
const put = vi.fn();
const del = vi.fn();
vi.mock('axios', () => ({ default: { get: (...a: unknown[]) => get(...a), post: (...a: unknown[]) => post(...a), put: (...a: unknown[]) => put(...a), delete: (...a: unknown[]) => del(...a) } }));

const {
    SCHED_SRC_PREFIX, createRefillRunner, moveOnce, occurrenceBody, parseSource, refillSeries, scheduleOnce, scheduleSeries, sealOccurrences, sourceKey, cancelScheduled, cancelSeries, listScheduled,
    REFILL_BACKOFF_MS,
} = await import('./scheduledMessages');
const { refillTimes } = await import('../components/server/community/scheduleModel');

const SID = '3d4e5f6a-7b8c-4d9e-8f0a-1b2c3d4e5f6a';
const CH = '7d4e5f6a-7b8c-4d9e-8f0a-1b2c3d4e5f62';
const SER = '9d4e5f6a-7b8c-4d9e-8f0a-1b2c3d4e5f64';
const ctx = { userId: 'u1', deviceId: 'dev1', token: 'tok' };
const card = { title: 'Rules', body: 'Be kind.' };
const NOW = new Date('2026-03-01T12:00:00Z');

let ids = 0;
const seal = {
    frank: vi.fn(async (json: string) => ({ contentJson: json, commitment_b64: 'fk' })),
    encrypt: vi.fn(async (json: string) => ({ epoch: 3, nonce_b64: `n${ids++}`, ciphertext_b64: `ct:${json.length}`, signature_b64: 'sig' })),
};
const mem = () => { const m = new Map<string, string>(); return { m, store: { get: (k: string) => m.get(k) ?? null, set: (k: string, v: string) => { m.set(k, v); }, remove: (k: string) => { m.delete(k); } } }; };

beforeEach(() => { get.mockReset(); post.mockReset(); put.mockReset(); del.mockReset(); seal.frank.mockClear(); seal.encrypt.mockClear(); ids = 0; });

describe('sealing', () => {
    it('one envelope per time, each its own message id, signed by this device, release time as ISO', async () => {
        const times = [new Date('2026-03-02T15:00:00Z'), new Date('2026-03-03T15:00:00Z')];
        let n = 0;
        const occ = await sealOccurrences(card, CH, times, ctx, { seal, newId: () => `id${++n}` });
        expect(occ).toHaveLength(2);
        expect(occ.map(o => o.release_at)).toEqual(times.map(t => t.toISOString()));
        expect(occ.every(o => o.sender_device_id === 'dev1' && o.epoch === 3 && o.franking_commitment_b64 === 'fk')).toBe(true);
        const sealed = seal.frank.mock.calls.map(c => JSON.parse(c[0] as string));
        expect(sealed.map(c => c.client_msg_id)).toEqual(['id1', 'id2']);
        expect(sealed[0]).toMatchObject({ type: 'card', card, fallback_text: 'Rules\nBe kind.' });
    });
    it('a sealing failure leaves nothing half-sent', async () => {
        seal.encrypt.mockRejectedValueOnce(new Error('no key'));
        await expect(scheduleOnce(SID, CH, card, new Date('2026-03-02T15:00:00Z'), ctx, { seal, store: mem().store })).rejects.toThrow('no key');
        expect(post).not.toHaveBeenCalled();
    });
    it('occurrenceBody omits an absent commitment', () => {
        expect(occurrenceBody({ epoch: 1, nonce_b64: 'n', ciphertext_b64: 'c', signature_b64: 's' }, new Date(0), 'd')).not.toHaveProperty('franking_commitment_b64');
    });
});

describe('scheduling', () => {
    it('once: posts the envelope, keeps the source under the scheduled id', async () => {
        post.mockResolvedValue({ data: { ok: true, ids: ['sm1'], series_id: null } });
        const { m, store } = mem();
        const r = await scheduleOnce(SID, CH, card, new Date('2026-03-02T15:00:00Z'), ctx, { seal, store, now: () => NOW });
        expect(r).toEqual({ id: 'sm1', kept: true });
        const [url, body, cfg] = post.mock.calls[0];
        expect(String(url)).toContain(`/servers/${SID}/scheduled-messages`);
        expect(body).toMatchObject({ channel_id: CH, occurrences: [{ release_at: '2026-03-02T15:00:00.000Z' }] });
        expect(body).not.toHaveProperty('series');
        expect(cfg.headers.Authorization).toBe('Bearer tok');
        expect(JSON.stringify(body)).not.toContain('Be kind');
        expect(parseSource(m.get(sourceKey('u1', 'sm1')))).toMatchObject({ kind: 'once', channel_id: CH, card });
        expect(sourceKey('u1', 'sm1').startsWith(SCHED_SRC_PREFIX)).toBe(true);
    });
    it('series: posts cron + tz with the first batch, keeps the source under the series id', async () => {
        post.mockResolvedValue({ data: { ok: true, ids: ['a', 'b'], series_id: SER } });
        const { m, store } = mem();
        const times = refillTimes({ cron: '0 9 * * *', tz: 'America/Chicago' }, [], NOW);
        const r = await scheduleSeries(SID, CH, card, '0 9 * * *', 'America/Chicago', times, ctx, { seal, store, now: () => NOW });
        expect(r).toEqual({ id: SER, kept: true });
        expect(post.mock.calls[0][1]).toMatchObject({ series: { cron: '0 9 * * *', tz: 'America/Chicago' } });
        expect(post.mock.calls[0][1].occurrences).toHaveLength(12);
        expect(parseSource(m.get(sourceKey('u1', SER)))).toMatchObject({ kind: 'series', cron: '0 9 * * *', tz: 'America/Chicago' });
    });
    it('a store that refuses does not undo the schedule; it reports kept=false', async () => {
        post.mockResolvedValue({ data: { ids: ['sm1'] } });
        const store = { get: () => null, set: () => { throw new Error('locked'); }, remove: () => {} };
        expect(await scheduleOnce(SID, CH, card, new Date('2026-03-02T15:00:00Z'), ctx, { seal, store })).toEqual({ id: 'sm1', kept: false });
    });
    it('a server error propagates (the UI maps it) and nothing is kept', async () => {
        post.mockRejectedValue({ response: { status: 409, data: { code: 'SCHEDULE_CAP' } } });
        const { m, store } = mem();
        await expect(scheduleOnce(SID, CH, card, new Date('2026-03-02T15:00:00Z'), ctx, { seal, store })).rejects.toBeTruthy();
        expect(m.size).toBe(0);
    });
});

describe('list, cancel, move', () => {
    it('list tolerates a malformed answer', async () => {
        get.mockResolvedValue({ data: { pending_migration: true } });
        expect(await listScheduled(SID, 'tok')).toEqual({ pending_migration: true, messages: [], series: [] });
        get.mockResolvedValue({ data: null });
        expect((await listScheduled(SID, 'tok')).messages).toEqual([]);
    });
    it('cancel removes the local copy; series too', async () => {
        del.mockResolvedValue({ data: { ok: true } });
        const { m, store } = mem();
        m.set(sourceKey('u1', 'sm1'), 'x'); m.set(sourceKey('u1', SER), 'y');
        await cancelScheduled(SID, 'sm1', ctx, { store });
        await cancelSeries(SID, SER, ctx, { store });
        expect(String(del.mock.calls[0][0])).toMatch(/scheduled-messages\/sm1$/);
        expect(String(del.mock.calls[1][0])).toMatch(new RegExp(`scheduled-messages/series/${SER}$`));
        expect(m.size).toBe(0);
    });
    it('a failed cancel keeps the local copy', async () => {
        del.mockRejectedValue({ response: { status: 404 } });
        const { m, store } = mem();
        m.set(sourceKey('u1', 'sm1'), 'x');
        await expect(cancelScheduled(SID, 'sm1', ctx, { store })).rejects.toBeTruthy();
        expect(m.size).toBe(1);
    });
    it('move re-seals the held card and PUTs the new time; without a copy it does nothing', async () => {
        put.mockResolvedValue({ data: { ok: true } });
        const { m, store } = mem();
        expect(await moveOnce(SID, 'sm1', new Date('2026-04-01T15:00:00Z'), ctx, { seal, store })).toBe('no_source');
        expect(put).not.toHaveBeenCalled();
        m.set(sourceKey('u1', 'sm1'), JSON.stringify({ v: 1, kind: 'once', server_id: SID, channel_id: CH, card, saved_at: 1 }));
        expect(await moveOnce(SID, 'sm1', new Date('2026-04-01T15:00:00Z'), ctx, { seal, store })).toBe('moved');
        expect(put.mock.calls[0][1]).toMatchObject({ release_at: '2026-04-01T15:00:00.000Z', sender_device_id: 'dev1', epoch: 3 });
    });
});

describe('parseSource is strict about what it reads back', () => {
    const ok = { v: 1, kind: 'series', server_id: SID, channel_id: CH, card, cron: '0 9 * * *', tz: 'UTC', saved_at: 1 };
    it('accepts a good record', () => expect(parseSource(JSON.stringify(ok))).toMatchObject({ kind: 'series' }));
    it.each([
        ['null', null], ['empty', ''], ['junk', 'x{'], ['wrong version', { ...ok, v: 2 }], ['unknown kind', { ...ok, kind: 'x' }], ['no server', { ...ok, server_id: 1 }],
        ['invalid card', { ...ok, card: { title: '', body: '' } }], ['series without cron', { ...ok, cron: undefined }],
    ])('%s -> null', (_n, v) => expect(parseSource(typeof v === 'string' || v === null ? (v as string | null) : JSON.stringify(v))).toBeNull());
});

describe('refillSeries', () => {
    const src = { v: 1, kind: 'series', server_id: SID, channel_id: CH, card, cron: '0 9 * * *', tz: 'America/Chicago', saved_at: 1 };
    const listFor = (pending: string[]) => ({
        data: {
            pending_migration: false,
            messages: pending.map((t, i) => ({ id: `m${i}`, channel_id: CH, series_id: SER, release_at: t, status: 'pending' })),
            series: [{ id: SER, channel_id: CH, cron: '0 9 * * *', tz: 'America/Chicago', paused: false, remaining: pending.length }],
        },
    });
    const withSource = () => { const x = mem(); x.m.set(sourceKey('u1', SER), JSON.stringify(src)); return x; };
    const deps = (store: ReturnType<typeof mem>['store']) => ({ seal, store, now: () => NOW });

    it('tops up exactly the missing times after the last queued one, and nothing else', async () => {
        const have = refillTimes({ cron: src.cron, tz: src.tz }, [], NOW, 2).map(d => d.toISOString());
        get.mockResolvedValue(listFor(have));
        post.mockResolvedValue({ data: { ok: true, ids: [] } });
        const r = await refillSeries(SID, SER, ctx, deps(withSource().store));
        expect(r).toEqual({ status: 'refilled', added: 10 });
        const body = post.mock.calls[0][1] as { occurrences: Array<{ release_at: string }> };
        expect(String(post.mock.calls[0][0])).toMatch(new RegExp(`series/${SER}/refill$`));
        expect(body.occurrences).toHaveLength(10);
        const all = [...have, ...body.occurrences.map(o => o.release_at)];
        expect(new Set(all).size).toBe(12);
        expect(Date.parse(body.occurrences[0].release_at)).toBeGreaterThan(Date.parse(have[1]));
    });
    it('a full queue is left alone', async () => {
        get.mockResolvedValue(listFor(refillTimes({ cron: src.cron, tz: src.tz }, [], NOW).map(d => d.toISOString())));
        expect(await refillSeries(SID, SER, ctx, deps(withSource().store))).toEqual({ status: 'full' });
        expect(post).not.toHaveBeenCalled();
    });
    it('a device that does not hold the card cannot refill (and asks the server nothing)', async () => {
        expect(await refillSeries(SID, SER, ctx, deps(mem().store))).toEqual({ status: 'no_source' });
        expect(get).not.toHaveBeenCalled();
        expect(post).not.toHaveBeenCalled();
    });
    it('a series the server no longer has is gone', async () => {
        get.mockResolvedValue({ data: { messages: [], series: [] } });
        expect(await refillSeries(SID, SER, ctx, deps(withSource().store))).toEqual({ status: 'gone' });
    });
    it('403 is forbidden (never retried), other failures are errors', async () => {
        get.mockResolvedValue(listFor([]));
        post.mockRejectedValueOnce({ response: { status: 403 } });
        expect((await refillSeries(SID, SER, ctx, deps(withSource().store))).status).toBe('forbidden');
        post.mockRejectedValueOnce(new Error('Network Error'));
        expect(await refillSeries(SID, SER, ctx, deps(withSource().store))).toEqual({ status: 'error', message: 'Network Error' });
    });
    it('a retry after a lost answer is the same request again (the server skips times it holds)', async () => {
        get.mockResolvedValue(listFor([]));
        post.mockRejectedValueOnce(new Error('timeout')).mockResolvedValue({ data: { ok: true, ids: [] } });
        const d = deps(withSource().store);
        await refillSeries(SID, SER, ctx, d);
        await refillSeries(SID, SER, ctx, d);
        const times = post.mock.calls.map(c => (c[1] as { occurrences: Array<{ release_at: string }> }).occurrences.map(o => o.release_at));
        expect(times[1]).toEqual(times[0]);
    });
});

describe('refill runner: single-flight and backoff', () => {
    beforeEach(() => { vi.useFakeTimers(); });
    afterEach(() => { vi.useRealTimers(); });
    const timers = { set: (fn: () => void, ms: number) => setTimeout(fn, ms), clear: (h: unknown) => clearTimeout(h as ReturnType<typeof setTimeout>) };

    it('concurrent requests for one series share one run; different series run separately', async () => {
        const releases: Array<(r: { status: 'full' }) => void> = [];
        const run = vi.fn(() => new Promise<{ status: 'full' }>(res => { releases.push(res); }));
        const r = createRefillRunner(run, timers);
        const a = r.request('s', 'x'); const b = r.request('s', 'x'); const c = r.request('s', 'y');
        expect(run).toHaveBeenCalledTimes(2);
        expect(r.inFlight()).toBe(2);
        releases.forEach(f => f({ status: 'full' }));
        await Promise.all([a, b, c]);
        expect(run).toHaveBeenCalledTimes(2);
        expect(r.inFlight()).toBe(0);
    });
    it('a finished run can run again', async () => {
        const run = vi.fn(async () => ({ status: 'refilled' as const, added: 1 }));
        const r = createRefillRunner(run, timers);
        await r.request('s', 'x'); await r.request('s', 'x');
        expect(run).toHaveBeenCalledTimes(2);
    });
    it('a failure retries on the backoff, then gives up', async () => {
        const run = vi.fn(async () => ({ status: 'error' as const, message: 'x' }));
        const r = createRefillRunner(run, timers);
        await r.request('s', 'x');
        expect(run).toHaveBeenCalledTimes(1);
        for (const ms of REFILL_BACKOFF_MS) { await vi.advanceTimersByTimeAsync(ms); }
        expect(run).toHaveBeenCalledTimes(1 + REFILL_BACKOFF_MS.length);
        await vi.advanceTimersByTimeAsync(60 * 60_000);
        expect(run).toHaveBeenCalledTimes(1 + REFILL_BACKOFF_MS.length);
    });
    it('a retry that succeeds stops the retries', async () => {
        const run = vi.fn().mockResolvedValueOnce({ status: 'error', message: 'x' }).mockResolvedValue({ status: 'refilled', added: 3 });
        const r = createRefillRunner(run, timers);
        await r.request('s', 'x');
        await vi.advanceTimersByTimeAsync(REFILL_BACKOFF_MS[0]);
        await vi.advanceTimersByTimeAsync(60 * 60_000);
        expect(run).toHaveBeenCalledTimes(2);
    });
    it.each(['no_source', 'forbidden', 'gone', 'full'] as const)('%s is never retried', async status => {
        const run = vi.fn(async () => ({ status }) as never);
        const r = createRefillRunner(run, timers);
        await r.request('s', 'x');
        await vi.advanceTimersByTimeAsync(60 * 60_000);
        expect(run).toHaveBeenCalledTimes(1);
    });
    it('a fresh event while a retry is waiting runs now and cancels the wait', async () => {
        const run = vi.fn().mockResolvedValueOnce({ status: 'error', message: 'x' }).mockResolvedValue({ status: 'refilled', added: 1 });
        const r = createRefillRunner(run, timers);
        await r.request('s', 'x');
        await r.request('s', 'x');
        expect(run).toHaveBeenCalledTimes(2);
        await vi.advanceTimersByTimeAsync(60 * 60_000);
        expect(run).toHaveBeenCalledTimes(2);
    });
    it('a throwing run is an error result, and dispose stops pending retries', async () => {
        const run = vi.fn(async () => { throw new Error('boom'); });
        const r = createRefillRunner(run as never, timers);
        expect(await r.request('s', 'x')).toEqual({ status: 'error', message: 'boom' });
        r.dispose();
        await vi.advanceTimersByTimeAsync(60 * 60_000);
        expect(run).toHaveBeenCalledTimes(1);
    });
});
