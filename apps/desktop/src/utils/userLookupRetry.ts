/**
 * How ChatPane's lazy name resolver (one `GET /v1/auth/users/:id` per unknown
 * sender / member-event subject) treats a failed lookup.
 *
 * It used to cache EVERY failure for the life of the chat, as if the account
 * were gone. That route is throttled at 60/min per caller, and a welcome
 * channel's first page alone can name more people than that who are no longer
 * in the member list - so the overflow got 429s and those rows read
 * "A former member" until the app was restarted, for accounts that still exist
 * (owner, 2026-12-04). Now only an answer that the user does NOT exist is
 * permanent; anything else (429, 5xx, offline) is retried after a delay.
 */

export type UserLookupFailure = 'gone' | 'transient';

interface HttpishError {
    response?: { status?: unknown; headers?: Record<string, unknown> | { get?: (k: string) => unknown } };
}

const statusOf = (err: unknown): number | null => {
    const s = (err as HttpishError | null)?.response?.status;
    return typeof s === 'number' ? s : null;
};

/** 404 / 410 = the account does not exist (deleted): never ask again. Everything else is worth another try. */
export function classifyUserLookupFailure(err: unknown): UserLookupFailure {
    const s = statusOf(err);
    return s === 404 || s === 410 ? 'gone' : 'transient';
}

const BASE_MS = 5_000;
export const MAX_RETRY_MS = 60_000;

/**
 * How long to wait before asking again. A 429's `Retry-After` (seconds) wins
 * when the server sends one; otherwise 5 s, doubling per attempt, capped at a
 * minute.
 */
export function userLookupRetryDelayMs(err: unknown, attempt: number): number {
    const headers = (err as HttpishError | null)?.response?.headers;
    let raw: unknown;
    if (headers && typeof (headers as { get?: unknown }).get === 'function') raw = (headers as { get: (k: string) => unknown }).get('retry-after');
    else if (headers) raw = (headers as Record<string, unknown>)['retry-after'];
    const secs = typeof raw === 'string' || typeof raw === 'number' ? Number(raw) : NaN;
    if (Number.isFinite(secs) && secs > 0) return Math.min(MAX_RETRY_MS, Math.ceil(secs * 1000));
    const n = Math.max(0, Math.min(attempt, 10));
    return Math.min(MAX_RETRY_MS, BASE_MS * 2 ** n);
}
