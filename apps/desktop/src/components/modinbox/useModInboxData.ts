import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import axios from 'axios';
import { apiUrl } from '../../utils/apiPath';
import { MOD_REPORT_EVENT, MOD_INBOX_EVENT, MOD_CASE_EVENT, announceInboxChanged } from '../../utils/modEvents';
import { SAFETY_ALERT_EVENT, type JoinRequestRow } from '../../utils/safety';
import { useCaptureSessionAlerts, useSessionAlerts } from './modInboxSessionStore';
import { dismissFilterAlert, dismissPersistedAlert, loadPersistedAlerts } from './persistedAlerts';
import { fetchAppeals, type AppealRow } from '../../utils/modAppeals/appealApi';
import type { ModAlertRow, ReportRow, SessionAlert } from './modInboxModel';

/**
 * Everything the inbox lists, loaded with the endpoints that already exist:
 *   GET servers/:sid/reports?status=open        (also `resolved` + `dismissed` once, only for the Done filter)
 *   GET servers/:sid/mod-alerts                 (moderators; a 403 just means "no filter alerts for you")
 *   GET servers/:sid/join-requests              (KICK_MEMBERS: a 403 means "no join queue for you")
 * Reports are the gate: if they 403 the viewer has no inbox at all. Any error keeps the data already shown and
 * surfaces an inline Retry. Gateway pokes refetch (debounced); there is no timer.
 */
export type InboxPhase = 'loading' | 'ready' | 'error' | 'forbidden';

const status = (e: unknown): number | null => (e as { response?: { status?: number } })?.response?.status ?? null;
export const errMessage = (e: unknown, fallback: string): string =>
    (e as { response?: { data?: { message?: string } } })?.response?.data?.message ?? fallback;

const POKE_DEBOUNCE_MS = 300;

export function useModInboxData(serverId: string, token: string | null, wantDone: boolean) {
    const [reports, setReports] = useState<ReportRow[]>([]);
    const [alerts, setAlerts] = useState<ModAlertRow[]>([]);
    const [joins, setJoins] = useState<JoinRequestRow[]>([]);
    const [appeals, setAppeals] = useState<AppealRow[]>([]);
    const [appealsOn, setAppealsOn] = useState(false);
    const [doneReports, setDoneReports] = useState<ReportRow[]>([]);
    const [phase, setPhase] = useState<InboxPhase>('loading');
    const [doneLoaded, setDoneLoaded] = useState(false);
    const [caseTick, setCaseTick] = useState(0);
    const seq = useRef(0);
    const wantDoneRef = useRef(wantDone);
    useEffect(() => { wantDoneRef.current = wantDone; }, [wantDone]);

    useCaptureSessionAlerts(true);
    const session = useSessionAlerts(serverId);

    const load = useCallback(async (opts: { quiet?: boolean } = {}) => {
        if (!token) return;
        const mine = ++seq.current;
        const headers = { Authorization: `Bearer ${token}` };
        if (!opts.quiet) setPhase(p => (p === 'ready' ? p : 'loading'));
        try {
            const [rep, al, jn, , ap] = await Promise.all([
                axios.get(apiUrl`/servers/${serverId}/reports`, { headers, params: { status: 'open', limit: 100 } }),
                axios.get(apiUrl`/servers/${serverId}/mod-alerts`, { headers }).catch((e) => (status(e) === 403 || status(e) === 404 ? { data: { alerts: [] } } : Promise.reject(e))),
                axios.get(apiUrl`/servers/${serverId}/join-requests`, { headers }).catch((e) => (status(e) === 403 || status(e) === 404 ? { data: [] } : Promise.reject(e))),
                loadPersistedAlerts(serverId, token),
                // Appeals never fail the inbox: a 403 / 404 / 503 (not applied yet) just means "no appeals here".
                fetchAppeals(token, serverId, 'all'),
            ]);
            if (mine !== seq.current) return;
            setReports(Array.isArray(rep.data) ? rep.data : []);
            setAlerts(Array.isArray(al.data?.alerts) ? al.data.alerts : []);
            setJoins(Array.isArray(jn.data) ? jn.data : []);
            setAppeals(ap.ok ? ap.rows : []);
            setAppealsOn(ap.ok && ap.enabled);
            setPhase('ready');
        } catch (e) {
            if (mine !== seq.current) return;
            setPhase(status(e) === 403 ? 'forbidden' : 'error');
        }
    }, [serverId, token]);

    const loadDone = useCallback(async () => {
        if (!token) return;
        const headers = { Authorization: `Bearer ${token}` };
        try {
            const [a, b] = await Promise.all(['resolved', 'dismissed'].map(s =>
                axios.get(apiUrl`/servers/${serverId}/reports`, { headers, params: { status: s, limit: 50 } })));
            const rows: ReportRow[] = [...(Array.isArray(a.data) ? a.data : []), ...(Array.isArray(b.data) ? b.data : [])];
            setDoneReports(rows);
            setDoneLoaded(true);
        } catch { setDoneLoaded(true); }
    }, [serverId, token]);

    // A different server (or token) starts from scratch: clear what the last one left, then load.
    // eslint-disable-next-line react-hooks/set-state-in-effect -- reset-on-key-change, then the fetch below
    useEffect(() => { setReports([]); setAlerts([]); setJoins([]); setAppeals([]); setAppealsOn(false); setDoneReports([]); setDoneLoaded(false); setPhase('loading'); void load(); }, [load]);
    // eslint-disable-next-line react-hooks/set-state-in-effect -- loads Done once, the first time its filter is opened
    useEffect(() => { if (wantDone && !doneLoaded) void loadDone(); }, [wantDone, doneLoaded, loadDone]);

    useEffect(() => {
        let t: ReturnType<typeof setTimeout> | null = null;
        const poke = (ev: Event) => {
            const d = (ev as CustomEvent<{ server_id?: string }>).detail;
            if (d?.server_id !== serverId) return;
            if (ev.type === MOD_CASE_EVENT) setCaseTick(n => n + 1);
            if (ev.type === MOD_CASE_EVENT) return;
            if (t) clearTimeout(t);
            t = setTimeout(() => { t = null; void load({ quiet: true }); if (wantDoneRef.current) void loadDone(); }, POKE_DEBOUNCE_MS);
        };
        const names = [MOD_REPORT_EVENT, MOD_INBOX_EVENT, SAFETY_ALERT_EVENT, MOD_CASE_EVENT];
        for (const n of names) window.addEventListener(n, poke);
        return () => { if (t) clearTimeout(t); for (const n of names) window.removeEventListener(n, poke); };
    }, [serverId, load, loadDone]);

    // ── actions (the real endpoints) ──
    const patchReport = useCallback(async (id: string, body: { status?: 'open' | 'resolved' | 'dismissed'; claim?: boolean }) => {
        await axios.patch(apiUrl`/servers/${serverId}/reports/${id}`, body, { headers: { Authorization: `Bearer ${token}` } });
        if (body.status) announceInboxChanged(serverId);
        await load({ quiet: true });
        if (body.status && wantDoneRef.current) await loadDone();
        else if (body.status) setDoneLoaded(false);
    }, [serverId, token, load, loadDone]);

    const decideJoin = useCallback(async (id: string, decision: 'approve' | 'deny') => {
        await axios.post(apiUrl`/servers/${serverId}/join-requests/${id}/decide`, { decision }, { headers: { Authorization: `Bearer ${token}` } });
        announceInboxChanged(serverId);
        await load({ quiet: true });
    }, [serverId, token, load]);

    const decideAllJoins = useCallback(async (decision: 'approve' | 'deny', ids: string[]): Promise<number> => {
        const r = await axios.post(apiUrl`/servers/${serverId}/join-requests/decide`, { decision, ids: ids.slice(0, 100) }, { headers: { Authorization: `Bearer ${token}` } });
        announceInboxChanged(serverId);
        await load({ quiet: true });
        return typeof r.data?.decided === 'number' ? r.data.decided : ids.length;
    }, [serverId, token, load]);

    /** Close a safety alert: the stored row (when there is one) for every moderator, then this device's copy. */
    const dismissAlert = useCallback(async (a: SessionAlert) => {
        if (!token) return;
        await dismissPersistedAlert(serverId, token, a);
        announceInboxChanged(serverId);
    }, [serverId, token]);

    /** Close a filter alert for every moderator, then refresh the list. */
    const dismissFilter = useCallback(async (id: string) => {
        if (!token) return;
        await dismissFilterAlert(serverId, token, id);
        announceInboxChanged(serverId);
        await load({ quiet: true });
    }, [serverId, token, load]);

    /** After a batch of changes made without a reload each (bulk Delete, Undo): one quiet reload, and Done when it is showing. */
    const refresh = useCallback(async () => {
        await load({ quiet: true });
        if (wantDoneRef.current) await loadDone(); else setDoneLoaded(false);
    }, [load, loadDone]);

    return useMemo(() => ({
        phase, reports, alerts, joins, appeals, appealsOn, doneReports, doneLoaded, session, caseTick,
        reload: () => load(), refresh, patchReport, decideJoin, decideAllJoins, dismissAlert, dismissFilter,
    }), [phase, reports, alerts, joins, appeals, appealsOn, doneReports, doneLoaded, session, caseTick, load, refresh, patchReport, decideJoin, decideAllJoins, dismissAlert, dismissFilter]);
}
