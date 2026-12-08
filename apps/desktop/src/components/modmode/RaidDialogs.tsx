import { useState } from 'react';
import { ClCheckbox, ClConfirm, ClInput, ClSelect } from '../cl';
import { CANNED_REASONS, MOD_REASON_MAX } from '../../utils/moderationOptions';
import { banDurations, DELETE_WINDOWS, type Progress } from './raidActions';
import { AGE_SHORT, isNewAccount, type AgeBucket } from './raidSignals';
import { ago, plural } from './raidFormat';
import { t } from '../../i18n';

export type BulkMode = 'ban' | 'kick' | 'delete';

export interface BulkOptions { durationSeconds?: number; reason: string; deleteRecent: boolean; /** Delete only: how far back. */ windowSeconds?: number }

function ProgressLine({ p }: { p: Progress | null }) {
    if (!p) return null;
    return (
        <div aria-live="polite">
            <div className="rv-progress" role="progressbar" aria-valuemin={0} aria-valuemax={p.total} aria-valuenow={p.done}><i style={{ width: `${p.total ? (p.done / p.total) * 100 : 0}%` }} /></div>
            <p className="rv-help" style={{ marginTop: 6 }}>
                {(p.waitingMs ? t('{done} of {total} done · waiting {ceil} s for the rate limit', { done: p.done, total: p.total, ceil: Math.ceil(p.waitingMs / 1000) }) : t('{done} of {total} done', { done: p.done, total: p.total }))}
            </p>
        </div>
    );
}

function NameList({ ids, nameOf }: { ids: readonly string[]; nameOf: (id: string) => string }) {
    return (
        <div className="rv-dlg-list" data-testid="rv-dlg-names">
            {ids.slice(0, 60).map(id => <div key={id} className="rv-name" style={{ padding: '2px 4px', fontSize: 12.5 }}>{nameOf(id)}</div>)}
            {ids.length > 60 && <div className="rv-sub" style={{ padding: '2px 4px' }}>{t('and {count} more', { count: ids.length - 60 })}</div>}
        </div>
    );
}

/** Ban / kick / delete for the current selection (B / K / Delete). The server re-checks every permission. */
export function BulkActionDialog({ mode, ids, nameOf, busy, progress, onConfirm, onClose, title }: {
    mode: BulkMode;
    ids: readonly string[];
    nameOf: (id: string) => string;
    busy: boolean;
    progress: Progress | null;
    onConfirm: (o: BulkOptions) => void;
    onClose: () => void;
    title?: string;
}) {
    const [durationId, setDurationId] = useState('perm');
    const [reason, setReason] = useState('');
    const [deleteRecent, setDeleteRecent] = useState(true);
    const [windowId, setWindowId] = useState('1d');
    const n = ids.length;
    const heading = title ?? (mode === 'ban' ? t('Ban {n}?', { n: plural(n, 'account') }) : mode === 'kick' ? t('Kick {n}?', { n: plural(n, 'account') }) : t('{n2, plural, =1 {Delete {nameOf}\'s messages?} other {Delete messages from {n}?}}', { nameOf: nameOf(ids[0]), n: plural(n, 'account'), n2: n }));
    const label = mode === 'ban' ? t('Ban {n}', { n }) : mode === 'kick' ? t('Kick {n}', { n }) : t('Delete messages');
    return (
        <ClConfirm
            open
            danger
            title={heading}
            confirmLabel={label}
            loading={busy}
            onClose={() => { if (!busy) onClose(); }}
            onConfirm={() => onConfirm({ durationSeconds: banDurations.find(d => d.id === durationId)?.seconds, reason, deleteRecent, windowSeconds: DELETE_WINDOWS.find(w => w.id === windowId)?.seconds })}
            width={460}
        >
            <div data-testid={`rv-dlg-${mode}`}>
                {mode === 'delete' && (
                    <>
                        <p className="rv-help">{t('{n2, plural, one {Deletes, for everyone, what they posted in that time, in every channel you can manage. It works whether or not you saw the messages here. It cannot be undone.} other {Deletes, for everyone, what these {n} posted in that time, in every channel you can manage. It works whether or not you saw the messages here. It cannot be undone.}}', { n: plural(n, 'account'), n2: n })}</p>
                        <div className="rv-dlg-row">
                            <label htmlFor="rv-del-window">{t('From')}</label>
                            <ClSelect<string> value={windowId} onChange={setWindowId} options={DELETE_WINDOWS.map(w => ({ value: w.id, label: w.label }))} ariaLabel={t('Delete messages from')} style={{ minWidth: 170 }} />
                        </div>
                    </>
                )}
                <NameList ids={ids} nameOf={nameOf} />
                {mode === 'ban' && (
                    <div className="rv-dlg-row">
                        <label htmlFor="rv-ban-len">{t('Length')}</label>
                        <ClSelect<string> value={durationId} onChange={setDurationId} options={banDurations.map(d => ({ value: d.id, label: d.label }))} ariaLabel={t('Ban length')} style={{ minWidth: 150 }} />
                    </div>
                )}
                {mode !== 'delete' && (
                    <>
                        <div className="rv-dlg-row" style={{ flexDirection: 'column', alignItems: 'stretch', gap: 4 }}>
                            <label htmlFor="rv-reason">{t('Reason')}{' '}<small>{t('optional · shown in the audit log')}</small></label>
                            <ClInput id="rv-reason" value={reason} maxLength={MOD_REASON_MAX} onChange={(e) => setReason(e.target.value)} placeholder={t('Raid / sock puppet')} />
                        </div>
                        <div className="rv-group-meta">
                            {CANNED_REASONS.slice(0, 4).map(r => <button key={r} type="button" className={`rv-btn is-sm${reason === r ? ' is-on' : ''}`} onClick={() => setReason(r)}>{r}</button>)}
                        </div>
                    </>
                )}
                {mode === 'ban' && (
                    <div style={{ marginTop: 10 }}>
                        <ClCheckbox checked={deleteRecent} onChange={setDeleteRecent} label={t('Also delete their messages from the last 24 hours')} />
                    </div>
                )}
                {n > 200 && mode === 'ban' && <p className="rv-help" style={{ marginTop: 8 }}>{t('Bans go out 200 at a time, two batches a minute.')}</p>}
                {mode === 'kick' && n > 10 && <p className="rv-help" style={{ marginTop: 8 }}>{t('Kicks go out about one a second.')}</p>}
                <p className="rv-help" style={{ marginTop: 8 }}>{t('Moderators, the owner and anyone above you in the role list are skipped by the server.')}</p>
                <ProgressLine p={progress} />
            </div>
        </ClConfirm>
    );
}

/** Join-wave clean-up: the accounts in the dragged range, "Also ban these accounts", "Watch this wave". */
export function WaveDialog({ ids, from, to, now, ageOf, nameOf, alsoBanDefault, busy, progress, onConfirm, onWatch, onClose }: {
    ids: readonly string[];
    from: number;
    to: number;
    now: number;
    ageOf: (id: string) => AgeBucket | undefined;
    nameOf: (id: string) => string;
    alsoBanDefault: boolean;
    busy: boolean;
    progress: Progress | null;
    onConfirm: (alsoBan: boolean) => void;
    onWatch: () => void;
    onClose: () => void;
}) {
    const [alsoBan, setAlsoBan] = useState(alsoBanDefault);
    const fresh = ids.filter(id => isNewAccount(ageOf(id))).length;
    return (
        <ClConfirm
            open
            danger
            title={t('Clean up a join wave of {count}?', { count: plural(ids.length, 'account') })}
            confirmLabel={alsoBan ? t('Clean up and ban {count}', { count: ids.length }) : t('Delete their messages')}
            loading={busy}
            onClose={() => { if (!busy) onClose(); }}
            onConfirm={() => onConfirm(alsoBan)}
            width={480}
        >
            <div data-testid="rv-dlg-wave">
                <p className="rv-help">{t('Joined between {ago} and {ago2} ago. {fresh} of {count} are accounts under a day old.', { ago: ago(now - from), ago2: ago(now - to), fresh, count: ids.length })}</p>
                <div className="rv-dlg-list">
                    {ids.slice(0, 60).map(id => {
                        const a = ageOf(id);
                        return (
                            <div key={id} style={{ display: 'flex', gap: 6, alignItems: 'center', padding: '2px 4px' }}>
                                <span className="rv-name" style={{ fontSize: 12.5 }}>{nameOf(id)}</span>
                                {a && <span className={`rv-badge ${isNewAccount(a) ? 'is-new' : 'is-left'}`}>{AGE_SHORT[a]}</span>}
                            </div>
                        );
                    })}
                    {ids.length > 60 && <div className="rv-sub" style={{ padding: '2px 4px' }}>{t('and {count} more', { count: ids.length - 60 })}</div>}
                </div>
                <ClCheckbox checked={alsoBan} onChange={setAlsoBan} label={t('Also ban these accounts')} />
                <p className="rv-help" style={{ marginTop: 6 }}>
                    {(alsoBan ? (alsoBanDefault ? t('Bans them and lets the server delete their messages from the last hour. On by default because at least half are new accounts.') : t('Bans them and lets the server delete their messages from the last hour.')) : (alsoBanDefault ? t('Deletes, for everyone, what they posted in the last hour, in every channel you can manage. On by default because at least half are new accounts.') : t('Deletes, for everyone, what they posted in the last hour, in every channel you can manage.')))}
                </p>
                <div className="rv-group-meta" style={{ marginTop: 6 }}>
                    <button type="button" className="rv-btn is-sm" onClick={onWatch} disabled={busy} data-testid="rv-watch-wave">{t('Watch this wave (30 days, this device)')}</button>
                </div>
                <ProgressLine p={progress} />
            </div>
        </ClConfirm>
    );
}
