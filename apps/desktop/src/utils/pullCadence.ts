/**
 * pullCadence — how often the fallback DM pull runs.
 *
 * `message:new` over the WebSocket is the fast path; this poll is the safety net.
 * It runs every 5 s unless the socket is demonstrably healthy, and every 15 s
 * when it is. Worst-case delivery delay with a lost push stays at 15 s.
 */
export const PULL_TICK_MS = 5_000;
export const PULL_HEALTHY_INTERVAL_MS = 15_000;
export const WS_QUIET_LIMIT_MS = 60_000;

export interface WsHealth {
    /** The current socket has completed a real round trip and not closed since. */
    confirmed: boolean;
    /** When the last WS message arrived. */
    lastInboundAt: number;
}

/** Decide on a {@link PULL_TICK_MS} tick whether to pull now. */
export function isPullDue(now: number, lastPullAt: number, ws: WsHealth): boolean {
    const healthy = ws.confirmed && now - ws.lastInboundAt <= WS_QUIET_LIMIT_MS;
    if (!healthy) return true;
    // Half a tick of slack: a timer firing a few ms early must not push the pull
    // out to the following tick (20 s).
    return now - lastPullAt >= PULL_HEALTHY_INTERVAL_MS - PULL_TICK_MS / 2;
}

/**
 * How long to sleep before the next fallback check. In doubt: one tick. Healthy:
 * straight to the moment the next pull is due, so an idle app wakes once per
 * 15 s for this instead of three times (speed audit 2026-12-18 #9). A socket that
 * turns unhealthy mid-sleep is noticed at the next wake, i.e. within the same
 * 15 s the safety net always allowed for a lost push.
 */
export function nextPullDelay(now: number, lastPullAt: number, ws: WsHealth): number {
    const healthy = ws.confirmed && now - ws.lastInboundAt <= WS_QUIET_LIMIT_MS;
    if (!healthy) return PULL_TICK_MS;
    const remaining = PULL_HEALTHY_INTERVAL_MS - (now - lastPullAt);
    // Overdue (a pull that did not run, e.g. history not loaded yet): retry on the old tick, never a busy loop.
    return remaining > 0 ? remaining : PULL_TICK_MS;
}
