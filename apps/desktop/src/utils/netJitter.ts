/**
 * netJitter — spread out retries and redials so every client does not come back
 * in lockstep after a server roll or a shared outage.
 */

/** Silence longer than this means the redial follows a real outage (or a sleep),
 *  which many clients may be leaving at the same moment. */
export const LONG_OUTAGE_MS = 30_000;
/** Upper bound of the random wait before an "immediate" redial after a long outage. */
export const OUTAGE_DIAL_SPREAD_MS = 1_000;

/** A delay uniformly in [0.5, 1) x `delayMs`. */
export function jitteredDelay(delayMs: number, random: () => number = Math.random): number {
    return delayMs * (0.5 + random() / 2);
}

/**
 * How long an "immediate" redial (network back, wake, forced reconnect) should
 * wait: nothing after a brief blip, up to {@link OUTAGE_DIAL_SPREAD_MS} when the
 * server has not been heard from for {@link LONG_OUTAGE_MS}.
 */
export function outageDialDelayMs(silenceMs: number, random: () => number = Math.random): number {
    return silenceMs > LONG_OUTAGE_MS ? Math.floor(random() * OUTAGE_DIAL_SPREAD_MS) : 0;
}
