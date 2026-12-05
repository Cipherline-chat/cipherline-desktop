import React, { useEffect, useMemo, useState } from 'react';
import { AlertTriangle, Sparkles } from 'lucide-react';
import { ClButton, ClCheckbox, ClInput, ClModal } from '../cl';
import { DialogHeader, DialogBody, DialogFooter, DialogError } from '../dialog/DialogFrame';
import { TemplateDiffReview } from '../server/templates/TemplateDiffReview';
import type { McpReview, McpDecideResult } from '../../utils/mcpAssistant/types';
import {
    APPLY_DELAY_MS, applyBlockedReason, applyCount, applyLabel, effectiveLeftOut, headlineFor, isTrustedClick, leaveOutIds, leaveOutNotes, planModelFor, requiredReds, tickedRequired, toggleLeftOut,
    viewOf, type ReviewGroupId,
} from './changeReviewModel';
import '../../styles/dialog-server.css';
import '../../styles/templates.css';
import '../../styles/mcp-review-groups.css';

/**
 * "Review changes": the ONE place an AI assistant's proposal turns into a real change (docs/plans/mod-phase5c-mcp.md). It shows every change in
 * plain words (the same wording and diff as "Apply a template"), the assistant's note labelled as not checked by Cipherline, the custom words the
 * assistant wants to add (shown to YOU only), and a tick for every red item. Apply is a person's click: disabled until the window has been on
 * screen for a second and is focused, and the click must be a trusted event. Esc closes the window but does NOT reject: the request stays
 * waiting (a small pill reopens it) and expires on its own after 10 minutes. Nothing here applies in the background.
 */
export const AiChangeReview: React.FC<{
    review: McpReview;
    onDecide: (decision: 'approve' | 'reject', reason?: string, leaveOut?: string[]) => Promise<McpDecideResult>;
    onHide: () => void;
    /** The groups left out of this review ("Leave this out"). When the host passes them (with `onLeftOutChange`) they survive closing and reopening the window. */
    leftOut?: readonly string[];
    onLeftOutChange?: (ids: string[]) => void;
}> = ({ review, onDecide, onHide, leftOut, onLeftOutChange }) => {
    const v = useMemo(() => viewOf(review), [review]);
    const [visibleMs, setVisibleMs] = useState(0);
    const [focused, setFocused] = useState(() => (typeof document === 'undefined' ? true : document.hasFocus()));
    const [ticks, setTicks] = useState<Set<number>>(new Set());
    const [rejecting, setRejecting] = useState(false);
    const [reason, setReason] = useState('');
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [ownLeft, setOwnLeft] = useState<string[]>([]);
    // What is left out: only groups this review has, and never all of them (a re-plan that removed a group cannot leave a stale choice behind).
    const left = useMemo(() => effectiveLeftOut(new Set((leftOut ?? ownLeft) as ReviewGroupId[]), v.groups), [leftOut, ownLeft, v.groups]);
    const toggleGroup = (id: ReviewGroupId) => {
        const ids = leaveOutIds(toggleLeftOut(left, id, v.groups), v.groups);
        if (onLeftOutChange) onLeftOutChange(ids); else setOwnLeft(ids);
    };
    const count = applyCount(v, left);
    const required = useMemo(() => requiredReds(v, left), [v, left]);
    const planModel = useMemo(() => planModelFor(v, left), [v, left]);
    const leftHas = (g: ReviewGroupId) => left.has(g);

    // The host keys this component by the review's fingerprint: a NEW review (another change set, or a re-plan after a conflict) mounts fresh, so the
    // one-second clock, the ticks and the reject box all start over and the user must read it again.
    useEffect(() => {
        const t0 = Date.now();
        const id = window.setInterval(() => setVisibleMs(Date.now() - t0), 100);
        const stop = window.setTimeout(() => window.clearInterval(id), APPLY_DELAY_MS + 400);
        return () => { window.clearInterval(id); window.clearTimeout(stop); };
    }, []);
    useEffect(() => {
        const on = () => setFocused(document.hasFocus());
        window.addEventListener('focus', on); window.addEventListener('blur', on);
        return () => { window.removeEventListener('focus', on); window.removeEventListener('blur', on); };
    }, []);

    const blocked = applyBlockedReason(v, { visibleForMs: visibleMs, focused, ticked: tickedRequired(required, ticks), busy, required: required.length });
    const decide = async (e: React.MouseEvent | React.KeyboardEvent, d: 'approve' | 'reject') => {
        if (d === 'approve' && (!isTrustedClick(e.nativeEvent) || blocked)) return;
        setBusy(true); setError(null);
        try {
            const r = await onDecide(d, d === 'reject' ? reason.trim() || undefined : undefined, d === 'approve' ? leaveOutIds(left, v.groups) : undefined);
            if (!r.ok) setError(r.code === 'STALE_REVIEW' ? 'This list just changed. Read the updated list and try again.' : r.code === 'BAD_SELECTION' ? 'That choice cannot be applied. Close this window, open it again and try once more.' : 'That request is no longer waiting.');
        } catch { setError('Cipherline could not record your answer. Try again.'); } finally { setBusy(false); }
    };
    const [clock, setClock] = useState(() => Date.now());
    useEffect(() => { const id = window.setInterval(() => setClock(Date.now()), 15_000); return () => window.clearInterval(id); }, []);
    const minutesLeft = Math.max(0, Math.ceil((v.expiresAt - clock) / 60_000));

    return (
        <ClModal open onClose={onHide} width={720} label="Review changes" closeOnOverlay={false} cardClassName="dlg-card dlg-card--srv dlg-card--tpl">
            <DialogHeader icon={<Sparkles size={18} strokeWidth={2.2} />} title="Review changes" subtitle={headlineFor(v, left)} />
            <DialogBody>
                <div data-testid="ai-review">
                    <div className="tpl-note" style={{ marginBottom: 10 }}>
                        <b>{v.client}</b> (code <b className="sd-mono">{v.code}</b>) is the name the assistant gave itself. It asked you to look at this; nothing has changed yet, and nothing changes unless you press Apply.
                    </div>
                    {v.note && (
                        <div className="tpl-note" style={{ marginBottom: 10 }} data-testid="ai-review-note">
                            <b>Assistant’s note (not checked by Cipherline):</b> {v.note}
                        </div>
                    )}
                    {v.replanned && <div className="tpl-note" role="status" style={{ marginBottom: 10 }} data-testid="ai-review-replanned">Someone changed this server while you were reviewing. Here’s the updated list.</div>}
                    {v.problems.length > 0 && (
                        <>
                            <div className="tpl-group-title"><AlertTriangle size={12} aria-hidden="true" /> Can’t be applied</div>
                            <ul className="tpl-problems">{v.problems.map((p) => <li key={p}>{p}</li>)}</ul>
                        </>
                    )}
                    {v.groups.length > 0 && (
                        <div className="mrg" data-testid="ai-review-groups" role="group" aria-label="What to apply">
                            <div className="tpl-group-title">What to apply <b>{count.applied} of {count.total}</b></div>
                            <p className="mrg-intro">Leave out anything you do not want. Only what stays is applied; you can keep just one group.</p>
                            <div className="tpl-rows" role="list">
                                {v.groups.map((g) => {
                                    const isLeft = leftHas(g.id);
                                    const last = !isLeft && count.applied === 1;
                                    return (
                                        <div className={`tpl-row mrg-row${isLeft ? ' mrg-left-out' : ''}`} role="listitem" key={g.id} data-testid="ai-review-group" data-group={g.id} data-left-out={isLeft ? 'true' : 'false'}>
                                            <span className="tpl-row-text mrg-text">
                                                <b className="mrg-label">{g.label}</b>
                                                <span className="mrg-meta">{g.changes} change{g.changes === 1 ? '' : 's'}{g.red > 0 ? `, ${g.red} needs your OK` : ''}</span>
                                                <span className="mrg-hint">{g.hint}</span>
                                            </span>
                                            <button type="button" className={`mrg-btn${isLeft ? ' is-on' : ''}`} aria-pressed={isLeft} aria-label={`Leave out ${g.label}`} disabled={last || busy} title={last ? 'At least one group has to stay.' : undefined} onClick={() => toggleGroup(g.id)}>
                                                {isLeft ? 'Left out' : 'Leave this out'}
                                            </button>
                                        </div>
                                    );
                                })}
                            </div>
                            {count.applied === 1 && <p className="mrg-intro" data-testid="ai-review-last-group">At least one group has to stay.</p>}
                            {leaveOutNotes(left, v.groups).map((n) => <div className="tpl-note" key={n} role="status" style={{ marginTop: 6 }}>{n}</div>)}
                        </div>
                    )}
                    {v.dangerous.length > 0 && (
                        <div style={{ marginBottom: 10 }} data-testid="ai-review-red">
                            <div className="tpl-group-title">Needs your OK <b>{required.length}</b></div>
                            <div className="tpl-rows">
                                {v.dangerous.map((t, i) => (required.includes(i) ? (
                                    <div className="tpl-row tpl-row--red" key={t}>
                                        <span className="tpl-row-mark" data-k="red" aria-hidden="true">!</span>
                                        <span className="tpl-row-text">
                                            <ClCheckbox checked={ticks.has(i)} onChange={(on) => setTicks((cur) => { const n = new Set(cur); if (on) n.add(i); else n.delete(i); return n; })} label={<span style={{ marginLeft: 8 }}>{t}</span>} />
                                        </span>
                                    </div>
                                ) : (
                                    <div className="tpl-row mrg-left-out" key={t} data-testid="ai-review-red-left-out">
                                        <span className="tpl-row-mark" aria-hidden="true">–</span>
                                        <span className="tpl-row-text">{t} <b>Left out, so it will not happen.</b></span>
                                    </div>
                                )))}
                            </div>
                        </div>
                    )}
                    {planModel && <TemplateDiffReview model={planModel} safetyMerge="keep_stronger" hasSafetyChange={false} onMerge={() => undefined} onChoose={() => undefined} warnings={[]} />}
                    {v.summary && (
                        <div data-testid="ai-review-new-server">
                            <div className="tpl-group-title">The new server will have <b>{v.summary.channels.length}</b> channels</div>
                            {v.summary.protection && <div className="tpl-note" style={{ marginBottom: 6 }}>{v.summary.protection}</div>}
                            <div className="tpl-left-list">{v.summary.channels.join(', ')}</div>
                            {v.summary.roles.length > 0 && <div className="tpl-left-list" style={{ marginTop: 6 }}>Roles: {v.summary.roles.join(', ')}</div>}
                            {v.summary.filters.length > 0 && <div className="tpl-left-list" style={{ marginTop: 6 }}>Filters: {v.summary.filters.join(', ')}</div>}
                            {v.summary.steps.map((s) => <div className="tpl-left-list" key={s}>{s}</div>)}
                        </div>
                    )}
                    {v.filters.length > 0 && !leftHas('filters') && (
                        <>
                            <div className="tpl-group-title">Message filters <b>{v.filters.length}</b></div>
                            <div className="tpl-rows" role="list">
                                {v.filters.map((f) => (
                                    <div className={`tpl-row${f.red ? ' tpl-row--red' : ''}`} role="listitem" key={f.text}>
                                        <span className="tpl-row-mark" data-k={f.red ? 'red' : f.kind === 'add' ? 'add' : 'change'} aria-hidden="true">{f.kind === 'add' ? '+' : f.kind === 'remove' ? '–' : '~'}</span>
                                        <span className="tpl-row-text">{f.text}</span>
                                    </div>
                                ))}
                            </div>
                        </>
                    )}
                    {v.words && !leftHas('filters') && (v.words.added.length > 0 || v.words.removed.length > 0) && (
                        <div data-testid="ai-review-words">
                            <div className="tpl-group-title">Blocked words ({v.words.mode === 'replace' ? 'replacing the list' : 'added to your list'}): only you can see these</div>
                            {v.words.added.length > 0 && <div className="tpl-left-list">Adding {v.words.added.length}: {v.words.added.join(', ')}</div>}
                            {v.words.removed.length > 0 && <div className="tpl-left-list">Removing {v.words.removed.length}: {v.words.removed.join(', ')}</div>}
                            <div className="tpl-note" style={{ marginTop: 6 }}>The list stays encrypted. The assistant can send words but can never read the list back.</div>
                        </div>
                    )}
                    {v.lockdown && !leftHas('lockdown') && (
                        <div className="tpl-rows" style={{ marginTop: 10 }} data-testid="ai-review-lockdown">
                            <div className={`tpl-row${v.lockdown.action === 'start' ? ' tpl-row--red' : ''}`}>
                                <span className="tpl-row-mark" data-k={v.lockdown.action === 'start' ? 'red' : 'change'} aria-hidden="true">{v.lockdown.action === 'start' ? '!' : '~'}</span>
                                <span className="tpl-row-text">{v.lockdown.text}</span>
                            </div>
                        </div>
                    )}
                    {v.warnings.map((w) => <div className="tpl-note" key={w} style={{ marginTop: 8 }}>{w}</div>)}
                    {rejecting && (
                        <div style={{ marginTop: 12 }}>
                            <ClInput value={reason} onChange={(e) => setReason(e.target.value)} maxLength={300} placeholder="Optional: tell the assistant why" aria-label="Why you are rejecting this" autoComplete="off" />
                        </div>
                    )}
                </div>
            </DialogBody>
            {error && <DialogError>{error}</DialogError>}
            <DialogFooter hint={blocked ?? `Expires in ${minutesLeft} min if you don’t answer. Code ${v.code}.`}>
                {rejecting
                    ? <ClButton variant="ghost" size="sm" disabled={busy} onClick={(e) => void decide(e, 'reject')}>Send rejection</ClButton>
                    : <ClButton variant="ghost" size="sm" disabled={busy} onClick={() => setRejecting(true)}>Reject</ClButton>}
                <span data-testid="ai-review-apply" style={{ display: 'contents' }}>
                    <ClButton size="sm" disabled={!!blocked} onClick={(e) => void decide(e, 'approve')}>{applyLabel(v, left)}</ClButton>
                </span>
            </DialogFooter>
        </ClModal>
    );
};

export default AiChangeReview;
