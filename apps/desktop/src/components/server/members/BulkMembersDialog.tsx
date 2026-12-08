import React, { useEffect, useId, useMemo, useRef, useState } from 'react';
import { Clock, Gavel, Shield, TriangleAlert, UserMinus, X } from 'lucide-react';
import { ClModal, ClButton, ClInput, ClProgress, ClSegment, ClSelect, ClTextarea } from '../../cl';
import type { ClSelectOption } from '../../cl';
import { DialogBody, DialogFooter } from '../../dialog/DialogFrame';
import { EncryptedAvatar } from '../../EncryptedAvatar';
import { KitNote } from '../kit/ModKit';
import { TypeToConfirmDialog } from '../kit/TypeToConfirmDialog';
import { useModalExit } from '../../../hooks/useModalExit';
import { useToast } from '../../../contexts/ToastContext';
import { MOD_REASON_MAX, cleanReason, type DurationUnit } from '../../../utils/moderationOptions';
import { roleSwatchBackground } from '../../../utils/roleStyle';
import type { RosterMember, RosterRole } from '../../../utils/serverRosterCache';
import {
    BAN_PRESETS, CLEANUP_LABEL, CUSTOM_ID, TIMEOUT_PRESETS, blockedReason, chosenSeconds, cleanupSeconds, initialForm, reasonChips, type ModForm,
} from '../moderate/moderateModel';
import { needsTypedConfirm } from '../moderate/banByIdModel';
import { useModSettings } from '../moderate/useModSettings';
import { bulkBan, bulkCase, bulkErrorMessage, bulkKick, bulkRole, estimateSeconds, type BulkOutcome } from './bulkMemberActions';
import { displayName, formatCount } from './memberListModel';
import '../../../styles/dialog-moderate.css';
import '../../../styles/server-members.css';
import { t } from '../../../i18n';

export type BulkKind = 'warn' | 'timeout' | 'kick' | 'ban' | 'role_add' | 'role_remove';

export interface BulkMembersDialogProps {
    kind: BulkKind;
    serverId: string;
    serverName: string;
    token: string | null;
    members: readonly RosterMember[];
    /** role_add / role_remove only. */
    role?: RosterRole | null;
    /** The viewer outranks this member (moderation only; the server re-checks). */
    canActOn: (m: RosterMember) => boolean;
    /** `removed` = members no longer in the server (kicked or banned), for the caller's selection. */
    onDone?: (r: { done: number; removed: string[] }) => void;
    onClose: () => void;
}

const UNIT_OPTIONS: ClSelectOption<DurationUnit>[] = [{ value: 'minutes', label: 'minutes' }, { value: 'hours', label: 'hours' }, { value: 'days', label: 'days' }];
const CLEANUP_IDS = ['none', '1h', '1d', '7d'];
const ICON: Record<BulkKind, React.ReactNode> = {
    warn: <TriangleAlert size={20} />, timeout: <Clock size={20} />, kick: <UserMinus size={20} />, ban: <Gavel size={20} />, role_add: <Shield size={20} />, role_remove: <Shield size={20} />,
};
const VERB: Record<BulkKind, string> = { get warn() { return t('Warn'); }, get timeout() { return t('Time out'); }, get kick() { return t('Kick'); }, get ban() { return t('Ban'); }, get role_add() { return t('Add'); }, get role_remove() { return t('Remove'); } };
const DONE_VERB: Record<BulkKind, string> = { warn: 'warned', get timeout() { return t('timed out'); }, kick: 'kicked', ban: 'banned', get role_add() { return t('given the role'); }, get role_remove() { return t('had the role removed'); } };
const people = (n: number) => `${formatCount(n)} ${n === 1 ? 'member' : 'members'}`;

function namesLine(ms: readonly RosterMember[]): string {
    const names = ms.slice(0, 3).map(displayName);
    const rest = ms.length - names.length;
    if (rest <= 0) return names.length <= 2 ? names.join(' and ') : t('{names} and {name}', { names: names.slice(0, -1).join(', '), name: names[names.length - 1] });
    return t('{names} and {rest} more', { names: names.join(', '), rest: formatCount(rest) });
}

/**
 * Warn, time out, kick, ban, or add / remove one role, for a selection from Server Settings → Members. Shows who is
 * included and who is skipped (outranked; for roles, already in that state), asks for the reason and length the
 * single-member dialog asks for, makes the moderator type the count for 10+ kicks or bans, then works through the
 * list at the rate limit's pace with a progress bar and a Stop button, and ends on a plain summary.
 */
export const BulkMembersDialog: React.FC<BulkMembersDialogProps> = ({ kind, serverId, serverName, token, members, role, canActOn, onDone, onClose }) => {
    const { closing, handleClose } = useModalExit(onClose, 200);
    const toast = useToast();
    const reasonId = useId();
    const isRole = kind === 'role_add' || kind === 'role_remove';
    const modAction = isRole ? 'warn' : kind;
    const { settings } = useModSettings(serverId, token);
    const requireReason = !isRole && !!settings?.requireReason;
    const touched = useRef(false);
    const [form, setForm] = useState<ModForm>(() => initialForm(modAction, settings));
    useEffect(() => { if (settings && !touched.current) setForm(f => ({ ...initialForm(modAction, settings), reason: f.reason })); }, [settings, modAction]);
    const set = (patch: Partial<ModForm>) => { touched.current = true; setForm(f => ({ ...f, ...patch })); setNote(null); };

    // Who is in, who is skipped and why.
    const { included, skipNote } = useMemo(() => {
        const one = (n: number, single: string, plural: string) => `${people(n)} ${n === 1 ? single : plural}, so they are skipped.`;
        if (isRole && role) {
            const has = (m: RosterMember) => m.role_ids.includes(role.role_id);
            const inc = members.filter(m => (kind === 'role_add' ? !has(m) : has(m)));
            const k = members.length - inc.length;
            return { included: inc, skipNote: k ? (kind === 'role_add' ? one(k, 'already has it', 'already have it') : one(k, 'doesn’t have it', 'don’t have it')) : null };
        }
        const inc = members.filter(canActOn);
        const k = members.length - inc.length;
        return { included: inc, skipNote: k ? one(k, 'has a role equal to or above yours', 'have a role equal to or above yours') : null };
    }, [members, isRole, role, kind, canActOn]);

    const [phase, setPhase] = useState<'form' | 'running' | 'done'>('form');
    const [progress, setProgress] = useState<{ done: number; total: number; waitingMs?: number }>({ done: 0, total: 0 });
    const [outcome, setOutcome] = useState<BulkOutcome | null>(null);
    const [note, setNote] = useState<string | null>(null);
    const [confirm, setConfirm] = useState(false);
    const stopped = useRef(false);

    const blocked = isRole ? null : blockedReason(form, requireReason);
    const n = included.length;
    const canStart = n > 0 && !blocked && !!token;
    const dur = chosenSeconds(form);
    const durLabel = (() => {
        if (kind !== 'timeout' && kind !== 'ban') return '';
        const p = form.durationId === CUSTOM_ID ? null : (kind === 'timeout' ? TIMEOUT_PRESETS : BAN_PRESETS).find(x => x.id === form.durationId);
        if (p) return p.seconds ? ` for ${p.label}` : ' forever';
        return dur.seconds ? ` for ${form.customAmount} ${form.customUnit}` : '';
    })();
    const title = isRole ? (kind === 'role_add' ? t('Add {count}', { count: role?.name ?? 'role' }) : t('Remove {count}', { count: role?.name ?? 'role' })) : `${VERB[kind]} ${people(members.length)}`;
    const primary = isRole
        ? `${kind === 'role_add' ? 'Add to' : 'Remove from'} ${people(n)}`
        : `${VERB[kind]} ${people(n)}${durLabel}`;
    const est = estimateSeconds(isRole ? 'role' : kind as 'warn' | 'timeout' | 'kick' | 'ban', n);

    const start = async () => {
        if (!token || !canStart) return;
        const ids = included.map(m => m.user_id);
        stopped.current = false;
        setProgress({ done: 0, total: ids.length });
        setPhase('running');
        setNote(null);
        const opts = { onProgress: (p: { done: number; total: number; waitingMs?: number }) => setProgress(p), stopped: () => stopped.current };
        const reason = cleanReason(form.reason);
        let r: BulkOutcome;
        try {
            if (kind === 'warn' || kind === 'timeout') {
                r = await bulkCase(serverId, token, ids, { action: kind, ...(reason ? { reason } : {}), ...(kind === 'timeout' && dur.seconds ? { duration_seconds: dur.seconds } : {}) }, opts);
            } else if (kind === 'kick') {
                r = await bulkKick(serverId, token, ids, reason, opts);
            } else if (kind === 'ban') {
                r = await bulkBan(serverId, token, ids, { reason, durationSeconds: dur.seconds ?? undefined, deleteMessageSeconds: cleanupSeconds(form.cleanupId) ?? undefined }, opts);
            } else {
                r = await bulkRole(serverId, token, ids, role!.role_id, kind === 'role_add', opts);
            }
        } catch (e) {
            setPhase('form');
            setNote(bulkErrorMessage(e) ?? t('That did not work. Check your connection and try again.'));
            return;
        }
        setOutcome(r);
        setPhase('done');
        if (r.ok.length) {
            toast.push({ kind: 'success', message: `${people(r.ok.length)} ${DONE_VERB[kind]}.` });
            onDone?.({ done: r.ok.length, removed: kind === 'kick' || kind === 'ban' ? r.ok : [] });
        }
    };
    const press = () => { if ((kind === 'kick' || kind === 'ban') && needsTypedConfirm(n)) setConfirm(true); else void start(); };
    const running = phase === 'running';
    const notRun = outcome ? n - outcome.ok.length - outcome.refused.length - outcome.failed.length : 0;

    return (
        <ClModal open={!closing} onClose={() => { if (!running) handleClose(); }} width={560} label={title} cardClassName="dlg-card modd-card">
            <div className="modd-head">
                <span className="mbi-ico" aria-hidden="true">{ICON[kind]}</span>
                <div className="modd-head-text">
                    <h2 className="modd-title">{title}</h2>
                    <div className="modd-sub">{isRole && role
                        ? <><span className="smp-role-dot" style={{ display: 'inline-block', marginRight: 6, background: roleSwatchBackground(role) ?? 'var(--cl-faint)' }} />{t('{count} selected in {serverName}', { count: people(members.length), serverName })}</>
                        : <>{t('Selected in {serverName}', { serverName })}</>}
                    </div>
                </div>
            </div>
            <DialogBody className="modd-body">
                <section className="modd-field" aria-label={t('Who')}>
                    <div className="smpb-who">
                        <span className="smpb-stack" aria-hidden="true">
                            {included.slice(0, 5).map(m => (
                                <span key={m.user_id} className="smpb-av"><EncryptedAvatar attachmentId={m.avatar_url} token={token} userId={m.user_id} bypassFriendGate disableClickProfile fallbackSize={12} className="w-[28px] h-[28px]" /></span>
                            ))}
                        </span>
                        <span className="smpb-names">{n > 0 ? namesLine(included) : t('Nobody to change')}</span>
                    </div>
                    {skipNote && <KitNote tone="caution">{skipNote}</KitNote>}
                </section>

                {phase === 'form' && !isRole && (kind === 'timeout' || kind === 'ban') && (
                    <section className="modd-field" aria-label={t('How long')}>
                        <div className="modd-label">{t('How long')}</div>
                        <div className="modd-chips" role="group" aria-label={t('How long')}>
                            {(kind === 'timeout' ? TIMEOUT_PRESETS : BAN_PRESETS).map(p => (
                                <button key={p.id} type="button" className="mk-pill modd-chip" aria-pressed={form.durationId === p.id} data-on={form.durationId === p.id || undefined} onClick={() => set({ durationId: p.id })}>{p.label}</button>
                            ))}
                            <button type="button" className="mk-pill modd-chip" aria-pressed={form.durationId === CUSTOM_ID} data-on={form.durationId === CUSTOM_ID || undefined} onClick={() => set({ durationId: CUSTOM_ID })}>{t('Custom…')}</button>
                        </div>
                        {form.durationId === CUSTOM_ID && (
                            <div className="modd-custom">
                                <ClInput type="text" inputMode="numeric" value={form.customAmount} aria-label={t('Custom length')} onChange={e => set({ customAmount: e.target.value })} style={{ width: 84 }} />
                                <ClSelect options={UNIT_OPTIONS} value={form.customUnit} onChange={u => set({ customUnit: u })} ariaLabel={t('Unit')} />
                            </div>
                        )}
                    </section>
                )}

                {phase === 'form' && !isRole && (
                    <section className="modd-field" aria-label={t('Reason')}>
                        <div className="modd-label">
                            <label htmlFor={reasonId}>{t('Reason')}{requireReason && <span className="modd-star" aria-hidden="true"> *</span>}</label>
                            <span className={`modd-req${requireReason ? ' is-required' : ''}`}>{(requireReason ? t('Required · they will see this') : t('Optional · they will see this'))}</span>
                        </div>
                        {reasonChips(settings).length > 0 && (
                            <div className="modd-chips">
                                {reasonChips(settings).map(r => (
                                    <button key={r.label + r.text} type="button" className="mk-pill modd-chip" aria-pressed={form.reason === r.text} data-on={form.reason === r.text || undefined} title={r.text} onClick={() => set({ reason: r.text })}>{r.label}</button>
                                ))}
                            </div>
                        )}
                        <ClTextarea id={reasonId} value={form.reason} maxLength={MOD_REASON_MAX} rows={2} placeholder={t('Why? Each member sees this, and so do other moderators.')} onChange={e => set({ reason: e.target.value })} aria-required={requireReason} />
                    </section>
                )}

                {phase === 'form' && kind === 'ban' && (
                    <section className="modd-field" aria-label={t('Clean-up')}>
                        <div className="modd-label">{t('Also delete their messages from')}</div>
                        <ClSegment options={CLEANUP_IDS.map(id => ({ value: id, label: CLEANUP_LABEL[id] }))} value={form.cleanupId} onChange={v => set({ cleanupId: v })} />
                    </section>
                )}

                {phase !== 'form' && (
                    <section className="modd-field" aria-label={t('Progress')} aria-live="polite">
                        <div className="modd-label">
                            <span>{(running ? t('Working… {done} of {total}', { done: formatCount(progress.done), total: formatCount(progress.total) }) : t('Done'))}</span>
                            {running && progress.waitingMs ? <span className="modd-req">{t('Waiting {ceil} s for the rate limit', { ceil: Math.ceil(progress.waitingMs / 1000) })}</span> : null}
                        </div>
                        <ClProgress value={progress.total ? (progress.done / progress.total) * 100 : 0} done={!running} />
                        {outcome && (
                            <ul className="smpb-sum">
                                {outcome.ok.length > 0 && <li className="is-ok">{people(outcome.ok.length)} {DONE_VERB[kind]}</li>}
                                {outcome.refused.length > 0 && <li className="is-bad">{t('{count} refused by the server (protected role, higher role, or no longer here)', { count: people(outcome.refused.length) })}</li>}
                                {outcome.failed.length > 0 && <li className="is-bad">{t('{count} failed. Check your connection and try them again.', { count: people(outcome.failed.length) })}</li>}
                                {notRun > 0 && <li>{t('{notRun} not done: stopped', { notRun: people(notRun) })}</li>}
                            </ul>
                        )}
                    </section>
                )}
                {note && <div className="modd-error" role="alert">{note}</div>}
            </DialogBody>
            <DialogFooter hint={phase === 'form'
                ? (blocked ?? (est >= 20 ? (est >= 90 ? t('This takes about {round} minutes to stay within the rate limit.', { round: Math.round(est / 60) }) : t('This takes about {est} seconds to stay within the rate limit.', { est })) : kind === 'ban' ? t('They see the reason. Deleted messages can’t be restored.') : isRole ? t('Saved in the audit log.') : t('Each one gets a case in the log.')))
                : running ? t('Keep this open until it finishes, or press Stop.') : undefined}>
                {phase === 'form' && (<>
                    <ClButton variant="ghost" size="sm" onClick={handleClose}>{t('Cancel')}</ClButton>
                    <ClButton variant={kind === 'kick' || kind === 'ban' ? 'danger' : 'primary'} size="sm" disabled={!canStart} onClick={press}>{primary}</ClButton>
                </>)}
                {running && <ClButton variant="ghost" size="sm" onClick={() => { stopped.current = true; }}>{t('Stop')}</ClButton>}
                {phase === 'done' && <ClButton variant="primary" size="sm" onClick={handleClose}>{t('Close')}</ClButton>}
            </DialogFooter>
            <button type="button" className="mk-iconbtn modd-close" aria-label={t('Close')} disabled={running} onClick={handleClose}><X size={16} /></button>
            <TypeToConfirmDialog
                open={confirm}
                onClose={() => setConfirm(false)}
                onConfirm={() => { setConfirm(false); void start(); }}
                title={`${VERB[kind]} ${people(n)}?`}
                message={kind === 'ban'
                    ? <>{t('They are kept out of {serverName}', { serverName })}{durLabel === ' forever' ? ' ' + t('until a moderator lifts it') : durLabel ? durLabel : ''}{(form.cleanupId !== 'none' ? t('. Their recent messages are deleted too.') : t('.'))}</>
                    : <>{t('They are removed from {serverName} and can rejoin with an invite.', { serverName })}</>}
                expected={String(n)}
                confirmLabel={`${VERB[kind]} ${people(n)}`}
                hint={kind === 'ban' ? t('Deleted messages can’t be brought back.') : undefined}
            />
        </ClModal>
    );
};
