import { describe, it, expect } from 'vitest';
import { classifyUserLookupFailure, userLookupRetryDelayMs, MAX_RETRY_MS } from './userLookupRetry';

const httpErr = (status: number, headers?: Record<string, unknown>) => ({ response: { status, headers } });

describe('classifyUserLookupFailure', () => {
    it('only "no such user" is final (404 / 410)', () => {
        expect(classifyUserLookupFailure(httpErr(404))).toBe('gone');
        expect(classifyUserLookupFailure(httpErr(410))).toBe('gone');
    });

    // The bug: the 60/min throttle's 429 was cached as "gone", so live accounts read "A former member" until restart.
    it.each([429, 500, 502, 503, 401, 403])('%i is retried, never cached as a deleted account', (status) => {
        expect(classifyUserLookupFailure(httpErr(status))).toBe('transient');
    });

    it('a network failure (no response) or junk is retried', () => {
        expect(classifyUserLookupFailure(new Error('Network Error'))).toBe('transient');
        expect(classifyUserLookupFailure(null)).toBe('transient');
        expect(classifyUserLookupFailure({ response: { status: '404' } })).toBe('transient');
    });
});

describe('userLookupRetryDelayMs', () => {
    it('honours a Retry-After (seconds), plain object or axios headers, capped at a minute', () => {
        expect(userLookupRetryDelayMs(httpErr(429, { 'retry-after': '12' }), 0)).toBe(12_000);
        expect(userLookupRetryDelayMs({ response: { status: 429, headers: { get: (k: string) => (k === 'retry-after' ? 3 : null) } } }, 0)).toBe(3_000);
        expect(userLookupRetryDelayMs(httpErr(429, { 'retry-after': '3600' }), 0)).toBe(MAX_RETRY_MS);
    });

    it('otherwise backs off 5 s, 10 s, 20 s ... up to a minute', () => {
        expect(userLookupRetryDelayMs(httpErr(503), 0)).toBe(5_000);
        expect(userLookupRetryDelayMs(httpErr(503), 1)).toBe(10_000);
        expect(userLookupRetryDelayMs(httpErr(503), 2)).toBe(20_000);
        expect(userLookupRetryDelayMs(new Error('offline'), 9)).toBe(MAX_RETRY_MS);
        expect(userLookupRetryDelayMs(httpErr(429, { 'retry-after': 'soon' }), 0)).toBe(5_000);
        expect(userLookupRetryDelayMs(httpErr(429, { 'retry-after': '-4' }), -3)).toBe(5_000);
    });
});
