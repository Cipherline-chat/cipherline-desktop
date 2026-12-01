/** Pure helpers for the call lines in a chat's history (POST /calls/bulk_status). */

export interface CallState { duration: number; active: boolean }
export type CallStates = Record<string, CallState>;

/** One entry of the `bulk_status` response, keyed there by call session id. */
export interface CallStatusEntry { created_at?: string | null; ended_at?: string | null; active: boolean }

/**
 * Fold a `bulk_status` response into the known call states. Returns `prev`
 * itself when nothing drawn would change.
 *
 * A call that is still running does not count its growing duration as a change:
 * the row's clock is local (components/LiveCallDuration), and `duration` is only
 * shown once the call has ended. Counting it re-rendered the whole chat pane on
 * every poll.
 */
export function mergeCallStatuses(prev: CallStates, statuses: Record<string, CallStatusEntry>, now: number = Date.now()): CallStates {
    let next = prev;
    for (const [id, status] of Object.entries(statuses)) {
        if (!status.created_at) continue;
        const start = new Date(status.created_at).getTime();
        const end = status.ended_at ? new Date(status.ended_at).getTime() : now;
        const duration = Math.floor((end - start) / 1000);
        const known = prev[id];
        if (known && known.active === status.active && (status.active || known.duration === duration)) continue;
        if (next === prev) next = { ...prev };
        next[id] = { duration, active: status.active };
    }
    return next;
}

export function activeCallIds(states: CallStates): string[] {
    return Object.keys(states).filter(id => states[id].active);
}

/** `mm:ss`, or `h:mm:ss` from an hour up. */
export function formatCallClock(s: number): string {
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    const sec = s % 60;
    return h > 0
        ? `${h}:${String(m).padStart(2, '0')}:${String(sec).padStart(2, '0')}`
        : `${String(m).padStart(2, '0')}:${String(sec).padStart(2, '0')}`;
}
