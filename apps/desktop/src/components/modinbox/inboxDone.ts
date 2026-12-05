import axios from 'axios';
import { apiUrl } from '../../utils/apiPath';
import { dismissFilterAlert, dismissPersistedAlert } from './persistedAlerts';
import type { InboxItem } from './modInboxModel';

/**
 * Delete (= Done) without a list reload, for a bulk Delete and its Undo, with the endpoints Done / Dismiss already uses
 * (INBOX-EMAIL-SPEC rule 2). The caller paces them (modInboxRows.runPaced) and reloads once at the end.
 *   report        PATCH servers/:sid/reports/:id  { status: 'dismissed' }   (Undo: { status: 'open' })
 *   filter alert  POST  servers/:sid/mod-alerts/:id/dismiss
 *   safety alert  POST  servers/:sid/safety-alerts/:id/dismiss              (or just this device's copy when it was never stored)
 */

const auth = (token: string) => ({ headers: { Authorization: `Bearer ${token}` } });

export async function doneRequest(serverId: string, token: string, item: InboxItem): Promise<void> {
    const s = item.src;
    if (s.kind === 'report') await axios.patch(apiUrl`/servers/${serverId}/reports/${s.report.id}`, { status: 'dismissed' }, auth(token));
    else if (s.kind === 'automod') await dismissFilterAlert(serverId, token, s.alert.id);
    else if (s.kind === 'safety') await dismissPersistedAlert(serverId, token, s.alert);
    else throw new Error('This kind has no Delete');
}

export async function reopenRequest(serverId: string, token: string, reportId: string): Promise<void> {
    await axios.patch(apiUrl`/servers/${serverId}/reports/${reportId}`, { status: 'open' }, auth(token));
}
