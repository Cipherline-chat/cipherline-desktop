/**
 * Change sets: the draft -> review -> approve -> apply state machine behind the MCP write tools (docs/plans/mcp-and-templates.md 3.3, 3.4,
 * docs/plans/mod-phase5c-mcp.md). PURE: no `electron`, no timers it cannot be handed, no API calls. The service injects `plan` and `apply`
 * (they call the renderer executor) and `assertWritable` (grant + "no AI changes" + per-area permission, re-checked at every stage).
 *
 * THE RULES:
 *  - A write tool only ADDS an item to a draft held in this process's memory. Nothing leaves main until the human clicks Apply in Cipherline.
 *  - `request` plans the draft (a dry run: the renderer asks the API, writes nothing), then PARKS it as `awaiting_approval` with a review the
 *    app window shows. The tool call waits for the outcome (up to `waitMs`), and `get` can wait again.
 *  - Approval arrives ONLY through `decide()`, which the IPC layer calls from our own window, and ONLY with the exact fingerprint of the review
 *    that was shown. A stale or wrong fingerprint is refused. There is no approve path an assistant message can reach.
 *  - Apply is idempotent per plan (`<change_set_id>.<seq>`); a 409 (the server changed during review) re-plans, shows the NEW review and keeps
 *    waiting. A change set never applies a diff the human did not see.
 *  - Expiry: 10 minutes from the request. Expired, rejected, discarded and applied change sets cannot be approved.
 *  - Custom word-list entries live only in `items` (memory) and in the review for the human; no outcome or summary ever echoes them.
 */
import { createHash, randomUUID } from 'crypto';
import { ToolError } from './mcp-ops';
import { argLeaveOut } from './mcp-ipc-args';

export const WRITE_TOOL_NAMES = [
    'create_server_from_template', 'apply_blueprint', 'upsert_category', 'upsert_channel', 'upsert_role', 'set_overrides', 'set_safety',
    'set_moderation_settings', 'upsert_content_rule', 'remove_content_rule', 'set_custom_list', 'upsert_automation', 'upsert_role_menu',
    'set_welcome', 'upsert_info_card', 'start_lockdown', 'end_lockdown',
] as const;
export type WriteToolName = (typeof WRITE_TOOL_NAMES)[number];

/** Which area of the user's standing a tool needs (GrantedServer.can). */
export type Area = 'structure' | 'safety' | 'rules' | 'automations';
export const TOOL_AREA: Record<WriteToolName, Area> = {
    create_server_from_template: 'structure', apply_blueprint: 'structure', upsert_category: 'structure', upsert_channel: 'structure', upsert_role: 'structure',
    set_overrides: 'structure', set_safety: 'safety', set_moderation_settings: 'safety', upsert_content_rule: 'rules', remove_content_rule: 'rules',
    set_custom_list: 'rules', upsert_automation: 'automations', upsert_role_menu: 'automations', set_welcome: 'automations', upsert_info_card: 'structure',
    start_lockdown: 'safety', end_lockdown: 'safety',
};

export const LIMITS = {
    maxItems: 300,
    maxBytes: 1_000_000,
    maxAwaitingPerConnection: 3,
    maxDraftsPerConnection: 10,
    requestsPerMinute: 6,
    expiryMs: 10 * 60_000,
    defaultWaitS: 45,
    maxWaitS: 110,
} as const;

export interface DraftItem { key: string; tool: WriteToolName; args: Record<string, unknown> }

export type CsStatus = 'draft' | 'awaiting_approval' | 'applying' | 'applied' | 'rejected' | 'expired' | 'failed' | 'discarded';
const TERMINAL: readonly CsStatus[] = ['applied', 'rejected', 'expired', 'failed', 'discarded'];
export const isTerminal = (s: CsStatus): boolean => TERMINAL.includes(s);

/** What the renderer's dry run returns (validated loosely by main: the shape beyond these fields belongs to the review UI). */
export interface PlanPayload {
    can_apply: boolean;
    problems: string[];
    plan_fingerprint: string | null;
    /** Opaque to main: the review UI reads it. */
    [k: string]: unknown;
}

export interface Review {
    change_set_id: string;
    session_id: number;
    client: string;
    code: string;
    server_id: string | null;
    new_server: boolean;
    note: string | null;
    payload: PlanPayload;
    fingerprint: string;
    requested_at: number;
    expires_at: number;
    seq: number;
    replanned: boolean;
    item_count: number;
}

export interface ApplyOutcome {
    title: string | null;
    counts: Record<string, number>;
    ref_map: Record<string, Record<string, string>>;
    warnings: string[];
    steps: { rules: 'none' | 'done' | 'failed'; cards_done: number; cards_failed: number; lockdown: 'none' | 'started' | 'ended' | 'failed' };
    server_id: string | null;
}

export type PlanResult =
    | { ok: true; payload: PlanPayload }
    | { ok: false; error: ToolError };
export type ApplyResult =
    | { ok: true; outcome: ApplyOutcome }
    | { ok: false; conflict: true }
    | { ok: false; conflict?: false; code: string; message: string; partial?: boolean };

export interface ChangeSet {
    id: string;
    session_id: number;
    client: string;
    code: string;
    target: string;
    server_id: string | null;
    new_server: boolean;
    items: DraftItem[];
    note: string | null;
    status: CsStatus;
    created_at: number;
    requested_at: number | null;
    expires_at: number | null;
    seq: number;
    replanned: boolean;
    review: Review | null;
    /** The server-state fingerprint of the plan the human is approving (kept after the review is cleared, for the apply's base_fingerprint). */
    plan_fingerprint: string | null;
    outcome: ApplyOutcome | null;
    reason: string | null;
    /** Groups the user left out of the approval they just gave ("Leave this out"). Set by `decide` and only read by the apply; always [] for a draft or a rejected set. */
    leave_out: string[];
    error: { code: string; message: string } | null;
    requestIds: Set<string>;
}

export interface ChangeSetDeps {
    now(): number;
    /** Throws a ToolError when the server is not grantable, the user blocked AI changes there, or the user lacks the area's permission. `fresh` (request and click) re-reads the grant instead of using the short cache. */
    assertWritable(serverId: string, areas: readonly Area[], fresh: boolean): Promise<void>;
    plan(cs: ChangeSet): Promise<PlanResult>;
    apply(cs: ChangeSet, idempotencyKey: string): Promise<ApplyResult>;
    onReviews(reviews: Review[]): void;
    /** A change set reached an outcome the USER should hear about (applied / failed / expired); not called for a rejection (they did it) or a discard. */
    onOutcome?(cs: ChangeSet): void;
    log?(line: string): void;
}

export interface Snapshot {
    change_set_id: string;
    status: CsStatus;
    target: { server_id: string | null; new_server: boolean };
    items: Array<{ tool: WriteToolName; key: string }>;
    item_count: number;
    custom_list_entries: number;
    note_set: boolean;
    replanned: boolean;
    expires_in_s: number | null;
    outcome: ApplyOutcome | null;
    reason: string | null;
    error: { code: string; message: string } | null;
}

/** sha256 over the canonical JSON of the items: what the human is approving, independent of the renderer's plan. */
export function draftHash(items: readonly DraftItem[]): string {
    return createHash('sha256').update(JSON.stringify(canon(items))).digest('hex');
}
function canon(v: unknown): unknown {
    if (Array.isArray(v)) return v.map(canon);
    if (v && typeof v === 'object') return Object.fromEntries(Object.keys(v as object).sort().map((k) => [k, canon((v as Record<string, unknown>)[k])]));
    return v;
}
export function reviewFingerprint(csId: string, items: readonly DraftItem[], planFingerprint: string | null, seq: number): string {
    return createHash('sha256').update(`${csId}\0${draftHash(items)}\0${planFingerprint ?? ''}\0${seq}`).digest('hex');
}

export function validatePlanPayload(v: unknown): PlanPayload | null {
    if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
    const o = v as Record<string, unknown>;
    if (typeof o.can_apply !== 'boolean') return null;
    if (!Array.isArray(o.problems) || o.problems.length > 100 || !o.problems.every((p) => typeof p === 'string' && p.length <= 500)) return null;
    const pf = o.plan_fingerprint;
    if (pf !== null && pf !== undefined && !(typeof pf === 'string' && pf.length >= 1 && pf.length <= 128)) return null;
    let size = 0;
    try { size = JSON.stringify(o).length; } catch { return null; }
    if (size > LIMITS.maxBytes) return null;
    return { ...o, can_apply: o.can_apply, problems: o.problems as string[], plan_fingerprint: (pf as string | null | undefined) ?? null };
}

export function validateApplyOutcome(v: unknown): ApplyOutcome | null {
    if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
    const o = v as Record<string, unknown>;
    const counts: Record<string, number> = {};
    if (o.counts && typeof o.counts === 'object') for (const [k, n] of Object.entries(o.counts as Record<string, unknown>)) if (typeof n === 'number' && Number.isFinite(n) && /^[a-z_]{1,32}$/.test(k)) counts[k] = n;
    const ref_map: Record<string, Record<string, string>> = {};
    if (o.ref_map && typeof o.ref_map === 'object') {
        for (const [group, m] of Object.entries(o.ref_map as Record<string, unknown>)) {
            if (!/^[a-z_]{1,32}$/.test(group) || !m || typeof m !== 'object') continue;
            const g: Record<string, string> = {};
            for (const [ref, id] of Object.entries(m as Record<string, unknown>).slice(0, 1000)) if (typeof id === 'string' && /^[0-9a-f-]{36}$/i.test(id) && ref.length <= 80) g[ref] = id.toLowerCase();
            ref_map[group] = g;
        }
    }
    const st = (o.steps && typeof o.steps === 'object' ? o.steps : {}) as Record<string, unknown>;
    const pick = <T extends string>(x: unknown, allowed: readonly T[], d: T): T => (allowed.includes(x as T) ? (x as T) : d);
    return {
        title: typeof o.title === 'string' ? o.title.slice(0, 120) : null,
        counts, ref_map,
        warnings: Array.isArray(o.warnings) ? o.warnings.filter((w): w is string => typeof w === 'string').slice(0, 20).map((w) => w.slice(0, 300)) : [],
        steps: {
            rules: pick(st.rules, ['none', 'done', 'failed'] as const, 'none'),
            cards_done: typeof st.cards_done === 'number' ? Math.max(0, Math.min(1000, Math.floor(st.cards_done))) : 0,
            cards_failed: typeof st.cards_failed === 'number' ? Math.max(0, Math.min(1000, Math.floor(st.cards_failed))) : 0,
            lockdown: pick(st.lockdown, ['none', 'started', 'ended', 'failed'] as const, 'none'),
        },
        server_id: typeof o.server_id === 'string' && /^[0-9a-f-]{36}$/i.test(o.server_id) ? o.server_id.toLowerCase() : null,
    };
}

type Waiter = () => void;

export class ChangeSetManager {
    private readonly sets = new Map<string, ChangeSet>();
    private readonly waiters = new Map<string, Set<Waiter>>();
    private readonly requestLog = new Map<number, number[]>();

    constructor(private readonly d: ChangeSetDeps) {}

    // ----- drafting ----------------------------------------------------------------------------------------------

    /** Add (or replace by key) one item in the draft for this target, creating the draft if needed. Never calls the executor. */
    async add(
        session: { id: number; client: string; code: string },
        target: { server_id: string | null; new_server: boolean },
        item: DraftItem,
        requestId?: string,
    ): Promise<{ cs: ChangeSet; deduped: boolean }> {
        const area = TOOL_AREA[item.tool];
        if (target.server_id) await this.d.assertWritable(target.server_id, [area], false);
        const tkey = target.new_server ? 'new' : `server:${target.server_id}`;
        let cs = [...this.sets.values()].find((c) => c.session_id === session.id && c.target === tkey && !isTerminal(c.status));
        if (cs && cs.status !== 'draft') throw new ToolError('CHANGE_SET_LOCKED', `Change set ${cs.id} is ${cs.status === 'awaiting_approval' ? 'waiting for the user to review it' : 'being applied'} and cannot be edited. Wait for the outcome (get_change_set) or discard_change_set it.`);
        if (!cs) {
            const mine = [...this.sets.values()].filter((c) => c.session_id === session.id && !isTerminal(c.status)).length;
            if (mine >= LIMITS.maxDraftsPerConnection) throw new ToolError('CHANGE_SET_LIMIT', `Too many open change sets (${LIMITS.maxDraftsPerConnection}). Discard one first.`);
            cs = {
                id: randomUUID(), session_id: session.id, client: session.client, code: session.code, target: tkey, server_id: target.server_id, new_server: target.new_server,
                items: [], note: null, status: 'draft', created_at: this.d.now(), requested_at: null, expires_at: null, seq: 0, replanned: false, review: null, plan_fingerprint: null,
                outcome: null, reason: null, leave_out: [], error: null, requestIds: new Set(),
            };
            this.sets.set(cs.id, cs);
        }
        if (requestId && cs.requestIds.has(`${item.key}:${requestId}`)) return { cs, deduped: true };
        const next = cs.items.filter((i) => i.key !== item.key);
        next.push(item);
        if (next.length > LIMITS.maxItems) throw new ToolError('CHANGE_SET_LIMIT', `A change set holds at most ${LIMITS.maxItems} changes. Request approval for this one first, then start another.`);
        if (JSON.stringify(next).length > LIMITS.maxBytes) throw new ToolError('CHANGE_SET_LIMIT', 'This change set is too large. Request approval for it first, then start another.');
        cs.items = next;
        if (requestId) cs.requestIds.add(`${item.key}:${requestId}`);
        return { cs, deduped: false };
    }

    owned(sessionId: number, id: string): ChangeSet {
        const cs = this.sets.get(id);
        if (!cs || cs.session_id !== sessionId) throw new ToolError('NOT_FOUND', 'No such change set on this connection.');
        return cs;
    }

    discard(sessionId: number, id: string): ChangeSet {
        const cs = this.owned(sessionId, id);
        if (cs.status === 'applying') throw new ToolError('CHANGE_SET_LOCKED', 'That change set is being applied right now and cannot be discarded.');
        if (!isTerminal(cs.status)) this.finish(cs, 'discarded', {});
        return cs;
    }

    // ----- review ------------------------------------------------------------------------------------------------

    /** Dry-run the draft and park it for the human. Resolves with the snapshot after waiting up to `waitMs` for the outcome. */
    async request(session: { id: number }, id: string, note: string | null, waitMs: number): Promise<{ snapshot: Snapshot }> {
        const cs = this.owned(session.id, id);
        if (cs.status !== 'draft') {
            if (cs.status === 'awaiting_approval' || cs.status === 'applying') return { snapshot: await this.wait(cs, waitMs) };
            return { snapshot: this.snapshot(cs) };
        }
        if (cs.items.length === 0) throw new ToolError('NOTHING_TO_APPLY', 'This change set has no changes yet. Add some with the write tools first.');
        const awaiting = [...this.sets.values()].filter((c) => c.session_id === session.id && (c.status === 'awaiting_approval' || c.status === 'applying')).length;
        if (awaiting >= LIMITS.maxAwaitingPerConnection) throw new ToolError('CHANGE_SET_LIMIT', `At most ${LIMITS.maxAwaitingPerConnection} change sets can wait for review at once.`);
        const t = this.d.now();
        const log = (this.requestLog.get(session.id) ?? []).filter((x) => t - x < 60_000);
        if (log.length >= LIMITS.requestsPerMinute) throw new ToolError('RATE_LIMITED', 'Too many approval requests; slow down.', 30);
        log.push(t);
        this.requestLog.set(session.id, log);

        if (cs.server_id) await this.d.assertWritable(cs.server_id, [...new Set(cs.items.map((i) => TOOL_AREA[i.tool]))], true);
        cs.note = note;
        // Planned in `draft` state so a second request_approval cannot race it; the lock below makes the draft immutable while planning.
        cs.status = 'awaiting_approval';
        cs.requested_at = t;
        cs.expires_at = t + LIMITS.expiryMs;
        cs.seq = 1;
        const planned = await this.safePlan(cs);
        if (!planned.ok) {
            // Back to an editable draft: the assistant fixes the problem and asks again.
            cs.status = 'draft'; cs.requested_at = null; cs.expires_at = null; cs.seq = 0;
            throw planned.error;
        }
        const payload = planned.payload;
        if (payload.problems.length > 0 || !payload.can_apply) {
            cs.status = 'draft'; cs.requested_at = null; cs.expires_at = null; cs.seq = 0;
            // The problems can quote server-derived names, so they are NOT put in the message: they travel as a separate list that main wraps as untrusted.
            const e = new ToolError('INVALID', `Cipherline cannot apply this change set yet (${payload.problems.length || 1} problem${payload.problems.length === 1 ? '' : 's'}). Fix the draft and call request_approval again; see "problems".`);
            e.problems = payload.problems.length ? payload.problems.slice(0, 50) : ['The server blocked this change set.'];
            throw e;
        }
        this.park(cs, payload);
        return { snapshot: await this.wait(cs, waitMs) };
    }

    async get(sessionId: number, id: string, waitMs: number): Promise<Snapshot> {
        const cs = this.owned(sessionId, id);
        return waitMs > 0 && (cs.status === 'awaiting_approval' || cs.status === 'applying') ? this.wait(cs, waitMs) : this.snapshot(cs);
    }

    private async safePlan(cs: ChangeSet): Promise<PlanResult> {
        try {
            const r = await this.d.plan(cs);
            if (!r.ok) return r;
            const payload = validatePlanPayload(r.payload);
            return payload ? { ok: true, payload } : { ok: false, error: new ToolError('UNAVAILABLE', 'Cipherline could not prepare the review right now.') };
        } catch (e) {
            return { ok: false, error: e instanceof ToolError ? e : new ToolError('UNAVAILABLE', 'Cipherline could not prepare the review right now.') };
        }
    }

    private park(cs: ChangeSet, payload: PlanPayload): void {
        cs.review = {
            change_set_id: cs.id, session_id: cs.session_id, client: cs.client, code: cs.code, server_id: cs.server_id, new_server: cs.new_server, note: cs.note,
            payload, fingerprint: reviewFingerprint(cs.id, cs.items, payload.plan_fingerprint, cs.seq), requested_at: cs.requested_at ?? this.d.now(),
            expires_at: cs.expires_at ?? this.d.now() + LIMITS.expiryMs, seq: cs.seq, replanned: cs.replanned, item_count: cs.items.length,
        };
        cs.plan_fingerprint = payload.plan_fingerprint;
        cs.status = 'awaiting_approval';
        this.publish();
        this.notify(cs);
    }

    // ----- the human's decision (called ONLY from the guarded IPC handler) ----------------------------------------

    async decide(id: string, decision: 'approve' | 'reject', fingerprint: string, reason: string | null, leaveOut: readonly string[] = []): Promise<{ ok: boolean; code?: 'UNKNOWN' | 'NOT_AWAITING' | 'STALE_REVIEW' | 'BAD_SELECTION' }> {
        const cs = this.sets.get(id);
        if (!cs) return { ok: false, code: 'UNKNOWN' };
        this.expireOne(cs);
        if (cs.status !== 'awaiting_approval' || !cs.review) return { ok: false, code: 'NOT_AWAITING' };
        // The click must be for the review that is on screen NOW (the same items, the same plan, the same sequence).
        if (cs.review.fingerprint !== fingerprint) return { ok: false, code: 'STALE_REVIEW' };
        if (decision === 'reject') {
            cs.reason = reason ? reason.slice(0, 300) : null;
            this.finish(cs, 'rejected', {});
            return { ok: true };
        }
        // "Leave this out": only known groups, no duplicates, and never on a new server (one thing, nothing to leave out). The renderer keeps at least one group;
        // the apply op refuses an approval that leaves nothing to apply (NOTHING_TO_APPLY), so an empty selection can never be applied.
        if (argLeaveOut(leaveOut) === null || (cs.new_server && leaveOut.length > 0)) return { ok: false, code: 'BAD_SELECTION' };
        // Re-check everything the assistant's authority depends on, at the last moment: a "no AI changes" switch flipped during the review wins.
        if (cs.server_id) {
            try { await this.d.assertWritable(cs.server_id, [...new Set(cs.items.map((i) => TOOL_AREA[i.tool]))], true); } catch (e) {
                const te = e instanceof ToolError ? e : new ToolError('UNAVAILABLE', 'Cipherline could not check your permissions.');
                cs.error = { code: te.code, message: te.message };
                this.finish(cs, 'failed', {});
                return { ok: true };
            }
        }
        if (cs.status !== 'awaiting_approval') return { ok: false, code: 'NOT_AWAITING' };
        cs.status = 'applying';
        cs.review = null;
        cs.leave_out = [...leaveOut];
        this.publish();
        void this.runApply(cs);
        return { ok: true };
    }

    private async runApply(cs: ChangeSet): Promise<void> {
        let r: ApplyResult;
        // A different selection is a different request: it carries its own idempotency key, so a replay can never return the answer of another selection.
        // (short: the API's Idempotency-Key is at most 64 characters of [A-Za-z0-9_.:-])
        const keySuffix = cs.leave_out.length ? `.lo-${createHash('sha256').update([...cs.leave_out].sort().join(',')).digest('hex').slice(0, 8)}` : '';
        try { r = await this.d.apply(cs, `cs-${cs.id}.${cs.seq}${keySuffix}`); } catch (e) {
            const te = e instanceof ToolError ? e : null;
            r = { ok: false, code: te?.code ?? 'UNKNOWN_OUTCOME', message: te?.message ?? 'Cipherline did not confirm the result. Check the server before asking again: re-sending is safe.', partial: true };
        }
        if (r.ok) { cs.outcome = r.outcome; this.finish(cs, 'applied', {}); return; }
        if (r.conflict) {
            // 409: the server changed while the human was reviewing. Re-plan, show the NEW diff, keep waiting. Never apply what they did not see.
            cs.seq += 1;
            cs.leave_out = []; // the new review starts over: the person chooses again on the list they have not seen yet
            cs.replanned = true;
            const planned = await this.safePlan(cs);
            if (!planned.ok || planned.payload.problems.length > 0 || !planned.payload.can_apply) {
                // Never quote the problems here: they can contain server-derived names (an injection channel). The assistant can re-read the server.
                const why = !planned.ok ? planned.error.message : `${planned.payload.problems.length || 1} problem(s) were found against the new state`;
                cs.error = { code: 'CONFLICT', message: `The server changed during the review and the change set can no longer be applied (${why}). Describe the server again and propose new changes.` };
                this.finish(cs, 'failed', {});
                return;
            }
            this.park(cs, planned.payload);
            return;
        }
        cs.error = { code: r.code, message: r.message };
        this.finish(cs, 'failed', {});
    }

    // ----- lifecycle ---------------------------------------------------------------------------------------------

    /** Sweep: expire reviews nobody answered. Called by the service's timer and before every read. */
    expireDue(): void { for (const cs of this.sets.values()) this.expireOne(cs); }
    private expireOne(cs: ChangeSet): void {
        if (cs.status === 'awaiting_approval' && cs.expires_at !== null && this.d.now() >= cs.expires_at) this.finish(cs, 'expired', {});
    }

    /** The connection went away: nothing it proposed may survive it (drafts and unanswered reviews are dropped; an apply in flight finishes). */
    sessionClosed(sessionId: number): void {
        for (const cs of [...this.sets.values()]) {
            if (cs.session_id !== sessionId) continue;
            if (cs.status === 'draft' || cs.status === 'awaiting_approval') this.finish(cs, 'discarded', {});
            if (isTerminal(cs.status)) this.sets.delete(cs.id);
        }
        this.requestLog.delete(sessionId);
    }

    /** Kill switch / sign-out: drop everything not already being applied. */
    dropAll(): void {
        for (const cs of [...this.sets.values()]) {
            if (cs.status === 'draft' || cs.status === 'awaiting_approval') this.finish(cs, 'discarded', {});
            if (cs.status !== 'applying') this.sets.delete(cs.id);
        }
        this.requestLog.clear();
        this.publish();
    }

    private finish(cs: ChangeSet, status: CsStatus, _x: Record<string, never>): void {
        cs.status = status;
        cs.review = null;
        this.publish();
        if (status === 'applied' || status === 'failed' || status === 'expired') { try { this.d.onOutcome?.(cs); } catch { /* a dead window must not break the manager */ } }
        this.notify(cs);
    }

    reviews(): Review[] {
        this.expireDue();
        return [...this.sets.values()].filter((c) => c.status === 'awaiting_approval' && c.review).map((c) => c.review!);
    }
    private publish(): void { try { this.d.onReviews(this.reviews()); } catch { /* a dead window must not break the manager */ } }

    // ----- waiting -----------------------------------------------------------------------------------------------

    private notify(cs: ChangeSet): void { for (const w of [...(this.waiters.get(cs.id) ?? [])]) w(); }

    /** Resolve when the change set reaches an outcome (terminal), or after `ms` with whatever state it is in. A re-plan after a 409 does not end the wait. */
    private wait(cs: ChangeSet, ms: number): Promise<Snapshot> {
        if (ms <= 0 || isTerminal(cs.status)) return Promise.resolve(this.snapshot(cs));
        return new Promise<Snapshot>((resolve) => {
            let done = false;
            const set = this.waiters.get(cs.id) ?? new Set<Waiter>();
            this.waiters.set(cs.id, set);
            const finish = () => { if (done) return; done = true; clearTimeout(timer); set.delete(check); if (set.size === 0) this.waiters.delete(cs.id); resolve(this.snapshot(cs)); };
            const check = () => { this.expireOne(cs); if (isTerminal(cs.status)) finish(); };
            const timer = setTimeout(finish, ms);
            timer.unref?.();
            set.add(check);
            // Expiry can land while we wait: re-check at the expiry instant too.
            if (cs.expires_at !== null) {
                const left = cs.expires_at - this.d.now();
                if (left > 0 && left < ms) { const et = setTimeout(check, left + 5); et.unref?.(); }
            }
        });
    }

    snapshot(cs: ChangeSet): Snapshot {
        this.expireOne(cs);
        return {
            change_set_id: cs.id, status: cs.status, target: { server_id: cs.server_id, new_server: cs.new_server },
            items: cs.items.map((i) => ({ tool: i.tool, key: i.key.slice(0, 80) })), item_count: cs.items.length,
            // Counts only: a custom list's entries are write-only.
            custom_list_entries: cs.items.reduce((n, i) => n + (i.tool === 'set_custom_list' && Array.isArray(i.args.entries) ? i.args.entries.length : 0), 0),
            note_set: !!cs.note, replanned: cs.replanned,
            expires_in_s: cs.status === 'awaiting_approval' && cs.expires_at !== null ? Math.max(0, Math.ceil((cs.expires_at - this.d.now()) / 1000)) : null,
            outcome: cs.outcome, reason: cs.reason, error: cs.error,
        };
    }

    /** Test / diagnostics. */
    peek(id: string): ChangeSet | undefined { return this.sets.get(id); }
    get size(): number { return this.sets.size; }
}

