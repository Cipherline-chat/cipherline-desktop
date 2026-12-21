/**
 * Should an incoming call's START message ring this device? Only while the call is genuinely still ringing.
 *
 * A call start reaches a device as a `call_key` message. A device that was closed or asleep when it was sent
 * receives it on its next connect, minutes or hours later; the only guard used to be the key's own rotation
 * stamp (hours away), so opening the app 5 minutes after a missed call played the ringtone for a call nobody
 * was ringing any more. A ring is for a live ring: the message must be recent by the SERVER's clock (the
 * caller's own clock is only a fallback and is unauthenticated), and the call must not be known to have ended.
 * A late call is not lost: the call card / missed-call path still shows it.
 */
export const RING_FRESH_MS = 30_000; // the ring itself lasts 15 s; slack for delivery and clock skew
const FUTURE_SKEW_MS = 5 * 60_000;

/** `ts` = the message's server time (received_at_server), else the sender's. Unknown or unparseable = do not ring. */
export function isRingFresh(ts: string | number | null | undefined, now: number = Date.now()): boolean {
    if (ts === null || ts === undefined || ts === '') return false;
    const t = typeof ts === 'number' ? ts : new Date(ts).getTime();
    if (!Number.isFinite(t)) return false;
    const age = now - t;
    return age <= RING_FRESH_MS && age >= -FUTURE_SKEW_MS;
}

/** A status answer that proves the call is over. No answer / an error is inconclusive and must not silence a real ring. */
export function callKnownEnded(status: { active?: boolean } | null | undefined): boolean {
    return !!status && status.active === false;
}
