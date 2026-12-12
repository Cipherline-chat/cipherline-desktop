/**
 * Hand-over ack freeze (Electron → Cipherline Next, electron/next-handover.ts).
 *
 * DM envelopes and channel-key envelopes are poll-then-ACK: the server deletes an envelope once this device acks it. The
 * hand-over copies this profile's sealed rows to Next and then destroys the windows a moment later. A message that is
 * pulled, stored and acked in that moment would live only in Electron's profile: the server has dropped it, and Next
 * (the SAME device identity) never sees it.
 *
 * So the collector freezes acks BEFORE it flushes and collects. Anything pulled after that stays queued on the server,
 * and Next pulls it again (a re-delivered envelope is already the normal path after a failed ack, and is de-duplicated).
 * The freeze lifts itself after `ms`: if the hand-over fails, Electron keeps running and must ack normally again.
 */
let frozenUntil = 0;

export const HANDOVER_FREEZE_MS = 120_000;

export function beginHandoverFreeze(now: number = Date.now(), ms: number = HANDOVER_FREEZE_MS): void {
    frozenUntil = now + ms;
}

export function acksFrozen(now: number = Date.now()): boolean {
    return now < frozenUntil;
}

/** test helper */
export function resetHandoverFreeze(): void {
    frozenUntil = 0;
}
