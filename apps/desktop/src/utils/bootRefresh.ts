/**
 * Boot-time access-token refresh, bounded.
 *
 * AuthContext refreshes a token that expires within 24 h BEFORE the app is
 * allowed past the loading screen. Right after the PC wakes from sleep the
 * network is often still reassociating, so that one request could hold the
 * whole app on the loading screen for its full 15 s timeout. While the token
 * is still valid there is nothing to wait for — see settleBootRefresh.
 */

/** How long boot waits for the near-expiry token refresh before restoring the
 *  session with the still-valid existing token (the refresh keeps going in the
 *  background). */
export const BOOT_REFRESH_WAIT_MS = 3000;

/**
 * Is this HTTP status from POST /auth/refresh the server REJECTING the refresh
 * token (→ sign out), as opposed to the server being unable to answer right
 * now (→ keep the session)? The API answers 401 for every invalid / expired /
 * revoked / reused refresh token, and only 401 counts. A 400 or 403 comes from
 * something in between (a proxy, a WAF, a captive portal). Everything else — 5xx (proxy, deploy, the
 * admin kill switch's 503 APP_SUSPENDED), 429, an unknown status — is NOT a
 * verdict on the token, and signing someone out over it is destructive.
 */
export function isRefreshRejection(status: number | undefined): boolean {
    // ONLY 401. The server's refresh path throws nothing but UnauthorizedException;
    // a 400/403 comes from a proxy, Cloudflare WAF or captive portal and says
    // nothing about the token. (A missing stored token never reaches the request.)
    return status === 401;
}

/** The refresh REQUEST's own timeout. The server rotates before it replies, so
 *  aborting early and retrying looks like token reuse and revokes every session. */
export const REFRESH_REQUEST_TIMEOUT_MS = 40_000;
/** How long boot's UI waits for a refresh at most, even for an expired token; the
 *  request itself keeps running and its result is adopted when it lands. */
export const BOOT_REFRESH_MAX_WAIT_MS = 15_000;

/**
 * Calls `onSettle` exactly once: with the refresh's result if it lands within
 * `waitMs`, otherwise — ONLY while the current token is still unexpired — with
 * `null` (meaning "keep using the existing token") when `waitMs` elapses. An
 * already-expired token always waits for the refresh itself. The refresh is
 * never cancelled; it completes (and swaps the token in) in the background.
 */
export function settleBootRefresh(
    refresh: Promise<string | null>,
    opts: { tokenExpired: boolean; expSec: number; waitMs: number; nowSec?: () => number },
    onSettle: (newToken: string | null) => void,
): void {
    let settled = false;
    const settle = (t: string | null) => {
        if (settled) return;
        settled = true;
        onSettle(t);
    };
    refresh.then(settle, () => settle(null));
    if (opts.tokenExpired) {
        setTimeout(() => settle(null), BOOT_REFRESH_MAX_WAIT_MS);
        return;
    }
    const nowSec = opts.nowSec ?? (() => Math.floor(Date.now() / 1000));
    setTimeout(() => {
        // Still in flight and the token is still unexpired: stop holding the
        // app hostage to a slow network.
        if (nowSec() < opts.expSec) settle(null);
    }, opts.waitMs);
}

/**
 * Did a request that just got a 401 go out with an access token that is no
 * longer the stored one? Then the 401 is about a token we already replaced, and
 * the right move is to retry with the current token, not to rotate again.
 */
export function isStaleBearer(authHeader: unknown, currentToken: string | null): boolean {
    if (!currentToken || typeof authHeader !== 'string') return false;
    const sent = authHeader.replace(/^Bearer\s+/i, '');
    return sent.length > 0 && sent !== currentToken;
}
