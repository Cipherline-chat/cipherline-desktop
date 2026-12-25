/**
 * The state of "Update apps automatically" for one server (contract §29), shared by the Apps page and App settings.
 * It reads again when another admin changes it, when an app updates and when the window gets the focus. A change shows at
 * once and goes back if saving fails.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { miniappsApi, MiniappsApiError, type AppUpdateMode, type AppUpdatesView } from '../api';
import { onAppUpdatesChanged, onInstallChanged } from '../runtime/wsBus';

export interface AppUpdates {
    /** null while loading, or when this server or account has no such setting (`unavailable`). */
    view: AppUpdatesView | null;
    unavailable: boolean;
    loadFailed: boolean;
    saving: boolean;
    saveFailed: boolean;
    reload: () => void;
    setServer: (on: boolean) => Promise<boolean>;
    setMode: (installId: string, mode: AppUpdateMode) => Promise<boolean>;
}

/** An older API, the SQL not applied yet, or a manager of one app only: nothing to show. */
const isAbsent = (e: unknown) => e instanceof MiniappsApiError && (e.status === 404 || e.status === 403 || e.code === 'MIGRATION_PENDING');

export function useAppUpdates(token: string | null, serverId: string, onUpdated?: () => void): AppUpdates {
    const [view, setView] = useState<AppUpdatesView | null>(null);
    const [unavailable, setUnavailable] = useState(false);
    const [loadFailed, setLoadFailed] = useState(false);
    const [saving, setSaving] = useState(false);
    const [saveFailed, setSaveFailed] = useState(false);
    /** Only the newest read may land, and none while a change is on its way. */
    const seq = useRef(0);
    const busy = useRef(false);
    const updated = useRef(onUpdated);
    useEffect(() => { updated.current = onUpdated; });
    // Another server: start over (during render, so the old server's switch is never drawn for the new one).
    const [shownFor, setShownFor] = useState(serverId);
    if (shownFor !== serverId) { setShownFor(serverId); setView(null); setUnavailable(false); setLoadFailed(false); setSaveFailed(false); }

    const reload = useCallback(() => {
        if (!token || busy.current) return;
        const mine = ++seq.current;
        miniappsApi.appsUpdates(token, serverId)
            .then(v => { if (mine === seq.current) { setView(v); setLoadFailed(false); setUnavailable(false); } })
            .catch(e => { if (mine !== seq.current) return; if (isAbsent(e)) { setUnavailable(true); setView(null); } else setLoadFailed(true); });
    }, [token, serverId]);

    useEffect(() => {
        const reads = seq;
        reload();
        let timer = 0;
        const later = () => { window.clearTimeout(timer); timer = window.setTimeout(() => { reload(); updated.current?.(); }, 400); };
        const offA = onAppUpdatesChanged(id => { if (id === serverId) later(); });
        const offB = onInstallChanged(later);
        window.addEventListener('focus', reload);
        return () => { reads.current++; window.clearTimeout(timer); offA(); offB(); window.removeEventListener('focus', reload); };
    }, [serverId, reload]);

    const change = useCallback(async (optimistic: (v: AppUpdatesView) => AppUpdatesView, send: () => Promise<unknown>) => {
        if (busy.current) return false;
        busy.current = true; seq.current++;
        setSaving(true); setSaveFailed(false);
        let before: AppUpdatesView | null = null;
        setView(v => { before = v; return v ? optimistic(v) : v; });
        let ok = true;
        try { await send(); }
        catch { ok = false; setView(before); setSaveFailed(true); }
        busy.current = false; setSaving(false);
        if (ok) { reload(); updated.current?.(); }
        return ok;
    }, [reload]);

    const setServer = useCallback((on: boolean) => change(
        v => ({ ...v, auto_update: on }), () => miniappsApi.setAppsUpdates(token!, serverId, on)), [change, token, serverId]);
    const setMode = useCallback((installId: string, mode: AppUpdateMode) => change(
        v => ({ ...v, apps: v.apps.map(a => (a.install_id === installId ? { ...a, mode } : a)) }),
        () => miniappsApi.setUpdateMode(token!, installId, mode)), [change, token]);

    return { view, unavailable, loadFailed, saving, saveFailed, reload, setServer, setMode };
}
