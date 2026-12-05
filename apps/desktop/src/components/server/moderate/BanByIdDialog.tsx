import React, { useEffect, useId, useMemo, useRef, useState } from 'react';
import axios from 'axios';
import { Gavel, X } from 'lucide-react';
import { ClModal, ClButton, ClSegment, ClSelect, ClTextarea, ClInput } from '../../cl';
import type { ClSelectOption } from '../../cl';
import { DialogBody, DialogFooter } from '../../dialog/DialogFrame';
import { useModalExit } from '../../../hooks/useModalExit';
import { useToast } from '../../../contexts/ToastContext';
import { apiUrl } from '../../../utils/apiPath';
import { MOD_REASON_MAX, type DurationUnit } from '../../../utils/moderationOptions';
import { KitNote } from '../kit/ModKit';
import { TypeToConfirmDialog } from '../kit/TypeToConfirmDialog';
import {
    BAN_PRESETS, CLEANUP_LABEL, CUSTOM_ID, blockedReason, buildRequest, classifyModError, initialForm, reasonChips, type ModForm,
} from './moderateModel';
import {
    BAN_BY_ID_MAX, ROW_LABEL, flagsFor, isFailure, isOverridable, needsTypedConfirm, parseIds, rowFromError, runBanBatch, summarize, type BanRow,
} from './banByIdModel';
import { useModSettings } from './useModSettings';
import '../../../styles/dialog-moderate.css';

export interface BanByIdDialogProps {
    serverId: string;
    serverName: string;
    token: string | null;
    /** Forces "reason required" on; the dialog also reads the server's own setting. */
    requireReason?: boolean;
    /** Called when the run finishes (or is closed after banning someone), so the caller can refresh its ban list. */
    onDone?: (r: { banned: number; total: number }) => void;
    onClose: () => void;
}

const UNIT_OPTIONS: ClSelectOption<DurationUnit>[] = [{ value: 'minutes', label: 'minutes' }, { value: 'hours', label: 'hours' }, { value: 'days', label: 'days' }];
const CLEANUP_IDS = ['none', '1h', '1d', '7d'];
const shortId = (id: string) => `${id.slice(0, 8)}…${id.slice(-4)}`;

/**
 * Ban people by user id, including people who never joined this server (pre-emptive ban). Paste ids (one per line or
 * comma separated), choose a reason, a length and an optional message clean-up; each id is banned one after another
 * with `POST members/:uid/ban` (the route is rate limited), and every id gets its own result: banned, already banned
 * (with "Replace"), not found, protected, or failed. Ten or more asks the moderator to type the count first.
 * The reason is public: banned people see it.
 */
export const BanByIdDialog: React.FC<BanByIdDialogProps> = ({ serverId, serverName, token, requireReason: requireReasonProp = false, onDone, onClose }) => {
    const { closing, handleClose } = useModalExit(onClose, 200);
    const toast = useToast();
    const reasonId = useId();
    const idsId = useId();
    const { settings } = useModSettings(serverId, token);
    const requireReason = requireReasonProp || !!settings?.requireReason;
    const touched = useRef(false);
    const [text, setText] = useState('');
    const [form, setForm] = useState<ModForm>(() => initialForm('ban', settings));
    const [phase, setPhase] = useState<'form' | 'running' | 'done'>('form');
    const [rows, setRows] = useState<BanRow[]>([]);
    const [confirm, setConfirm] = useState(false);
    const [note, setNote] = useState<string | null>(null);
    const cancelled = useRef(false);
    const [total, setTotal] = useState(0);

    useEffect(() => {
        if (!settings || touched.current) return;
        setForm(prev => ({ ...initialForm('ban', settings), reason: prev.reason }));
    }, [settings]);

    const parsed = useMemo(() => parseIds(text), [text]);
    const blocked = blockedReason(form, requireReason);
    const set = (patch: Partial<ModForm>) => { touched.current = true; setForm(f => ({ ...f, ...patch })); setNote(null); };
    const canStart = parsed.ids.length > 0 && !blocked && parsed.invalid.length === 0;
    const reasons = reasonChips(settings);
    const headers = { Authorization: `Bearer ${token}` };

    const sendOne = async (id: string, flags = {}): Promise<number | null> => {
        const req = buildRequest(form, flags);
        const res = await axios.post(apiUrl`/servers/${serverId}/members/${id}/ban`, req.body, { headers });
        return typeof res.data?.case_number === 'number' ? res.data.case_number : null;
    };

    const patchRow = (row: BanRow) => setRows(rs => rs.map(r => (r.id === row.id ? { ...r, ...row, message: row.message } : r)));

    const start = async () => {
        if (!token || !canStart) return;
        const ids = parsed.ids;
        setTotal(ids.length);
        cancelled.current = false;
        setRows(ids.map(id => ({ id, status: 'queued' })));
        setPhase('running');
        setNote(null);
        const r = await runBanBatch({ ids, send: id => sendOne(id), onRow: patchRow, isCancelled: () => cancelled.current });
        setPhase('done');
        if (r.stopped === 'reason_required') { setNote('This server asks for a reason. Add one and run the rest again.'); document.getElementById(reasonId)?.focus(); }
        if (r.banned > 0) { toast.push({ kind: 'success', message: `${r.banned} ${r.banned === 1 ? 'person' : 'people'} banned.` }); onDone?.({ banned: r.banned, total: ids.length }); }
    };

    const retryOne = async (row: BanRow) => {
        patchRow({ id: row.id, status: 'working' });
        try {
            const caseNumber = await sendOne(row.id, flagsFor(row.status));
            patchRow({ id: row.id, status: 'banned', caseNumber });
            onDone?.({ banned: 1, total: 1 });
        } catch (e) { patchRow({ id: row.id, ...rowFromError(classifyModError(e)) }); }
    };

    const requeue = () => { setText(pending.map(r => r.id).join("\n")); setRows([]); setPhase('form'); setNote(null); };
    const pending = rows.filter(r => r.status === 'skipped' || r.status === 'rate' || r.status === 'error');
    const done = rows.filter(r => r.status !== 'queued' && r.status !== 'working').length;
    const label = (() => {
        const n = parsed.ids.length;
        if (n === 0) return 'Ban';
        const d = form.durationId === CUSTOM_ID ? null : BAN_PRESETS.find(p => p.id === form.durationId);
        return `Ban ${n} ${n === 1 ? 'person' : 'people'}${d ? (d.seconds ? ` for ${d.label}` : ' forever') : ''}`;
    })();
    const press = () => { if (needsTypedConfirm(parsed.ids.length)) setConfirm(true); else void start(); };
    const running = phase === 'running';

    return (
        <ClModal open={!closing} onClose={() => { if (!running) handleClose(); }} width={640} label={`Ban by ID in ${serverName}`} cardClassName="dlg-card modd-card">
            <div className="modd-head">
                <span className="mbi-ico" aria-hidden="true"><Gavel size={20} /></span>
                <div className="modd-head-text">
                    <h2 className="modd-title">Ban by ID</h2>
                    <div className="modd-sub">Keep people out of {serverName}, even if they never joined.</div>
                </div>
            </div>
            <DialogBody className="modd-body">
                {phase === 'form' ? (
                    <>
                        <section className="modd-field" aria-label="User ids">
                            <div className="modd-label">
                                <label htmlFor={idsId}>User ids</label>
                                <span className="modd-req" data-testid="mbi-count">{parsed.ids.length} of {BAN_BY_ID_MAX} max</span>
                            </div>
                            <ClTextarea id={idsId} value={text} rows={5} placeholder={'One id per line, or separated by commas\n00000000-0000-4000-8000-000000000001'} spellCheck={false} onChange={e => setText(e.target.value)} className="mbi-ids" />
                            {parsed.invalid.length > 0 && <div className="modd-error" role="alert" data-testid="mbi-invalid">Not a user id: {parsed.invalid.slice(0, 3).map(shortToken).join(', ')}{parsed.invalid.length > 3 ? ` and ${parsed.invalid.length - 3} more` : ''}. User ids look like 00000000-0000-4000-8000-000000000001.</div>}
                            {parsed.truncated && <KitNote tone="caution">Only the first {BAN_BY_ID_MAX} ids will be banned. Do the rest in a second batch.</KitNote>}
                            {parsed.duplicates > 0 && <div className="modd-hist-empty">{parsed.duplicates} repeated id{parsed.duplicates === 1 ? '' : 's'} ignored.</div>}
                        </section>
                        <section className="modd-field" aria-label="How long">
                            <div className="modd-label">How long</div>
                            <div className="modd-chips" role="group" aria-label="How long">
                                {BAN_PRESETS.map(p => (
                                    <button key={p.id} type="button" className="mk-pill modd-chip" aria-pressed={form.durationId === p.id} data-on={form.durationId === p.id || undefined} onClick={() => set({ durationId: p.id })}>{p.label}</button>
                                ))}
                                <button type="button" className="mk-pill modd-chip" aria-pressed={form.durationId === CUSTOM_ID} data-on={form.durationId === CUSTOM_ID || undefined} onClick={() => set({ durationId: CUSTOM_ID })}>Custom…</button>
                            </div>
                            {form.durationId === CUSTOM_ID && (
                                <div className="modd-custom">
                                    <ClInput type="text" inputMode="numeric" value={form.customAmount} aria-label="Custom length" onChange={e => set({ customAmount: e.target.value })} style={{ width: 84 }} />
                                    <ClSelect options={UNIT_OPTIONS} value={form.customUnit} onChange={u => set({ customUnit: u })} ariaLabel="Unit" />
                                </div>
                            )}
                        </section>
                        <section className="modd-field" aria-label="Reason">
                            <div className="modd-label">
                                <label htmlFor={reasonId}>Reason{requireReason && <span className="modd-star" aria-hidden="true"> *</span>}</label>
                                <span className={`modd-req${requireReason ? ' is-required' : ''}`}>{requireReason ? 'Required' : 'Optional'} · they will see this</span>
                            </div>
                            <div className="modd-chips">
                                {reasons.map(r => (
                                    <button key={r.label + r.text} type="button" className="mk-pill modd-chip" aria-pressed={form.reason === r.text} data-on={form.reason === r.text || undefined} title={r.text} onClick={() => set({ reason: r.text })}>{r.label}</button>
                                ))}
                            </div>
                            <ClTextarea id={reasonId} value={form.reason} maxLength={MOD_REASON_MAX} rows={2} placeholder="Why? They will see this, and so will other moderators." onChange={e => set({ reason: e.target.value })} aria-required={requireReason} />
                        </section>
                        <section className="modd-field" aria-label="Clean-up">
                            <div className="modd-label">Also delete their messages from</div>
                            <ClSegment options={CLEANUP_IDS.map(id => ({ value: id, label: CLEANUP_LABEL[id] }))} value={form.cleanupId} onChange={v => set({ cleanupId: v })} />
                        </section>
                        {note && <div className="modd-error" role="alert">{note}</div>}
                    </>
                ) : (
                    <section className="modd-field" aria-label="Results">
                        <div className="modd-label"><span>{running ? `Banning ${done} of ${total}` : 'Done'}</span><span className="modd-req" data-testid="mbi-summary">{summarize(rows)}</span></div>
                        {note && <div className="modd-error" role="alert">{note}</div>}
                        <ul className="mbi-rows" data-testid="mbi-rows">
                            {rows.map(r => (
                                <li key={r.id} className="mbi-row" data-status={r.status}>
                                    <code className="mbi-id" title={r.id}>{shortId(r.id)}</code>
                                    <span className={`mbi-st${r.status === 'banned' ? ' is-ok' : isFailure(r.status) || isOverridable(r.status) ? ' is-bad' : ''}`}>{ROW_LABEL[r.status]}{r.status === 'banned' && r.caseNumber ? ` · Case #${r.caseNumber}` : ''}</span>
                                    {r.message && r.status !== 'banned' && <span className="mbi-msg">{r.message}</span>}
                                    {isOverridable(r.status) && !running && <button type="button" className="mk-link mbi-act" onClick={() => void retryOne(r)}>{r.status === 'already' ? 'Replace' : 'Ban anyway'}</button>}
                                </li>
                            ))}
                        </ul>
                    </section>
                )}
            </DialogBody>
            <DialogFooter hint={phase === 'form' ? (blocked ?? "Banned people see the reason. Deleted messages can't be brought back.") : running ? 'Each ban is sent in turn to stay within the rate limit.' : undefined}>
                {phase === 'form' && (<>
                    <ClButton variant="ghost" size="sm" onClick={handleClose}>Cancel</ClButton>
                    <ClButton variant="danger" size="sm" disabled={!canStart} onClick={press}>{label}</ClButton>
                </>)}
                {running && <ClButton variant="ghost" size="sm" onClick={() => { cancelled.current = true; }}>Stop</ClButton>}
                {phase === 'done' && (<>
                    {pending.length > 0 && <ClButton variant="ghost" size="sm" onClick={requeue}>Edit and run again</ClButton>}
                    <ClButton variant="primary" size="sm" onClick={handleClose}>Close</ClButton>
                </>)}
            </DialogFooter>
            <button type="button" className="mk-iconbtn modd-close" aria-label="Close" disabled={running} onClick={handleClose}><X size={16} /></button>
            <TypeToConfirmDialog
                open={confirm}
                onClose={() => setConfirm(false)}
                onConfirm={() => { setConfirm(false); void start(); }}
                title={`Ban ${parsed.ids.length} people?`}
                message={<>They are kept out of {serverName}{form.durationId === 'forever' ? ' until a moderator lifts it' : ''}.{form.cleanupId !== 'none' ? ' Their recent messages are deleted too.' : ''}</>}
                expected={String(parsed.ids.length)}
                confirmLabel={`Ban ${parsed.ids.length} people`}
                hint="Deleted messages can't be brought back."
            />
        </ClModal>
    );
};

const shortToken = (t: string) => (t.length > 24 ? `${t.slice(0, 22)}…` : t);

