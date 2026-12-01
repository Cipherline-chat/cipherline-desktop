import { useEffect, useRef } from 'react';
import type { RefObject } from 'react';
import axios from 'axios';
import { API_BASE } from '../constants';
import { activeCallIds, type CallStates, type CallStatusEntry } from '../utils/callStatus';

export const CALL_STATUS_POLL_MS = 3000;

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
        const poll = async () => {
            if (document.hidden) return;
            const ids = activeCallIds(statesRef.current);
            if (ids.length === 0) return;
            try {
                const res = await axios.post(
                    `${API_BASE}/calls/bulk_status`,
                    { session_ids: ids },
                    { headers: { Authorization: `Bearer ${token}` } },
                );
                if (!stopped) onStatusesRef.current(res.data);
            } catch { /* the next tick asks again */ }
        };
        const onVisibility = () => { if (!document.hidden) void poll(); };
        const id = setInterval(() => { void poll(); }, CALL_STATUS_POLL_MS);
        document.addEventListener('visibilitychange', onVisibility);
        return () => {
            stopped = true;
            clearInterval(id);
            document.removeEventListener('visibilitychange', onVisibility);
        };
    }, [token, statesRef]);
}
