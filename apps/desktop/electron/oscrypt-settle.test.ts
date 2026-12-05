import { describe, it, expect, vi, afterEach } from 'vitest';
import {
    ASYNC_SETTLE_MS, ASYNC_SETTLE_PROMPT_MS, asyncSettleBudgetMs, settleAsyncKeyProvider, shouldSettleAsyncKeyProvider,
} from './oscrypt-settle';

afterEach(() => { vi.useRealTimers(); });

describe('shouldSettleAsyncKeyProvider: only Linux + Secret Service', () => {
    it('linux + gnome_libsecret: yes', () => {
        expect(shouldSettleAsyncKeyProvider('linux', 'gnome_libsecret')).toBe(true);
    });
    for (const backend of ['kwallet', 'kwallet5', 'kwallet6', 'basic_text', 'unknown', '', null, undefined]) {
        it(`linux + ${String(backend)}: no (no shared Secret Service item)`, () => {
            expect(shouldSettleAsyncKeyProvider('linux', backend)).toBe(false);
        });
    }
    for (const platform of ['win32', 'darwin', 'freebsd']) {
        it(`${platform}: no, whatever the backend says`, () => {
            expect(shouldSettleAsyncKeyProvider(platform, 'gnome_libsecret')).toBe(false);
        });
    }
});

describe('asyncSettleBudgetMs', () => {
    it('short when no password dialog is known to be coming, long when one is', () => {
        expect(asyncSettleBudgetMs(false)).toBe(ASYNC_SETTLE_MS);
        expect(asyncSettleBudgetMs(true)).toBe(ASYNC_SETTLE_PROMPT_MS);
        expect(ASYNC_SETTLE_PROMPT_MS).toBeGreaterThan(ASYNC_SETTLE_MS);
    });
});

describe('settleAsyncKeyProvider', () => {
    it('no API (older Electron / a mock without it): no-api, at once', async () => {
        expect(await settleAsyncKeyProvider(undefined, 10)).toBe('no-api');
        expect(await settleAsyncKeyProvider(null, 10)).toBe('no-api');
    });

    it('resolves true: available', async () => {
        expect(await settleAsyncKeyProvider(async () => true, 1000)).toBe('available');
    });

    it('resolves false: unavailable', async () => {
        expect(await settleAsyncKeyProvider(async () => false, 1000)).toBe('unavailable');
    });

    it('rejects: error (never rethrows)', async () => {
        expect(await settleAsyncKeyProvider(() => Promise.reject(new Error('boom')), 1000)).toBe('error');
    });

    it('throws synchronously: error (never rethrows)', async () => {
        expect(await settleAsyncKeyProvider(() => { throw new Error('boom'); }, 1000)).toBe('error');
    });

    it('never answers: timeout exactly at the budget, not before', async () => {
        vi.useFakeTimers();
        let done: string | null = null;
        const p = settleAsyncKeyProvider(() => new Promise<boolean>(() => { /* never */ }), 5000).then(r => { done = r; });
        await vi.advanceTimersByTimeAsync(4999);
        expect(done).toBeNull();
        await vi.advanceTimersByTimeAsync(1);
        await p;
        expect(done).toBe('timeout');
    });

    it('answers just inside the budget: the answer wins', async () => {
        vi.useFakeTimers();
        const p = settleAsyncKeyProvider(() => new Promise<boolean>(r => setTimeout(() => r(true), 4999)), 5000);
        await vi.advanceTimersByTimeAsync(5000);
        expect(await p).toBe('available');
    });

    it('leaves no timer behind once the provider answered', async () => {
        vi.useFakeTimers();
        const p = settleAsyncKeyProvider(async () => true, ASYNC_SETTLE_PROMPT_MS);
        await vi.advanceTimersByTimeAsync(0);
        expect(await p).toBe('available');
        expect(vi.getTimerCount()).toBe(0);
    });
});
