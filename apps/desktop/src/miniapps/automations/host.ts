/**
 * `automations.summary` and `automations.edit` (contract §17.2). The app only names one of its own triggers; the HOST reads
 * the server's automations with the member's own session, draws the editor, and tells the app no more than the bridge says.
 * The API decides who may see or change anything; a member who may not gets an empty summary and no sheet.
 */
import axios from 'axios';
import { fromApiDoc, isAppTriggerRef, type AppTriggerRef } from '@cipherline/shared';
import { apiUrl } from '../../utils/apiPath';
import { namesFrom, type AutomationListView, type ChannelLite, type RoleLite } from '../../components/server/community/automationsModel';
import { MiniappError } from '../contract';
import { openAutomationSheet } from './sheetState';
import { t } from '../../i18n';

export interface AutomationHostDeps {
    serverId: string;
    installId: string;
    appName: string;
    token: string;
    userId: () => string | null;
}

const refOf = (p: Record<string, unknown>): AppTriggerRef => {
    if (!isAppTriggerRef(p)) throw new MiniappError('MINIAPP_BAD_REQUEST', 'name one of your triggers; submissions need a box');
    const { on, box, door, why } = p;
    return { on, ...(box === undefined ? {} : { box }), ...(door === undefined ? {} : { door }), ...(why === undefined ? {} : { why }) };
};

/** The server's automations, or null when this member may not see them (or the server has none of this yet). */
async function readList(d: AutomationHostDeps): Promise<AutomationListView | null> {
    try {
        const r = await axios.get<AutomationListView>(apiUrl`/servers/${d.serverId}/automations`, { headers: { Authorization: `Bearer ${d.token}` } });
        if (!r.data || r.data.pending_migration) return null;
        return { ...r.data, automations: (r.data.automations ?? []).map(row => ({ ...row, automation: fromApiDoc(row.automation) })) };
    } catch (e) {
        const status = (e as { response?: { status?: number } }).response?.status;
        if (status === 403 || status === 404) return null;
        if (status === 429) throw new MiniappError('MINIAPP_RATE_LIMITED', 'asked too often');
        throw new MiniappError(status === undefined ? 'MINIAPP_OFFLINE' : 'MINIAPP_INTERNAL', 'could not read the automations');
    }
}

export function createAutomationHandlers(d: AutomationHostDeps): Record<string, (p: Record<string, unknown>) => Promise<unknown>> {
    return {
        'automations.summary': async p => {
            const ref = refOf(p);
            const list = await readList(d);
            // Moderators can look in Server Settings, but the app only offers this to the people who can change it.
            if (!list || list.can_edit === false) return { can_edit: false, lines: [] };
            const [{ matching, summaryLines }, roles, channels] = await Promise.all([
                import('./appAutomations'),
                axios.get<RoleLite[]>(apiUrl`/servers/${d.serverId}/roles`, { headers: { Authorization: `Bearer ${d.token}` } }).then(r => r.data).catch(() => []),
                axios.get<ChannelLite[]>(apiUrl`/servers/${d.serverId}/channels`, { headers: { Authorization: `Bearer ${d.token}` } }).then(r => r.data).catch(() => []),
            ]);
            const names = { ...namesFrom(Array.isArray(roles) ? roles : [], Array.isArray(channels) ? channels : []), app: () => d.appName || t('an app') };
            return { can_edit: true, lines: summaryLines(matching(list.automations, d.installId, ref), names) };
        },
        'automations.edit': async p => {
            const ref = refOf(p);
            const list = await readList(d);
            if (!list || list.can_edit === false) throw new MiniappError('MINIAPP_NOT_ALLOWED', 'only people who manage this server can set this up', 'no_action');
            return { saved: await openAutomationSheet({ serverId: d.serverId, installId: d.installId, appName: d.appName, ref, token: d.token, userId: d.userId() }) };
        },
    };
}
