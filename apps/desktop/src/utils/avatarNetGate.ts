/**
 * One gate in front of every COLD picture request (avatar, icon, banner) to `GET /attachments/:id/download`
 * and `GET /attachments/:id/key`.
 *
 * Why it exists (owner report 2026-12-15, perf report a93f069a): after the update a server opened with ~140 cold
 * pictures on screen. The on-screen hooks call `loadAvatarToCache` directly, outside the 6-slot semaphore, so 151
 * requests were in flight at once. Each of those routes has its own API bucket of 300 / 60 s (fixed window, 60 s
 * block), so the client sent 767 download requests and 413 of them came back 429. Pictures then waited out the block
 * and the 1.2 / 4 / 12 s row retries, which also fail inside a 60 s block: "took forever or didn't load at all".
 *
 * The fix is on the client, where the demand is made:
 *   - a sustained rate under the bucket (3.6 / s = 216 / min, leaving the rest for chat attachments), with a burst
 *     big enough that a normal server open is not paced at all;
 *   - on a 429, every cold load waits out the block (Retry-After, else the 60 s window) instead of hammering it,
 *     and the load that was refused goes again afterwards instead of giving up.
 */
import { TokenBucket } from './avatarWarmQueue';

export const NET_GATE_BURST = 30;
export const NET_GATE_REFILL_MS = 280;
/** The API's throttle window and block are both 60 s; used when the 429 carries no Retry-After. */
export const NET_GATE_DEFAULT_BLOCK_MS = 60_000;
/** Longest a Retry-After is believed, so a bad header cannot park every picture for the session. */
const MAX_BLOCK_MS = 120_000;

let bucket = new TokenBucket(NET_GATE_BURST, NET_GATE_REFILL_MS);
let blockedUntil = 0;
let sleep: (ms: number) => Promise<void> = ms => new Promise(r => setTimeout(r, ms));
let now: () => number = () => Date.now();

/**
 * Tokens always left for pictures that are ON SCREEN. A warm (a bet on what might be opened next) only takes a token
 * while more than this many remain, so a big server's member warm can never use up the burst and leave the chat's
 * visible avatars waiting on the refill (owner report 2026-12-18: chat pictures took "ages").
 */
export const NET_GATE_VISIBLE_RESERVE = 12;
export type AvatarNetPriority = 'visible' | 'warm';

/** Wait for permission to spend one cold-picture request (a load = one token, covering its download + key calls). */
export async function acquireAvatarNet(priority: AvatarNetPriority = 'visible'): Promise<void> {
    for (;;) {
        const wait = blockedUntil - now();
        if (wait > 0) { await sleep(wait + Math.floor(Math.random() * 400)); continue; }
        if (priority === 'warm') {
            if (bucket.available > NET_GATE_VISIBLE_RESERVE && bucket.tryTake()) {
                if (blockedUntil - now() <= 0) return;
                continue;
            }
            await sleep(NET_GATE_REFILL_MS);
            continue;
        }
        await bucket.take();
        if (blockedUntil - now() <= 0) return;
    }
}

/** True when `err` is an HTTP 429. Starts (or extends) the shared block. */
export function noteAvatarNetError(err: unknown): boolean {
    const r = (err as { response?: { status?: number; headers?: Record<string, unknown> } } | null)?.response;
    if (!r || r.status !== 429) return false;
    const raw = r.headers?.['retry-after'];
    const secs = typeof raw === 'string' || typeof raw === 'number' ? Number(raw) : NaN;
    const ms = Number.isFinite(secs) && secs > 0 ? Math.min(MAX_BLOCK_MS, secs * 1000) : NET_GATE_DEFAULT_BLOCK_MS;
    blockedUntil = Math.max(blockedUntil, now() + ms);
    return true;
}

/** Exported for tests only. */
export function __resetAvatarNetGate(opts?: { burst?: number; sleep?: (ms: number) => Promise<void>; now?: () => number }): void {
    now = opts?.now ?? (() => Date.now());
    sleep = opts?.sleep ?? (ms => new Promise(r => setTimeout(r, ms)));
    bucket = new TokenBucket(opts?.burst ?? NET_GATE_BURST, NET_GATE_REFILL_MS, { now, sleep });
    blockedUntil = 0;
}
/** Exported for tests only. */
export function __avatarNetBlockedUntil(): number { return blockedUntil; }
