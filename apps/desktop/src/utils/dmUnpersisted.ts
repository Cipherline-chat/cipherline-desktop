/**
 * Limits for DMs that were decrypted but could not be stored (Dashboard's
 * `unpersistedDmRef`). They are held in memory as PLAINTEXT, so the set is
 * bounded.
 *
 * The bound is enforced by NOT DECRYPTING further envelopes, never by evicting
 * one already held: an evicted envelope would be decrypted again on the next
 * pull, fail as a REPLAY and be ACKed — deleting the only server copy. An
 * envelope that was never decrypted just waits on the server.
 */
export const UNPERSISTED_DM_CAP = 500;
export const PERSIST_FAILURE_TOAST_AFTER = 3;

/** Says when to warn: once per streak of consecutive failed stores. */
export function createPersistFailureTracker(threshold: number = PERSIST_FAILURE_TOAST_AFTER) {
    let streak = 0;
    return {
        /** Record a failed store; true exactly when the warning should show. */
        failed(): boolean { streak += 1; return streak === threshold; },
        succeeded(): void { streak = 0; },
    };
}
