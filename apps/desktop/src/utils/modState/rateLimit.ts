/**
 * The 429 "slow down" moment (SPEC section 9.3 row 14): when the API throttles a member route and the app is NOT going to quietly retry,
 * the person gets one calm Wait-toned toast ("That was a lot at once. Try again in 8 s.") instead of a bare failure. PURE helpers only.
 *
 * Sources of the wait, in order: `retry_after_ms` in the body (slowmode already sends it; G12 asks every 429 to), then `retry_after_s`
 * in the body (SECONDS; the epoch-registration budget sends it), then the throttler's `Retry-After` family of headers (SECONDS; a
 * cross-origin renderer only sees them when the server exposes them), then a safe default.
 * A slowmode 429 is NOT this: ChatPane has its own, more specific, message for it.
 */

const DEFAULT_WAIT_MS = 5_000;
const MAX_WAIT_MS = 5 * 60_000;

export function retryAfterMs(headers: Record<string, unknown> | undefined, body: unknown): number {
    const b = body && typeof body === 'object' ? (body as Record<string, unknown>) : null;
    const fromBody = b && typeof b.retry_after_ms === 'number' && Number.isFinite(b.retry_after_ms) && b.retry_after_ms > 0 ? b.retry_after_ms : null;
    if (fromBody !== null) return Math.min(Math.ceil(fromBody), MAX_WAIT_MS);
    const fromBodySec = b && typeof b.retry_after_s === 'number' && Number.isFinite(b.retry_after_s) && b.retry_after_s > 0 ? b.retry_after_s : null;
    if (fromBodySec !== null) return Math.min(Math.ceil(fromBodySec * 1000), MAX_WAIT_MS);
    const h = headers ?? {};
    for (const key of ['retry-after', 'retry-after-message', 'retry-after-call']) {
        const raw = h[key];
        const sec = typeof raw === 'string' || typeof raw === 'number' ? Number(raw) : NaN;
        if (Number.isFinite(sec) && sec > 0) return Math.min(Math.ceil(sec * 1000), MAX_WAIT_MS);
    }
    return DEFAULT_WAIT_MS;
}

/** Slowmode has its own wording; every other 429 is a "slow down". */
export function isPlainRateLimit(status: number | undefined, body: unknown): boolean {
    if (status !== 429) return false;
    const code = body && typeof body === 'object' ? (body as Record<string, unknown>).code : undefined;
    return !(typeof code === 'string' && /SLOWMODE/i.test(code));
}

/**
 * Only a request the person MADE (a write: send, save, ban, ...) earns the toast. A background read the app issues on its own — a
 * channel-switch prefetch, a poll, a reconnect re-seed — has nothing for the person to "try again"; a 429 there is silent, exactly as
 * it was before this toast existed, and the caller's own fallback (stale cache, retry on next event) handles it.
 */
export function isUserActionRequest(method: string | undefined): boolean {
    const m = (method ?? 'get').toLowerCase();
    return m === 'post' || m === 'put' || m === 'patch' || m === 'delete';
}

/**
 * The route a request hit, with every id taken out — for logs. A request URL
 * carries server / channel / user / device ids (who is where), which must not
 * land in a console that a diagnostics export can pick up. Origin and query
 * are dropped; UUID-, number- and long-token-shaped path segments become ':id'.
 */
export function routeTemplateOf(url: string | undefined): string {
    if (!url) return '(unknown)';
    let path = url;
    try { path = new URL(url, 'http://x').pathname; } catch { path = url.split('?')[0]; }
    return path.split('/').map(seg => (
        /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(seg)
        || /^\d+$/.test(seg)
        || (seg.length >= 16 && /^[A-Za-z0-9_%=-]+$/.test(seg))
            ? ':id' : seg
    )).join('/');
}

/** Never stack: at most one toast per `windowMs` (one per action, not one per failed request). */
export function shouldToastSlowDown(now: number, lastAt: number | null, windowMs = 4_000): boolean {
    return lastAt === null || now - lastAt >= windowMs;
}

/**
 * Requests the APP sends on its own, without the person doing anything, even though they are writes: asking holders for channel keys,
 * acknowledging the key envelopes it just installed, claiming an epoch fingerprint. `isUserActionRequest` is by method, so these used to
 * count as "something the person did" and a throttled one toasted "That was a lot at once" while they had touched nothing (a moderator
 * changing a member's roles ten times made that member's app run ten key sweeps). Matched by route shape; ids and query are ignored.
 */
const BACKGROUND_ROUTES: readonly RegExp[] = [
    /\/servers\/[^/]+\/key-requests$/,
    /\/servers\/[^/]+\/channel-keys\/ack$/,
    /\/channels\/[^/]+\/epoch$/,
];

export function isBackgroundRequest(method: string | undefined, url: string | undefined): boolean {
    if ((method ?? 'get').toLowerCase() === 'get' || !url) return false;
    let path = url;
    try { path = new URL(url, 'http://x').pathname; } catch { path = url.split('?')[0]; }
    return BACKGROUND_ROUTES.some(r => r.test(path));
}

/**
 * Background writes whose CALLERS already decide when to send again: an epoch claim goes through EpochBackfillGate (a backfill) or the
 * rotation ladder (0 / 500 / 1500 ms). Retrying these here too sent each throttled claim up to 4 times before the gate ever saw the 429
 * (re-test 2026-12-03: 40 POSTs in 17 s with the hour budget spent, where the gate allows 10). They stay silent like every background
 * write; they are just handed straight back to the caller.
 */
const SELF_PACED_ROUTES: readonly RegExp[] = [
    /\/channels\/[^/]+\/epoch$/,
];

export function isSelfPacedRequest(url: string | undefined): boolean {
    if (!url) return false;
    let path = url;
    try { path = new URL(url, 'http://x').pathname; } catch { path = url.split('?')[0]; }
    return SELF_PACED_ROUTES.some(r => r.test(path));
}

export const BACKGROUND_MAX_RETRIES = 3;
/** A background request waits out at most this long per attempt; a longer ban is left to the next trigger. */
export const BACKGROUND_MAX_WAIT_MS = 30_000;

/**
 * What to do with a 429 on a background request: wait the server's Retry-After and send it again, quietly (up to BACKGROUND_MAX_RETRIES
 * times), and never show the person anything. `null` = give up silently (the app's own retry timer / the next event picks it up).
 */
export function backgroundRetryDelayMs(attempt: number, headers: Record<string, unknown> | undefined, body: unknown): number | null {
    if (attempt >= BACKGROUND_MAX_RETRIES) return null;
    const wait = retryAfterMs(headers, body);
    return wait <= BACKGROUND_MAX_WAIT_MS ? wait + 250 : null; // a little slack: the window is fixed, retry just after it ends
}
