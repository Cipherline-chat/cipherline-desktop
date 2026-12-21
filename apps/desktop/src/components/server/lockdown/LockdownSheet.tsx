import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import axios from 'axios';
import { noteOwnLockdownStart } from './lockdownBus';
import { AlertTriangle, Check, ChevronRight, Info, Lock, ShieldCheck, Unlock } from 'lucide-react';
import { ClButton, ClCheckbox, ClModal, ClSegment, ClToggle } from '../../cl';
import { DialogBody, DialogCallout, DialogError, DialogFooter, DialogHeader } from '../../dialog/DialogFrame';
import { useToast } from '../../../contexts/ToastContext';
import { apiUrl } from '../../../utils/apiPath';
import {
    DURATION_CHOICES, buildScopedLockdownBody, changeLines, durationIdFor, initialScope, liftSummary, scopeOptions, warningLines,
    type DurationId, type LiftResult, type LockdownPreview, type LockdownScope, type PlanLine,
} from '../../../utils/lockdownPlan';
import '../../../styles/mod-safety.css';
import '../../../styles/mod-lockdown.css';
import * as i18n from '../../../i18n';

/**
 * "Lock down <server>" (mod-mode lockdown upgrade). Choose what to lock (only the options you have permission for), who can still
 * talk, how long, and see "What will change" before confirming: the preview is computed by the SAME server planner the start runs,
 * so it lists exactly the channels that lock, the exempt roles that are carried through (and where they cannot be), the channels you
 * cannot change, and which administrators keep posting. "Use these settings next time" saves the preset on the server for every
 * moderator. UX only: the API enforces every part.
 */
export interface LockdownSheetProps {
    open: boolean;
    onClose: () => void;
    serverId: string;
    serverName: string;
    token: string | null;
    onChanged: () => void;
}

export interface PlanChoices {
    scope: LockdownScope;
    exemptRoleIds: string[];
    durationId: DurationId;
    joinMode: 'queue' | 'pause';
    quarantine: boolean;
    slowmode: boolean;
    remember: boolean;
    autoOnRaid: boolean;
}

const LineIcon = ({ tone }: { tone: PlanLine['tone'] }) => (tone === 'info' ? <Info size={14} aria-hidden="true" /> : <AlertTriangle size={14} aria-hidden="true" />);

/** The body of the dialog, presentational (LockdownSheet.render.test.ts renders it from a preview). */
export function LockdownPlanView({ preview, choices, onChange, onToggleAuto, busy = false, refreshing = false, slowSeconds = 30 }: {
    preview: LockdownPreview;
    choices: PlanChoices;
    onChange: (patch: Partial<PlanChoices>) => void;
    onToggleAuto?: (v: boolean) => void;
    busy?: boolean;
    refreshing?: boolean;
    slowSeconds?: number;
}) {
    const opts = scopeOptions(preview.can);
    const wantChat = choices.scope !== 'joins';
    const wantJoins = choices.scope !== 'chat';
    const roles = [...preview.exempt.roles].sort((a, b) => b.position - a.position);
    const changes = changeLines(preview, choices.scope);
    const warnings = warningLines(preview, choices.scope);
    const isDefault = sameSet(choices.exemptRoleIds, preview.exempt.default_role_ids);
    return (
        <div data-testid="lockdown-dialog">
            <div className="ld-sec">
                <span className="ld-label" id="ld-scope-l">{i18n.t('What to lock')}</span>
                {opts.length > 1
                    ? <ClSegment<LockdownScope> value={choices.scope} onChange={v => onChange({ scope: v })} options={opts} />
                    : <span className="ld-help" data-testid="ld-scope-only">{opts[0]?.label ?? i18n.t('Nothing')}{i18n.t(': it is the only part you have permission for.')}</span>}
            </div>

            {wantChat && preview.can.chat && (
                <div className="ld-sec" data-testid="ld-exempt">
                    <span className="ld-label" id="ld-exempt-l">{i18n.t('Who can still talk')}</span>
                    {roles.length === 0
                        ? <span className="ld-help">{i18n.t('This server has no roles yet: only administrators and the owner can talk during the lock.')}</span>
                        : (
                            <ul className="ld-chips" aria-labelledby="ld-exempt-l">
                                {roles.map(r => {
                                    const on = r.administrator || choices.exemptRoleIds.includes(r.role_id);
                                    return (
                                        <li key={r.role_id}>
                                            <button type="button" className="ld-chip" aria-pressed={on} aria-disabled={r.administrator || busy}
                                                title={r.administrator ? i18n.t('Administrators can always post') : undefined}
                                                onClick={() => { if (r.administrator || busy) return; onChange({ exemptRoleIds: on ? choices.exemptRoleIds.filter(x => x !== r.role_id) : [...choices.exemptRoleIds, r.role_id] }); }}>
                                                {on ? <Check size={12} aria-hidden="true" /> : null}<span>{r.name}</span>
                                                {r.moderation && !r.administrator && <ShieldCheck size={12} aria-label={i18n.t('has moderation permissions')} />}
                                            </button>
                                        </li>
                                    );
                                })}
                            </ul>
                        )}
                    {!isDefault && <button type="button" className="ld-linkbtn" onClick={() => onChange({ exemptRoleIds: [...preview.exempt.default_role_ids] })}>{i18n.t('Back to the moderation roles')}</button>}
                </div>
            )}

            <div className="ld-sec">
                <span className="ld-label">{i18n.t('For how long')}</span>
                <ClSegment<DurationId> value={choices.durationId} onChange={v => onChange({ durationId: v })} options={DURATION_CHOICES.map(d => ({ value: d.id, label: d.label }))} />
            </div>

            <div className="ld-sec">
                <div className="ld-plan" aria-live="polite" aria-busy={refreshing} data-testid="ld-plan">
                    <div className="ld-plan-h">{i18n.t('What will change')}</div>
                    <ul className="ld-lines" data-testid="ld-changes">
                        {changes.map(l => <li key={l.id} className={`ld-line is-${l.tone}`}><Check size={14} aria-hidden="true" /><span>{l.text}</span></li>)}
                    </ul>
                    {warnings.length > 0 && (
                        <ul className="ld-lines" aria-label={i18n.t('Before you lock down')} data-testid="ld-warnings">
                            {warnings.map(l => <li key={l.id} className={`ld-line is-${l.tone}`} data-warning={l.id}><LineIcon tone={l.tone} /><span>{l.text}</span></li>)}
                        </ul>
                    )}
                </div>
            </div>

            <details className="ld-sec ld-more">
                <summary><ChevronRight size={14} aria-hidden="true" /> {' '}{i18n.t('More options')}</summary>
                <div className="ms-toggles" role="group" aria-label={i18n.t('More lockdown options')}>
                    {wantJoins && preview.can.joins && (
                        <>
                            <label className="ms-toggle-row"><span>{i18n.t('New joins wait for approval')}<small>{i18n.t('Off: nobody can join while it lasts.')}</small></span>
                                <ClToggle checked={choices.joinMode === 'queue'} onChange={v => onChange({ joinMode: v ? 'queue' : 'pause' })} aria-label={i18n.t('New joins wait for approval')} /></label>
                            <label className="ms-toggle-row"><span>{i18n.t('People who joined in the last hour become read-only')}</span>
                                <ClToggle checked={choices.quarantine} onChange={v => onChange({ quarantine: v })} aria-label={i18n.t('People who joined in the last hour become read-only')} /></label>
                            <label className="ms-toggle-row"><span>{i18n.t('{slowSeconds}-second slowmode in every text channel', { slowSeconds })}</span>
                                <ClToggle checked={choices.slowmode} onChange={v => onChange({ slowmode: v })} aria-label={i18n.t('Slowmode in every text channel')} /></label>
                        </>
                    )}
                    {preview.can.auto && onToggleAuto && (
                        <label className="ms-toggle-row" data-testid="ld-auto"><span>{i18n.t('Lock down automatically when a raid is detected')}<small>{i18n.t('Uses the settings you save here. Off by default.')}</small></span>
                            <ClToggle checked={choices.autoOnRaid} onChange={onToggleAuto} aria-label={i18n.t('Lock down automatically when a raid is detected')} /></label>
                    )}
                </div>
            </details>
        </div>
    );
}

const sameSet = (a: string[], b: string[]) => a.length === b.length && a.every(x => b.includes(x));

function errMessage(e: unknown, fallback: string): string {
    const r = (e as { response?: { status?: number; data?: { code?: string; message?: string } } })?.response;
    if (r?.data?.code === 'LOCKDOWN_ALREADY_ACTIVE') return i18n.t('This server is already in lockdown.');
    if (r?.data?.code === 'NOTHING_TO_LOCK') return i18n.t('There is no channel here you can lock.');
    if (r?.data?.code === 'MIGRATION_PENDING') return i18n.t('Chat lock isn’t switched on for this server yet. Lock joins only for now.');
    if (r?.status === 429) return i18n.t('Slow down a moment, then try again.');
    if (r?.status === 403) return i18n.t('You do not have permission to lock this server down.');
    return r?.data?.message ?? fallback;
}

export function LockdownSheet({ open, onClose, serverId, serverName, token, onChanged }: LockdownSheetProps) {
    const toast = useToast();
    const [preview, setPreview] = useState<LockdownPreview | null>(null);
    const [choices, setChoices] = useState<PlanChoices | null>(null);
    const [loadError, setLoadError] = useState<string | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [busy, setBusy] = useState(false);
    const [refreshing, setRefreshing] = useState(false);
    const auth = useMemo(() => ({ headers: { Authorization: `Bearer ${token}` } }), [token]);
    const seq = useRef(0);

    const fetchPreview = useCallback(async (body: Record<string, unknown>) => {
        const mine = ++seq.current;
        const r = await axios.post(apiUrl`/servers/${serverId}/lockdown/preview`, body, auth);
        return mine === seq.current ? (r.data as LockdownPreview) : null;
    }, [serverId, auth]);

    // First load: the preset decides the pre-filled choices.
    useEffect(() => {
        if (!open || !token) return;
        let live = true;
        // eslint-disable-next-line react-hooks/set-state-in-effect -- reopening the sheet starts from a clean slate before the preset loads
        setPreview(null); setChoices(null); setLoadError(null); setError(null);
        fetchPreview({}).then(p => {
            if (!live || !p) return;
            const pre = p.preset ?? {};
            setPreview(p);
            setChoices({
                scope: initialScope(pre.scope, p.can),
                exemptRoleIds: [...p.exempt.role_ids],
                durationId: durationIdFor(pre.duration_minutes ?? null),
                joinMode: pre.join_mode ?? 'queue',
                quarantine: pre.quarantine_recent ?? true,
                slowmode: (pre.slowmode_seconds ?? 30) > 0,
                remember: false,
                autoOnRaid: pre.auto_on_raid === true,
            });
        }).catch(e => { if (live) setLoadError(errMessage(e, i18n.t('Could not load the lockdown options.'))); });
        return () => { live = false; };
    }, [open, token, fetchPreview]);

    // Re-plan when what-to-lock or who-is-exempt changes (debounced; the latest answer wins).
    const scope = choices?.scope;
    const exemptKey = choices?.exemptRoleIds.join(',');
    useEffect(() => {
        if (!open || !preview || !choices) return;
        const t = window.setTimeout(() => {
            setRefreshing(true);
            fetchPreview({ scope: choices.scope, exempt_role_ids: choices.exemptRoleIds })
                .then(p => { if (p) setPreview(p); })
                .catch(() => undefined)
                .finally(() => setRefreshing(false));
        }, 250);
        return () => window.clearTimeout(t);
        // eslint-disable-next-line react-hooks/exhaustive-deps -- keyed on the two choices that change the plan
    }, [scope, exemptKey]);

    const change = (patch: Partial<PlanChoices>) => setChoices(c => (c ? { ...c, ...patch } : c));

    const toggleAuto = async (v: boolean) => {
        change({ autoOnRaid: v });
        try {
            await axios.put(apiUrl`/servers/${serverId}/safety`, { settings: { lockdown: { auto_on_raid: v } } }, auth);
            toast.push({ kind: 'success', message: v ? i18n.t('This server will lock down by itself when a raid is detected.') : i18n.t('Automatic lockdown on raids is off.') });
        } catch (e) {
            change({ autoOnRaid: !v });
            toast.push({ kind: 'error', message: errMessage(e, i18n.t('Could not save that setting.')) });
        }
    };

    const slowSeconds = preview?.preset?.slowmode_seconds || 30;
    const start = async () => {
        if (!token || busy || !choices || !preview) return;
        setBusy(true); setError(null);
        try {
            const exemptIsDefault = sameSet(choices.exemptRoleIds, preview.exempt.default_role_ids);
            const body = buildScopedLockdownBody({
                scope: choices.scope, exemptRoleIds: exemptIsDefault ? null : choices.exemptRoleIds, durationId: choices.durationId,
                joinMode: choices.joinMode, quarantine: choices.quarantine, slowmodeSeconds: choices.slowmode ? slowSeconds : 0,
                remember: choices.remember && preview.can.remember,
            });
            noteOwnLockdownStart(serverId);
            const r = await axios.post(apiUrl`/servers/${serverId}/lockdown`, body, auth);
            const skipped = (r.data?.skipped_parts ?? []) as Array<{ part: string; reason: string }>;
            const locked = r.data?.chat?.locked as number | undefined;
            const what = r.data?.scope?.chat && r.data?.scope?.joins ? 'Chat and joins are locked' : r.data?.scope?.chat ? 'Chat is locked' : 'Joins are locked';
            const extra = locked ? ` in ${locked} channel${locked === 1 ? '' : 's'}` : '';
            const skippedText = skipped.length ? ' ' + i18n.t('Skipped: {map}.', { map: skipped.map(s => `${s.part} (${s.reason === 'no_permission' ? 'no permission' : s.reason === 'unavailable' ? 'not switched on yet' : 'nothing to lock'})`).join(', ') }) : '';
            toast.push({ kind: skipped.length ? 'info' : 'success', message: i18n.t('{what}{extra}. Mods are on it.{skippedText}', { what, extra, skippedText }) });
            onChanged();
            onClose();
        } catch (e) {
            noteOwnLockdownStart(serverId, false);
            setError(errMessage(e, i18n.t('Could not start the lockdown.')));
            if ((e as { response?: { data?: { code?: string } } })?.response?.data?.code === 'LOCKDOWN_ALREADY_ACTIVE') onChanged();
        } finally { setBusy(false); }
    };

    const nothing = preview && choices && changeLines(preview, choices.scope).length === 0;
    return (
        <ClModal open={open} onClose={() => { if (!busy) onClose(); }} width={560} label={i18n.t('Start lockdown')} cardClassName="dlg-card">
            <DialogHeader icon={<Lock size={18} />} tone="danger" title={i18n.t('Lock down {serverName}?', { serverName })} subtitle={i18n.t('For a raid. Lifting it puts every permission back exactly as it was.')} />
            <DialogBody>
                {loadError && <DialogError>{loadError}</DialogError>}
                {!loadError && (!preview || !choices) && (
                    <div className="ld-plan" aria-busy="true" data-testid="ld-loading"><div className="ld-plan-sk" style={{ width: '70%' }} /><div className="ld-plan-sk" style={{ width: '55%' }} /><div className="ld-plan-sk" style={{ width: '62%' }} /></div>
                )}
                {preview && choices && (
                    <LockdownPlanView preview={preview} choices={choices} onChange={change} onToggleAuto={preview.can.auto ? (v) => void toggleAuto(v) : undefined}
                        busy={busy} refreshing={refreshing} slowSeconds={slowSeconds} />
                )}
                {error && <div style={{ marginTop: 12 }}><DialogError>{error}</DialogError></div>}
            </DialogBody>
            <DialogFooter hint={preview?.can.remember && choices ? (
                <span className="ld-remember" data-testid="ld-remember"><ClCheckbox checked={choices.remember} onChange={v => change({ remember: v })} label={i18n.t('Use these settings next time')} /></span>
            ) : <span className="ms-kbd-hint">{i18n.tx('<kbd>Ctrl</kbd>+<kbd2>Shift</kbd2>+<kbd3>L</kbd3>', undefined, { kbd: (chunks) => <kbd>{chunks}</kbd>, kbd2: (chunks) => <kbd>{chunks}</kbd>, kbd3: (chunks) => <kbd>{chunks}</kbd> })}</span>}>
                <ClButton variant="ghost" size="sm" onClick={onClose} disabled={busy}>{i18n.t('Cancel')}</ClButton>
                <ClButton variant="danger" size="sm" onClick={() => void start()} disabled={busy || !token || !preview || !choices || !!nothing}>
                    <Lock size={13} style={{ marginRight: 6 }} />{(busy ? i18n.t('Locking down…') : i18n.t('Lock down'))}
                </ClButton>
            </DialogFooter>
        </ClModal>
    );
}

/** The lift confirm. A partial lift (you lack permission for part of it) stays open and says what remains. */
export function LiftLockdownSheet({ open, onClose, serverId, token, onChanged }: { open: boolean; onClose: () => void; serverId: string; token: string | null; onChanged: () => void }) {
    const toast = useToast();
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [partial, setPartial] = useState<string | null>(null);
    // eslint-disable-next-line react-hooks/set-state-in-effect -- reopening the confirm clears the last answer
    useEffect(() => { if (open) { setError(null); setPartial(null); } }, [open]);
    const lift = async () => {
        if (!token || busy) return;
        setBusy(true); setError(null);
        try {
            const r = await axios.delete(apiUrl`/servers/${serverId}/lockdown`, { headers: { Authorization: `Bearer ${token}` } });
            const s = liftSummary(r.data as LiftResult);
            onChanged();
            if (s.done) { toast.push({ kind: 'success', message: s.text }); onClose(); }
            else setPartial(s.text);
        } catch (e) {
            const r = (e as { response?: { status?: number; data?: { message?: string } } })?.response;
            setError(r?.status === 403 ? i18n.t('You do not have permission to lift this lockdown.') : r?.data?.message ?? i18n.t('Could not lift the lockdown.'));
        } finally { setBusy(false); }
    };
    return (
        <ClModal open={open} onClose={() => { if (!busy) onClose(); }} width={440} label={i18n.t('End lockdown')} cardClassName="dlg-card">
            <DialogHeader icon={<Unlock size={18} />} title={partial ? i18n.t('Partly ended') : i18n.t('End the lockdown?')}
                subtitle={partial ? undefined : i18n.t('Chat, invites, joins, slowmode and read-only members go back to exactly how they were.')} />
            {(error || partial) && (
                <DialogBody>
                    {partial && <DialogCallout icon={<AlertTriangle size={14} />}><span data-testid="ld-partial">{partial}</span></DialogCallout>}
                    {error && <DialogError>{error}</DialogError>}
                </DialogBody>
            )}
            <DialogFooter>
                {partial
                    ? <ClButton size="sm" onClick={onClose}>{i18n.t('Done')}</ClButton>
                    : <>
                        <ClButton variant="ghost" size="sm" onClick={onClose} disabled={busy}>{i18n.t('Keep it on')}</ClButton>
                        <ClButton size="sm" onClick={() => void lift()} disabled={busy || !token}>{(busy ? i18n.t('Ending…') : i18n.t('End lockdown'))}</ClButton>
                    </>}
            </DialogFooter>
        </ClModal>
    );
}
