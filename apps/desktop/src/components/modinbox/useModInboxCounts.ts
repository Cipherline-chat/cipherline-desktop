import { useCallback, useEffect, useRef, useState } from 'react';
import axios from 'axios';
import { apiUrl } from '../../utils/apiPath';
import { MOD_REPORT_EVENT, MOD_INBOX_EVENT, MOD_INBOX_CHANGED_EVENT } from '../../utils/modEvents';
import { SAFETY_ALERT_EVENT } from '../../utils/safety';
import { countsFrom, type NeedsAttention } from './modInboxCounts';
import { useCaptureSessionAlerts, useSessionAlerts } from './modInboxSessionStore';
import { loadPersistedAlerts } from './persistedAlerts';

/**
 * The Mod inbox badge numbers: ONE cheap request (`GET servers/:sid/needs-attention`, docs/plans/mod-automations-api.md
 * section 8), refetched when a gateway poke says something changed. Never polled on a timer. Pokes are debounced so a
 * burst (a raid) costs one request, not fifty.
 *
 * `total` = open reports + people waiting to join + this session's safety alerts: what the inbox will list.
 * `byKind` also carries the rest of the server's needs-attention list (lockdown, paused automations ...) for the
 * Settings header. A 403 / error leaves everything at 0 (a member who cannot read it has no badge).
 * Filter alerts (`GET mod-alerts`) are not part of needs-attention, so they are not in `total`.
 */
export { countsFrom, ZERO_BY_KIND } from './modInboxCounts';
export type { NeedsAttention, ModInboxByKind } from './modInboxCounts';

export const COUNTS_DEBOUNCE_MS = 400;
const POKES = [MOD_REPORT_EVENT, MOD_INBOX_EVENT, SAFETY_ALERT_EVENT, MOD_INBOX_CHANGED_EVENT];

export function useModInboxCounts(serverId: string | null | undefined, token: string | null, enabled: boolean = true) {
    const [body, setBody] = useState<NeedsAttention | null>(null);
    const [loading, setLoading] = useState(false);
    const live = enabled && !!serverId && !!token;
    useCaptureSessionAlerts(live);
    const session = useSessionAlerts(serverId ?? '');
    const seq = useRef(0);

    const refresh = useCallback(async () => {
        if (!serverId || !token) return;
        const mine = ++seq.current;
        setLoading(true);
        try {
            // The stored safety alerts go into the same store the live pokes fill, so the badge counts them after a restart too.
            const [r] = await Promise.all([axios.get(apiUrl`/servers/${serverId}/needs-attention`, { headers: { Authorization: `Bearer ${token}` } }), loadPersistedAlerts(serverId, token)]);
            if (mine === seq.current) setBody(r.data && typeof r.data === 'object' ? r.data as NeedsAttention : null);
        } catch {
            if (mine === seq.current) setBody(null);
        } finally { if (mine === seq.current) setLoading(false); }
    }, [serverId, token]);

    // eslint-disable-next-line react-hooks/set-state-in-effect -- drop the previous server's numbers, then fetch this one's
    useEffect(() => { setBody(null); if (live) void refresh(); }, [live, refresh]);

    useEffect(() => {
        if (!live) return;
        let t: ReturnType<typeof setTimeout> | null = null;
        const poke = (ev: Event) => {
            const d = (ev as CustomEvent<{ server_id?: string }>).detail;
            if (d?.server_id !== serverId) return;
            if (t) clearTimeout(t);
            t = setTimeout(() => { t = null; void refresh(); }, COUNTS_DEBOUNCE_MS);
        };
        for (const name of POKES) window.addEventListener(name, poke);
        return () => { if (t) clearTimeout(t); for (const name of POKES) window.removeEventListener(name, poke); };
    }, [live, serverId, refresh]);

    const { total, byKind } = countsFrom(body, live ? session.length : 0);
    return { total, byKind, loading, refresh };
}
