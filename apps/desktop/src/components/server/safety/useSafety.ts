import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import axios from 'axios';
import { apiUrl } from '../../../utils/apiPath';
import { inServerOrder, type OrderableCategory, type OrderableChannel } from '../../../utils/channelPickerOrder';
import { MOD_INBOX_EVENT, MOD_CASE_EVENT } from '../../../utils/modEvents';
import { LOCKDOWN_EVENT, SAFETY_ALERT_EVENT, SAFETY_CHANGED_EVENT, type SafetyView } from '../../../utils/safety';
import type { AttentionBody } from './safetyLogic';
import * as i18n from '../../../i18n';

/**
 * The Safety screens' data: `GET safety` (the manager view) or, for a moderator who gets 403, `GET safety/status` (the reduced
 * view), plus `GET needs-attention`. Re-read when a gateway poke says something changed (never polled). Every save keeps what the
 * SERVER answered: `put` swaps the view for the response and returns the server's own error sentence on failure.
 *
 * Contract: docs/plans/mod-phase2-api.md, mod-phase25-api.md, mod-automations-api.md section 8.
 */
export type SafetyMode = 'loading' | 'full' | 'limited' | 'error';

export interface PutResult { ok: boolean; error: string | null; view?: SafetyView }

export const errText = (e: unknown, fallback: string): string => {
    const r = (e as { response?: { status?: number; data?: { message?: string | string[]; code?: string; errors?: string[] } } })?.response;
    const d = r?.data;
    if (d?.code === 'OWNER_ONLY') return i18n.t('Only the server owner can turn rogue-moderator protection down.');
    if (d?.code === 'MIGRATION_PENDING') return i18n.t('Safety is not switched on for this server yet. Try again later.');
    if (r?.status === 429) return i18n.t('Slow down a moment, then try again.');
    if (r?.status === 403) return d?.message && typeof d.message === 'string' ? d.message : i18n.t('You do not have permission to change this.');
    if (Array.isArray(d?.errors) && d!.errors!.length) return d!.errors!.join(' ');
    if (Array.isArray(d?.message) && d!.message.length) return d!.message.join(' ');
    return typeof d?.message === 'string' ? d.message : fallback;
};

export function useSafety(serverId: string, token: string | null) {
    const [view, setView] = useState<SafetyView | null>(null);
    const [mode, setMode] = useState<SafetyMode>('loading');
    const [limited, setLimited] = useState<{ active: boolean; until: string | null }>({ active: false, until: null });
    const [attention, setAttention] = useState<AttentionBody | null>(null);
    const [attentionError, setAttentionError] = useState(false);
    const [saving, setSaving] = useState(false);
    const [saveError, setSaveError] = useState<string | null>(null);
    const savingRef = useRef(false);
    const seq = useRef(0);
    const auth = useMemo(() => ({ headers: { Authorization: `Bearer ${token}` } }), [token]);

    const loadAttention = useCallback(async () => {
        if (!token) return;
        try {
            const r = await axios.get(apiUrl`/servers/${serverId}/needs-attention`, auth);
            setAttention(r.data && typeof r.data === 'object' ? r.data as AttentionBody : null); setAttentionError(false);
        } catch (e) {
            const status = (e as { response?: { status?: number } })?.response?.status;
            if (status === 403) { setAttention(null); setAttentionError(false); } else setAttentionError(true);
        }
    }, [serverId, token, auth]);

    const load = useCallback(async () => {
        if (!token) return;
        const mine = ++seq.current;
        try {
            const res = await axios.get(apiUrl`/servers/${serverId}/safety`, auth);
            if (mine !== seq.current) return;
            setView(res.data as SafetyView); setMode('full');
        } catch (e) {
            if (mine !== seq.current) return;
            const status = (e as { response?: { status?: number } })?.response?.status;
            if (status === 403) {
                try {
                    const st = await axios.get(apiUrl`/servers/${serverId}/safety/status`, auth);
                    if (mine !== seq.current) return;
                    setLimited(st.data?.lockdown ?? { active: false, until: null }); setMode('limited');
                } catch { if (mine === seq.current) setMode(v => (v === 'loading' ? 'error' : v)); }
            } else setMode(v => (v === 'full' ? v : 'error')); // keep what is already on screen; Retry shows only on a cold failure
        }
    }, [serverId, token, auth]);

    const reload = useCallback(() => { void load(); void loadAttention(); }, [load, loadAttention]);
    const retry = useCallback(() => { setMode('loading'); reload(); }, [reload]);

    // eslint-disable-next-line react-hooks/set-state-in-effect -- a different server: drop the previous one's data, then read this one
    useEffect(() => { setView(null); setMode('loading'); setAttention(null); reload(); }, [reload]);

    // Live: lockdown on/off, safety changed elsewhere, a new item for the inbox. Debounced so a raid costs one read.
    useEffect(() => {
        let t: ReturnType<typeof setTimeout> | null = null;
        const poke = (ev: Event) => {
            const d = (ev as CustomEvent<{ server_id?: string }>).detail;
            if (d?.server_id !== serverId) return;
            if (t) clearTimeout(t);
            t = setTimeout(() => { t = null; reload(); }, 400);
        };
        const names = [LOCKDOWN_EVENT, SAFETY_CHANGED_EVENT, SAFETY_ALERT_EVENT, MOD_INBOX_EVENT, MOD_CASE_EVENT];
        for (const n of names) window.addEventListener(n, poke);
        return () => { if (t) clearTimeout(t); for (const n of names) window.removeEventListener(n, poke); };
    }, [serverId, reload]);

    /** One save. Shows nothing itself: the caller decides the toast. Keeps the server's answer as the new view. */
    const put = useCallback(async (body: Record<string, unknown>): Promise<PutResult> => {
        if (!token || savingRef.current) return { ok: false, error: null };
        savingRef.current = true; setSaving(true); setSaveError(null);
        try {
            const res = await axios.put(apiUrl`/servers/${serverId}/safety`, body, auth);
            const v = res.data as SafetyView;
            setView(v);
            void loadAttention();
            return { ok: true, error: null, view: v };
        } catch (e) {
            const error = errText(e, i18n.t('Could not save that.'));
            setSaveError(error);
            void load(); // re-read so the screen shows what the server really holds
            return { ok: false, error };
        } finally { savingRef.current = false; setSaving(false); }
    }, [serverId, token, auth, load, loadAttention]);

    return { view, setView, mode, limited, attention, attentionError, saving, saveError, clearError: () => setSaveError(null), put, reload, retry, auth };
}

/** The server's text channels (the trap channel picker). Failure is inline with a Retry; the list already read stays. */
export function useTextChannels(serverId: string, token: string | null, enabled = true) {
    const [channels, setChannels] = useState<Array<{ channel_id: string; name: string }> | null>(null);
    const [error, setError] = useState(false);
    const auth = useMemo(() => ({ headers: { Authorization: `Bearer ${token}` } }), [token]);
    const load = useCallback(async () => {
        if (!token || !enabled) return;
        try {
            const [r, k] = await Promise.all([axios.get(apiUrl`/servers/${serverId}/channels`, auth), axios.get(apiUrl`/servers/${serverId}/categories`, auth).catch(() => null)]);
            // In the order the server's channel list shows them (a missing category list only loses the grouping).
            const rows = inServerOrder(Array.isArray(r.data) ? r.data as Array<{ channel_id: string; name: string; kind: string } & OrderableChannel> : [],
                k && Array.isArray(k.data) ? k.data as OrderableCategory[] : null);
            setChannels(rows.filter(c => c.kind === 'text').map(c => ({ channel_id: c.channel_id, name: c.name }))); setError(false);
        } catch { setError(true); }
    }, [serverId, token, auth, enabled]);
    // eslint-disable-next-line react-hooks/set-state-in-effect -- read on mount / server change
    useEffect(() => { void load(); }, [load]);
    return { channels, error, reload: load };
}
