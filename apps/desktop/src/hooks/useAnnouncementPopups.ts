/**
 * useAnnouncementPopups — the admin pop-ups that apply to this account.
 *
 * Same fetch triggers as useAnnouncements (the banners), deliberately no timer:
 * boot / token change, every WS reconnect after the first, and the content-free
 * `announcements:changed` push (one nudge covers banners and pop-ups). Silent
 * on failure: a pop-up is never worth degrading startup for.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { apiUrl } from '../utils/apiPath';
import axios from 'axios';
import { API_BASE } from '../constants';
import { subscribeToAnnouncementsChanged } from './useAnnouncements';
import { parsePopups, type PopupView } from '../utils/announcementPopups';

export function useAnnouncementPopups(token: string | null, wsConnectCount: number): PopupView[] {
    const [popups, setPopups] = useState<PopupView[]>([]);
    const inFlight = useRef(false);
    const prevWs = useRef(0);

    const fetchPopups = useCallback(async () => {
        if (!token || inFlight.current) return;
        inFlight.current = true;
        try {
            const res = await axios.get(`${API_BASE}/announcements/popups`, {
                headers: { Authorization: `Bearer ${token}` },
                timeout: 10_000,
            });
            setPopups(parsePopups(res.data));
        } catch {
            // Silent by design; keep what we had.
        } finally {
            inFlight.current = false;
        }
    }, [token]);

    useEffect(() => {
        if (!token) { setPopups([]); return; }
        void fetchPopups();
    }, [token, fetchPopups]);

    useEffect(() => {
        if (wsConnectCount === 0) return;
        if (prevWs.current === 0) { prevWs.current = wsConnectCount; return; }
        prevWs.current = wsConnectCount;
        void fetchPopups();
    }, [wsConnectCount, fetchPopups]);

    useEffect(() => subscribeToAnnouncementsChanged(() => void fetchPopups()), [fetchPopups]);

    return popups;
}

/** Tell the server this account closed the pop-up (so no other device shows it). Best effort. */
export async function postPopupSeen(token: string, id: string): Promise<void> {
    try {
        await axios.post(apiUrl`/announcements/popups/${id}/seen`, {}, {
            headers: { Authorization: `Bearer ${token}` },
            timeout: 10_000,
        });
    } catch { /* the local closed list still holds on this device */ }
}

/** The pop-up's picture as a blob: URL (fetched with the account's token), or null. */
export async function fetchPopupImage(token: string, id: string): Promise<string | null> {
    try {
        const res = await axios.get(apiUrl`/announcements/popups/${id}/image`, {
            headers: { Authorization: `Bearer ${token}` },
            responseType: 'blob',
            timeout: 15_000,
        });
        const blob = res.data as Blob;
        if (!(blob instanceof Blob) || !/^image\/(png|jpeg|webp|gif)$/.test(blob.type)) return null;
        return URL.createObjectURL(blob);
    } catch {
        return null;
    }
}
