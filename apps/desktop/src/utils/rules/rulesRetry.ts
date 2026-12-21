/**
 * How long a rule set that is waiting for its custom lists (channel keys still syncing) waits before each retry: the first ask goes out
 * at once (it used to wait a full 15 s, which was most of the way to the "stuck" message), then it backs off to a steady 15 s.
 */
export const LISTS_RETRY_DELAYS_MS = [0, 2_000, 4_000, 8_000, 15_000] as const;
export const listsRetryDelay = (attempt: number): number => LISTS_RETRY_DELAYS_MS[Math.min(attempt, LISTS_RETRY_DELAYS_MS.length - 1)];
