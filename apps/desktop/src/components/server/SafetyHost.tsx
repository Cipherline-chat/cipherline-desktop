import { useCallback, useEffect, useState } from 'react';
import axios from 'axios';
import { memberStateStore, setLockdown } from '../../utils/modState/memberStateStore';
import { parseWaiting, waitingStore } from '../../utils/modState/waitingStore';
import { useToast } from '../../contexts/ToastContext';
import { apiUrl } from '../../utils/apiPath';
import {
    JOIN_DECISION_EVENT, LOCKDOWN_EVENT, SAFETY_ALERT_EVENT, alertText,
    type JoinDecisionDetail, type LockdownDetail, type SafetyAlertDetail,
} from '../../utils/safety';
import { mergeLockdownEvent, parseLockdownDetail, setLockdownActive, setLockdownDetail } from './lockdown/lockdownModStore';

/**
 * The always-mounted listener for Phase 2 safety events, rendered once by Dashboard.
 *
 *  - LOCKDOWN: whether the server you are looking at is in lockdown. Fetched when you open a server (one cheap GET
 *    answered to ANY member) and kept live by `server:lockdown`; published to the member-state store, and ChatPane draws
 *    the calm full-width banner (Wait tone, never red) from there.
 *  - WAITING FOR APPROVAL: joins a moderator has not decided yet, restored after a restart
 *    (GET join-requests/mine) into utils/modState/waitingStore (the join dialog adds a new one the moment it is
 *    queued) and kept live by `server:join_decision`. The rail's dashed tile is the ONLY on-screen sign: the pill
 *    that used to float at the top of the window is gone (owner 2026-12-02: "it being in the server rail is
 *    enough"). Approved: the server list reloads and a toast says so. Declined: a toast says so.
 *  - MODERATOR POKES: raid detected / lockdown started / someone waiting, from `server:safety_alert`
 *    (sent only to people who can act on it), as a toast.
 *
 * UX only. The server decides everything; a stale banner is corrected by the next event or open.
 */
export function SafetyHost({ token, serverId, serverName, onServersChanged }: {
    token: string | null;
    serverId: string | null;
    serverName?: string | null;
    onServersChanged: () => void;
}) {
    const toast = useToast();
    const [lock, setLock] = useState<{ serverId: string; until: string | null } | null>(null);
    // Bumped by `server:lockdown` for the viewed server, so the status (which parts, who started it) is read again.
    const [lockRev, setLockRev] = useState(0);

    // Lockdown status of the server being viewed. Also publishes the detail (parts; for moderators who / when / can lift) to the chat strip.
    useEffect(() => {
        if (!token || !serverId) { setLock(null); return; }
        let live = true;
        axios.get(apiUrl`/servers/${serverId}/safety/status`, { headers: { Authorization: `Bearer ${token}` } })
            .then(r => {
                if (!live) return;
                const on = r.data?.lockdown?.active === true;
                setLock(on ? { serverId, until: r.data.lockdown.until ?? null } : null);
                setLockdownDetail(serverId, parseLockdownDetail(r.data?.lockdown));
                setLockdownActive(serverId, on ? (r.data.lockdown.until ? Date.parse(r.data.lockdown.until) : null) : false);
            })
            .catch(() => { if (live) setLock(null); });
        return () => { live = false; };
    }, [token, serverId]);

    // After a `server:lockdown` that turned one on (or changed its parts), re-read ONLY the detail (which parts, who, when): the event
    // itself is the fresher truth for on / off and the end time, so a slower GET must not overwrite those.
    useEffect(() => {
        if (!lockRev || !token || !serverId) return;
        let live = true;
        axios.get(apiUrl`/servers/${serverId}/safety/status`, { headers: { Authorization: `Bearer ${token}` } })
            .then(r => { if (live) setLockdownDetail(serverId, parseLockdownDetail(r.data?.lockdown)); })
            .catch(() => undefined);
        return () => { live = false; };
    }, [lockRev, token, serverId]);

    useEffect(() => {
        const h = (ev: Event) => {
            const d = (ev as CustomEvent<LockdownDetail>).detail;
            if (!d) return;
            if (d.active && d.server_id === serverId) setLockRev(n => n + 1);
            if (!d.active) setLockdownDetail(d.server_id, null);
            // The event is the fresher truth: the red rail ring (any server) and "only staff can chat" / the lockdown slow mode at once,
            // so the message box shows the reason BEFORE the member presses send (the GET above only refills the moderator fields).
            else mergeLockdownEvent(d.server_id, { scope: d.scope, staff_only: d.staff_only, slowmode_seconds: d.slowmode_seconds });
            setLockdownActive(d.server_id, d.active ? (d.until ? Date.parse(d.until) : null) : false);
            setLock(cur => (d.active ? (d.server_id === serverId ? { serverId: d.server_id, until: d.until } : cur) : (cur?.serverId === d.server_id ? null : cur)));
        };
        window.addEventListener(LOCKDOWN_EVENT, h);
        return () => window.removeEventListener(LOCKDOWN_EVENT, h);
    }, [serverId]);

    // My own waiting requests.
    const loadWaiting = useCallback(async () => {
        if (!token) return;
        try {
            const r = await axios.get(apiUrl`/join-requests/mine`, { headers: { Authorization: `Bearer ${token}` } });
            waitingStore.set(parseWaiting(r.data)); // the rail's dashed tile, the waiting-room page and the join dialog read this
        } catch { /* best effort: the invite prompt already showed the waiting screen */ }
    }, [token]);
    useEffect(() => { void loadWaiting(); }, [loadWaiting]);

    useEffect(() => {
        const h = (ev: Event) => {
            const d = (ev as CustomEvent<JoinDecisionDetail>).detail;
            if (!d) return;
            const name = waitingStore.get().find(w => w.id === d.request_id)?.serverName;
            waitingStore.remove(d.request_id);
            if (d.decision === 'approved') {
                toast.push({ kind: 'success', message: `You are in${name ? `: ${name}` : ''}.` });
                onServersChanged();
            } else toast.push({ kind: 'error', message: `Your request to join${name ? ` ${name}` : ''} was declined.` });
        };
        window.addEventListener(JOIN_DECISION_EVENT, h);
        return () => window.removeEventListener(JOIN_DECISION_EVENT, h);
    }, [toast, onServersChanged]);

    // Moderator pokes -> a toast.
    useEffect(() => {
        const h = (ev: Event) => {
            const d = (ev as CustomEvent<SafetyAlertDetail & { action?: string; blocked?: boolean }>).detail;
            if (!d) return;
            if (d.kind === 'antinuke') {
                toast.push({ kind: 'error', message: `A moderator went over a safety limit${d.action ? ` (${d.action.replace('_', ' ')})` : ''}. Check Server Settings, then Safety.` });
                return;
            }
            if (d.kind === 'settings_changed') return; // silent: the open Safety page refetches
            if (d.kind === 'raid_detected') return; // LockdownDialogHost shows the raid card ("Open Mod mode" / "Lock down")
            // A lockdown starting is news for the moderators, not a failure: never the red error look (the red bar says the rest).
            const kind = d.kind === 'join_request' ? 'info' : d.kind === 'lockdown_started' ? 'warning' : 'error';
            toast.push({ kind, message: alertText(d, d.server_id === serverId ? serverName ?? undefined : undefined) });
        };
        window.addEventListener(SAFETY_ALERT_EVENT, h);
        return () => window.removeEventListener(SAFETY_ALERT_EVENT, h);
    }, [serverId, serverName, toast]);

    // The lockdown banner is a full-width strip at the top of the chat (ChatPane renders it from the member-state store, Wait tone).
    useEffect(() => {
        if (lock) memberStateStore.update(s => setLockdown(s, lock.serverId, lock.until ? Date.parse(lock.until) : null));
        return () => { if (lock) memberStateStore.update(s => setLockdown(s, lock.serverId, undefined)); };
    }, [lock]);

    return null;
}
