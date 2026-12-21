import { useEffect, useRef } from 'react';
import type { RefObject } from 'react';
import axios from 'axios';
import { API_BASE } from '../constants';
import { activeCallIds, type CallStates, type CallStatusEntry } from '../utils/callStatus';

export const CALL_STATUS_POLL_MS = 3000;
/** Look-again delay while no call is tracked. */
export const CALL_STATUS_IDLE_MS = 15_000;

/**
 * While any known call is marked active, ask the server about it every 3 s so
 * the history line turns into "Call ended" without a refresh.
 *
 * The interval is created once per session token: the ids are read from
 * `statesRef` at each tick. Nothing is asked while the window is hidden; it asks
 * once as soon as the window is visible again.
 */
export function useActiveCallStatusPoll(
    token: string | null,
    statesRef: RefObject<CallStates>,
    onStatuses: (statuses: Record<string, CallStatusEntry>) => void,
): void {
    const onStatusesRef = useRef(onStatuses);
    useEffect(() => { onStatusesRef.current = onStatuses; });

    useEffect(() => {
        if (!token) return;
        let stopped = false;
        let timer: ReturnType<typeof setTimeout> | null = null;
        const poll = async (): Promise<boolean> => {
            if (document.hidden) return false;
            const ids = activeCallIds(statesRef.current);
            if (ids.length === 0) return false;
            try {
                const res = await axios.post(
                    `${API_BASE}/calls/bulk_status`,
                    { session_ids: ids },
                    { headers: { Authorization: `Bearer ${token}` } },
                );
                if (!stopped) onStatusesRef.current(res.data);
            } catch { /* the next tick asks again */ }
            return true;
        };
        // Fast cadence only while a call is being tracked; otherwise a slow look (no network, no work) so an idle
        // window does not wake every 3 s.
        const loop = () => {
            timer = setTimeout(() => {
                void poll().then(() => { if (!stopped) loop(); });
            }, activeCallIds(statesRef.current).length > 0 ? CALL_STATUS_POLL_MS : CALL_STATUS_IDLE_MS);
        };
        loop();
        const onVisibility = () => { if (!document.hidden) void poll(); };
        document.addEventListener('visibilitychange', onVisibility);
        return () => {
            stopped = true;
            if (timer) clearTimeout(timer);
            document.removeEventListener('visibilitychange', onVisibility);
        };
    }, [token, statesRef]);
}
