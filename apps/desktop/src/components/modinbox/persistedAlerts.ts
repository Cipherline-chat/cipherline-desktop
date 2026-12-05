import axios from 'axios';
import { apiUrl } from '../../utils/apiPath';
import { alertFromRow, type PersistedAlertRow, type SessionAlert } from './modInboxModel';
import { dismissSessionAlert, syncPersistedAlerts } from './modInboxSessionStore';

/**
 * The persisted half of the safety alerts (`server_safety_alerts`, docs/plans/mod-ux-build3a-api.md): fetched into the same store the live
 * pokes fill, so the Mod inbox is the same list before and after a reload. A 403 / 404 (not a moderator, or an API without the route)
 * leaves the live alerts exactly as they are. Ids, codes and numbers only: there is no message text in any of it.
 */
const status = (e: unknown): number | null => (e as { response?: { status?: number } })?.response?.status ?? null;

export async function loadPersistedAlerts(serverId: string, token: string): Promise<boolean> {
    try {
        const r = await axios.get(apiUrl`/servers/${serverId}/safety-alerts`, { headers: { Authorization: `Bearer ${token}` }, params: { status: 'open' } });
        const rows: PersistedAlertRow[] = Array.isArray(r.data?.alerts) ? r.data.alerts : [];
        const fresh = rows.map(x => alertFromRow(serverId, x)).filter((a): a is SessionAlert => a !== null);
        syncPersistedAlerts(serverId, fresh);
        return true;
    } catch (e) {
        if (status(e) === 403 || status(e) === 404) return false;
        return false; // a failed read keeps what is on screen; the next poke tries again
    }
}

/** Mark one stored alert done (every moderator's inbox drops it), then forget it here. Throws the request's error so the caller can say so. */
export async function dismissPersistedAlert(serverId: string, token: string, alert: SessionAlert): Promise<void> {
    if (alert.rowId) await axios.post(apiUrl`/servers/${serverId}/safety-alerts/${alert.rowId}/dismiss`, {}, { headers: { Authorization: `Bearer ${token}` } });
    dismissSessionAlert(serverId, alert.id);
}

/** Close one filter alert (a member's app hid a message under a rule). */
export async function dismissFilterAlert(serverId: string, token: string, alertId: string): Promise<void> {
    await axios.post(apiUrl`/servers/${serverId}/mod-alerts/${alertId}/dismiss`, {}, { headers: { Authorization: `Bearer ${token}` } });
}
