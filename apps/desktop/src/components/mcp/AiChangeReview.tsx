import React, { useEffect, useMemo, useState } from 'react';
import { AlertTriangle, Sparkles } from 'lucide-react';
import { ClButton, ClCheckbox, ClInput, ClModal } from '../cl';
import { DialogHeader, DialogBody, DialogFooter, DialogError } from '../dialog/DialogFrame';
import type { Resolution } from '@cipherline/shared';
import { CompactChangeReview, ReviewDrop, type ReviewApprovals } from '../server/templates/CompactChangeReview';
import { Ban, ListFilter } from 'lucide-react';
import { decisionsFor, deletionCount, deletionLabel, type Decision, type LiveLayout } from '../../utils/blueprint/changeTree';
import type { McpReview, McpDecideResult } from '../../utils/mcpAssistant/types';
import {
    APPLY_DELAY_MS, applyBlockedReason, applyCount, applyLabel, effectiveLeftOut, headlineFor, isTrustedClick, leaveOutIds, leaveOutNotes, planModelFor, requiredReds, toggleLeftOut, treeFor,
    viewOf, type ReviewGroupId,
} from './changeReviewModel';
import '../../styles/dialog-server.css';
import '../../styles/templates.css';
import '../../styles/mcp-review-groups.css';
import * as i18n from '../../i18n';

/**
 * "Review changes": the ONE place an AI assistant's proposal turns into a real change (docs/plans/mod-phase5c-mcp.md). It shows every change in
 * plain words (the same wording and diff as "Apply a template"), the assistant's note labelled as not checked by Cipherline, the custom words the
 * assistant wants to add (shown to YOU only), and a tick for every red item. Apply is a person's click: disabled until the window has been on
 * screen for a second and is focused, and the click must be a trusted event. Esc closes the window but does NOT reject: the request stays
 * waiting (a small pill reopens it) and expires on its own (10 minutes for the desktop bridge, 24 hours for a web assistant's change set).
 * Nothing here applies in the background.
 */
export const AiChangeReview: React.FC<{
    review: McpReview;
    onDecide: (decision: 'approve' | 'reject', reason?: string, leaveOut?: string[]) => Promise<McpDecideResult>;
    onHide: () => void;
    /** The groups left out of this review ("Leave this out"). When the host passes them (with `onLeftOutChange`) they survive closing and reopening the window. */
    leftOut?: readonly string[];
    onLeftOutChange?: (ids: string[]) => void;
    /**
     * "Keep yours" / "Use the assistant's" for something the server already has (a moderation section, the welcome). The host re-plans with the
     * choice and passes the NEW review (`answered_from` set): the window stays as it is. Absent: the decisions are shown read-only and yours is kept.
     */
    onChoose?: (ref: string, r: Resolution) => void;
    /** The decisions to show, remembered across re-plans by the host (a settled one leaves the plan). Default: this review's conflicts. */
    decisions?: Decision[];
    /** The decision being re-planned right now. */
    pendingRef?: string | null;
    /** The server's live channel list layout (dividers, divider categories), when the host has it: the channel preview draws them. */
    liveLayout?: LiveLayout | null;
}> = ({ review, onDecide, onHide, leftOut, onLeftOutChange, onChoose, decisions: hostDecisions, pendingRef = null, liveLayout = null }) => {
    const v = useMemo(() => viewOf(review), [review]);
    const [visibleMs, setVisibleMs] = useState(0);
    const [focused, setFocused] = useState(() => (typeof document === 'undefined' ? true : document.hasFocus()));
    // Ticks are the "Needs your OK" texts (stable across a re-plan; an index is not).
    const [ticks, setTicks] = useState<Set<string>>(new Set());
    const [gateRun, setGateRun] = useState(0); // bumped to start the one-second read gate over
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
    const decisions = useMemo(() => hostDecisions ?? decisionsFor(new Map(), planModel?.conflicts ?? [], {}), [hostDecisions, planModel]);
    const keptYours = useMemo(() => new Set(decisions.filter((d) => d.chosen === 'keep_mine' && hostDecisions).map((d) => d.ref)), [decisions, hostDecisions]);
    const tree = useMemo(() => treeFor(v, left, keptYours, liveLayout), [v, left, keptYours, liveLayout]);
    const deletes = deletionCount(tree.deletions);
    const leftHas = (g: ReviewGroupId) => left.has(g);

    // The host keys this component by the change set. A NEW review of it that the person did not cause (a re-plan because the server changed)
    // starts over: the one-second clock, the ticks and the reject box, so the user must read it again. A review that answers their own
    // "Keep yours / Use the assistant's" click (`answered_from` = the review they clicked in) keeps everything, ticks included for items still there.
    const [seenFp, setSeenFp] = useState(review.fingerprint);
    if (seenFp !== review.fingerprint) {
        setSeenFp(review.fingerprint);
        if (review.answered_from === seenFp) setTicks((cur) => new Set([...cur].filter((x) => v.dangerous.includes(x))));
        else { setTicks(new Set()); setRejecting(false); setReason(''); setError(null); setVisibleMs(0); setGateRun((n) => n + 1); }
    }
    useEffect(() => {
        const start = Date.now();
        const id = window.setInterval(() => setVisibleMs(Date.now() - start), 100);
        const stop = window.setTimeout(() => window.clearInterval(id), APPLY_DELAY_MS + 400);
        return () => { window.clearInterval(id); window.clearTimeout(stop); };
    }, [gateRun]);
    useEffect(() => {
        const on = () => setFocused(document.hasFocus());
        window.addEventListener('focus', on); window.addEventListener('blur', on);
        return () => { window.removeEventListener('focus', on); window.removeEventListener('blur', on); };
    }, []);

    const requiredTexts = useMemo(() => required.map((i) => v.dangerous[i]), [required, v.dangerous]);
    const tickedCount = requiredTexts.filter((x) => ticks.has(x)).length;
    const allTicked = requiredTexts.length > 0 && tickedCount === requiredTexts.length;
    const onTick = (texts: string[], on: boolean) => setTicks((cur) => { const n = new Set(cur); for (const x of texts) { if (on) n.add(x); else n.delete(x); } return n; });
    const approvals = useMemo<ReviewApprovals>(() => ({
        // an edit/delete row's red line is its text, or "text: why" when it says why it needs an OK (utils/mcpAssistant/batchOps.ts)
        textFor: (key) => { const r = v.direct.find((x) => x.key === key); if (!r || !r.red) return null; return requiredTexts.find((x) => x === r.text || x.startsWith(`${r.text}: `)) ?? null; },
        ticked: ticks, onTick,
    }), [v.direct, requiredTexts, ticks]);
    const blocked = applyBlockedReason(v, { visibleForMs: visibleMs, focused, ticked: tickedCount, busy, required: required.length });
    const decide = async (e: React.MouseEvent | React.KeyboardEvent, d: 'approve' | 'reject') => {
        if (d === 'approve' && (!isTrustedClick(e.nativeEvent) || blocked)) return;
        setBusy(true); setError(null);
        try {
            const r = await onDecide(d, d === 'reject' ? reason.trim() || undefined : undefined, d === 'approve' ? leaveOutIds(left, v.groups) : undefined);
            if (!r.ok) setError(r.code === 'STALE_REVIEW' ? i18n.t('This list just changed. Read the updated list and try again.') : r.code === 'BAD_SELECTION' ? i18n.t('That choice cannot be applied. Close this window, open it again and try once more.') : i18n.t('That request is no longer waiting.'));
        } catch { setError(i18n.t('Cipherline could not record your answer. Try again.')); } finally { setBusy(false); }
    };
    const [clock, setClock] = useState(() => Date.now());
    useEffect(() => { const id = window.setInterval(() => setClock(Date.now()), 15_000); return () => window.clearInterval(id); }, []);
    const minutesLeft = Math.max(0, Math.ceil((v.expiresAt - clock) / 60_000));
    // Cloud change sets wait up to 24 h; "Expires in 1432 min" says nothing.
    const expiryHint = minutesLeft >= 90
        ? i18n.t('Expires in about {hours} hours if you don’t answer. Code {code}.', { hours: Math.round(minutesLeft / 60), code: v.code })
        : i18n.t('Expires in {minutesLeft} min if you don’t answer. Code {code}.', { minutesLeft, code: v.code });
    // The 7-day undo covers the plan part only. Edits, deletes and member actions are applied directly, so the sheet must not promise otherwise.
    const hasDirect = v.direct.length > 0 && !leftHas('direct');
    const undoNote = hasDirect
        ? i18n.t('Changes from the plan can be undone for 7 days. Edits, deletes and member actions cannot be undone.')
        : planModel ? i18n.t('Nothing is deleted, and you can undo this for 7 days.') : undefined;

    return (
        <ClModal open onClose={onHide} width={720} label={i18n.t('Review changes')} closeOnOverlay={false} cardClassName="dlg-card dlg-card--srv dlg-card--tpl">
            <DialogHeader icon={<Sparkles size={18} strokeWidth={2.2} />} title={i18n.t('Review changes')} subtitle={headlineFor(v, left)} />
            <DialogBody>
                <div data-testid="ai-review">
                    <div className="tpl-note" style={{ marginBottom: 10 }}>
                        {i18n.tx('Asked by <b>{client}</b> (code <b2>{code}</b2>, the name the assistant gave itself). Nothing changes until you press Apply.', { client: v.client, code: v.code }, { b: (chunks) => <b>{chunks}</b>, b2: (chunks) => <b className="sd-mono">{chunks}</b> })}</div>
                    {v.note && (
                        <div className="tpl-note" style={{ marginBottom: 10 }} data-testid="ai-review-note">
                            <b>{i18n.t('Assistant’s note (not checked by Cipherline):')}</b> {v.note}
                        </div>
                    )}
                    {v.replanned && <div className="tpl-note" role="status" style={{ marginBottom: 10 }} data-testid="ai-review-replanned">{i18n.t('Someone changed this server while you were reviewing. Here’s the updated list.')}</div>}
                    {v.problems.length > 0 && (
                        <>
                            <div className="tpl-group-title"><AlertTriangle size={12} aria-hidden="true" /> {' '}{i18n.t('Can’t be applied')}</div>
                            <ul className="tpl-problems">{v.problems.map((p) => <li key={p}>{p}</li>)}</ul>
                        </>
                    )}
                    {(planModel || v.direct.length > 0 || v.filters.length > 0 || v.lockdown) && (
                        <CompactChangeReview
                            tree={tree} decisions={decisions} theirs="assistant" onChoose={busy ? undefined : onChoose} pendingRef={pendingRef} busy={busy || !!pendingRef}
                            note={undoNote} nothingToDo={false} approvals={approvals}
                            extra={<>
                                {v.words && !leftHas('filters') && (v.words.added.length > 0 || v.words.removed.length > 0) && (
                                    <div data-testid="ai-review-words">
                                        <ReviewDrop
                                            id="words" icon={<Ban size={15} strokeWidth={2.2} aria-hidden="true" />} title={i18n.t('Blocked words')}
                                            summary={(v.words.mode === 'replace' ? i18n.t('Replacing your list. Only you can see these.') : i18n.t('Added to your list. Only you can see these.'))}
                                            badges={<span className="ccr-badge">{v.words.added.length + v.words.removed.length}</span>}
                                        >
                                            {v.words.added.length > 0 && <div className="tpl-left-list">{i18n.t('Adding {count}: {added}', { count: v.words.added.length, added: v.words.added.join(', ') })}</div>}
                                            {v.words.removed.length > 0 && <div className="tpl-left-list">{i18n.t('Removing {count}: {removed}', { count: v.words.removed.length, removed: v.words.removed.join(', ') })}</div>}
                                            <div className="tpl-note">{i18n.t('The list stays encrypted. The assistant can send words but can never read the list back.')}</div>
                                        </ReviewDrop>
                                    </div>
                                )}
                                {v.groups.length > 1 && (
                                    <div className="mrg" data-testid="ai-review-groups" role="group" aria-label={i18n.t('What to apply')}>
                                        <ReviewDrop
                                            id="groups" icon={<ListFilter size={15} strokeWidth={2.2} aria-hidden="true" />} title={i18n.t('Apply only part of it')} defaultOpen={left.size > 0}
                                            summary={left.size > 0 ? i18n.t('Applying {applied} of {total} groups', { applied: count.applied, total: count.total }) : i18n.t('Leave out a group you do not want')}
                                            badges={left.size > 0 ? <span className="ccr-badge" data-b="decide">{i18n.t('{count} left out', { count: left.size })}</span> : undefined}
                                        >
                                            <div className="tpl-rows" role="list">
                                                {v.groups.map((g) => {
                                                    const isLeft = leftHas(g.id);
                                                    const last = !isLeft && count.applied === 1;
                                                    return (
                                                        <div className={`tpl-row mrg-row${isLeft ? ' mrg-left-out' : ''}`} role="listitem" key={g.id} data-testid="ai-review-group" data-group={g.id} data-left-out={isLeft ? 'true' : 'false'}>
                                                            <span className="tpl-row-text mrg-text">
                                                                <b className="mrg-label">{g.label}</b>
                                                                <span className="mrg-meta">{(g.red > 0 ? i18n.t('{changes, plural, one {# change, {red} needs your OK} other {# changes, {red} needs your OK}}', { red: g.red, changes: g.changes }) : i18n.t('{changes, plural, one {# change} other {# changes}}', { changes: g.changes }))}</span>
                                                            </span>
                                                            <button type="button" className={`mrg-btn${isLeft ? ' is-on' : ''}`} aria-pressed={isLeft} aria-label={i18n.t('Leave out {gLabel}', { gLabel: g.label })} disabled={last || busy} title={last ? i18n.t('At least one group has to stay.') : undefined} onClick={() => toggleGroup(g.id)}>
                                                                {(isLeft ? i18n.t('Left out') : i18n.t('Leave this out'))}
                                                            </button>
                                                        </div>
                                                    );
                                                })}
                                            </div>
                                            {count.applied === 1 && <p className="mrg-intro" data-testid="ai-review-last-group">{i18n.t('At least one group has to stay.')}</p>}
                                            {leaveOutNotes(left, v.groups).map((n) => <div className="tpl-note" key={n} role="status">{n}</div>)}
                                        </ReviewDrop>
                                    </div>
                                )}
                            </>}
                        />
                    )}
                    {v.summary && (
                        <div data-testid="ai-review-new-server">
                            <div className="tpl-group-title">{i18n.tx('The new server will have <b>{count}</b> channels', { count: v.summary.channels.length }, { b: (chunks) => <b>{chunks}</b> })}</div>
                            {v.summary.protection && <div className="tpl-note" style={{ marginBottom: 6 }}>{v.summary.protection}</div>}
                            <div className="tpl-left-list">{v.summary.channels.join(', ')}</div>
                            {v.summary.roles.length > 0 && <div className="tpl-left-list" style={{ marginTop: 6 }}>{i18n.t('Roles: {roles}', { roles: v.summary.roles.join(', ') })}</div>}
                            {v.summary.filters.length > 0 && <div className="tpl-left-list" style={{ marginTop: 6 }}>{i18n.t('Filters: {filters}', { filters: v.summary.filters.join(', ') })}</div>}
                            {v.summary.steps.map((st) => <div className="tpl-left-list" key={st}>{st}</div>)}
                        </div>
                    )}
                    {v.warnings.map((w) => <div className="tpl-note" key={w} style={{ marginTop: 8 }}>{w}</div>)}
                    {rejecting && (
                        <div style={{ marginTop: 12 }}>
                            <ClInput value={reason} onChange={(e) => setReason(e.target.value)} maxLength={300} placeholder={i18n.t('Optional: tell the assistant why')} aria-label={i18n.t('Why you are rejecting this')} autoComplete="off" />
                        </div>
                    )}
                </div>
            </DialogBody>
            {error && <DialogError>{error}</DialogError>}
            <DialogFooter hint={blocked ?? expiryHint}>
                {requiredTexts.length > 0 && (
                    <span className="ccr-approve-all" data-testid="ai-review-approve-all">
                        <ClCheckbox checked={allTicked} disabled={busy} onChange={(on) => onTick(requiredTexts, on)} label={<span className="ccr-tick-label">{i18n.t('Approve all changes')}</span>} />
                    </span>
                )}
                {rejecting
                    ? <ClButton variant="ghost" size="sm" disabled={busy} onClick={(e) => void decide(e, 'reject')}>{i18n.t('Send rejection')}</ClButton>
                    : <ClButton variant="ghost" size="sm" disabled={busy} onClick={() => setRejecting(true)}>{i18n.t('Reject')}</ClButton>}
                <span data-testid="ai-review-apply" style={{ display: 'contents' }}>
                    <ClButton size="sm" variant={deletes > 0 ? 'danger' : undefined} disabled={!!blocked || !!pendingRef} onClick={(e) => void decide(e, 'approve')}>{deletes > 0 ? i18n.t('{label} and delete {what}', { label: applyLabel(v, left), what: deletionLabel(tree.deletions) ?? '' }) : applyLabel(v, left)}</ClButton>
                </span>
            </DialogFooter>
        </ClModal>
    );
};

export default AiChangeReview;
