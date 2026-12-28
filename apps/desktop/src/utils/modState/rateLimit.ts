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
    /\/servers\/[^/]+\/channels\/[^/]+\/key-request$/,
    /\/servers\/[^/]+\/channel-keys\/ack$/,
    /\/channels\/[^/]+\/epoch$/,
    // Sent by itself while the app sits there, a game runs or music plays (owner report 2026-12-23).
    /\/(channels|conversations)\/[^/]+\/read$/,
    /\/achievements\/me$/,
    /\/most-played\/me$/,
    /\/me\/listening(\/cover)?$/,
    /\/auth\/status$/,
    /\/automod\/claim$/,
    /\/miniapps\/notices\/seen$/,
    // App traffic: the app shows its own message and paces its own retries.
    /\/miniapps\/sessions\/[^/]+\/(events|snapshots)$/,
    /\/miniapps\/installs\/[^/]+\/topics\/[^/]+\/events$/,
    // Handing channel keys to other members (owner report 2026-12-27: the server sheds these in bursts, and anyone who was
    // clicking around at the time got the toast).
    /\/servers\/[^/]+\/key-handshake(\/batch)?$/,
    // The rest of what the app sends by itself: keys, call set-up, delivery acks, look-ups that happen to be POSTs, sync.
    /\/huddles\/calls\/[^/]+\/(guest-key|guest-key-request)$/,
    /\/calls\/(publish-ready|bulk_status|decrypt-report)$/,
    /\/messages\/ack$/,
    /\/keys\/(upload_bundle|identity_keys\/batch)$/,
    /\/devices\/register$/,
    /\/devices\/[^/]+\/recovery-commitment$/,
    /\/history\/(backup|upload\/[^/]+)$/,
    /\/attachments\/emoji-downloads$/,
    /\/attachments\/[^/]+\/key$/,
    /\/discord\/auto-claim$/,
    /\/announcements\/popups\/[^/]+\/seen$/,
    /\/scheduled-messages\/series\/[^/]+\/refill$/,
    /\/servers\/[^/]+\/automod\/(verifier|alerts\/[^/]+\/result)$/,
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
    // runKeyDistribution stops the pass, backs off and resumes; sending it again from here adds to the burst that was refused.
    /\/servers\/[^/]+\/key-handshake(\/batch)?$/,
    /\/channels\/[^/]+\/epoch$/,
    // KeyRequestLimiter pauses the whole account on a 429 and asks again itself.
    /\/servers\/[^/]+\/channels\/[^/]+\/key-request$/,
    // A status or now-playing write sent again late would put back an old value; the next change sends a fresh one.
    /\/auth\/status$/,
    /\/me\/listening(\/cover)?$/,
    /\/miniapps\/sessions\/[^/]+\/(events|snapshots)$/,
    /\/miniapps\/installs\/[^/]+\/topics\/[^/]+\/events$/,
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

/**
 * A write is not proof the person did anything: the app sends plenty by itself, and an app in a frame sends its own. So the toast also
 * needs a click or key press in THIS window just before the request left. A route missing from BACKGROUND_ROUTES then still stays quiet
 * while the person is idle, gaming in another window, or playing inside an app's frame (its input never reaches this window).
 */
export const PERSON_ACTED_WINDOW_MS = 2_000;

export function personJustActed(sentAt: number, lastInputAt: number | null): boolean {
    return lastInputAt !== null && sentAt >= lastInputAt && sentAt - lastInputAt <= PERSON_ACTED_WINDOW_MS;
}
