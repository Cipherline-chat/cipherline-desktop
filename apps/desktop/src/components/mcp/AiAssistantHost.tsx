import { useEffect, useRef, useState } from 'react';
import { ClCheckbox, ClConfirm } from '../cl';
import { useAiAssistant } from '../../hooks/useAiAssistant';
import { startMcpExecutor } from '../../utils/mcpAssistant/wiring';
import type { CreateResult } from '../../utils/blueprint/blueprintApi';
import type { ClientStepsOutcome } from '../../utils/blueprint/clientSteps';
import type { McpReview } from '../../utils/mcpAssistant/types';
import { AiChangeReview } from './AiChangeReview';
import { useToast } from '../../contexts/ToastContext';

/**
 * The always-mounted host for "Connect an AI assistant" (docs/plans/mod-phase5b-mcp.md, mod-phase5c-mcp.md), rendered once by Dashboard beside
 * RulesHost. It does four things and holds no policy:
 *   1. answers the ops main asks for, with the user's own session (utils/mcpAssistant/executor.ts, batchOps.ts). `batch.apply` only ever arrives
 *      after the user clicked Apply on a review below;
 *   2. tells main which account is signed in, so a different account turns the feature off;
 *   3. shows the connection prompt (Allow / Allow and remember / Deny, with the match code), the "show real names this once?" prompt, the
 *      connected pill, and the REVIEW window for an assistant's proposed changes (Apply / Reject);
 *   4. keeps a "changes waiting for your review" pill when the review window was closed without an answer.
 * Nothing appears at all unless the user turned the feature on in Settings → Advanced.
 */
export function AiAssistantHost({ userId, onServerCreated }: { userId: string | null; onServerCreated?: (r: CreateResult) => Promise<ClientStepsOutcome | null> }) {
    const { api, state } = useAiAssistant();

    // The Dashboard's handler changes identity every render; the executor is installed once and always calls the latest one.
    const createdRef = useRef(onServerCreated);
    useEffect(() => { createdRef.current = onServerCreated; }, [onServerCreated]);
    useEffect(() => (api ? startMcpExecutor(api, { afterServerCreated: (r) => (createdRef.current ? createdRef.current(r) : Promise.resolve(null)) }) : undefined), [api]);
    useEffect(() => { if (api && userId) void api.bindAccount(userId).catch(() => undefined); }, [api, userId]);

    const [reviews, setReviews] = useState<McpReview[]>([]);
    const [hidden, setHidden] = useState<Set<string>>(new Set());
    // "Leave this out" choices live here, keyed by the review's fingerprint, so closing the window with Esc and reopening it from the pill keeps them.
    const [leftOut, setLeftOut] = useState<Record<string, string[]>>({});
    useEffect(() => {
        if (!api) return;
        void api.getReviews().then((r) => setReviews(Array.isArray(r) ? r : [])).catch(() => undefined);
        return api.onReviews((r) => setReviews(r));
    }, [api]);
    // A re-planned review (new fingerprint) is shown again even if the old one was hidden: the user never approves a list they did not see.
    const visible = reviews.find((r) => !hidden.has(r.fingerprint)) ?? null;

    // Tell the user how a change set they approved ended (applied / could not be applied) or that a review expired. Content-free: from main's public state.
    const toast = useToast();
    const outcome = state?.last_outcome ?? null;
    const outcomeKey = outcome ? `${outcome.id}:${outcome.status}` : null;
    const seenOutcome = useRef<string | null>(null);
    const primed = useRef(false);
    useEffect(() => {
        if (!state) return;
        // The first state we see is history (an outcome from before this window opened): remember it, announce nothing.
        if (!primed.current) { primed.current = true; seenOutcome.current = outcomeKey; return; }
        if (!outcome || outcomeKey === seenOutcome.current) return;
        seenOutcome.current = outcomeKey;
        if (outcome.status === 'applied') toast.push({ kind: outcome.needs_attention ? 'warning' : 'success', message: outcome.needs_attention ? 'The AI assistant’s changes were applied, but part of it still needs finishing (filters or cards). Check Server settings.' : 'The AI assistant’s changes were applied.', durationMs: 8000 });
        else if (outcome.status === 'failed' && outcome.code === 'AI_CHANGES_BLOCKED') toast.push({ kind: 'error', message: 'The AI assistant’s changes were not applied: AI changes are turned off for this server. Nothing was changed.', durationMs: 10_000 });
        else if (outcome.status === 'failed') toast.push({ kind: 'error', message: `The AI assistant’s changes could not be applied${outcome.code ? ` (${outcome.code})` : ''}. Part of it may have been applied.`, durationMs: 10_000 });
        else toast.push({ kind: 'info', message: 'An AI assistant’s changes expired without a review. Nothing was changed.', durationMs: 6000 });
    }, [state, outcome, outcomeKey, toast]);

    const pending = state?.pending[0] ?? null;
    const consent = state?.consents?.[0] ?? null;
    const connected = state?.connected ?? [];
    const [busy, setBusy] = useState(false);
    const [remember, setRemember] = useState(false);
    if (!api || !state?.enabled) return null;

    const pill = 'sd-mono';
    const pillStyle = {
        position: 'fixed', left: '50%', transform: 'translateX(-50%)', zIndex: 9000, display: 'flex', alignItems: 'center', gap: 8,
        padding: '3px 6px 3px 12px', borderRadius: 999, fontSize: 12, background: 'var(--cl-surface)', color: 'var(--cl-text)',
        border: '1px solid var(--cl-border)', WebkitAppRegion: 'no-drag',
    } as React.CSSProperties;
    const pillButton = { font: 'inherit', padding: '2px 10px', borderRadius: 999, border: '1px solid currentColor', background: 'transparent', color: 'inherit', cursor: 'pointer' } as React.CSSProperties;
    const waiting = reviews.filter((r) => hidden.has(r.fingerprint));

    return (
        <>
            {connected.length > 0 && (
                <div role="status" className={pill} style={{ ...pillStyle, top: 6 }}>
                    <span>AI assistant connected{connected.length > 1 ? ` (${connected.length})` : `: ${connected[0].name}`}</span>
                    <button type="button" onClick={() => { void api.disconnect('all'); }} style={pillButton}>Disconnect</button>
                </div>
            )}
            {!visible && waiting.length > 0 && (
                <div role="status" className={pill} style={{ ...pillStyle, top: connected.length > 0 ? 38 : 6 }} data-testid="ai-review-waiting">
                    <span>{waiting.length === 1 ? 'AI changes are waiting for your review' : `${waiting.length} sets of AI changes are waiting for your review`}</span>
                    <button type="button" onClick={() => setHidden((h) => { const n = new Set(h); for (const r of waiting) n.delete(r.fingerprint); return n; })} style={pillButton}>Review</button>
                </div>
            )}
            {visible && (
                <AiChangeReview
                    key={visible.fingerprint}
                    review={visible}
                    onDecide={(d, reason, leaveOut) => (leaveOut && leaveOut.length > 0
                        ? api.decideChangeSet(visible.change_set_id, d, visible.fingerprint, reason, leaveOut)
                        : api.decideChangeSet(visible.change_set_id, d, visible.fingerprint, reason))}
                    leftOut={leftOut[visible.fingerprint]}
                    onLeftOutChange={(ids) => setLeftOut((m) => ({ ...m, [visible.fingerprint]: ids }))}
                    onHide={() => setHidden((h) => new Set(h).add(visible.fingerprint))}
                />
            )}
            <ClConfirm
                open={!!pending && !visible}
                onClose={() => { if (pending) void api.decide(pending.id, 'deny'); }}
                onConfirm={() => {
                    if (!pending || busy) return;
                    setBusy(true);
                    void api.decide(pending.id, remember ? 'remember' : 'allow').finally(() => { setBusy(false); setRemember(false); });
                }}
                title={pending ? `Let ${pending.name} connect?` : ''}
                confirmLabel={remember ? 'Allow for 30 days' : 'Allow for this session'}
                cancelLabel="Deny"
                danger
                message={pending && (
                    <div style={{ display: 'grid', gap: 10 }}>
                        <p style={{ margin: 0 }}>
                            An AI assistant on this computer wants to work with servers you manage. The name comes from the assistant itself.
                            Check that it shows this code: <b className="sd-mono" style={{ fontSize: 16, letterSpacing: 2 }}>{pending.code}</b>
                        </p>
                        <p style={{ margin: 0 }}>
                            It <b>can</b> read your servers' structure, roles, protection and rule settings, the audit log and cases (people shown as
                            pseudonyms), test sample text against the rules, and <b>propose</b> changes. A proposal changes nothing until you review it and
                            press Apply here, in Cipherline. It <b>cannot</b> kick, ban, warn, delete anything, send messages, read messages, see member
                            names or the contents of word lists, or see your password or keys.
                        </p>
                        <p style={{ margin: 0, opacity: 0.8 }}>If you did not just start an AI assistant, choose Deny.</p>
                        <ClCheckbox checked={remember} onChange={setRemember} label={<span style={{ marginLeft: 8 }}>Remember this assistant for 30 days (reading only: every change is still reviewed)</span>} />
                    </div>
                )}
            />
            <ClConfirm
                open={!!consent && !pending && !visible}
                onClose={() => { if (consent) void api.decideConsent(consent.id, 'deny'); }}
                onConfirm={() => { if (consent) void api.decideConsent(consent.id, 'allow'); }}
                title={consent ? `Show ${consent.count} real username${consent.count === 1 ? '' : 's'} to ${consent.client}?` : ''}
                confirmLabel="Show this once"
                cancelLabel="Don’t show"
                danger
                message={consent && (
                    <div style={{ display: 'grid', gap: 10 }}>
                        <p style={{ margin: 0 }}>
                            By default the assistant only sees pseudonyms such as member-7f3a. It is asking to see the real usernames of {consent.count} {consent.count === 1 ? 'person' : 'people'}
                            {consent.server_name ? ` in ${consent.server_name}` : ''}. They will be sent to the assistant’s provider.
                        </p>
                        <p style={{ margin: 0 }}><b>The assistant’s reason (not checked by Cipherline):</b> {consent.reason || 'none given'}</p>
                        <p style={{ margin: 0, opacity: 0.8 }}>This applies to this one request only.</p>
                    </div>
                )}
            />
        </>
    );
}
