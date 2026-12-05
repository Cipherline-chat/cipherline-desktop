import { useCallback, useEffect, useState } from 'react';
import { fetchAutomodStatus, onAutomodServersChanged, syncAutomodHere } from '../../../utils/rules/automodVerifierHost';
import { AUTOMOD_PENDING_EVENT } from '../../../utils/rules/rulesEvents';
import { automodSettingsOf, type AutomodSettingsView, type AutomodStatusView } from './automodCardModel';

/**
 * `useAutomodStatus` reads `GET servers/:sid/automod/verifier` (moderators only: a 403, or a server without the automod tables, hides every
 * automod surface) and keeps this device's opt-in list in line with the server's row.
 */
export function useAutomodStatus(serverId: string, token: string | null) {
    const [status, setStatus] = useState<(AutomodStatusView & { settings: AutomodSettingsView }) | null>(null);
    const load = useCallback(async () => {
        if (!token) { setStatus(null); return; }
        try {
            const s = await fetchAutomodStatus(serverId);
            if (!s || s.available !== true) { setStatus(null); return; }
            syncAutomodHere(serverId, s.enabled_here === true);
            setStatus({
                available: true, enabled_here: s.enabled_here === true,
                my_devices: Number(s.my_devices) || 0, verifier_devices: Number(s.verifier_devices) || 0, waiting: Number(s.waiting) || 0,
                settings: automodSettingsOf(s.settings),
            });
        } catch { setStatus(null); }
    }, [serverId, token]);
    useEffect(() => {
        // eslint-disable-next-line react-hooks/set-state-in-effect -- read once per server, then on every automod change
        void load();
        const onPending = (e: Event) => { if ((e as CustomEvent<{ server_id?: string }>).detail?.server_id === serverId) void load(); };
        window.addEventListener(AUTOMOD_PENDING_EVENT, onPending);
        const off = onAutomodServersChanged(() => void load());
        return () => { window.removeEventListener(AUTOMOD_PENDING_EVENT, onPending); off(); };
    }, [load, serverId]);
    return { status, reload: load };
}

