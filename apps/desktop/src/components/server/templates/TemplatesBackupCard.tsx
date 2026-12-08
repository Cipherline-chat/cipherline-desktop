import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Download, FileUp, Layers, RotateCcw, Undo2 } from 'lucide-react';
import type { BlueprintCapabilities } from '@cipherline/shared';
import { ClButton, ClConfirm } from '../../cl';
import { useToast } from '../../../contexts/ToastContext';
import { useAuth } from '../../../contexts/AuthContext';
import secureLocalStore from '../../../utils/secureLocalStore';
import { APP_VERSION } from '../../../constants';
import { formatDateTime } from '../../../utils/a11y/timeFormat';
import { describeFailure, realBlueprintApi, type AppliedRow, type ApplyResult, type BlueprintApi } from '../../../utils/blueprint/blueprintApi';
import { loadPending, runClientSteps, savePending, type ClientStepsOutcome } from '../../../utils/blueprint/clientSteps';
import { deviceClientStepsIo } from '../../../utils/blueprint/deviceIo';
import { buildExport, NEVER_INCLUDED, type DeviceRules } from '../../../utils/blueprint/exportSetup';
import { bindRulesSession, openRulesRuntime } from '../../../utils/rules/rulesRegistry';
import { ApplyTemplateDialog } from './ApplyTemplateDialog';
import '../../../styles/templates.css';
import { t, tDynamic, tx } from '../../../i18n';

const sectionLabel = 'text-[11px] font-mono font-semibold uppercase tracking-widest text-cl-faint';

export interface TemplatesCardProps {
    server: { server_id: string; name: string };
    api: BlueprintApi;
    capabilities: BlueprintCapabilities | null;
    /** Owner, trusted admin or Administrator: the people who may undo. */
    canUndo: boolean;
    runSteps: (steps: ApplyResult['client_steps']) => Promise<ClientStepsOutcome>;
    loadDeviceRules: () => Promise<DeviceRules | null>;
    /** Steps a previous apply could not finish (keys still syncing, offline): offered again here. */
    pending: ApplyResult['client_steps'] | null;
    onPendingChange?: (p: ApplyResult['client_steps'] | null) => void;
    onOpenBackups?: () => void;
    saveFile?: (filename: string, text: string) => void;
    /** Harness: open the apply dialog at once. */
    startOpen?: boolean;
}

function downloadText(filename: string, text: string): void {
    const url = URL.createObjectURL(new Blob([text], { type: 'application/json' }));
    const a = document.createElement('a');
    a.href = url; a.download = filename;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/**
 * Server Settings -> Overview -> "Templates and backup" (plan 4.8): Apply a template, Export setup, Import setup, the recent changes that can still be undone, and
 * "Finish setting up" when a step of a previous apply could not run yet. Managers only. Props-driven so the harness and tests supply the API and the device IO.
 */
export const TemplatesBackupCard: React.FC<TemplatesCardProps> = ({ server, api, capabilities, canUndo, runSteps, loadDeviceRules, pending, onPendingChange, onOpenBackups, saveFile = downloadText, startOpen }) => {
    const toast = useToast();
    const [dialog, setDialog] = useState<false | 'apply' | 'import'>(startOpen ? 'apply' : false);
    const [recent, setRecent] = useState<AppliedRow[]>([]);
    const [undoing, setUndoing] = useState<AppliedRow | null>(null);
    const [busy, setBusy] = useState<'export' | 'retry' | null>(null);
    const [showNever, setShowNever] = useState(false);

    const reload = useCallback(() => { void api.applies(server.server_id).then(setRecent).catch(() => setRecent([])); }, [api, server.server_id]);
    useEffect(() => { reload(); }, [reload]);

    const exportSetup = async () => {
        setBusy('export');
        try {
            const described = await api.exportDescribed(server.server_id);
            const { doc, warnings, filename } = buildExport(described, await loadDeviceRules().catch(() => null), APP_VERSION);
            saveFile(filename, JSON.stringify(doc, null, 2));
            toast.push({ kind: warnings.length ? 'warning' : 'success', message: warnings.length ? t('Saved {filename}. {warning1}', { filename, warning1: warnings[0] }) : t('Saved {filename}. It holds no members, messages, keys or word lists.', { filename }) });
        } catch (e) { toast.push({ kind: 'error', message: describeFailure(e).message }); } finally { setBusy(null); }
    };

    const retry = async () => {
        if (!pending) return;
        setBusy('retry');
        try {
            const out = await runSteps(pending);
            onPendingChange?.(out.pending);
            toast.push({ kind: out.pending ? 'warning' : 'success', message: out.pending ? t('Some steps still couldn’t finish. Try again in a moment.') : t('Finished setting up.') });
        } finally { setBusy(null); }
    };

    const confirmUndo = async () => {
        const row = undoing;
        setUndoing(null);
        if (!row) return;
        try { await api.undo(server.server_id, row.id); toast.push({ kind: 'success', message: t('Undone: {rowTitle}.', { rowTitle: row.title }) }); reload(); }
        catch (e) { toast.push({ kind: 'error', message: describeFailure(e).message }); }
    };

    const pendingCount = (pending?.rules_to_publish ? 1 : 0) + (pending?.info_cards.length ?? 0);
    const live = useMemo(() => capabilities?.live?.length ?? 0, [capabilities]);
    const undoable = recent.filter((r) => r.can_undo);

    return (
        <div className="dock-card rounded-[14px] border border-cl-border/40 bg-cl-surface/40 p-5" data-testid="templates-backup">
            <p className={sectionLabel}>{t('Templates and backup')}</p>
            <p className="text-[12px] text-cl-faint mt-1">{t('Start from a ready-made setup, or save yours as a file. Nothing is deleted when you apply one, and you can undo it for 7 days.')}</p>
            {pendingCount > 0 && (
                <div className="tpl-conflict" style={{ marginTop: 12 }} data-testid="tpl-finish">
                    <div className="tpl-conflict-msg">{(pending?.rules_to_publish ? t('{pendingCount, plural, one {Finish setting up: # step from your last template is still waiting (the message filters need this device to sign them).} other {Finish setting up: # steps from your last template are still waiting (the message filters need this device to sign them).}}', { pendingCount }) : t('{pendingCount, plural, one {Finish setting up: # step from your last template is still waiting.} other {Finish setting up: # steps from your last template are still waiting.}}', { pendingCount }))}</div>
                    <div className="tpl-choice" style={{ marginTop: 8 }}><button type="button" onClick={() => void retry()} disabled={busy === 'retry'}>{(busy === 'retry' ? t('Working…') : t('Try again'))}</button></div>
                </div>
            )}
            <div className="tpl-backup-actions">
                <span data-testid="tpl-open-apply" style={{ display: 'contents' }}><ClButton size="sm" onClick={() => setDialog('apply')}><Layers size={14} aria-hidden="true" style={{ marginRight: 6 }} />{t('Apply a template…')}</ClButton></span>
                <span data-testid="tpl-export" style={{ display: 'contents' }}><ClButton size="sm" variant="ghost" onClick={() => void exportSetup()} loading={busy === 'export'}><Download size={14} aria-hidden="true" style={{ marginRight: 6 }} />{t('Export setup')}</ClButton></span>
                <span data-testid="tpl-import" style={{ display: 'contents' }}><ClButton size="sm" variant="ghost" onClick={() => setDialog('import')}><FileUp size={14} aria-hidden="true" style={{ marginRight: 6 }} />{t('Import setup…')}</ClButton></span>
                {onOpenBackups && <ClButton size="sm" variant="ghost" onClick={onOpenBackups}><RotateCcw size={14} aria-hidden="true" style={{ marginRight: 6 }} />{t('Restore from backup…')}</ClButton>}
            </div>
            <button type="button" className="tpl-note" style={{ marginTop: 8, textDecoration: 'underline', background: 'none', cursor: 'pointer', padding: 0 }} aria-expanded={showNever} onClick={() => setShowNever((v) => !v)}>{t('What an export never includes')}</button>
            {showNever && <ul className="tpl-never">{NEVER_INCLUDED.map((n) => <li key={n}>{tDynamic(n)}</li>)}</ul>}
            {undoable.length > 0 && (
                <div className="tpl-recent" data-testid="tpl-recent">
                    {undoable.map((r) => (
                        <div className="tpl-recent-row" key={r.id}>
                            <span className="tpl-recent-text">{tx('Template applied: {rTitle}<span>{dateTime} · can be undone until {dateTime2}</span>', { rTitle: r.title, dateTime: formatDateTime(new Date(r.created_at), undefined, { year: 'numeric', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }), dateTime2: formatDateTime(new Date(r.undo_until), undefined, { year: 'numeric', month: 'short', day: 'numeric' }) }, { span: (chunks) => <span className="tpl-recent-sub">{chunks}</span> })}</span>
                            {canUndo && <ClButton size="sm" variant="ghost" onClick={() => setUndoing(r)}><Undo2 size={14} aria-hidden="true" style={{ marginRight: 4 }} />{t('Undo…')}</ClButton>}
                        </div>
                    ))}
                </div>
            )}
            {live === 0 && capabilities && <div className="tpl-note" style={{ marginTop: 10 }}>{t('Templates aren’t switched on for this server’s version of Cipherline yet. You can still export and import a setup file.')}</div>}
            {dialog && (
                <ApplyTemplateDialog openFilePicker={dialog === 'import'} server={server} api={api} capabilities={capabilities} runClientSteps={runSteps} onClose={() => { setDialog(false); reload(); }} onOpenBackups={onOpenBackups} onApplied={() => reload()} />
            )}
            <ClConfirm
                open={!!undoing}
                title={t('Undo “{value}”?', { value: undoing?.title ?? '' })}
                message={t('The channels, roles and settings it added are removed (a channel people have already written in is kept), and what it changed goes back. Your own changes elsewhere stay.')}
                confirmLabel={t('Undo template')}
                danger
                onConfirm={() => void confirmUndo()}
                onClose={() => setUndoing(null)}
            />
        </div>
    );
};

/** The real wiring: the API, this device's keys and rules, the encrypted pending store. */
export const ServerTemplatesSection: React.FC<{
    server: { server_id: string; name: string };
    token: string | null;
    userId: string | null;
    canUndo: boolean;
    onOpenBackups?: () => void;
}> = ({ server, token, userId, canUndo, onOpenBackups }) => {
    const { deviceId } = useAuth();
    const api = useMemo(() => realBlueprintApi(token), [token]);
    const [caps, setCaps] = useState<BlueprintCapabilities | null>(null);
    const [pending, setPending] = useState<ApplyResult['client_steps'] | null>(() => loadPending(secureLocalStore, server.server_id));
    useEffect(() => { let off = false; void api.capabilities().then((c) => { if (!off) setCaps(c); }); return () => { off = true; }; }, [api]);

    const runSteps = useCallback(async (steps: ApplyResult['client_steps']) => {
        const out = await runClientSteps(steps, deviceClientStepsIo({ serverId: server.server_id, token, userId, deviceId, api }));
        savePending(secureLocalStore, server.server_id, out.pending);
        setPending(out.pending);
        return out;
    }, [server.server_id, token, userId, deviceId, api]);

    const loadDeviceRules = useCallback(async (): Promise<DeviceRules | null> => {
        if (!token || !userId || !deviceId) return null;
        bindRulesSession({ token, userId, deviceId });
        const rt = await openRulesRuntime(server.server_id);
        await rt?.refresh(true);
        const doc = rt?.getDocument();
        return doc ? { rules: doc.rules as unknown as Array<Record<string, unknown>>, lists: doc.lists.map((l) => ({ id: l.id, name: l.name, kind: l.kind, source: l.source })) } : null;
    }, [server.server_id, token, userId, deviceId]);

    return <TemplatesBackupCard server={server} api={api} capabilities={caps} canUndo={canUndo} runSteps={runSteps} loadDeviceRules={loadDeviceRules} pending={pending} onPendingChange={setPending} onOpenBackups={onOpenBackups} />;
};

export default ServerTemplatesSection;
