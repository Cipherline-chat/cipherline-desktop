/**
 * The host-drawn sheet behind `automations.edit` (contract §17.2): the same builder Server Settings uses, with the trigger
 * fixed to what the app named. The app's frame never sees any of it, and every save goes through the ordinary automations
 * API with every check it has.
 */
import React, { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import axios from 'axios';
import { Loader2, Plus, Zap } from 'lucide-react';
import { fromApiDoc, isAutomationV2, storedForm, type AnyAutomationDoc, type AutomationDocV2 } from '@cipherline/shared';
import { ClButton, ClConfirm, ClModal } from '../../components/cl';
import { DialogBody, DialogFooter, DialogHeader } from '../../components/dialog/DialogFrame';
import { useRolesAndChannels } from '../../components/server/community/communityParts';
import { AutomationBuilder } from '../../components/server/community/automationBuilder/AutomationBuilder';
import { useBuilderCtx } from '../../components/server/community/automationBuilder/useBuilderCtx';
import type { SaveResult } from '../../components/server/community/automationBuilder/types';
import {
    codeWords, createBody, mapAutomationError, simulateBody, statusOf, tryBody, STATUS_WORD,
    type AutomationListView, type AutomationRowView, type SimulateResult, type TryInput,
} from '../../components/server/community/automationsModel';
import { problemsFromError, sentence } from '../../components/server/community/automationBuilderModel';
import { CreateRoleDialog } from '../../components/server/community/automationBuilder/CreateRoleDialog';
import { createServerRole } from '../../components/server/roles/createRole';
import { useToast } from '../../contexts/ToastContext';
import { UnsavedChangesContext, useReportDirty, useUnsavedChangesGuard } from '../../hooks/useUnsavedChangesGuard';
import { apiUrl } from '../../utils/apiPath';
import { t } from '../../i18n';
import { matching, newAppDoc, sheetTitle } from './appAutomations';
import { currentSheet, finishSheet, subscribeSheet, type OpenSheet } from './sheetState';
import '../../styles/mod-kit.css';
import '../../styles/mod-community.css';
import '../../styles/mod-automations-builder.css';
import '../ui/miniapps.css';

/** Only the phones' page (apps/desktop/phone-automations) passes these; on computers the sheet is opened with neither. */
interface HostExtras {
    /** Offer "+ Create a role…" in the role pickers (the server checks the permission again). */
    mayCreateRoles?: boolean;
    /** Told whether there are unsaved changes, so a phone can guard its back gesture. */
    onUnsaved?: (dirty: boolean) => void;
}

export const AutomationSheetHost: React.FC<HostExtras> = extras => {
    const open = useSyncExternalStore(subscribeSheet, currentSheet, currentSheet);
    if (!open) return null;
    return <Sheet key={open.id} open={open} {...extras} />;
};

interface Editing { row: AutomationRowView | null; doc: AnyAutomationDoc }

const Sheet: React.FC<{ open: OpenSheet } & HostExtras> = ({ open, mayCreateRoles = false, onUnsaved }) => {
    const { serverId, installId, appName, ref, token, userId } = open.req;
    const toast = useToast();
    const server = useMemo(() => ({ server_id: serverId }), [serverId]);
    const headers = useMemo(() => ({ Authorization: `Bearer ${token}` }), [token]);
    const lookup = useRolesAndChannels(serverId, token);
    const [newRole, setNewRole] = useState<{ resolve: (id: string | null) => void } | null>(null);
    const onCreateRole = useMemo(() => (mayCreateRoles ? () => new Promise<string | null>(resolve => setNewRole({ resolve })) : undefined), [mayCreateRoles]);
    const ctx = useBuilderCtx({ server, token, userId, lookup, needsApps: true, onCreateRole });
    const closeNewRole = (id: string | null) => { newRole?.resolve(id); setNewRole(null); };
    const createRole = async (name: string): Promise<string | null> => {
        try {
            const created = await createServerRole(serverId, token, name);
            await lookup.reload();
            closeNewRole(created?.role_id ?? null);
            return null;
        } catch (e) { return mapAutomationError(e, t('Failed to create role')).message; }
    };
    const [rows, setRows] = useState<AutomationRowView[] | null>(null);
    const [failed, setFailed] = useState<string | null>(null);
    const [editing, setEditing] = useState<Editing | null>(null);
    const [confirmDel, setConfirmDel] = useState<AutomationRowView | null>(null);
    const [deleting, setDeleting] = useState(false);
    const saved = useRef(false);
    const unsaved = useUnsavedChangesGuard(t('This automation'));
    const close = () => unsaved.guard(() => finishSheet(open, saved.current));
    useReportDirty(unsaved.dirty, onUnsaved);

    const load = useCallback(async (): Promise<AutomationRowView[] | null> => {
        setFailed(null);
        try {
            const r = await axios.get<AutomationListView>(apiUrl`/servers/${serverId}/automations`, { headers });
            const list = matching((r.data?.automations ?? []).map(row => ({ ...row, automation: fromApiDoc(row.automation) })), installId, ref);
            setRows(list);
            return list;
        } catch (e) { setFailed(mapAutomationError(e).message); return null; }
    }, [serverId, headers, installId, ref]);

    // Nothing set up yet: go straight to the editor, it is what they came for.
    const first = useRef(true);
    useEffect(() => {
        if (!first.current) return;
        first.current = false;
        void load().then(list => { if (list && list.length === 0) setEditing({ row: null, doc: newAppDoc(installId, ref) }); });
    }, [load, installId, ref]);

    const save = useCallback(async (doc: AutomationDocV2, row: AutomationRowView | null): Promise<SaveResult> => {
        const body: AnyAutomationDoc = row && isAutomationV2(row.automation) ? doc : storedForm(doc);
        try {
            const res = row
                ? await axios.put<{ warnings?: string[] }>(apiUrl`/servers/${serverId}/automations/${row.id}`, { automation: body, expected_version: row.version }, { headers })
                : await axios.post<{ warnings?: string[] }>(apiUrl`/servers/${serverId}/automations`, createBody(body), { headers });
            saved.current = true;
            const warned = (res?.data?.warnings ?? []).filter(c => c === 'APP_EMAIL_OFF' || c === 'EMAIL_SERVER_NAME').map(c => codeWords(c)).filter(Boolean);
            for (const message of warned) toast.push({ kind: 'info', message: message! });
            if (!warned.length) toast.push({ kind: 'success', message: doc.mode === 'test' ? t('Saved. It is in Test only, so it changes nothing yet.') : t('Saved. It will run from now on.') });
            await load();
            setEditing(null);
            return { ok: true };
        } catch (e) {
            const err = mapAutomationError(e);
            if (err.kind === 'stale' || err.kind === 'not_found') {
                const fresh = await load();
                const again = row ? fresh?.find(r => r.id === row.id) ?? null : null;
                if (again) { setEditing(cur => (cur ? { ...cur, row: again } : cur)); return { ok: false, message: t('Another moderator changed this first. Your changes are still here. Check them, then save again.'), problems: [] }; }
            }
            return { ok: false, message: err.message, problems: problemsFromError(e, doc) };
        }
    }, [serverId, headers, load, toast]);
    const simulate = useCallback(async (doc: AnyAutomationDoc, expand = false): Promise<SimulateResult> => (
        (await axios.post<SimulateResult>(apiUrl`/servers/${serverId}/automations/simulate`, simulateBody(doc), expand ? { headers, params: { expand: true } } : { headers })).data ?? {}
    ), [serverId, headers]);
    const tryOn = useCallback(async (doc: AutomationDocV2, x: TryInput): Promise<SimulateResult> => (
        (await axios.post<SimulateResult>(apiUrl`/servers/${serverId}/automations/simulate`, tryBody(storedForm(doc), x), { headers })).data ?? {}
    ), [serverId, headers]);

    const remove = async () => {
        const row = confirmDel;
        if (!row || deleting) return;
        setDeleting(true);
        try {
            await axios.delete(apiUrl`/servers/${serverId}/automations/${row.id}`, { headers });
            saved.current = true;
            toast.push({ kind: 'success', message: t('Deleted {rowName}.', { rowName: row.name }) });
            await load();
        } catch (e) { toast.push({ kind: 'error', message: mapAutomationError(e).message }); }
        finally { setDeleting(false); setConfirmDel(null); }
    };

    const title = sheetTitle(ref);
    const loading = rows === null && !failed;
    return (
        <ClModal open onClose={close} width={720} label={title} cardClassName="dlg-card mapp-auto-card">
            <DialogHeader icon={<Zap size={18} />} title={title} subtitle={t('{app} · set by people who manage this server', { app: appName })} />
            <DialogBody>
                <UnsavedChangesContext.Provider value={unsaved.context}>
                    <div className="mcm mapp-auto" data-testid="mapp-auto">
                        {loading && <p className="mapp-auto-wait" role="status"><Loader2 size={16} className="mapp-spin" aria-hidden="true" /> {t('Loading…')}</p>}
                        {failed && <p className="mcm-err" role="alert">{failed}{' '}<button type="button" className="mk-link is-strong" onClick={() => void load()}>{t('Try again')}</button></p>}
                        {!loading && !failed && editing && (
                            <AutomationBuilder key={editing.row?.id ?? 'new'} initial={editing.doc} isNew={editing.row === null} ctx={ctx} backLabel={t('Back')}
                                onClose={() => setEditing(null)} onSave={doc => save(doc, editing.row)} onSimulate={simulate} onTry={tryOn} />
                        )}
                        {!loading && !failed && !editing && rows && (
                            <>
                                {rows.length === 0 && <p className="mcm-hint">{t('Nothing happens yet.')}</p>}
                                <ul className="mapp-auto-list">
                                    {rows.map(row => (
                                        <li key={row.id}>
                                            <div className="mapp-auto-words">
                                                <strong>{row.name}</strong>
                                                <span className={`mk-tag ${statusOf(row) === 'on' ? 'is-on' : 'is-off'}`}>{STATUS_WORD[statusOf(row)]}</span>
                                                <p>{sentence(row.automation, ctx.names)}</p>
                                            </div>
                                            <div className="mapp-auto-actions">
                                                <ClButton size="sm" variant="ghost" onClick={() => setEditing({ row, doc: row.automation })}>{t('Edit')}</ClButton>
                                                <ClButton size="sm" variant="ghost" onClick={() => setConfirmDel(row)}>{t('Delete')}</ClButton>
                                            </div>
                                        </li>
                                    ))}
                                </ul>
                                <ClButton size="sm" variant="ghost" onClick={() => setEditing({ row: null, doc: newAppDoc(installId, ref) })}><Plus size={13} aria-hidden="true" /> {' '}{t('Add another')}</ClButton>
                                <p className="mcm-hint">{t('Everything here is also in Server Settings, under Automations, with its run log.')}</p>
                            </>
                        )}
                    </div>
                </UnsavedChangesContext.Provider>
            </DialogBody>
            <DialogFooter hint={null}>
                <ClButton variant="ghost" size="sm" onClick={close}>{t('Close')}</ClButton>
            </DialogFooter>
            {unsaved.dialog}
            {mayCreateRoles && <CreateRoleDialog open={newRole !== null} onCreate={createRole} onClose={() => closeNewRole(null)} existing={ctx.grantable} onUseExisting={closeNewRole} />}
            <ClConfirm open={confirmDel !== null} danger loading={deleting} onClose={() => setConfirmDel(null)} onConfirm={() => void remove()}
                title={t('Delete {count}?', { count: confirmDel?.name ?? '' })} message={t('It stops running right away. Past runs stay in the run log until they expire.')} confirmLabel={t('Delete automation')} />
        </ClModal>
    );
};
