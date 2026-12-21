import { useEffect, useMemo, useRef, useState } from 'react';
import { useToast } from '../../contexts/ToastContext';
import type { CreateResult } from '../../utils/blueprint/blueprintApi';
import type { ClientStepsOutcome } from '../../utils/blueprint/clientSteps';
import type { McpReview } from '../../utils/mcpAssistant/types';
import { realBatchDeps } from '../../utils/mcpAssistant/wiring';
import { runBatchOp } from '../../utils/mcpAssistant/batchOps';
import { realCloudApi, type CloudApi } from '../../utils/mcpAssistant/cloudApi';
import { AI_CHANGE_SET_EVENT } from '../../utils/mcpAssistant/cloudEvents';
import { CloudReviewController, sha256Hex, type CloudEvent, type CloudReviewDeps } from '../../utils/mcpAssistant/cloudReviews';
import { AiChangeReview } from './AiChangeReview';
import { viewOf } from './changeReviewModel';
import type { Resolution } from '@cipherline/shared';
import { reviewModel, type ConflictRow } from '../../utils/blueprint/templateApplyModel';
import { decisionsFor, rememberConflicts, type LiveLayout } from '../../utils/blueprint/changeTree';
import { fetchDeleteImpact, fetchLiveLayout, type DeleteImpact } from '../../utils/blueprint/blueprintApi';
import type { AssistGroup } from '../../utils/mcpAssistant/recommended';
import * as i18n from '../../i18n';

export const CLOUD_TICK_MS = 15_000;

type NotifyApi = { notifShow?: (p: { id: string; title: string; body: string; conv_id: string }) => Promise<void>; notifFlashTaskbar?: () => Promise<void> } | undefined;

/** The OS notification for a review that arrived while Cipherline is not in front ("ChatGPT wants to make 14 changes to Raid Night · Review"). Never applies anything. */
// eslint-disable-next-line react-refresh/only-export-components -- co-located pure helper (tested)
export function notifyCloudReview(review: McpReview, clientName: string, api: NotifyApi = typeof window !== 'undefined' ? window.electronAPI as NotifyApi : undefined, inFront: boolean = typeof document !== 'undefined' && document.hasFocus() && document.visibilityState !== 'hidden'): boolean {
    if (inFront || !api?.notifShow) return false;
    const headline = viewOf({ ...review, client: clientName }).headline;
    void api.notifShow({ id: `ai-review-${review.change_set_id}`, title: 'AI changes to review', body: `${headline} · Review`, conv_id: '' })?.catch?.(() => undefined);
    void api.notifFlashTaskbar?.()?.catch?.(() => undefined);
    return true;
}

/**
 * The always-mounted host for the CLOUD AI connector (docs/plans/cloud-mcp.md section 8), rendered once by Dashboard and
 * active whenever someone is signed in. An assistant on the web drafts a change set on Cipherline's
 * API; this host fetches the ones waiting (on start, on the `ai:change_set` poke, on reconnect), builds each review with the renderer pipeline,
 * and shows it in the "Review changes" window, one at a time, oldest first. Apply claims the set for this device and applies
 * it with the user's own session; nothing is applied in the background (utils/mcpAssistant/cloudReviews.ts holds the state machine).
 *
 * Esc keeps a review waiting behind a pill.
 */
export function CloudReviewHost({ token, userId, deviceId = null, onServerCreated, api: apiOverride, deps: depsOverride, loadLayout, loadDeleteImpact }: {
    token: string | null;
    userId: string | null;
    /** This device's id: sent as `X-Device-Id` on claim / release / result (the API ties a claim to one device). */
    deviceId?: string | null;
    onServerCreated?: (r: CreateResult) => Promise<ClientStepsOutcome | null>;
    /** Tests: the API (default: the real routes with `token`). */
    api?: CloudApi;
    /** Tests: replace any controller dependency. */
    deps?: Partial<CloudReviewDeps>;
    /** Tests: how the server's live channel layout is read (default: the API with `token`). */
    loadLayout?: (serverId: string) => Promise<LiveLayout>;
    /** Test hook: how the message count before a delete is read (default: GET servers/:sid/delete-impact). */
    loadDeleteImpact?: (serverId: string, ids: { channels: string[]; categories: string[] }) => Promise<DeleteImpact | null>;
}) {
    const toast = useToast();
    const tokenRef = useRef(token);
    useEffect(() => { tokenRef.current = token; }, [token]);
    const deviceRef = useRef(deviceId);
    useEffect(() => { deviceRef.current = deviceId; }, [deviceId]);
    const createdRef = useRef(onServerCreated);
    useEffect(() => { createdRef.current = onServerCreated; }, [onServerCreated]);

    const [reviews, setReviews] = useState<McpReview[]>([]);
    const [hidden, setHidden] = useState<Set<string>>(new Set());
    // "Leave this out" choices, keyed by the review's fingerprint, so Esc + the pill keep them (a re-plan has a new fingerprint and starts over).
    const [leftOut, setLeftOut] = useState<Record<string, string[]>>({});
    const ctlRef = useRef<CloudReviewController | null>(null);
    // "Keep yours / Use the assistant's", per change set: the answers, and every decision shown so far (a settled one leaves the re-planned list,
    // and its card must stay with the answer selected). A choice re-plans the set into a NEW review (new fingerprint), so these are keyed by set.
    const [answers, setAnswers] = useState<Record<string, { seen: Map<string, ConflictRow>; choices: Record<string, Resolution>; leftOut?: string[] }>>({});
    const [pendingRef, setPendingRef] = useState<string | null>(null);

    const eventRef = useRef<(e: CloudEvent) => void>(() => undefined);
    useEffect(() => { eventRef.current = (e: CloudEvent) => {
        const who = e.client;
        switch (e.kind) {
            case 'ready': notifyCloudReview(e.review, who); return;
            case 'applied': toast.push({ kind: e.needsAttention ? 'warning' : 'success', message: e.needsAttention ? `${who}’s changes were applied, but part of it still needs finishing (filters or cards). Check Server settings.` : `${who}’s changes were applied.`, durationMs: 8000 }); return;
            case 'failed':
                if (e.code === 'AI_CHANGES_DISABLED') toast.push({ kind: 'error', message: `${who}’s changes were not applied: the server’s owner turned off changes made through an AI assistant. Nothing was changed.`, durationMs: 10_000 });
                else if (e.code === 'CONFLICT') toast.push({ kind: 'error', message: `The server changed while you were reviewing, and ${who}’s changes can no longer be applied. Nothing was changed.`, durationMs: 10_000 });
                else toast.push({ kind: 'error', message: `${who}’s changes could not be applied (${e.code}). Part of it may have been applied.`, durationMs: 10_000 });
                return;
            case 'taken': toast.push({ kind: 'info', message: `${who}’s changes were already handled on another device, or they expired. Nothing was changed here.`, durationMs: 6000 }); return;
            case 'gone': toast.push({ kind: 'info', message: e.expired ? `${who}’s changes expired without a review. Nothing was changed.` : `${who}’s changes are no longer waiting (handled on another device, or withdrawn).`, durationMs: 6000 }); return;
            case 'rejected': return; // the person did it; the assistant is told
        }
    }; }, [toast]);

    useEffect(() => {
        if (!userId) return undefined;
        const batch = realBatchDeps({ afterServerCreated: (r) => (createdRef.current ? createdRef.current(r) : Promise.resolve(null)) });
        const ctl = new CloudReviewController({
            api: apiOverride ?? realCloudApi(() => tokenRef.current, () => deviceRef.current),
            plan: (a) => runBatchOp(batch, 'batch.plan', a),
            apply: (a) => runBatchOp(batch, 'batch.apply', a),
            sha256Hex,
            now: () => Date.now(),
            onChange: () => setReviews(ctl.reviews()),
            onEvent: (e) => eventRef.current(e),
            ...depsOverride,
        });
        ctlRef.current = ctl;
        void ctl.refresh();
        const poke = () => { void ctl.refresh(); };
        window.addEventListener(AI_CHANGE_SET_EVENT, poke);
        window.addEventListener('cipherline:ws-connected', poke);
        const t = window.setInterval(() => ctl.tick(), CLOUD_TICK_MS);
        return () => {
            window.removeEventListener(AI_CHANGE_SET_EVENT, poke);
            window.removeEventListener('cipherline:ws-connected', poke);
            window.clearInterval(t);
            ctl.dispose();
            if (ctlRef.current === ctl) ctlRef.current = null;
            setReviews([]); setHidden(new Set()); setLeftOut({}); setAnswers({});
        };
        // eslint-disable-next-line react-hooks/exhaustive-deps -- one controller per signed-in account; the overrides are test-only and fixed
    }, [userId]);

    const visible = useMemo(() => reviews.find((r) => !hidden.has(r.fingerprint)) ?? null, [reviews, hidden]);
    // The channel preview draws the server's dividers and divider categories too: one read of the live list per server shown (display only).
    const [layouts, setLayouts] = useState<Record<string, LiveLayout>>({});
    const askedLayout = useRef(new Set<string>());
    const layoutSid = visible?.server_id ?? null;
    useEffect(() => {
        if (!layoutSid || askedLayout.current.has(layoutSid)) return;
        askedLayout.current.add(layoutSid);
        const load = loadLayout ?? ((sid: string) => fetchLiveLayout(sid, tokenRef.current));
        load(layoutSid).then((l) => setLayouts((m) => ({ ...m, [layoutSid]: l }))).catch(() => askedLayout.current.delete(layoutSid));
    }, [layoutSid, loadLayout]);
    const waiting = reviews.filter((r) => r !== visible);
    const visibleConflicts = useMemo(() => {
        if (!visible) return [];
        const v = viewOf(visible);
        return v.rawPlan ? reviewModel(v.rawPlan, v.title).conflicts : [];
    }, [visible]);
    // Remember every conflict a review has shown, so a card answered "Use theirs" stays on screen after the re-plan drops it
    // (adjusting state while rendering, React's pattern for "derive from a changed value").
    const [seenConflicts, setSeenConflicts] = useState<typeof visibleConflicts | null>(null);
    if (seenConflicts !== visibleConflicts) {
        setSeenConflicts(visibleConflicts);
        if (visible && visibleConflicts.length) {
            const id = visible.change_set_id;
            setAnswers((m) => ({ ...m, [id]: { ...(m[id] ?? { choices: {} }), seen: rememberConflicts(m[id]?.seen ?? new Map(), visibleConflicts) } }));
        }
    }
    // Above the early return: hooks run in the same order on every render.
    const [assistPending, setAssistPending] = useState(false);
    if (!userId) return null;
    const mine = visible ? answers[visible.change_set_id] : undefined;
    const decisions = visible && mine ? decisionsFor(mine.seen, visibleConflicts, mine.choices) : undefined;
    const choose = (ref: string, r: Resolution) => {
        const ctl = ctlRef.current;
        if (!visible || !ctl || pendingRef) return;
        const id = visible.change_set_id;
        const keepLeft = leftOut[visible.fingerprint];
        setPendingRef(ref);
        void ctl.choose(id, visible.fingerprint, ref, r).then((res) => {
            if (res.ok) setAnswers((m) => ({ ...m, [id]: { seen: m[id]?.seen ?? new Map(), choices: { ...(m[id]?.choices ?? {}), [ref]: r }, leftOut: keepLeft } }));
            else toast.push({ kind: 'error', message: i18n.t('Cipherline could not update the list with your choice. Nothing was changed; try again.'), durationMs: 6000 });
        }).finally(() => setPendingRef(null));
    };

    const assist = (groups: AssistGroup[]) => {
        const ctl = ctlRef.current;
        if (!visible || !ctl || assistPending || pendingRef) return;
        setAssistPending(true);
        void ctl.setAssist(visible.change_set_id, visible.fingerprint, groups).then((res) => {
            if (!res.ok) toast.push({ kind: 'error', message: i18n.t('Cipherline could not update the list with your choice. Nothing was changed; try again.'), durationMs: 6000 });
        }).finally(() => setAssistPending(false));
    };

    const pillStyle = {
        position: 'fixed', left: '50%', transform: 'translateX(-50%)', top: 6, zIndex: 9000, display: 'flex', alignItems: 'center', gap: 8, maxWidth: 'calc(100vw - 32px)',
        padding: '3px 6px 3px 12px', borderRadius: 999, fontSize: 12, background: 'var(--cl-surface)', color: 'var(--cl-text)',
        border: '1px solid var(--cl-border)', WebkitAppRegion: 'no-drag',
    } as React.CSSProperties;
    const pillButton = { font: 'inherit', flex: 'none', padding: '2px 10px', borderRadius: 999, border: '1px solid currentColor', background: 'transparent', color: 'inherit', cursor: 'pointer' } as React.CSSProperties;

    return (
        <>
            {!visible && waiting.length > 0 && (
                <div role="status" className="sd-mono" style={pillStyle} data-testid="ai-cloud-review-waiting">
                    <span style={{ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                        {i18n.t('{count, plural, one {Changes from an assistant on the web are waiting for your review} other {# sets of changes from assistants on the web are waiting for your review}}', { count: waiting.length })}
                    </span>
                    <button
                        type="button" style={pillButton}
                        onClick={() => setHidden((h) => { const n = new Set(h); for (const r of waiting) n.delete(r.fingerprint); return n; })}
                    >{i18n.t('Review')}</button>
                </div>
            )}
            {visible && (
                <AiChangeReview
                    key={visible.change_set_id}
                    review={visible}
                    onDecide={(d, reason, leaveOut) => (ctlRef.current ? ctlRef.current.decide(visible.change_set_id, d, visible.fingerprint, reason, leaveOut) : Promise.resolve({ ok: false, code: 'UNKNOWN' as const }))}
                    leftOut={leftOut[visible.fingerprint] ?? (visible.replanned ? undefined : mine?.leftOut)}
                    onChoose={choose}
                    decisions={decisions}
                    pendingRef={pendingRef}
                    onLeftOutChange={(ids) => setLeftOut((m) => ({ ...m, [visible.fingerprint]: ids }))}
                    onHide={() => setHidden((h) => new Set(h).add(visible.fingerprint))}
                    liveLayout={visible.server_id ? layouts[visible.server_id] ?? null : null}
                    onAssist={visible.new_server ? undefined : assist}
                    assistPending={assistPending}
                    loadDeleteImpact={visible.server_id ? (ids) => (loadDeleteImpact ? loadDeleteImpact(visible.server_id!, ids) : fetchDeleteImpact(visible.server_id!, tokenRef.current, ids)) : undefined}
                />
            )}
        </>
    );
}
