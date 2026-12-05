import { useCallback, useEffect, useState } from 'react';
import axios from 'axios';
import { apiUrl } from '../../../utils/apiPath';
import { MOD_CASE_EVENT } from '../../../utils/modEvents';
import { historyFromCases, type HistoryItem, type ModCase } from './moderateModel';

/**
 * A member's moderation history (`GET servers/:sid/members/:uid/cases` -> `{ pending_migration, cases, next_before, open_warns }`),
 * for the Moderate dialog's history column and the Mod inbox detail. Needs any case-viewer permission.
 *
 * 'unavailable' is only for a 403 (`reason: 'forbidden'`) and for `pending_migration: true` (`reason: 'pending'`: the server's SQL
 * is not applied yet). Everything else that fails is 'error' with a retry. It refetches on a `server:case` poke for the server.
 * (The 4th argument is kept for old call sites; the audit-log fallback it used to gate is gone.)
 */
export type HistoryPhase = 'loading' | 'ready' | 'unavailable' | 'error';
export type HistoryUnavailable = 'forbidden' | 'pending' | null;

const status = (e: unknown): number | null => (e as { response?: { status?: number } })?.response?.status ?? null;

export function useModHistory(serverId: string, memberId: string, token: string | null, _legacyCanViewAudit?: boolean) {
    const [phase, setPhase] = useState<HistoryPhase>('loading');
    const [items, setItems] = useState<HistoryItem[]>([]);
    const [cases, setCases] = useState<ModCase[]>([]);
    const [openWarns, setOpenWarns] = useState(0);
    const [more, setMore] = useState(false);
    const [reason, setReason] = useState<HistoryUnavailable>(null);
    const [nonce, setNonce] = useState(0);

    useEffect(() => {
        const h = (ev: Event) => {
            const d = (ev as CustomEvent<{ server_id?: string }>).detail;
            if (d?.server_id === serverId) setNonce(n => n + 1);
        };
        window.addEventListener(MOD_CASE_EVENT, h);
        return () => window.removeEventListener(MOD_CASE_EVENT, h);
    }, [serverId]);

    useEffect(() => {
        if (!token) return;
        const ctl = new AbortController();
        (async () => {
            setPhase(p => (p === 'ready' ? p : 'loading'));
            try {
                const r = await axios.get(apiUrl`/servers/${serverId}/members/${memberId}/cases`, { headers: { Authorization: `Bearer ${token}` }, signal: ctl.signal, params: { limit: 25 } });
                const d = (r.data ?? {}) as { pending_migration?: boolean; cases?: ModCase[]; next_before?: number | null; open_warns?: number };
                if (d.pending_migration) { setItems([]); setCases([]); setOpenWarns(0); setReason('pending'); setPhase('unavailable'); return; }
                const rows = Array.isArray(d.cases) ? d.cases : [];
                setCases(rows);
                setItems(historyFromCases(rows));
                setOpenWarns(typeof d.open_warns === 'number' ? d.open_warns : 0);
                setMore(d.next_before != null);
                setReason(null);
                setPhase('ready');
            } catch (e) {
                if (axios.isCancel(e)) return;
                if (status(e) === 403) { setReason('forbidden'); setPhase('unavailable'); return; }
                setPhase('error');
            }
        })();
        return () => ctl.abort();
    }, [serverId, memberId, token, nonce]);

    const retry = useCallback(() => setNonce(n => n + 1), []);
    return { phase, items, cases, openWarns, more, unavailable: reason, retry };
}
