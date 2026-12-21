import React, { useEffect, useMemo, useRef, useState } from 'react';
import { AlertTriangle, ShieldAlert, ShieldCheck, Sparkles, Trash2 } from 'lucide-react';
import { ClButton, ClCheckbox, ClInput, ClModal } from '../cl';
import { DialogHeader, DialogBody, DialogFooter, DialogError } from '../dialog/DialogFrame';
import type { Resolution } from '@cipherline/shared';
import { CompactChangeReview, ReviewDrop, type ReviewApprovals } from '../server/templates/CompactChangeReview';
import { Ban, ListFilter } from 'lucide-react';
import { decisionsFor, deletionCount, deletionLabel, type Decision, type LiveLayout } from '../../utils/blueprint/changeTree';
import type { McpReview, McpDecideResult } from '../../utils/mcpAssistant/types';
import {
    APPLY_DELAY_MS, ASSIST_LABEL, applyBlockedReason, applyCount, applyLabel, assistGroupsOf, deletedContainers, effectiveLeftOut, headlineFor, isTrustedClick, leaveOutIds, leaveOutNotes,
    lowerGroups, planModelFor, requiredReds, toggleLeftOut, treeFor, viewOf, type ReviewGroupId,
} from './changeReviewModel';
import type { AssistGroup } from '../../utils/mcpAssistant/recommended';
import type { DeleteImpact } from '../../utils/blueprint/blueprintApi';
import '../../styles/dialog-server.css';
import '../../styles/templates.css';
import '../../styles/mcp-review-groups.css';
import '../../styles/mcp-review-assist.css';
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
    /**
     * "Use Cipherline's recommended settings instead of the AI's" changed: the host re-plans with these groups and passes the NEW review
     * (`answered_from` set), like a "Keep yours" answer. Absent: the choice is not offered.
     */
    onAssist?: (groups: AssistGroup[]) => void;
    /** A re-plan for the recommended settings is running. */
    assistPending?: boolean;
    /** How many messages the deletes would destroy (asked when Apply is pressed). Absent or null: the count is shown as unknown. */
    loadDeleteImpact?: (ids: { channels: string[]; categories: string[] }) => Promise<DeleteImpact | null>;
}> = ({ review, onDecide, onHide, leftOut, onLeftOutChange, onChoose, decisions: hostDecisions, pendingRef = null, liveLayout = null, onAssist, assistPending = false, loadDeleteImpact }) => {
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
    // "Approve all changes" is an intent, not a snapshot: while it is on, every item that needs an OK is ticked, also after a re-plan (the
    // recommended settings it picks re-plan the list). Unticking any one item, or Approve all itself, ends it.
    const [approveAll, setApproveAll] = useState(false);
    const [seenFp, setSeenFp] = useState(review.fingerprint);
    if (seenFp !== review.fingerprint) {
        setSeenFp(review.fingerprint);
        if (review.answered_from === seenFp) setTicks((cur) => (approveAll ? new Set(v.dangerous) : new Set([...cur].filter((x) => v.dangerous.includes(x)))));
        else { setTicks(new Set()); setApproveAll(false); setRejecting(false); setReason(''); setError(null); setVisibleMs(0); setGateRun((n) => n + 1); }
    }
    useEffect(() => {
        const start = Date.now();
        const id = window.setInterval(() => setVisibleMs(Date.now() - start), 100);
        // The last word is the real elapsed time: a throttled background window may skip interval ticks, and the gate must not stay shut.
        const stop = window.setTimeout(() => { window.clearInterval(id); setVisibleMs(Date.now() - start); }, APPLY_DELAY_MS + 400);
        return () => { window.clearInterval(id); window.clearTimeout(stop); };
    }, [gateRun]);
    useEffect(() => {
        // Focus is read again on every way it can change, AND on any press inside the window: a press is proof the window is in front, even
        // when the window's own focus event fired before this listener existed (owner 2026-12-12: Apply stayed off until a dropdown was opened).
        const on = () => setFocused(document.hasFocus());
        const press = () => { if (document.hasFocus()) setFocused(true); };
        window.addEventListener('focus', on); window.addEventListener('blur', on); document.addEventListener('visibilitychange', on);
        window.addEventListener('pointerdown', press, true); window.addEventListener('keydown', press, true);
        on();
        return () => {
            window.removeEventListener('focus', on); window.removeEventListener('blur', on); document.removeEventListener('visibilitychange', on);
            window.removeEventListener('pointerdown', press, true); window.removeEventListener('keydown', press, true);
        };
    }, []);

    const requiredTexts = useMemo(() => required.map((i) => v.dangerous[i]), [required, v.dangerous]);
    const tickedCount = requiredTexts.filter((x) => ticks.has(x)).length;
    const allTicked = requiredTexts.length > 0 && tickedCount === requiredTexts.length;
    const onTick = (texts: string[], on: boolean) => {
        if (!on) setApproveAll(false);
        setTicks((cur) => { const n = new Set(cur); for (const x of texts) { if (on) n.add(x); else n.delete(x); } return n; });
    };
    // ── Cipherline's recommended settings ──
    const offerable = useMemo(() => (onAssist ? assistGroupsOf(v, left) : []), [onAssist, v, left]);
    const lower = useMemo(() => (onAssist ? lowerGroups(v, left) : []), [onAssist, v, left]);
    const [confirmedLower, setConfirmedLower] = useState<Set<AssistGroup>>(new Set());
    const setAssist = (groups: AssistGroup[]) => { if (onAssist && !assistPending && !busy) onAssist(groups); };
    const pickRecommended = (gs: readonly AssistGroup[]) => setAssist([...new Set([...v.assist, ...gs])]);
    // ── the confirmations before Apply: lowering security, then the messages a delete destroys ──
    type Ask = { kind: 'lower'; groups: AssistGroup[]; then: 'untick' | 'apply' } | { kind: 'delete'; impact: DeleteImpact | null; loading: boolean };
    const [ask, setAsk] = useState<Ask | null>(null);
    const dropRecommended = (gs: AssistGroup[]) => {
        const lowering = gs.filter((g) => v.assist.includes(g) && !confirmedLower.has(g));
        if (lowering.length) { setAsk({ kind: 'lower', groups: lowering, then: 'untick' }); return; }
        setAssist(v.assist.filter((g) => !gs.includes(g)));
    };
    const approvals = useMemo<ReviewApprovals>(() => ({
        // an edit/delete row's red line is its text, or "text: why" when it says why it needs an OK (utils/mcpAssistant/batchOps.ts)
        textFor: (key) => { const r = v.direct.find((x) => x.key === key); if (!r || !r.red) return null; return requiredTexts.find((x) => x === r.text || x.startsWith(`${r.text}: `)) ?? null; },
        ticked: ticks, onTick,
    }), [v.direct, requiredTexts, ticks]);
    const blocked = applyBlockedReason(v, { visibleForMs: visibleMs, focused, ticked: tickedCount, busy, required: required.length });
    const del = useMemo(() => deletedContainers(v, left), [v, left]);
    const asking = useRef(false);
    const decide = async (e: React.MouseEvent | React.KeyboardEvent, d: 'approve' | 'reject', passed: { lower?: boolean; deletes?: boolean } = {}) => {
        if (d === 'approve' && (!isTrustedClick(e.nativeEvent) || blocked || assistPending)) return;
        if (d === 'approve' && !passed.lower) {
            const unconfirmed = lower.filter((g) => !confirmedLower.has(g));
            if (unconfirmed.length) { setAsk({ kind: 'lower', groups: unconfirmed, then: 'apply' }); return; }
        }
        if (d === 'approve' && !passed.deletes && (del.channels.length > 0 || del.categories.length > 0)) {
            if (asking.current) return;
            asking.current = true;
            setAsk({ kind: 'delete', impact: null, loading: true });
            let impact: DeleteImpact | null = null;
            try { impact = loadDeleteImpact ? await loadDeleteImpact({ channels: del.channels.map((c) => c.id), categories: del.categories.map((c) => c.id) }) : null; } catch { impact = null; } finally { asking.current = false; }
            setAsk((a) => (a?.kind === 'delete' ? { kind: 'delete', impact, loading: false } : a));
            return;
        }
        setAsk(null);
        setBusy(true); setError(null);
        try {
            const r = await onDecide(d, d === 'reject' ? reason.trim() || (!v.canApply && v.problems.length ? i18n.t('Rejected in the app: this could not be applied. {problems}', { problems: v.problems.slice(0, 3).join(' ') }).slice(0, 300) : i18n.t('Rejected in the app (no reason given).')) : undefined, d === 'approve' ? leaveOutIds(left, v.groups) : undefined);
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
                    {offerable.length > 0 && (
                        <section className="ras" data-testid="ai-review-assist" aria-label={i18n.t('Cipherline’s recommended settings')} data-lower={lower.length > 0 ? 'true' : 'false'}>
                            <div className="ras-head">
                                <span className="ras-icon" aria-hidden="true">{lower.length ? <ShieldAlert size={15} strokeWidth={2.2} /> : <ShieldCheck size={15} strokeWidth={2.2} />}</span>
                                <span className="ras-title">{lower.length ? i18n.t('Some settings are less safe than Cipherline recommends') : i18n.t('Using Cipherline’s recommended settings')}</span>
                                {offerable.length > 1 && (
                                    <span className="ras-all" data-testid="ai-review-assist-all">
                                        <ClCheckbox
                                            checked={lower.length === 0} disabled={busy || assistPending}
                                            onChange={(on) => (on ? pickRecommended(offerable) : dropRecommended(offerable))}
                                            label={<span className="ccr-tick-label ccr-tick-label--sm">{i18n.t('Use for all')}</span>}
                                        />
                                    </span>
                                )}
                            </div>
                            <ul className="ras-list" role="list">
                                {offerable.map((g) => {
                                    const on = v.assist.includes(g);
                                    return (
                                        <li key={g} className="ras-row" data-testid="ai-review-assist-group" data-group={g} data-on={on ? 'true' : 'false'}>
                                            <ClCheckbox
                                                checked={on} disabled={busy || assistPending}
                                                onChange={(next) => (next ? pickRecommended([g]) : dropRecommended([g]))}
                                                label={<span className="ccr-tick-label"><b className="ras-group">{ASSIST_LABEL[g]()}</b><span className="ras-what">{i18n.t('Use Cipherline’s recommended settings instead of the AI’s')}</span></span>}
                                            />
                                            <div className="ras-why">
                                                <span className="ras-why-lead">{on ? i18n.t('The AI had set:') : i18n.t('The AI sets:')}</span>
                                                {' '}{(v.belowRecommended[g] ?? []).join(' ')}
                                            </div>
                                        </li>
                                    );
                                })}
                            </ul>
                            {assistPending && <div className="ras-status" role="status">{i18n.t('Updating the list…')}</div>}
                        </section>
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
                        <ClCheckbox
                            checked={allTicked} disabled={busy}
                            onChange={(on) => {
                                if (document.hasFocus()) setFocused(true);
                                onTick(requiredTexts, on);
                                setApproveAll(on);
                                // Approving everything picks Cipherline's recommended settings, never the AI's lower ones (owner 2026-12-12).
                                if (on && lower.length) pickRecommended(lower);
                            }}
                            label={<span className="ccr-tick-label">{i18n.t('Approve all changes')}</span>}
                        />
                    </span>
                )}
                {rejecting
                    ? <ClButton variant="ghost" size="sm" disabled={busy} onClick={(e) => void decide(e, 'reject')}>{i18n.t('Send rejection')}</ClButton>
                    : <ClButton variant="ghost" size="sm" disabled={busy} onClick={() => setRejecting(true)}>{i18n.t('Reject')}</ClButton>}
                <span data-testid="ai-review-apply" style={{ display: 'contents' }}>
                    <ClButton size="sm" variant={deletes > 0 ? 'danger' : undefined} disabled={!!blocked || !!pendingRef || assistPending} onClick={(e) => void decide(e, 'approve')}>{deletes > 0 ? i18n.t('{label} and delete {what}', { label: applyLabel(v, left), what: deletionLabel(tree.deletions) ?? '' }) : applyLabel(v, left)}</ClButton>
                </span>
            </DialogFooter>
            {ask?.kind === 'lower' && (
                <ClModal open onClose={() => setAsk(null)} width={460} label={i18n.t('Lower this server’s security?')} cardClassName="dlg-card" overlayStyle={{ zIndex: 10050 }}>
                    <DialogHeader tone="warn" icon={<ShieldAlert size={18} strokeWidth={2.2} />} title={i18n.t('Lower this server’s security?')} subtitle={i18n.t('You are choosing the AI’s settings over Cipherline’s recommended ones.')} />
                    <DialogBody>
                        <div className="ras-ask" data-testid="ai-review-lower-ask">
                            {ask.groups.map((g) => (
                                <div key={g} className="ras-ask-group">
                                    <b>{ASSIST_LABEL[g]()}</b>
                                    <ul>{(v.belowRecommended[g] ?? []).map((x) => <li key={x}>{x}</li>)}</ul>
                                </div>
                            ))}
                            <div className="ras-ask-note">{i18n.t('Your server will be less protected than Cipherline recommends. You can change these settings later in Server Settings.')}</div>
                        </div>
                    </DialogBody>
                    <DialogFooter>
                        <ClButton variant="ghost" size="sm" onClick={() => setAsk(null)}>{i18n.t('Keep recommended')}</ClButton>
                        <span data-testid="ai-review-lower-confirm" style={{ display: 'contents' }}><ClButton
                            variant="danger" size="sm"
                            onClick={(e) => {
                                const a = ask;
                                // The user has just read and accepted the lower settings, so "Approve all" stays on and covers them too.
                                setConfirmedLower((cur) => new Set([...cur, ...a.groups]));
                                if (a.then === 'untick') { setAsk(null); setAssist(v.assist.filter((g) => !a.groups.includes(g))); }
                                else void decide(e, 'approve', { lower: true });
                            }}
                        >{i18n.t('Lower security')}</ClButton></span>
                    </DialogFooter>
                </ClModal>
            )}
            {ask?.kind === 'delete' && (
                <ClModal open onClose={() => setAsk(null)} width={460} label={i18n.t('Delete messages for good?')} cardClassName="dlg-card" overlayStyle={{ zIndex: 10050 }}>
                    <DialogHeader tone="danger" icon={<Trash2 size={18} strokeWidth={2.2} />} title={deleteTitle(ask.impact, del)} subtitle={i18n.t('Deleted channels and their messages cannot be brought back from here.')} />
                    <DialogBody>
                        <div className="ras-ask" data-testid="ai-review-delete-ask" data-known={ask.impact ? 'true' : 'false'}>
                            {ask.loading
                                ? <div className="ras-ask-note">{i18n.t('Counting the messages…')}</div>
                                : <DeleteList impact={ask.impact} del={del} current={v.current} />}
                        </div>
                    </DialogBody>
                    <DialogFooter>
                        <ClButton variant="ghost" size="sm" onClick={() => setAsk(null)}>{i18n.t('Cancel')}</ClButton>
                        <span data-testid="ai-review-delete-confirm" style={{ display: 'contents' }}><ClButton variant="danger" size="sm" disabled={ask.loading} onClick={(e) => void decide(e, 'approve', { lower: true, deletes: true })}>{i18n.t('Delete and apply')}</ClButton></span>
                    </DialogFooter>
                </ClModal>
            )}
        </ClModal>
    );
};

type Deleted = ReturnType<typeof deletedContainers>;
const channelCount = (impact: DeleteImpact | null, del: Deleted): number => impact ? impact.channels.length : del.channels.length + del.categories.reduce((n, c) => n + c.channels, 0);
function deleteTitle(impact: DeleteImpact | null, del: Deleted): string {
    const channels = channelCount(impact, del);
    if (!impact) return i18n.t('{channels, plural, one {Delete # channel and everything in it?} other {Delete # channels and everything in them?}}', { channels });
    if (impact.messages === 0) return i18n.t('{channels, plural, one {Delete # channel? It has no messages.} other {Delete # channels? They have no messages.}}', { channels });
    return i18n.t('{messages, plural, one {# message will be deleted} other {# messages will be deleted}} across {channels, plural, one {# channel} other {# channels}}', { messages: impact.messages, channels });
}

/** The channels with the most messages first, a few at most; the rest summed. Names come from the review (the server's own names). */
const DeleteList: React.FC<{ impact: DeleteImpact | null; del: Deleted; current: ReturnType<typeof viewOf>['current'] }> = ({ impact, del, current }) => {
    if (!impact) return (
        <>
            <div className="ras-ask-note" data-testid="ai-review-delete-unknown">{i18n.t('Cipherline couldn’t count the messages in these channels right now. Every message in them will be deleted.')}</div>
            <ul className="ras-del">{[...del.channels.map((c) => `#${c.name}`), ...del.categories.map((c) => i18n.t('{name} (and {count} inside)', { name: c.name, count: c.channels }))].slice(0, 8).map((x) => <li key={x}><span>{x}</span></li>)}</ul>
        </>
    );
    const nameOf = (id: string): string => del.channels.find((c) => c.id === id)?.name ?? (current?.channels as Array<{ id?: string | null; name: string }> | undefined)?.find((c) => c.id === id)?.name ?? i18n.t('a channel');
    const rows = [...impact.channels].sort((a, b) => b.messages - a.messages);
    const shown = rows.slice(0, 6);
    const rest = rows.slice(6);
    return (
        <>
            <ul className="ras-del">
                {shown.map((c) => <li key={c.channel_id}><span>#{nameOf(c.channel_id)}</span><span className="ras-del-n">{i18n.t('{count, plural, one {# message} other {# messages}}', { count: c.messages })}</span></li>)}
                {rest.length > 0 && <li><span>{i18n.t('{count} more channels', { count: rest.length })}</span><span className="ras-del-n">{i18n.t('{count, plural, one {# message} other {# messages}}', { count: rest.reduce((n, c) => n + c.messages, 0) })}</span></li>}
            </ul>
            <div className="ras-ask-note">{i18n.t('Every member loses these messages, not only you.')}</div>
        </>
    );
};

export default AiChangeReview;
