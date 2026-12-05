import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { createKeyedCoalescer } from './keyedCoalescer';

const SID = '11111111-1111-4111-8111-111111111111';
const OTHER = '22222222-2222-4222-8222-222222222222';

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

/** What one permissions refresh costs in requests (Dashboard's handler): permissions, channels, categories, dividers, pull, list, key-epochs, roster. */
const REQUESTS_PER_REFRESH = 8;

describe('createKeyedCoalescer', () => {
    it('ten role-change events in a few seconds cause ONE refresh (a bounded number of requests)', () => {
        let requests = 0;
        const c = createKeyedCoalescer(() => { requests += REQUESTS_PER_REFRESH; }, { delayMs: 800, maxWaitMs: 3000 });
        for (let i = 0; i < 10; i++) { c.push(SID); vi.advanceTimersByTime(300); }   // 3 s of events, 300 ms apart
        expect(requests).toBeLessThanOrEqual(REQUESTS_PER_REFRESH * 1); // still inside the burst: at most the max-wait run
        vi.advanceTimersByTime(5000);
        expect(requests).toBeLessThanOrEqual(REQUESTS_PER_REFRESH * 2);
        expect(requests).toBeGreaterThan(0);
        expect(c.pending()).toBe(0);
    });

    it('a tight burst (ten events at once) is exactly one run, after the quiet period', () => {
        const run = vi.fn();
        const c = createKeyedCoalescer(run, { delayMs: 800, maxWaitMs: 3000 });
        for (let i = 0; i < 10; i++) c.push(SID);
        expect(run).not.toHaveBeenCalled();
        vi.advanceTimersByTime(799);
        expect(run).not.toHaveBeenCalled();
        vi.advanceTimersByTime(1);
        expect(run).toHaveBeenCalledTimes(1);
        expect(run).toHaveBeenCalledWith(SID);
    });

    it('a burst that never goes quiet still refreshes every maxWaitMs', () => {
        const run = vi.fn();
        const c = createKeyedCoalescer(run, { delayMs: 800, maxWaitMs: 3000 });
        for (let t = 0; t < 12_000; t += 200) { c.push(SID); vi.advanceTimersByTime(200); }
        // 12 s of events every 200 ms: bounded by the max wait (about one run per 3 s), nowhere near the 60 events.
        expect(run.mock.calls.length).toBeGreaterThanOrEqual(3);
        expect(run.mock.calls.length).toBeLessThanOrEqual(5);
    });

    it('servers are independent, and a later event after the run starts a new run', () => {
        const run = vi.fn();
        const c = createKeyedCoalescer(run, { delayMs: 800, maxWaitMs: 3000 });
        c.push(SID); c.push(OTHER); c.push(SID);
        vi.advanceTimersByTime(800);
        expect(run.mock.calls.map(x => x[0]).sort()).toEqual([OTHER, SID].sort());
        c.push(SID);
        vi.advanceTimersByTime(800);
        expect(run).toHaveBeenCalledTimes(3);
    });

    it('cancel drops what is pending', () => {
        const run = vi.fn();
        const c = createKeyedCoalescer(run, { delayMs: 800, maxWaitMs: 3000 });
        c.push(SID);
        c.cancel();
        vi.advanceTimersByTime(5000);
        expect(run).not.toHaveBeenCalled();
    });
});

describe('Dashboard wiring', () => {
    const src = readFileSync(new URL('../components/Dashboard.tsx', import.meta.url), 'utf8');
    it('server:permissions_changed goes through the coalescer, not straight to the refetches', () => {
        const a = src.indexOf('Handle server:permissions_changed');
        const b = src.indexOf('}, [permissionsChangedEvent, permissionsCoalescer]);');
        expect(a).toBeGreaterThan(0);
        expect(b).toBeGreaterThan(a);
        const effect = src.slice(src.lastIndexOf('useEffect(() => {\n        if (!permissionsChangedEvent) return;', b), b);
        expect(effect).toContain('permissionsCoalescer.push(permissionsChangedEvent.server_id)');
        expect(effect).not.toContain('loadChannels');
        expect(effect).not.toContain('requestMissingChannelKeys');
    });
    it('the response interceptor retries a background write quietly before any toast path', () => {
        const retry = src.indexOf('isBackgroundRequest(originalRequest.method, originalRequest.url)');
        const toast = src.indexOf('shouldToastSlowDown(nowMs');
        expect(retry).toBeGreaterThan(0);
        expect(retry).toBeLessThan(toast);
    });
});
