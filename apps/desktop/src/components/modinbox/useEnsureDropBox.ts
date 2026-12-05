import { useEffect } from 'react';
import axios from 'axios';
import { apiUrl } from '../../utils/apiPath';
import { SAFETY_CHANGED_EVENT } from '../../utils/safety';
import { createEnsureGate } from '../../utils/modAppeals/ensureOnLoad';
import { readyFor } from './useDropBox';

const gate = createEnsureGate();
export const RETRY_NOT_READY_MS = 8_000;

/**
 * Mounted once for the open server (Dashboard). For a moderator, when the server takes appeals, make the private appeal box exist now rather
 * than on the first Mod inbox open. Runs on load and again when the server's safety settings change (that is how "appeals just turned on"
 * reaches every moderator's client). Quiet: no UI; a failure retries once, then the Mod inbox and the Appeals switch still do it.
 */
export function useEnsureDropBox(serverId: string | null, token: string | null, canModerate: boolean): void {
    useEffect(() => {
        if (!serverId || !token || !canModerate) return;
        let alive = true;
        let timer: ReturnType<typeof setTimeout> | undefined;
        const deps = {
            appealsOn: async () => {
                const r = await axios.get(apiUrl`/servers/${serverId}/mod-settings`, { headers: { Authorization: `Bearer ${token}` } });
                return r.data?.appeals === true;
            },
            ready: () => readyFor(serverId, token, false),
        };
        const go = (again: boolean) => {
            void gate.run(serverId, deps).then((o) => {
                if (alive && again && o === 'not_ready') timer = setTimeout(() => go(false), RETRY_NOT_READY_MS);
            });
        };
        go(true);
        const onChanged = (ev: Event) => {
            const d = (ev as CustomEvent<{ server_id?: string }>).detail;
            if (d?.server_id && d.server_id !== serverId) return;
            gate.invalidate(serverId);
            go(true);
        };
        window.addEventListener(SAFETY_CHANGED_EVENT, onChanged);
        return () => { alive = false; if (timer) clearTimeout(timer); window.removeEventListener(SAFETY_CHANGED_EVENT, onChanged); };
    }, [serverId, token, canModerate]);
}
