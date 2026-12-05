import { useCallback, useEffect, useRef, useState } from 'react';
import axios from 'axios';
import { apiUrl } from '../../../utils/apiPath';
import { heatmapErrorText, parseHeatmap, type HeatmapDays, type HeatmapResponse } from './heatmapModel';

/**
 * Reads GET servers/:sid/insights/activity-heatmap. Every answer is kept for the session (5 minutes) per
 * server + range + zone + channel, so flicking between ranges does not refetch: the route has its own small
 * throttle bucket (insightsRead, 15 / minute) and one aggregate over 28 days is not free.
 *
 * States: loading (no data yet for this key), ready, error. An error NEVER becomes an empty chart. A zone the server
 * does not know (400 UNKNOWN_TIME_ZONE) retries once in UTC and says so (`tzFallback`).
 */
const TTL_MS = 5 * 60_000;
const cache = new Map<string, { at: number; data: HeatmapResponse }>();

/** For tests. */
export function _clearHeatmapCache(): void { cache.clear(); }

export type HeatmapState =
    | { phase: 'loading' }
    | { phase: 'ready'; data: HeatmapResponse }
    | { phase: 'error'; message: string; status?: number; code?: string };

interface ApiError { response?: { status?: number; data?: { code?: string } } }

export function useActivityHeatmap(serverId: string, token: string | null, days: HeatmapDays, tz: string, channelId: string | null) {
    const [state, setState] = useState<HeatmapState>({ phase: 'loading' });
    const [usedTz, setUsedTz] = useState(tz);
    const [tzFallback, setTzFallback] = useState(false);
    const seq = useRef(0);

    const load = useCallback(async (force = false) => {
        if (!token) return;
        const my = ++seq.current;
        const fetchFor = async (zone: string): Promise<HeatmapResponse> => {
            const key = `${serverId}|${days}|${zone}|${channelId ?? '*'}`;
            const hit = cache.get(key);
            if (!force && hit && Date.now() - hit.at < TTL_MS) return hit.data;
            const res = await axios.get(apiUrl`/servers/${serverId}/insights/activity-heatmap`, {
                headers: { Authorization: `Bearer ${token}` },
                params: { days, tz: zone, ...(channelId ? { channel_id: channelId } : {}) },
            });
            const parsed = parseHeatmap(res.data);
            if (!parsed) throw Object.assign(new Error('malformed'), { malformed: true });
            cache.set(key, { at: Date.now(), data: parsed });
            return parsed;
        };
        if (force) setState({ phase: 'loading' });
        try {
            let zone = tz;
            let data: HeatmapResponse;
            try {
                data = await fetchFor(zone);
            } catch (e) {
                const err = e as ApiError;
                if (err.response?.status !== 400 || err.response?.data?.code !== 'UNKNOWN_TIME_ZONE' || zone === 'UTC') throw e;
                zone = 'UTC';
                data = await fetchFor(zone);
            }
            if (my !== seq.current) return;
            setUsedTz(zone);
            setTzFallback(zone !== tz);
            setState({ phase: 'ready', data });
        } catch (e) {
            if (my !== seq.current) return;
            const err = e as ApiError;
            const status = err.response?.status;
            const code = err.response?.data?.code;
            setState({ phase: 'error', status, code, message: heatmapErrorText(status, code) });
        }
    }, [serverId, token, days, tz, channelId]);

    // A new key shows the loading state at once (the previous key's grid must not pose as this one's).
    useEffect(() => {
        // eslint-disable-next-line react-hooks/set-state-in-effect -- reset to loading when the query changes, then read
        setState({ phase: 'loading' });
        void load();
    }, [load]);

    return { state, usedTz, tzFallback, reload: () => load(true) };
}
