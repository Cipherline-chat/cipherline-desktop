/**
 * One server's boost picture (GET /servers/:id/boosts), and this account's (GET /boosts/me). Refetched when
 * useRealtime re-emits the `server:boosts_changed` push as a window event. An API without boosts (404) or an account
 * they are not open to reads as null / `enabled: false`. That may hide a count or a badge, never a way to boost:
 * "Boost server" is always offered (owner rule 2026-12-28), and the dialog says what is wrong if it cannot load.
 */
import { useCallback, useEffect, useState } from 'react';
import axios from 'axios';
import type { MyBoosts, ServerBoosts } from '@cipherline/shared';
import { API_BASE } from '../constants';
import { apiUrl } from '../utils/apiPath';

export const SERVER_BOOSTS_WINDOW_EVENT = 'cipherline:server-boosts-changed';
export const BOOSTS_BUY_URL = 'https://cipherline.chat/account?boosts=1';

const auth = (token: string) => ({ headers: { Authorization: `Bearer ${token}` } });

function useFetched<T>(url: string | null, token: string | null, matches: (changedServerId: string | null) => boolean) {
    const [data, setData] = useState<{ url: string; value: T | null; failed?: boolean } | null>(null);
    const [tick, setTick] = useState(0);
    const reload = useCallback(() => setTick(n => n + 1), []);
    useEffect(() => {
        if (!url || !token) return;
        let gone = false;
        axios.get<T>(url, auth(token))
            .then(r => { if (!gone) setData({ url, value: r.data }); })
            .catch(() => { if (!gone) setData(d => (d?.url === url && d.value ? d : { url, value: null, failed: true })); });
        return () => { gone = true; };
    }, [url, token, tick]);
    useEffect(() => {
        const on = (e: Event) => {
            const id = (e as CustomEvent).detail?.server_id;
            if (matches(typeof id === 'string' ? id : null)) reload();
        };
        window.addEventListener(SERVER_BOOSTS_WINDOW_EVENT, on);
        return () => window.removeEventListener(SERVER_BOOSTS_WINDOW_EVENT, on);
    }, [matches, reload]);
    return { data: data && data.url === url ? data.value : null, failed: !!data?.failed && data.url === url, reload };
}

export function useServerBoosts(serverId: string | null | undefined, token: string | null) {
    const matches = useCallback((id: string | null) => id === serverId, [serverId]);
    return useFetched<ServerBoosts>(serverId ? apiUrl`/servers/${serverId}/boosts` : null, token, matches);
}

const anyServer = () => true;
export function useMyBoosts(token: string | null) {
    return useFetched<MyBoosts>(`${API_BASE}/boosts/me`, token, anyServer);
}

/** Put one boost on this server, for good. Returns the new picture. */
export async function addBoost(serverId: string, token: string): Promise<ServerBoosts> {
    const res = await axios.post<ServerBoosts>(apiUrl`/servers/${serverId}/boosts`, { count: 1 }, auth(token));
    window.dispatchEvent(new CustomEvent(SERVER_BOOSTS_WINDOW_EVENT, { detail: { server_id: serverId } }));
    return res.data;
}

/** Cancel one of my boosts here (it stays until the month ends), or keep a cancelled one. */
export async function changeBoost(serverId: string, token: string, action: 'cancel' | 'keep'): Promise<ServerBoosts> {
    const url = apiUrl`/servers/${serverId}/boosts`;
    const res = action === 'cancel'
        ? await axios.delete<ServerBoosts>(url, { ...auth(token), data: { count: 1 } })
        : await axios.post<ServerBoosts>(apiUrl`/servers/${serverId}/boosts/keep`, { count: 1 }, auth(token));
    window.dispatchEvent(new CustomEvent(SERVER_BOOSTS_WINDOW_EVENT, { detail: { server_id: serverId } }));
    return res.data;
}
