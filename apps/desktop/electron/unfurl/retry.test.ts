/**
 * retry.ts: which fetch failures are transient (an equivalence-partition
 * table: each row is one class), and the one-retry policy.
 */
import { describe, it, expect, vi } from 'vitest';
import { ChallengeError, isTransientFetchError, withRetry } from './retry';
import { HttpStatusError, UnexpectedContentTypeError } from '../media-embed/pinned-fetch';

const coded = (code: string, message = code) => Object.assign(new Error(message), { code });

describe('isTransientFetchError', () => {
    it.each([
        ['timeout (our own deadline)', new Error('Request timed out'), true],
        ['connection reset', coded('ECONNRESET', 'read ECONNRESET'), true],
        ['socket hang up', new Error('socket hang up'), true],
        ['DNS try-again', coded('EAI_AGAIN', 'getaddrinfo EAI_AGAIN www.tiktok.com'), true],
        ['ETIMEDOUT', coded('ETIMEDOUT', 'connect ETIMEDOUT 1.2.3.4:443'), true],
        ['408', new HttpStatusError(408), true],
        ['429 rate limited', new HttpStatusError(429), true],
        ['500', new HttpStatusError(500), true],
        ['502', new HttpStatusError(502), true],
        ['503', new HttpStatusError(503), true],
        ['504', new HttpStatusError(504), true],
        ['a challenge page', new ChallengeError(), true],
        // definitive answers
        ['403 wall', new HttpStatusError(403), false],
        ['404 deleted', new HttpStatusError(404), false],
        ['400 (oEmbed refusing a short link)', new HttpStatusError(400), false],
        ['410', new HttpStatusError(410), false],
        ['501', new HttpStatusError(501), false],
        ['NXDOMAIN', coded('ENOTFOUND', 'getaddrinfo ENOTFOUND nope.example'), false],
        ['private-address guard', new Error('Host resolves to a private/loopback address'), false],
        ['provider allowlist', new Error('Host not allowed'), false],
        ['wrong content type', new UnexpectedContentTypeError('image/png', 'https://a.example/'), false],
        ['redirect loop', new Error('Too many redirects'), false],
        ['body over cap', new Error('Response too large'), false],
        ['not an Error', 'Request timed out', false],
        ['null', null, false],
    ])('%s → %s', (_name, e, want) => {
        expect(isTransientFetchError(e)).toBe(want);
    });
});

describe('withRetry', () => {
    const sleep = vi.fn(async () => {});

    it('a transient failure is tried once more after the pause; success then is returned', async () => {
        const fn = vi.fn().mockRejectedValueOnce(new HttpStatusError(503)).mockResolvedValueOnce('page');
        const onTransient = vi.fn();
        sleep.mockClear();
        expect(await withRetry(fn, { sleep, onTransient, delayMs: 123 })).toBe('page');
        expect(fn).toHaveBeenCalledTimes(2);
        expect(sleep).toHaveBeenCalledWith(123);
        expect(onTransient).not.toHaveBeenCalled();
    });

    it('transient on the retry too: thrown, and reported ONCE', async () => {
        const fn = vi.fn().mockRejectedValue(new Error('Request timed out'));
        const onTransient = vi.fn();
        await expect(withRetry(fn, { sleep, onTransient })).rejects.toThrow('Request timed out');
        expect(fn).toHaveBeenCalledTimes(2);
        expect(onTransient).toHaveBeenCalledTimes(1);
    });

    it('a definitive failure is never retried nor reported transient', async () => {
        const fn = vi.fn().mockRejectedValue(new HttpStatusError(404));
        const onTransient = vi.fn();
        await expect(withRetry(fn, { sleep, onTransient })).rejects.toBeInstanceOf(HttpStatusError);
        expect(fn).toHaveBeenCalledTimes(1);
        expect(onTransient).not.toHaveBeenCalled();
    });

    it('transient then definitive: the definitive error, no transient report', async () => {
        const fn = vi.fn().mockRejectedValueOnce(coded('ECONNRESET')).mockRejectedValueOnce(new HttpStatusError(403));
        const onTransient = vi.fn();
        await expect(withRetry(fn, { sleep, onTransient })).rejects.toMatchObject({ status: 403 });
        expect(onTransient).not.toHaveBeenCalled();
    });

    it('retries: 0 means a single attempt (still reported transient)', async () => {
        const fn = vi.fn().mockRejectedValue(new HttpStatusError(502));
        const onTransient = vi.fn();
        await expect(withRetry(fn, { sleep, onTransient, retries: 0 })).rejects.toBeInstanceOf(HttpStatusError);
        expect(fn).toHaveBeenCalledTimes(1);
        expect(onTransient).toHaveBeenCalledTimes(1);
    });
});
