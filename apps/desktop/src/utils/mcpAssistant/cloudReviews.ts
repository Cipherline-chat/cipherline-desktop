/**
 * The CLOUD change-set state machine (docs/plans/cloud-mcp.md sections 5 and 8). An assistant on the web (ChatGPT, Claude) drafts a change set on
 * Cipherline's API; the user's desktop app shows it in the SAME "Review changes" window as the local bridge and applies it with the user's own
 * session when they click Apply. PURE: no React, no axios, no timers it is not handed. The host (components/mcp/CloudReviewHost.tsx) injects the API,
 * the renderer pipeline (`runBatchOp('batch.plan' | 'batch.apply')`, the code the local bridge uses) and a SHA-256.
 *
 * Its guarantees:
 *  - The review is built by the renderer's dry run from the change set's items, never from anything the assistant wrote about them.
 *  - Its fingerprint is the local bridge's: sha256(id, sha256(canonical items), plan fingerprint, plan sequence). A decision must carry the fingerprint
 *    of the review on screen NOW; anything else is STALE_REVIEW. The one-second / focus / trusted-click gate, the red ticks and "Leave this out" are
 *    the window's own (AiChangeReview), unchanged.
 *  - Apply = claim (409: another device took it or it expired: dropped) -> check that what was claimed is exactly what was reviewed -> the device's
 *    "No AI changes" switch at the click -> `batch.apply` with the plan's fingerprint, the leave-out and the idempotency key
 *    `cs-<id>.<seq>[.lo-<8 hex>]` (main's key) -> `result` (applied with the outcome, or failed with a code).
 *  - Conflict (409 / BLUEPRINT_CONFLICT, or the claimed items differ): re-plan with seq + 1, hand the claim back (`release`) and show the NEW review
 *    (a new fingerprint mounts a fresh window, so the gate starts over). A re-plan that can no longer be applied fails the set. Never applies a list
 *    the user did not see.
 *  - Reject sends the user's typed reason. Esc (hide) is the host's: the set keeps waiting. Expired / withdrawn / taken sets disappear.
 *  - Nothing applies in the background: `batch.apply` is sent from `decide('approve')` only, which the window calls from the user's click.
 */
import type { McpDecideResult, McpExecEnvelope, McpReview } from './types';
import { BATCH_GROUPS, isBatchGroup, type BatchGroup, type DraftItem } from './batch';
import { assistOf, type AssistGroup } from './recommended';
import type { CloudApi, CloudApiError, CloudChangeSet, CloudOutcome, CloudResult } from './cloudApi';
import { msg, t, tDynamic } from '../../i18n';

export interface CloudReviewDeps {
    api: CloudApi;
    /** `runBatchOp(deps, 'batch.plan', args)`. */
    plan(args: Record<string, unknown>): Promise<McpExecEnvelope>;
    /** `runBatchOp(deps, 'batch.apply', args)`. Called ONLY from an approval. */
    apply(args: Record<string, unknown>): Promise<McpExecEnvelope>;
    sha256Hex(s: string): Promise<string>;
    now(): number;
    /** The reviews changed (call `reviews()`). */
    onChange(): void;
    onEvent(e: CloudEvent): void;
    /** For the result retries; default a real timeout. */
    sleep?(ms: number): Promise<void>;
}

export type CloudEvent =
    /** A review is on screen for the first time (the host notifies when the window is not in front). */
    | { kind: 'ready'; id: string; client: string; review: McpReview }
    | { kind: 'applied'; id: string; client: string; title: string | null; needsAttention: boolean }
    | { kind: 'failed'; id: string; client: string; code: string }
    /** The claim answered 409: another device took it, or it expired. Nothing was changed by this device. */
    | { kind: 'taken'; id: string; client: string }
    /** It left the waiting list while it was being shown (expired, withdrawn by the assistant, handled elsewhere). */
    | { kind: 'gone'; id: string; client: string; expired: boolean }
    | { kind: 'rejected'; id: string; client: string };

type Phase = 'planning' | 'review' | 'applying' | 'unavailable';
interface Entry {
    cs: CloudChangeSet;
    seq: number;
    replanned: boolean;
    phase: Phase;
    review: McpReview | null;
    planFingerprint: string | null;
    /** Notices the review on screen showed before Apply: the result repeating one is not a step left to finish. */
    shownWarnings?: string[];
    itemsHash: string | null;
    /** This device holds the claim (status `applying` on the API). */
    claimed: boolean;
    /** A claim is in flight (the window still shows the review). */
    claiming: boolean;
    leaveOut: BatchGroup[];
    /** The person's "Keep yours / Use the assistant's" answers (plan ref -> resolution), sent with every dry run and with the apply. */
    choices: Record<string, 'keep_mine' | 'use_template'>;
    /** The groups that use Cipherline's recommended settings instead of the AI's (recommended.ts), sent with every dry run and with the apply. */
    assist: AssistGroup[];
    announced: boolean;
    attempts: number;
}

export const MAX_PLAN_ATTEMPTS = 20;
const MAX_PAYLOAD_BYTES = 1_000_000;
const GONE = new Set([404, 409, 410]);
/** A /release or /result answer that means this device does not hold the set (any more): 403 OTHER_DEVICE, or it is gone / not applying. */
const NOT_OURS = new Set([403, 404, 409, 410]);

export const UNREADABLE = msg('Cipherline could not read this request, so it cannot be applied. Reject it and ask the assistant to propose the changes again.');

function canon(v: unknown): unknown {
    if (Array.isArray(v)) return v.map(canon);
    if (v && typeof v === 'object') return Object.fromEntries(Object.keys(v as object).sort().map((k) => [k, canon((v as Record<string, unknown>)[k])]));
    return v;
}

/** A short code the user can match against what the assistant shows (the start of the change set id). */
export const cloudCode = (id: string): string => id.replace(/[^0-9a-f]/gi, '').slice(0, 4).toUpperCase();

/** The plan payload, checked before it is shown. */
export function validCloudPlan(v: unknown): (Record<string, unknown> & { can_apply: boolean; problems: string[]; plan_fingerprint: string | null }) | null {
    if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
    const o = v as Record<string, unknown>;
    if (typeof o.can_apply !== 'boolean') return null;
    if (!Array.isArray(o.problems) || o.problems.length > 100 || !o.problems.every((p) => typeof p === 'string' && p.length <= 500)) return null;
    const pf = o.plan_fingerprint;
    if (pf !== null && pf !== undefined && !(typeof pf === 'string' && pf.length >= 1 && pf.length <= 128)) return null;
    try { if (JSON.stringify(o).length > MAX_PAYLOAD_BYTES) return null; } catch { return null; }
    return { ...o, can_apply: o.can_apply, problems: o.problems as string[], plan_fingerprint: (pf as string | null | undefined) ?? null };
}

/** `batch.apply`'s answer, reduced to the result body's fields (section 5). Null when it is not one. */
export function cloudOutcomeOf(v: unknown): CloudOutcome | null {
    if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
    const o = v as Record<string, unknown>;
    const counts: Record<string, number> = {};
    for (const [k, n] of Object.entries(o.counts && typeof o.counts === 'object' ? o.counts as Record<string, unknown> : {})) if (typeof n === 'number' && Number.isFinite(n)) counts[k.slice(0, 40)] = n;
    const refMap: Record<string, Record<string, string>> = {};
    for (const [k, m] of Object.entries(o.ref_map && typeof o.ref_map === 'object' ? o.ref_map as Record<string, unknown> : {})) {
        if (!m || typeof m !== 'object' || Array.isArray(m)) continue;
        const inner: Record<string, string> = {};
        for (const [r, id] of Object.entries(m as Record<string, unknown>)) if (typeof id === 'string' && id.length <= 64) inner[r.slice(0, 200)] = id;
        refMap[k.slice(0, 40)] = inner;
    }
    const warnings = (Array.isArray(o.warnings) ? o.warnings : []).filter((w): w is string => typeof w === 'string').map((w) => w.slice(0, 300)).slice(0, 20);
    const st = o.steps && typeof o.steps === 'object' && !Array.isArray(o.steps) ? o.steps as Record<string, unknown> : {};
    const steps: Record<string, unknown> = {};
    for (const k of ['rules', 'rules_changed', 'cards_done', 'cards_failed', 'lockdown']) if (typeof st[k] === 'string' || typeof st[k] === 'number') steps[k] = st[k];
    // The edits / deletes / member actions that went through and the ones that did not, read as main reads them (mcp-changesets.ts validateApplyOutcome).
    const done = (Array.isArray(o.done) ? o.done : []).filter((k): k is string => typeof k === 'string' && k.length <= 120).slice(0, 300);
    const failed = (Array.isArray(o.failed) ? o.failed : []).flatMap((f) => {
        const x = f && typeof f === 'object' ? f as Record<string, unknown> : {};
        return typeof x.key === 'string' && x.key.length <= 120 && typeof x.code === 'string' && /^[A-Z0-9_]{2,40}$/.test(x.code)
            ? [{ key: x.key, code: x.code, message: typeof x.message === 'string' ? x.message.slice(0, 300) : '' }] : [];
    }).slice(0, 300);
    return {
        ...(typeof o.server_id === 'string' && /^[0-9a-f-]{36}$/i.test(o.server_id) ? { server_id: o.server_id } : {}),
        ...(typeof o.title === 'string' ? { title: o.title.slice(0, 160) } : {}),
        counts, ref_map: refMap, warnings, steps, done, failed,
    };
}

type PlanPayload = NonNullable<ReturnType<typeof validCloudPlan>>;

const needsAttention = (o: CloudOutcome, shown: readonly string[] = []): boolean => o.steps.rules === 'failed' || (typeof o.steps.cards_failed === 'number' && o.steps.cards_failed > 0) || o.steps.lockdown === 'failed' || o.warnings.some((w) => !shown.some((s) => s.slice(0, 300) === w)) || o.failed.length > 0;

/** Leave-out as accepted: known groups, no repeats. */
function leaveOutOf(v: readonly string[] | undefined): BatchGroup[] | null {
    const a = v ?? [];
    if (!Array.isArray(a) || a.length > BATCH_GROUPS.length || !a.every(isBatchGroup) || new Set(a).size !== a.length) return null;
    return [...a] as BatchGroup[];
}

// Sent to the ASSISTANT with the result (never shown in the app), so they stay in English whatever the user's language is.
const MESSAGES: Record<string, string> = {
    CONFLICT: 'The server changed during the review and the change set can no longer be applied. Describe the server again and propose new changes.', // i18n-ignore
    UNKNOWN_OUTCOME: 'Cipherline did not confirm the result. Part of it may have been applied; check the server before asking again.', // i18n-ignore
    REJECTED: 'The user rejected the updated list.', // i18n-ignore
};
// i18n-ignore — to the assistant, as above
const messageFor = (code: string) => MESSAGES[code] ?? 'Cipherline could not apply the changes. Part of it may have been applied; check the server before asking again.';

export class CloudReviewController {
    private readonly entries = new Map<string, Entry>();
    private readonly pendingResults = new Map<string, CloudResult>();
    private refreshing: Promise<void> | null = null;
    private again = false;
    private pumping = false;
    private disposed = false;

    private readonly d: CloudReviewDeps;
    constructor(d: CloudReviewDeps) { this.d = d; }

    /** The reviews to show, oldest first. */
    reviews(): McpReview[] {
        return [...this.entries.values()].filter((e) => e.phase === 'review' && e.review).sort((a, b) => a.cs.requested_at - b.cs.requested_at).map((e) => e.review!);
    }
    /** How many sets this device is working on that are not on screen (planning, applying). For tests and the host. */
    inFlight(): number { return [...this.entries.values()].filter((e) => e.phase === 'planning' || e.phase === 'applying').length; }

    /** Fetch the waiting list (on start, on `ai:change_set`, on reconnect). Coalesced: a call during a fetch runs one more fetch after it. */
    refresh(): Promise<void> {
        if (this.disposed) return Promise.resolve();
        if (this.refreshing) { this.again = true; return this.refreshing; }
        this.refreshing = (async () => {
            do { this.again = false; await this.refreshOnce(); } while (this.again && !this.disposed);
        })().finally(() => { this.refreshing = null; });
        return this.refreshing;
    }

    private async refreshOnce(): Promise<void> {
        void this.flushResults();
        let list: CloudChangeSet[];
        try { list = await this.d.api.listAwaiting(); } catch (e) {
            // The connector is switched off on this API (404): nothing is waiting. Anything else (offline, 5xx): keep what is shown and try later.
            if ((e as CloudApiError)?.status !== 404) return;
            list = [];
        }
        if (this.disposed) return;
        const seen = new Set(list.map((c) => c.id));
        const now = this.d.now();
        for (const e of [...this.entries.values()]) {
            if (seen.has(e.cs.id) || e.claimed || e.claiming || e.phase === 'applying') continue;
            this.entries.delete(e.cs.id);
            if (e.phase === 'review') this.d.onEvent({ kind: 'gone', id: e.cs.id, client: e.cs.client_name, expired: e.cs.expires_at <= now });
        }
        for (const cs of [...list].sort((a, b) => a.requested_at - b.requested_at)) {
            if (cs.expires_at <= now) continue;
            const e = this.entries.get(cs.id);
            if (!e) this.entries.set(cs.id, { cs, seq: 1, replanned: false, phase: 'planning', review: null, planFingerprint: null, itemsHash: null, claimed: false, claiming: false, leaveOut: [], choices: {}, assist: [], announced: false, attempts: 0 });
            else if (e.phase === 'unavailable' && e.attempts < MAX_PLAN_ATTEMPTS) e.phase = 'planning';
        }
        this.changed();
        void this.pump();
    }

    /** Every 15 s from the host: expire reviews whose time is up, retry dry runs that could not run. */
    tick(): void {
        if (this.disposed) return;
        const now = this.d.now();
        let retry = false;
        for (const e of [...this.entries.values()]) {
            if (e.phase === 'review' && !e.claiming && !e.claimed && e.cs.expires_at <= now) {
                this.entries.delete(e.cs.id);
                this.d.onEvent({ kind: 'gone', id: e.cs.id, client: e.cs.client_name, expired: true });
                this.changed();
            } else if (e.phase === 'unavailable' && e.attempts < MAX_PLAN_ATTEMPTS) { e.phase = 'planning'; retry = true; }
        }
        if (retry) void this.pump();
        if (this.pendingResults.size) void this.flushResults();
    }

    /** Sign-out / account switch / unmount: forget everything; a claim this device still holds without applying is handed back. */
    dispose(): void {
        this.disposed = true;
        for (const e of this.entries.values()) if (e.claimed && e.phase === 'review') void this.d.api.release(e.cs.id).catch(() => undefined);
        this.entries.clear();
    }

    // ----- the dry run ----------------------------------------------------------------------------------------------

    private async pump(): Promise<void> {
        if (this.pumping) return;
        this.pumping = true;
        try {
            for (;;) {
                if (this.disposed) return;
                const next = [...this.entries.values()].filter((e) => e.phase === 'planning').sort((a, b) => a.cs.requested_at - b.cs.requested_at)[0];
                if (!next) return;
                const r = await this.build(next);
                if (this.entries.get(next.cs.id) !== next || next.phase !== 'planning') continue; // dropped or taken over meanwhile
                if (!r.ok) { next.phase = 'unavailable'; next.attempts += 1; this.changed(); continue; }
                this.show(next, r.review);
            }
        } finally { this.pumping = false; }
    }

    private draftHash(items: readonly DraftItem[]): Promise<string> { return this.d.sha256Hex(JSON.stringify(canon(items))); }

    /** Dry-run the items and wrap the result as a review. `{ ok: false }` = the dry run could not run (offline, signed out): try again later. */
    private async build(e: Entry): Promise<{ ok: true; review: McpReview; payload: PlanPayload } | { ok: false }> {
        const cs = e.cs;
        let payload: PlanPayload;
        const problemsOnly = (problem: string): PlanPayload => ({ can_apply: false, problems: [problem], plan_fingerprint: null, title: t('Changes proposed by an AI assistant'), changes: cs.items.length, dangerous: [], warnings: [], filters: [] });
        if (cs.items.length === 0) payload = problemsOnly(tDynamic(UNREADABLE));
        else {
            let r: McpExecEnvelope;
            try { r = await this.d.plan({ change_set_id: cs.id, server_id: cs.server_id, new_server: cs.new_server, items: cs.items, seq: e.seq, ...this.choiceArgs(e) }); } catch { r = { ok: false, status: 0 }; }
            if (!r.ok) {
                if (r.status !== 400) return { ok: false };
                payload = problemsOnly(tDynamic(UNREADABLE));
            } else payload = validCloudPlan(r.data) ?? problemsOnly(tDynamic(UNREADABLE));
        }
        const itemsHash = await this.draftHash(cs.items);
        // The answers are part of what was reviewed: a different set of answers is a different review (and an empty set keeps the old fingerprint form).
        const answers = (Object.keys(e.choices).length ? `\0${JSON.stringify(canon(e.choices))}` : '') + (e.assist.length ? `\0assist:${e.assist.join(',')}` : '');
        const fingerprint = await this.d.sha256Hex(`${cs.id}\0${itemsHash}\0${payload.plan_fingerprint ?? ''}\0${e.seq}${answers}`);
        e.itemsHash = itemsHash;
        return {
            ok: true, payload,
            review: {
                change_set_id: cs.id, session_id: 0, client: `${cs.client_name} (web)`, code: cloudCode(cs.id), server_id: cs.server_id, new_server: cs.new_server, note: cs.note,
                payload, fingerprint, requested_at: cs.requested_at, expires_at: cs.expires_at, seq: e.seq, replanned: e.replanned, item_count: cs.items.length,
            },
        };
    }

    private show(e: Entry, review: McpReview): void {
        e.review = review;
        e.planFingerprint = (review.payload.plan_fingerprint as string | null | undefined) ?? null;
        const warned = (review.payload as { warnings?: unknown }).warnings;
        e.shownWarnings = Array.isArray(warned) ? warned.filter((w): w is string => typeof w === 'string') : [];
        e.phase = 'review';
        this.changed();
        if (!e.announced) { e.announced = true; this.d.onEvent({ kind: 'ready', id: e.cs.id, client: e.cs.client_name, review }); }
    }

    private choiceArgs(e: Entry): { choices?: Record<string, 'keep_mine' | 'use_template'>; assist?: AssistGroup[] } {
        return { ...(Object.keys(e.choices).length ? { choices: { ...e.choices } } : {}), ...(e.assist.length ? { assist: [...e.assist] } : {}) };
    }

    /**
     * "Use Cipherline's recommended settings" changed on the review that is on screen NOW (`fingerprint`): re-plan with the new set of groups and
     * show the NEW review in its place, exactly like a "Keep yours / Use the assistant's" answer. Nothing is applied.
     */
    async setAssist(id: string, fingerprint: string, groups: readonly string[]): Promise<McpDecideResult> {
        const e = this.entries.get(id);
        if (!e) return { ok: false, code: 'UNKNOWN' };
        if (e.phase !== 'review' || !e.review || e.claiming) return { ok: false, code: 'NOT_AWAITING' };
        if (e.review.fingerprint !== fingerprint) return { ok: false, code: 'STALE_REVIEW' };
        const next = assistOf(groups);
        if (!next || e.cs.new_server) return { ok: false, code: 'BAD_SELECTION' };
        if (next.join() === e.assist.join()) return { ok: true };
        const before = { assist: e.assist, seq: e.seq };
        e.assist = next;
        e.seq += 1;
        e.claiming = true;
        let r: Awaited<ReturnType<CloudReviewController['build']>>;
        try { r = await this.build(e); } finally { e.claiming = false; }
        if (this.disposed || this.entries.get(id) !== e || e.phase !== 'review') return { ok: false, code: 'NOT_AWAITING' };
        if (!r.ok) { e.assist = before.assist; e.seq = before.seq; return { ok: false, code: 'NOT_AWAITING' }; }
        this.show(e, { ...r.review, answered_from: fingerprint });
        return { ok: true };
    }

    // ----- "Keep yours / Use the assistant's" (from the review window) ---------------------------------------------

    /**
     * The person answered a decision on the review that is on screen NOW (`fingerprint`). Re-plan with the answer and show the NEW review in its place
     * (a new fingerprint: the window mounts fresh and its one-second gate starts over). Nothing is applied. While the re-plan runs, Apply is refused
     * (`NOT_AWAITING`); if it cannot run, the old review and the old answers stay.
     */
    async choose(id: string, fingerprint: string, ref: string, resolution: 'keep_mine' | 'use_template'): Promise<McpDecideResult> {
        const e = this.entries.get(id);
        if (!e) return { ok: false, code: 'UNKNOWN' };
        if (e.phase !== 'review' || !e.review || e.claiming) return { ok: false, code: 'NOT_AWAITING' };
        if (e.review.fingerprint !== fingerprint) return { ok: false, code: 'STALE_REVIEW' };
        if (typeof ref !== 'string' || ref.length < 1 || ref.length > 200 || (resolution !== 'keep_mine' && resolution !== 'use_template')) return { ok: false, code: 'BAD_SELECTION' };
        if (!(ref in e.choices) && Object.keys(e.choices).length >= 100) return { ok: false, code: 'BAD_SELECTION' };
        if (e.choices[ref] === resolution) return { ok: true };
        const before = { choices: e.choices, seq: e.seq };
        e.choices = { ...e.choices, [ref]: resolution };
        e.seq += 1; // a different plan is a different request: its own idempotency key
        e.claiming = true;
        let r: Awaited<ReturnType<CloudReviewController['build']>>;
        try { r = await this.build(e); } finally { e.claiming = false; }
        if (this.disposed || this.entries.get(id) !== e || e.phase !== 'review') return { ok: false, code: 'NOT_AWAITING' };
        if (!r.ok) { e.choices = before.choices; e.seq = before.seq; return { ok: false, code: 'NOT_AWAITING' }; }
        this.show(e, { ...r.review, answered_from: fingerprint });
        return { ok: true };
    }

    // ----- the user's decision (from the review window's click) ---------------------------------------------------

    async decide(id: string, decision: 'approve' | 'reject', fingerprint: string, reason?: string, leaveOut?: readonly string[]): Promise<McpDecideResult> {
        const e = this.entries.get(id);
        if (!e) return { ok: false, code: 'UNKNOWN' };
        if (e.phase !== 'review' || !e.review || e.claiming) return { ok: false, code: 'NOT_AWAITING' };
        if (!e.claimed && e.cs.expires_at <= this.d.now()) {
            this.entries.delete(id);
            this.changed();
            this.d.onEvent({ kind: 'gone', id, client: e.cs.client_name, expired: true });
            return { ok: false, code: 'NOT_AWAITING' };
        }
        // The click must be for the review that is on screen NOW (the same items, the same plan, the same sequence).
        if (e.review.fingerprint !== fingerprint) return { ok: false, code: 'STALE_REVIEW' };
        if (decision === 'reject') return this.reject(e, reason);

        const left = leaveOutOf(leaveOut);
        if (left === null || (e.cs.new_server && left.length > 0)) return { ok: false, code: 'BAD_SELECTION' };
        if (e.review.payload.can_apply !== true) return { ok: false, code: 'NOT_AWAITING' }; // the window never enables Apply for this; defence in depth

        e.claiming = true;
        try {
            if (!e.claimed) {
                let claimed: CloudChangeSet | null;
                try { claimed = await this.d.api.claim(id); } catch (err) {
                    if (GONE.has((err as CloudApiError)?.status)) { this.drop(e); this.d.onEvent({ kind: 'taken', id, client: e.cs.client_name }); return { ok: true }; }
                    throw err; // the window says "could not record your answer"; nothing changed
                }
                e.claimed = true;
                // What this device now holds must be exactly what the person reviewed. Anything else is a new list: re-plan and show it.
                if (claimed && (claimed.server_id !== e.cs.server_id || claimed.new_server !== e.cs.new_server || (await this.draftHash(claimed.items)) !== e.itemsHash)) {
                    e.cs = { ...e.cs, items: claimed.items, server_id: claimed.server_id, new_server: claimed.new_server, note: claimed.note };
                    e.claiming = false;
                    e.phase = 'applying'; e.review = null;
                    this.changed();
                    void this.replan(e);
                    return { ok: true };
                }
            }
            e.claiming = false;
            e.phase = 'applying';
            e.review = null;
            e.leaveOut = left;
            this.changed();
            void this.runApply(e);
            return { ok: true };
        } finally { e.claiming = false; }
    }

    private async reject(e: Entry, reason: string | undefined): Promise<McpDecideResult> {
        const id = e.cs.id;
        const text = reason ? reason.trim().slice(0, 300) : '';
        e.claiming = true;
        try {
            if (e.claimed) {
                // After a conflict this device may still hold the claim (the hand-back failed): hand it back first, else report the rejection as the result.
                if (!(await this.handBack(e))) {
                    await this.postResult(e, { status: 'failed', error: { code: 'REJECTED', message: messageFor('REJECTED') } });
                    this.drop(e);
                    this.d.onEvent({ kind: 'rejected', id, client: e.cs.client_name });
                    return { ok: true };
                }
            }
            try { await this.d.api.reject(id, text || undefined); } catch (err) {
                if (GONE.has((err as CloudApiError)?.status)) { this.drop(e); this.d.onEvent({ kind: 'gone', id, client: e.cs.client_name, expired: e.cs.expires_at <= this.d.now() }); return { ok: true }; }
                throw err;
            }
            this.drop(e);
            this.d.onEvent({ kind: 'rejected', id, client: e.cs.client_name });
            return { ok: true };
        } finally { e.claiming = false; }
    }

    // ----- the apply (only ever after `decide('approve')`) ------------------------------------------------------------

    private async idempotencyKey(e: Entry): Promise<string> {
        // Main's key (mcp-changesets.ts runApply): one plan = one key; a different selection is a different request with its own key. <= 64 chars.
        const suffix = e.leaveOut.length ? `.lo-${(await this.d.sha256Hex([...e.leaveOut].sort().join(','))).slice(0, 8)}` : '';
        return `cs-${e.cs.id}.${e.seq}${suffix}`;
    }

    private async runApply(e: Entry): Promise<void> {
        const cs = e.cs;
        let r: McpExecEnvelope;
        try {
            r = await this.d.apply({
                change_set_id: cs.id, server_id: cs.server_id, new_server: cs.new_server, items: cs.items, plan_fingerprint: e.planFingerprint,
                idempotency_key: await this.idempotencyKey(e), via: 'mcp', ...(e.leaveOut.length ? { leave_out: e.leaveOut } : {}), ...this.choiceArgs(e),
            });
        } catch { r = { ok: false, status: 0 }; }
        if (this.disposed) return;
        if (r.ok) {
            const outcome = cloudOutcomeOf(r.data);
            if (outcome) {
                await this.postResult(e, { status: 'applied', outcome });
                this.drop(e);
                this.d.onEvent({ kind: 'applied', id: cs.id, client: cs.client_name, title: outcome.title ?? null, needsAttention: needsAttention(outcome, e.shownWarnings) });
                return;
            }
            r = { ok: false, status: 0, code: 'UNKNOWN_OUTCOME' };
        }
        if (r.status === 409 || r.code === 'BLUEPRINT_CONFLICT') { await this.replan(e); return; }
        const code = r.code ?? (r.status === 0 ? 'UNKNOWN_OUTCOME' : `HTTP_${r.status}`);
        await this.postResult(e, { status: 'failed', error: { code, message: messageFor(code) } });
        this.drop(e);
        this.d.onEvent({ kind: 'failed', id: cs.id, client: cs.client_name, code });
    }

    /** The server changed during the review (or the claimed list differs): re-plan, hand the claim back, show the NEW review. */
    private async replan(e: Entry): Promise<void> {
        e.seq += 1;
        e.replanned = true;
        e.leaveOut = [];
        e.phase = 'applying';
        e.review = null;
        const r = await this.build(e);
        if (this.disposed || this.entries.get(e.cs.id) !== e) return;
        if (!r.ok || r.payload.problems.length > 0 || !r.payload.can_apply) {
            await this.postResult(e, { status: 'failed', error: { code: 'CONFLICT', message: messageFor('CONFLICT') } });
            this.drop(e);
            this.d.onEvent({ kind: 'failed', id: e.cs.id, client: e.cs.client_name, code: 'CONFLICT' });
            return;
        }
        await this.handBack(e); // on a network failure the claim stays ours, and the next Apply skips the claim
        this.show(e, r.review);
    }

    // ----- bookkeeping ------------------------------------------------------------------------------------------------

    /** Hand a claim back. True when this device no longer holds it: released, or the API says it is not ours / not applying (403 OTHER_DEVICE, 404, 409, 410). */
    private async handBack(e: Entry): Promise<boolean> {
        try { await this.d.api.release(e.cs.id); } catch (err) {
            if (!NOT_OURS.has((err as CloudApiError)?.status)) return false;
        }
        e.claimed = false;
        return true;
    }

    private drop(e: Entry): void {
        if (this.entries.get(e.cs.id) === e) this.entries.delete(e.cs.id);
        e.phase = 'unavailable'; e.review = null; e.attempts = MAX_PLAN_ATTEMPTS;
        this.changed();
    }

    private changed(): void { if (!this.disposed) { try { this.d.onChange(); } catch { /* a dead window must not break the controller */ } } }

    /** Report the outcome; retried twice, then kept and retried on the next refresh. A 400/403/404/409/410 means the set is no longer ours to report on. */
    private async postResult(e: Entry, body: CloudResult): Promise<void> {
        const sleep = this.d.sleep ?? ((ms: number) => new Promise<void>((res) => setTimeout(res, ms)));
        for (let i = 0; i < 3; i++) {
            try { await this.d.api.result(e.cs.id, body); this.pendingResults.delete(e.cs.id); return; } catch (err) {
                if (NOT_OURS.has((err as CloudApiError)?.status) || (err as CloudApiError)?.status === 400) {
                    // The server refused the result for good (not applying / not ours / bad body): the review will not move on its own, so say so in the log.
                    console.warn(`[ai-review] result for ${e.cs.id} was refused with HTTP ${(err as CloudApiError)?.status}; the assistant keeps seeing the old status`);
                    this.pendingResults.delete(e.cs.id); return;
                }
            }
            if (i < 2) await sleep(i === 0 ? 1000 : 3000);
        }
        this.pendingResults.set(e.cs.id, body);
    }

    private async flushResults(): Promise<void> {
        for (const [id, body] of [...this.pendingResults]) {
            try { await this.d.api.result(id, body); this.pendingResults.delete(id); } catch (err) {
                const st = (err as CloudApiError)?.status;
                if (NOT_OURS.has(st) || st === 400) this.pendingResults.delete(id);
            }
        }
    }
}

/** SHA-256 hex with WebCrypto (the renderer has no node crypto). */
export async function sha256Hex(s: string): Promise<string> {
    const b = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s));
    return [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, '0')).join('');
}
