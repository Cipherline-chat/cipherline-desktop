import { useEffect, useRef } from 'react';
import { SCHEDULE_REFILL_EVENT, parseScheduleRefill } from '../utils/modEvents';
import { createRefillRunner, refillSeries, type RefillRunner } from '../utils/scheduledMessages';

/**
 * Mounted ONCE (Dashboard). When the server says a recurring message is running low (`server:schedule_refill`, re-dispatched by useRealtime as a window
 * event), and THIS device still holds the series' source card, it seals the missing occurrences and tops the series up. Single-flight per series, retried
 * with a backoff, safe to repeat (the server skips times it already has). A device without the card does nothing; the Messages panel says who can.
 */
export function useScheduleRefill(token: string | null, userId: string | null, deviceId: string | null): void {
    const ctx = useRef({ token, userId, deviceId });
    useEffect(() => { ctx.current = { token, userId, deviceId }; }, [token, userId, deviceId]);
    const active = !!(token && userId && deviceId);

    useEffect(() => {
        if (!active) return undefined;
        const runner: RefillRunner = createRefillRunner(async (serverId, seriesId) => {
            const c = ctx.current;
            if (!c.token || !c.userId || !c.deviceId) return { status: 'forbidden' };
            return refillSeries(serverId, seriesId, { userId: c.userId, deviceId: c.deviceId, token: c.token });
        });
        const onEvent = (e: Event) => {
            const d = parseScheduleRefill((e as CustomEvent).detail);
            if (d) void runner.request(d.server_id, d.schedule_id);
        };
        window.addEventListener(SCHEDULE_REFILL_EVENT, onEvent);
        return () => { window.removeEventListener(SCHEDULE_REFILL_EVENT, onEvent); runner.dispose(); };
    }, [active]);
}
