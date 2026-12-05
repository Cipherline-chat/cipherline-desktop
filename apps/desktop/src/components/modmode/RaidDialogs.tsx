import { useState } from 'react';
import { ClCheckbox, ClConfirm, ClInput, ClSelect } from '../cl';
import { CANNED_REASONS, MOD_REASON_MAX } from '../../utils/moderationOptions';
import { banDurations, DELETE_WINDOWS, type Progress } from './raidActions';
import { AGE_SHORT, isNewAccount, type AgeBucket } from './raidSignals';
import { ago, plural } from './raidFormat';

export type BulkMode = 'ban' | 'kick' | 'delete';

export interface BulkOptions { durationSeconds?: number; reason: string; deleteRecent: boolean; /** Delete only: how far back. */ windowSeconds?: number }

function ProgressLine({ p }: { p: Progress | null }) {
    if (!p) return null;
    return (
        <div aria-live="polite">
            <div className="rv-progress" role="progressbar" aria-valuemin={0} aria-valuemax={p.total} aria-valuenow={p.done}><i style={{ width: `${p.total ? (p.done / p.total) * 100 : 0}%` }} /></div>
            <p className="rv-help" style={{ marginTop: 6 }}>
                {p.done} of {p.total} done{p.waitingMs ? ` · waiting ${Math.ceil(p.waitingMs / 1000)} s for the rate limit` : ''}
            </p>
        </div>
    );
}

function NameList({ ids, nameOf }: { ids: readonly string[]; nameOf: (id: string) => string }) {
    return (
        <div className="rv-dlg-list" data-testid="rv-dlg-names">
            {ids.slice(0, 60).map(id => <div key={id} className="rv-name" style={{ padding: '2px 4px', fontSize: 12.5 }}>{nameOf(id)}</div>)}
            {ids.length > 60 && <div className="rv-sub" style={{ padding: '2px 4px' }}>and {ids.length - 60} more</div>}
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
    const heading = title ?? (mode === 'ban' ? `Ban ${plural(n, 'account')}?` : mode === 'kick' ? `Kick ${plural(n, 'account')}?` : n === 1 ? `Delete ${nameOf(ids[0])}'s messages?` : `Delete messages from ${plural(n, 'account')}?`);
    const label = mode === 'ban' ? `Ban ${n}` : mode === 'kick' ? `Kick ${n}` : 'Delete messages';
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
                        <p className="rv-help">Deletes, for everyone, what {n === 1 ? 'they' : `these ${plural(n, 'account')}`} posted in that time, in every channel you can manage. It works whether or not you saw the messages here. It cannot be undone.</p>
                        <div className="rv-dlg-row">
                            <label htmlFor="rv-del-window">From</label>
                            <ClSelect<string> value={windowId} onChange={setWindowId} options={DELETE_WINDOWS.map(w => ({ value: w.id, label: w.label }))} ariaLabel="Delete messages from" style={{ minWidth: 170 }} />
                        </div>
                    </>
                )}
                <NameList ids={ids} nameOf={nameOf} />
                {mode === 'ban' && (
                    <div className="rv-dlg-row">
                        <label htmlFor="rv-ban-len">Length</label>
                        <ClSelect<string> value={durationId} onChange={setDurationId} options={banDurations.map(d => ({ value: d.id, label: d.label }))} ariaLabel="Ban length" style={{ minWidth: 150 }} />
                    </div>
                )}
                {mode !== 'delete' && (
                    <>
                        <div className="rv-dlg-row" style={{ flexDirection: 'column', alignItems: 'stretch', gap: 4 }}>
                            <label htmlFor="rv-reason">Reason <small>optional · shown in the audit log</small></label>
                            <ClInput id="rv-reason" value={reason} maxLength={MOD_REASON_MAX} onChange={(e) => setReason(e.target.value)} placeholder="Raid / sock puppet" />
                        </div>
                        <div className="rv-group-meta">
                            {CANNED_REASONS.slice(0, 4).map(r => <button key={r} type="button" className={`rv-btn is-sm${reason === r ? ' is-on' : ''}`} onClick={() => setReason(r)}>{r}</button>)}
                        </div>
                    </>
                )}
                {mode === 'ban' && (
                    <div style={{ marginTop: 10 }}>
                        <ClCheckbox checked={deleteRecent} onChange={setDeleteRecent} label="Also delete their messages from the last 24 hours" />
                    </div>
                )}
                {n > 200 && mode === 'ban' && <p className="rv-help" style={{ marginTop: 8 }}>Bans go out 200 at a time, two batches a minute.</p>}
                {mode === 'kick' && n > 10 && <p className="rv-help" style={{ marginTop: 8 }}>Kicks go out about one a second.</p>}
                <p className="rv-help" style={{ marginTop: 8 }}>Moderators, the owner and anyone above you in the role list are skipped by the server.</p>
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
            title={`Clean up a join wave of ${plural(ids.length, 'account')}?`}
            confirmLabel={alsoBan ? `Clean up and ban ${ids.length}` : 'Delete their messages'}
            loading={busy}
            onClose={() => { if (!busy) onClose(); }}
            onConfirm={() => onConfirm(alsoBan)}
            width={480}
        >
            <div data-testid="rv-dlg-wave">
                <p className="rv-help">Joined between {ago(now - from)} and {ago(now - to)} ago. {fresh} of {ids.length} are accounts under a day old.</p>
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
                    {ids.length > 60 && <div className="rv-sub" style={{ padding: '2px 4px' }}>and {ids.length - 60} more</div>}
                </div>
                <ClCheckbox checked={alsoBan} onChange={setAlsoBan} label="Also ban these accounts" />
                <p className="rv-help" style={{ marginTop: 6 }}>
                    {alsoBan
                        ? 'Bans them and lets the server delete their messages from the last hour.'
                        // The server deletes by sender and time (RaidView doDelete, last hour), not what this device saw.
                        : 'Deletes, for everyone, what they posted in the last hour, in every channel you can manage.'}
                    {alsoBanDefault ? ' On by default because at least half are new accounts.' : ''}
                </p>
                <div className="rv-group-meta" style={{ marginTop: 6 }}>
                    <button type="button" className="rv-btn is-sm" onClick={onWatch} disabled={busy} data-testid="rv-watch-wave">Watch this wave (30 days, this device)</button>
                </div>
                <ProgressLine p={progress} />
            </div>
        </ClConfirm>
    );
}
