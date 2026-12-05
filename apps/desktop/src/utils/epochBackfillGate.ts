/**
 * Pacing for epoch re-registrations ("backfill" claims, POST /channels/:cid/epoch with rotation_reason 'backfill').
 *
 * The key sweep (Dashboard `requestMissingChannelKeys`) re-claims every epoch this device holds that the server has no record of.
 * It used to fire one claim per such epoch on EVERY sweep, fire-and-forget, so a device holding many unrecorded epochs posted
 * the same claims again and again. Each one that creates a row counts against the user's epoch-registration budget
 * (429 EPOCH_REGISTRATION_RATE_LIMITED, retry_after_s of an hour or more), and once that budget is spent the user's REAL rotations
 * are refused too. A re-test after database resets saw 154 claims in 16.5 s, 152 of them refused with 429.
 *
 * Rules:
 *  - 429: stop ALL backfill claims until the server's retry-after has passed (the budget is per user, not per channel).
 *  - 400 / 404 / 409 (BACKFILL_ABOVE_LATEST, EPOCH_RETIRED, ...): that epoch is not claimed again while the channel's newest epoch
 *    on the server stays where it was (a newer epoch can make an older backfill legal, so it is not "never").
 *  - Anything else (403 after a permission change, network, 5xx): that epoch waits RETRY_MS before the next try.
 *  - One claim in flight per epoch, a short cooldown after each, and at most WINDOW_MAX claims per WINDOW_MS overall, so a
 *    device holding many unrecorded epochs repairs them a few at a time instead of spending the whole budget in one burst.
 */

export const EPOCH_BACKFILL_WINDOW_MS = 60_000;
export const EPOCH_BACKFILL_WINDOW_MAX = 10;
/** After a claim answered (or failed in a way worth retrying), the same epoch waits this long. */
export const EPOCH_BACKFILL_RETRY_MS = 10 * 60_000;
/** A 429 with no readable retry-after still pauses this long. */
export const EPOCH_BACKFILL_DEFAULT_PAUSE_MS = 10 * 60_000;

/** How long the server asked us to wait, from `retry_after_s` / `retry_after_ms` in the body or a Retry-After header (seconds). */
export function epochRetryAfterMs(err: unknown): number | null {
    const res = (err as { response?: { data?: unknown; headers?: Record<string, unknown> } } | null)?.response;
    const body = res?.data && typeof res.data === 'object' ? (res.data as Record<string, unknown>) : null;
    const s = body?.retry_after_s;
    if (typeof s === 'number' && Number.isFinite(s) && s > 0) return Math.ceil(s * 1000);
    const ms = body?.retry_after_ms;
    if (typeof ms === 'number' && Number.isFinite(ms) && ms > 0) return Math.ceil(ms);
    const raw = res?.headers?.['retry-after'];
    const sec = typeof raw === 'string' || typeof raw === 'number' ? Number(raw) : NaN;
    return Number.isFinite(sec) && sec > 0 ? Math.ceil(sec * 1000) : null;
}

function statusOf(err: unknown): number | null {
    const s = (err as { response?: { status?: number } } | null)?.response?.status;
    return typeof s === 'number' ? s : null;
}

export class EpochBackfillGate {
    private pausedUntil = 0;
    /** Refused for good at this server-latest: `${channel}:${epoch}` -> the channel's newest server epoch when it was refused. */
    private readonly refusedAt = new Map<string, number>();
    /** The server-latest each in-flight claim was made against. */
    private readonly claimedAt = new Map<string, number>();
    private readonly notBefore = new Map<string, number>();
    private readonly inFlight = new Set<string>();
    private recent: number[] = [];

    private static key(channelId: string, epoch: number): string { return `${channelId}:${epoch}`; }

    /** May this epoch be claimed now? `serverLatest` = the channel's newest epoch on the server (0 when none). A yes RESERVES
     *  the claim: report its result with `settle`. */
    tryClaim(channelId: string, epoch: number, serverLatest: number, now: number): boolean {
        const k = EpochBackfillGate.key(channelId, epoch);
        if (now < this.pausedUntil || this.inFlight.has(k)) return false;
        if (this.refusedAt.get(k) === serverLatest) return false;
        if ((this.notBefore.get(k) ?? 0) > now) return false;
        this.recent = this.recent.filter(t => now - t < EPOCH_BACKFILL_WINDOW_MS);
        if (this.recent.length >= EPOCH_BACKFILL_WINDOW_MAX) return false;
        this.recent.push(now);
        this.inFlight.add(k);
        this.claimedAt.set(k, serverLatest);
        return true;
    }

    /** The claim's outcome: `null` = accepted. */
    settle(channelId: string, epoch: number, err: unknown, now: number): void {
        const k = EpochBackfillGate.key(channelId, epoch);
        this.inFlight.delete(k);
        const latest = this.claimedAt.get(k);
        this.claimedAt.delete(k);
        if (err == null) { this.notBefore.set(k, now + EPOCH_BACKFILL_RETRY_MS); return; }
        const status = statusOf(err);
        if (status === 429) {
            this.notePause(err, now);
            return;
        }
        if ((status === 400 || status === 404 || status === 409) && latest !== undefined) { this.refusedAt.set(k, latest); this.notBefore.delete(k); return; }
        this.notBefore.set(k, now + EPOCH_BACKFILL_RETRY_MS);
    }

    /** Any epoch registration (a rotation too) answered 429: the per-user budget is spent, so backfills wait as long as asked. */
    notePause(err: unknown, now: number): void {
        this.pausedUntil = Math.max(this.pausedUntil, now + (epochRetryAfterMs(err) ?? EPOCH_BACKFILL_DEFAULT_PAUSE_MS));
    }

    /** Sign-out / account switch. */
    clear(): void {
        this.pausedUntil = 0;
        this.refusedAt.clear();
        this.claimedAt.clear();
        this.notBefore.clear();
        this.inFlight.clear();
        this.recent = [];
    }
}
