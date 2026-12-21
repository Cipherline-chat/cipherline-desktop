import React, { useEffect, useId, useMemo, useRef, useState } from 'react';
import axios from 'axios';
import { History, X } from 'lucide-react';
import { ClModal, ClButton, ClSegment, ClSelect, ClTextarea, ClInput } from '../../cl';
import type { ClSegmentOption, ClSelectOption } from '../../cl';
import { DialogBody, DialogFooter } from '../../dialog/DialogFrame';
import { EncryptedAvatar } from '../../EncryptedAvatar';
import { useModalExit } from '../../../hooks/useModalExit';
import { useToast } from '../../../contexts/ToastContext';
import { apiUrl } from '../../../utils/apiPath';
import { Permissions, hasPermission } from '@cipherline/shared';
import { MOD_REASON_MAX, type DurationUnit } from '../../../utils/moderationOptions';
import { KitNote } from '../kit/ModKit';
import { undoToast } from '../kit/sentence';
import {
    ACTION_LABEL, BAN_PRESETS, CLEANUP_LABEL, CUSTOM_ID, TIMEOUT_PRESETS, availableActions, blockedReason, buildRequest, canSoftban, classifyModError, confirmPromptFor,
    consequences, expiryChoices, footerHint, initialForm, ladderPreview, primaryLabel, reasonChips, recentFromHistory, recentText, refusalText, successMessage,
    switchAction, undoPath, activeTimeoutUntil, endTimeoutBanner, endTimeoutDone, endTimeoutPrompt, endTimeoutRequest, END_TIMEOUT_LABEL,
    type ConfirmFlags, type HistoryItem, type ModAction, type ModForm, type WarnLadderResult,
} from './moderateModel';
import { useModHistory } from './useModHistory';
import { useModSettings } from './useModSettings';
import '../../../styles/dialog-moderate.css';
import { t, tDynamic } from '../../../i18n';

export interface ModerateDone { action: ModAction; caseNumber?: number | null; /** The member's timeout was ended early (action is 'timeout'). */ ended?: boolean }

export interface ModerateMemberDialogProps {
    /** Which action is preselected (the menu item that was clicked). */
    action: ModAction;
    serverId: string;
    serverName: string;
    memberId: string;
    memberName: string;
    avatarUrl?: string | null;
    subtitle?: string;
    token: string | null;
    myPermissions: bigint;
    isOwner: boolean;
    /** Forces "reason required" on. The dialog also reads the server's own setting (`GET mod-settings`); it never asks for less than the server does. */
    requireReason?: boolean;
    /** The report this action answers: sent as `report_id` with a warn so the case links to it. */
    reportId?: string;
    /** Called after the action succeeded, so the caller can refresh its member list. `caseNumber` is the new case (null when the server has no case table yet). */
    onDone?: (r: ModerateDone) => void;
    /** "Full history": open the audit log filtered to this member. */
    onOpenHistory?: (memberId: string) => void;
    /** When the member's timeout ends, if the caller already knows (the roster's `muted_until`). Otherwise it is read from their open cases. */
    timedOutUntil?: string | null;
    /** Open straight on the "End timeout" confirmation (the Members tab's End timeout button). Ignored when there is no timeout in force. */
    endTimeoutFirst?: boolean;
    onClose: () => void;
    /** Raise the overlay above a host layer (e.g. the profile card, z 10001). */
    overlayStyle?: React.CSSProperties;
}

const UNIT_OPTIONS: ClSelectOption<DurationUnit>[] = [
    { value: 'minutes', label: 'minutes' }, { value: 'hours', label: 'hours' }, { value: 'days', label: 'days' },
];
const CLEANUP_IDS = ['none', '1h', '1d', '7d'];
const ageShort = (iso: string, now = Date.now()): string => {
    const s = Math.max(0, Math.round((now - new Date(iso).getTime()) / 1000));
    if (s < 60) return 'now';
    const m = Math.floor(s / 60);
    if (m < 60) return `${m}m`;
    const h = Math.floor(m / 60);
    return h < 48 ? `${h}h` : `${Math.floor(h / 24)}d`;
};

const HistoryList: React.FC<{ items: HistoryItem[] }> = ({ items }) => (
    <ul className="modd-hist-list">
        {items.map(i => (
            <li key={i.id}>
                {i.caseNumber !== null && <span className="modd-case">#{i.caseNumber}</span>}
                <span className="modd-hist-main">
                    <strong>{(i.status === 'revoked' ? t('{iLabel} (pardoned)', { iLabel: i.label }) : t('{iLabel}', { iLabel: i.label }))}</strong>
                    <span className="modd-hist-sub">{i.by ?? t('Someone')} · {ageShort(i.at)}</span>
                    {i.reason && <span className="modd-hist-reason">{i.reason}</span>}
                </span>
            </li>
        ))}
    </ul>
);

/**
 * One dialog for Warn / Time out / Kick / Ban (SPEC 5.7), opened from the member menu's Moderate section, the
 * Members tab, the report rows and the Mod inbox. Options on the left, the member's history on the right (stacked
 * under 800 px). Every default (canned reasons, "reason required", lengths) and the warn ladder come from the
 * server's `GET mod-settings`; the history is `GET members/:uid/cases`. The server's 409 `RECENT_ACTION` /
 * `ALREADY_BANNED` / `ALREADY_TIMED_OUT` are asked about in plain words and re-sent with the matching flag.
 *
 * Reasons are PUBLIC: the member sees them. Focus starts on the first control (never the destructive button); Enter
 * in the reason box is a newline, so a stray Enter can never ban anyone. After acting: a toast with the case number,
 * with Undo for a timeout and for a ban that deleted no messages (a ban or kick that deleted messages has no Undo).
 */
export const ModerateMemberDialog: React.FC<ModerateMemberDialogProps> = ({
    action, serverId, serverName, memberId, memberName, avatarUrl, subtitle, token, myPermissions, isOwner, requireReason: requireReasonProp = false, reportId, onDone, onOpenHistory, timedOutUntil, endTimeoutFirst = false, onClose, overlayStyle,
}) => {
    const { closing, handleClose } = useModalExit(onClose, 200);
    const toast = useToast();
    const titleId = useId();
    const reasonId = useId();
    const firedRef = useRef(false);
    const touchedRef = useRef(false);
    const canViewAudit = isOwner || hasPermission(myPermissions, Permissions.ADMINISTRATOR) || hasPermission(myPermissions, Permissions.VIEW_AUDIT_LOG);
    const hist = useModHistory(serverId, memberId, token);
    const { settings } = useModSettings(serverId, token);
    const requireReason = requireReasonProp || !!settings?.requireReason;
    const warnPending = hist.unavailable === 'pending' || !!settings?.pendingMigration;
    const actions = useMemo(() => availableActions(myPermissions, isOwner).filter(a => a !== 'warn' || !warnPending), [myPermissions, isOwner, warnPending]);
    const softbanOk = canSoftban(myPermissions, isOwner);
    const [form, setForm] = useState<ModForm>(() => initialForm(action, settings));
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string | null>(null);
    // The refusal is drawn under the form; on a short window that is below the fold, so pressing Warn looked like nothing
    // happened (moderation audit 2026-12-07). Bring it into view when it appears.
    const errorRef = useRef<HTMLDivElement>(null);
    useEffect(() => { if (error) errorRef.current?.scrollIntoView?.({ block: 'nearest', behavior: 'smooth' }); }, [error]);
    const [flags, setFlags] = useState<ConfirmFlags>({});
    const [prompt, setPrompt] = useState<string | null>(null);
    // End timeout: shown only to a viewer who can time out, and only while one is in force. `ending` is the confirmation step.
    const until = useMemo(() => activeTimeoutUntil(timedOutUntil, hist.cases), [timedOutUntil, hist.cases]);
    const canEnd = actions.includes('timeout') && until !== null;
    const [endingWanted, setEndingWanted] = useState(endTimeoutFirst);
    const ending = canEnd && endingWanted;

    // The server's defaults arrive after the dialog opens: apply them until the moderator has chosen something themselves.
    useEffect(() => {
        if (!settings || touchedRef.current) return;
        setForm(prev => ({ ...initialForm(prev.action, settings), reason: prev.reason }));
    }, [settings]);

    // The preselected action may not be allowed (Warn on a server without its SQL): fall to the first allowed one.
    const effective: ModAction = actions.includes(form.action) ? form.action : (actions[0] ?? form.action);
    const f: ModForm = effective === form.action ? form : { ...initialForm(effective, settings), reason: form.reason };
    const blocked = blockedReason(f, requireReason);
    const preRecent = useMemo(() => (settings && !prompt ? recentFromHistory(hist.items, settings.confirmRecentMinutes) : null), [settings, hist.items, prompt]);
    const ladder = useMemo(
        () => (f.action === 'warn' && settings && hist.phase === 'ready' ? ladderPreview(settings.ladder, hist.openWarns, hist.more ? null : hist.cases.filter(c => c.action === 'warn')) : null),
        [f.action, settings, hist.phase, hist.openWarns, hist.more, hist.cases],
    );
    const showDuration = f.action === 'timeout' || f.action === 'ban';
    const showCleanup = f.action === 'ban' || (f.action === 'kick' && softbanOk);
    const presets = f.action === 'timeout' ? TIMEOUT_PRESETS : BAN_PRESETS;
    const segOptions: ClSegmentOption<ModAction>[] = actions.map(a => ({ value: a, label: ACTION_LABEL[a] }));
    const set = (patch: Partial<ModForm>) => { touchedRef.current = true; setForm({ ...f, ...patch }); setError(null); };
    const reasons = reasonChips(settings);

    const act = async () => {
        if (!token || blocked || busy || firedRef.current) return;
        firedRef.current = true;
        setBusy(true);
        setError(null);
        const headers = { Authorization: `Bearer ${token}` };
        const base = apiUrl`/servers/${serverId}/members/${memberId}`;
        try {
            const req = buildRequest(f, flags, { reportId });
            const res = await axios.post(`${base}/${req.path}`, req.body, { headers });
            const caseNumber = typeof res.data?.case_number === 'number' ? res.data.case_number : null;
            const ladderRes = (res.data?.ladder ?? null) as WarnLadderResult | null;
            const undo = undoPath(f);
            const message = successMessage(f, memberName, caseNumber, ladderRes);
            if (undo) {
                const run = () => {
                    const url = undo === 'unban' ? `${base}/unban` : `${base}/mute`;
                    axios.post(url, undo === 'unban' ? {} : { duration_seconds: 0 }, { headers })
                        .then(() => { toast.push({ kind: 'success', message: undo === 'unban' ? t('{memberName} is unbanned.', { memberName }) : t('{memberName}\'s timeout ended.', { memberName }) }); onDone?.({ action: f.action, caseNumber }); })
                        .catch(e => toast.push({ kind: 'error', message: classifyModError(e, t('That could not be undone.')).message }));
                };
                toast.push(undoToast({ message, onUndo: run }));
            } else {
                toast.push({ kind: 'success', message });
            }
            onDone?.({ action: f.action, caseNumber });
            handleClose();
        } catch (e) {
            firedRef.current = false;
            setBusy(false);
            const err = classifyModError(e);
            const ask = confirmPromptFor(err, f);
            if (ask) {
                setFlags(prev => ({ ...prev, ...(ask.flag === 'recent' ? { confirmRecent: true } : { confirmDuplicate: true }) }));
                setPrompt(ask.text);
                return;
            }
            setError(refusalText(err, f));
            if (err.kind === 'reason_required') document.getElementById(reasonId)?.focus();
        }
    };

    // Ends the timeout through the same route Undo uses. The server writes the audit entry and tells the member "You can chat again".
    const endIt = async () => {
        if (!token || busy || firedRef.current) return;
        firedRef.current = true;
        setBusy(true);
        setError(null);
        try {
            const req = endTimeoutRequest();
            await axios.post(`${apiUrl`/servers/${serverId}/members/${memberId}`}/${req.path}`, req.body, { headers: { Authorization: `Bearer ${token}` } });
            toast.push({ kind: 'success', message: endTimeoutDone(memberName) });
            onDone?.({ action: 'timeout', ended: true });
            handleClose();
        } catch (e) {
            firedRef.current = false;
            setBusy(false);
            setError(classifyModError(e, t('The timeout could not be ended. Check your connection and try again.')).message);
        }
    };

    const danger = f.action === 'kick' || f.action === 'ban';
    const asking = prompt !== null;
    const primary = asking ? 'Do it anyway' : primaryLabel(f, memberName);

    return (
        <ClModal open={!closing} onClose={handleClose} width={760} label={t('Moderate {memberName} in {serverName}', { memberName, serverName })} cardClassName="dlg-card modd-card" overlayStyle={overlayStyle}>
            <div className="modd-head">
                <EncryptedAvatar attachmentId={avatarUrl || undefined} userId={memberId} token={token} className="w-11 h-11 shrink-0" fallbackSize={22} disableClickProfile />
                <div className="modd-head-text">
                    <h2 className="modd-title" id={titleId}>{t('Moderate {memberName}', { memberName })}</h2>
                    <div className="modd-sub">{subtitle ?? t('In {serverName}. Moderators can see this in the audit log.', { serverName })}</div>
                </div>
            </div>
            <DialogBody className="modd-body">
                {actions.length === 0 ? (
                    <KitNote tone="caution">{t('You do not have permission to moderate members here.')}</KitNote>
                ) : ending ? null : (
                    <div className="modd-seg"><ClSegment options={segOptions} value={effective} onChange={a => { setForm(switchAction(f, a, settings)); setFlags({}); setPrompt(null); setError(null); }} /></div>
                )}
                <div className="modd-cols">
                    <div className="modd-main">
                        {action === 'warn' && warnPending && (
                            <KitNote tone="caution">{t('Warnings are not available on this server yet. You can time out, kick or ban instead.')}</KitNote>
                        )}
                        {canEnd && until && (
                            <KitNote tone="info" action={!ending ? <ClButton variant="primary" size="sm" onClick={() => { setEndingWanted(true); setError(null); }}>{tDynamic(END_TIMEOUT_LABEL)}</ClButton> : undefined}>
                                <span data-testid="modd-timed-out">{endTimeoutBanner(memberName, until)}</span>
                            </KitNote>
                        )}
                        {ending && <KitNote tone="caution"><span data-testid="modd-end-confirm">{endTimeoutPrompt(memberName)}</span></KitNote>}
                        {!ending && (<>
                        {prompt && <KitNote tone="caution"><span data-testid="modd-confirm">{prompt}</span></KitNote>}
                        {preRecent && <KitNote tone="caution"><span data-testid="modd-recent">{t('{recentText} Check that you are not repeating it.', { recentText: recentText(preRecent) })}</span></KitNote>}
                        {showDuration && (
                            <section className="modd-field" aria-label={t('How long')}>
                                <div className="modd-label">{t('How long')}</div>
                                <div className="modd-chips" role="group" aria-label={t('How long')}>
                                    {presets.map(p => (
                                        <button key={p.id} type="button" className="mk-pill modd-chip" aria-pressed={f.durationId === p.id} data-on={f.durationId === p.id || undefined} onClick={() => set({ durationId: p.id })}>{p.label}</button>
                                    ))}
                                    <button type="button" className="mk-pill modd-chip" aria-pressed={f.durationId === CUSTOM_ID} data-on={f.durationId === CUSTOM_ID || undefined} onClick={() => set({ durationId: CUSTOM_ID })}>{t('Custom…')}</button>
                                </div>
                                {f.durationId === CUSTOM_ID && (
                                    <div className="modd-custom">
                                        <ClInput type="text" inputMode="numeric" value={f.customAmount} aria-label={t('Custom length')} onChange={e => set({ customAmount: e.target.value })} style={{ width: 84 }} data-testid="modd-custom-amount" />
                                        <ClSelect options={UNIT_OPTIONS} value={f.customUnit} onChange={u => set({ customUnit: u })} ariaLabel={t('Unit')} />
                                    </div>
                                )}
                            </section>
                        )}
                        <section className="modd-field" aria-label={t('Reason')}>
                            <div className="modd-label">
                                <label htmlFor={reasonId}>{t('Reason')}{requireReason && <span className="modd-star" aria-hidden="true"> *</span>}</label>
                                <span className={`modd-req${requireReason ? ' is-required' : ''}`}>{(requireReason ? t('Required · {memberName} will see this', { memberName }) : t('Optional · {memberName} will see this', { memberName }))}</span>
                            </div>
                            <div className="modd-chips">
                                {reasons.map(r => (
                                    <button key={r.label + r.text} type="button" className="mk-pill modd-chip" aria-pressed={f.reason === r.text} data-on={f.reason === r.text || undefined} title={r.text} onClick={() => set({ reason: r.text })}>{r.label}</button>
                                ))}
                            </div>
                            <ClTextarea id={reasonId} value={f.reason} maxLength={MOD_REASON_MAX} rows={3} placeholder={f.action === 'warn' ? t('What should they do differently?') : t('Why? They will see this, and so will other moderators.')} onChange={e => set({ reason: e.target.value })} aria-required={requireReason} />
                        </section>
                        {f.action === 'warn' && (
                            <section className="modd-field" aria-label={t('Expires after')}>
                                <div className="modd-label">{t('Expires after')}</div>
                                <div className="modd-chips" role="group" aria-label={t('Expires after')}>
                                    {expiryChoices(settings).map(c => (
                                        <button key={c.id} type="button" className="mk-pill modd-chip" aria-pressed={f.expiryId === c.id} data-on={f.expiryId === c.id || undefined} onClick={() => set({ expiryId: c.id })}>{c.label}</button>
                                    ))}
                                </div>
                                {ladder?.text && <p className="modd-ladder" data-testid="modd-ladder" data-fires={ladder.fires ? '1' : undefined}>{ladder.text}</p>}
                            </section>
                        )}
                        {showCleanup && (
                            <section className="modd-field" aria-label={t('Clean-up')}>
                                <div className="modd-label">{(f.action === 'kick' ? t('Also delete their messages and let them rejoin') : t('Also delete their messages from'))}</div>
                                <ClSegment options={CLEANUP_IDS.map(id => ({ value: id, label: CLEANUP_LABEL[id] }))} value={f.cleanupId} onChange={v => set({ cleanupId: v })} />
                            </section>
                        )}
                        <ul className="modd-cons">
                            {consequences(f, memberName, settings).map((c, i) => <li key={i}><span className="modd-cons-dot" aria-hidden="true" />{c}</li>)}
                        </ul>
                        </>)}
                        {error && <div ref={errorRef} className="modd-error" role="alert" data-testid="modd-error">{error}</div>}
                    </div>
                    <aside className="modd-hist" aria-label={t('History')}>
                        <div className="modd-label"><span className="modd-label-l"><History size={13} aria-hidden="true" /> {' '}{t('History')}</span>{hist.phase === 'ready' && hist.openWarns > 0 && <span className="modd-warncount" data-testid="modd-open-warns">{t('{openWarns, plural, one {# open warning} other {# open warnings}}', { openWarns: hist.openWarns })}</span>}</div>
                        {hist.phase === 'loading' && <div className="modd-hist-empty" role="status">{t('Loading…')}</div>}
                        {hist.phase === 'error' && <div className="modd-hist-empty" role="status">{t('History did not load.')}{' '}<button type="button" className="mk-link" onClick={hist.retry}>{t('Try again')}</button></div>}
                        {hist.phase === 'unavailable' && <div className="modd-hist-empty" data-testid="modd-hist-unavailable">{(hist.unavailable === 'pending' ? t('History isn\'t available on this server yet.') : t('You can\'t see this member\'s history.'))}</div>}
                        {hist.phase === 'ready' && hist.items.length === 0 && <div className="modd-hist-empty">{t('Nothing yet. This is their first time.')}</div>}
                        {hist.phase === 'ready' && hist.items.length > 0 && <HistoryList items={hist.items.slice(0, 5)} />}
                        {onOpenHistory && canViewAudit && <button type="button" className="mk-link modd-full" onClick={() => { handleClose(); onOpenHistory(memberId); }}>{t('Full history')}</button>}
                    </aside>
                </div>
            </DialogBody>
            {ending ? (
                <DialogFooter hint={t('The member sees “You can chat again” and the audit log records who ended it.')}>
                    <ClButton variant="ghost" size="sm" onClick={() => { setEndingWanted(false); setError(null); }} disabled={busy}>{t('Keep timeout')}</ClButton>
                    <ClButton variant="primary" size="sm" loading={busy} onClick={() => void endIt()}>{tDynamic(END_TIMEOUT_LABEL)}</ClButton>
                </DialogFooter>
            ) : (
            <DialogFooter hint={blocked ?? footerHint(f)}>
                <ClButton variant="ghost" size="sm" onClick={handleClose}>{t('Cancel')}</ClButton>
                <ClButton variant={danger ? 'danger' : 'primary'} size="sm" disabled={!!blocked || actions.length === 0} loading={busy} onClick={() => void act()}>{primary}</ClButton>
            </DialogFooter>
            )}
            {/* Last in DOM order so the first control (the action switch) gets initial focus; placed top-right by CSS. */}
            <button type="button" className="mk-iconbtn modd-close" aria-label={t('Close')} onClick={handleClose}><X size={16} /></button>
        </ClModal>
    );
};
