/**
 * One retry for a TRANSIENT fetch failure in the sender-side unfurler (pure).
 *
 * Why (2026-11-28, embed-reliability; owner: "TikToks won't load but if they
 * do it again it will work"): a provider request that times out, has its
 * connection reset, or gets a 5xx / 429 usually works a moment later. Before
 * this, the adapters swallowed that first failure (`maybe`) and built a bare
 * card from what was left, and the bare card was then cached as if it were the
 * answer. Now such a request is tried once more after a short pause, and when
 * it still fails the unfurl is marked `transient` (unfurl.ts) so neither cache
 * keeps it (ipc.ts, useComposerEmbeds.ts) and the composer offers a Retry.
 *
 * NOT transient (never retried, a real answer): a 4xx other than 408 / 425 /
 * 429 (a 403 wall, a 404 deleted post), a host that does not resolve
 * (ENOTFOUND), the private-address guard, a host outside the provider's
 * allowlist, a wrong content type, too many redirects, a body over its cap.
 */
import { HttpStatusError } from '../media-embed/pinned-fetch';

/** A provider page that answered 200 with a bot / captcha challenge instead of the page (retried once, like a 503). */
export class ChallengeError extends Error {
    constructor() { super('Challenge page'); }
}

const TRANSIENT_STATUS = new Set([408, 425, 429, 500, 502, 503, 504]);
const TRANSIENT_CODES = new Set(['ECONNRESET', 'ETIMEDOUT', 'EPIPE', 'ECONNABORTED', 'EAI_AGAIN', 'ESOCKETTIMEDOUT', 'UND_ERR_SOCKET']);

/** Would the same request probably work if it were made again in a moment? */
export function isTransientFetchError(e: unknown): boolean {
    if (e instanceof ChallengeError) return true;
    if (e instanceof HttpStatusError) return TRANSIENT_STATUS.has(e.status);
    if (!(e instanceof Error)) return false;
    const code = (e as { code?: unknown }).code;
    if (typeof code === 'string' && TRANSIENT_CODES.has(code)) return true;
    return /^Request timed out$|socket hang up|ECONNRESET|ETIMEDOUT|EAI_AGAIN/i.test(e.message);
}

/** The pause before the one retry: short, so the retry still lands inside the late-preview window. */
export const RETRY_DELAY_MS = 350;

export interface RetryOpts {
    sleep?: (ms: number) => Promise<void>;
    /** Called once when the request failed transiently on every attempt (the unfurl is then `transient`). */
    onTransient?: () => void;
    /** Attempts after the first (default 1). */
    retries?: number;
    delayMs?: number;
}

const sleepReal = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/**
 * `fn()`, tried again (at most `retries` more times, after `delayMs`) while it
 * fails with a transient error. A non-transient error is thrown at once.
 */
export async function withRetry<T>(fn: () => Promise<T>, opts: RetryOpts = {}): Promise<T> {
    const retries = opts.retries ?? 1;
    for (let attempt = 0; ; attempt++) {
        try {
            return await fn();
        } catch (e) {
            if (!isTransientFetchError(e)) throw e;
            if (attempt >= retries) { opts.onTransient?.(); throw e; }
            await (opts.sleep ?? sleepReal)(opts.delayMs ?? RETRY_DELAY_MS);
        }
    }
}
