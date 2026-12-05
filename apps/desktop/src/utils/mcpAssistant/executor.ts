/**
 * The renderer half of the MCP bridge (docs/plans/mcp-and-templates.md 6.4.5): runs ONE allowed op for the main process
 * with the user's own session, through the same API routes the UI uses. Main is the gatekeeper (closed op list, grant check,
 * rate limits, shaping and redaction); this file is only the hands. It holds no policy beyond "read, and never hand back more
 * than the op needs":
 *   - no message route is touched, no member-list route, no custom-list route;
 *   - the rule engine runs LOCALLY on the assistant's sample text; spans and matched text are stripped before the answer
 *     leaves this function, and the verdict carries rule ids and engine reason sentences only;
 *   - rule declarations are sent without entries (a count only).
 * Dependencies are injected so the whole thing is unit-tested without a window, axios or the WASM module.
 */
import { Permissions } from '@cipherline/shared';
import type { RuleEvalAuthor, RuleEvalMessage, RuleSetDocument, RuleVerdict } from '@cipherline/shared';
import type { AiAssistantApi, McpExecEnvelope } from './types';
import { NIL_UUID, failure, isUuid, rec } from './execShared';
import { isBatchOp, runBatchOp, type McpBatchDeps } from './batchOps';
export { failure, isUuid };

export interface McpRulesRuntime {
    refresh(): Promise<void>;
    getState(): { phase: string; version: number; listsPending: boolean };
    getDocument(): RuleSetDocument | null;
    evaluate(channelId: string, message: RuleEvalMessage, mode: 'pre_send', author?: RuleEvalAuthor): RuleVerdict | null;
}

export interface McpExecDeps {
    /** GET one API route with the user's session. Throws `{ status, code? }` on a non-2xx. */
    get(path: string, params?: Record<string, unknown>): Promise<unknown>;
    userId(): string | null;
    openRules(serverId: string): Promise<McpRulesRuntime | null>;
    now(): number;
    /** Templates, blueprints and change sets (Phase 5c). Absent in a build / test that only reads. */
    batch?: McpBatchDeps;
}

const api = (strings: TemplateStringsArray, ...vals: string[]) => strings.reduce((o, s, i) => o + s + (i < vals.length ? encodeURIComponent(vals[i]) : ''), '');

/** Standing and per-area capability from the resolved permission bits (the server resolves the owner to every bit). */
export function standingFor(isOwner: boolean, perms: bigint): { standing: 'owner' | 'manager' | 'moderator' | 'member'; can: { structure: boolean; safety: boolean; rules: boolean; automations: boolean } } {
    const admin = (perms & Permissions.ADMINISTRATOR) !== 0n;
    const manager = admin || (perms & Permissions.MANAGE_SERVER) !== 0n;
    const mod = (perms & (Permissions.VIEW_AUDIT_LOG | Permissions.KICK_MEMBERS | Permissions.BAN_MEMBERS | Permissions.MUTE_MEMBERS)) !== 0n;
    const standing = isOwner ? 'owner' : manager ? 'manager' : mod ? 'moderator' : 'member';
    const structure = isOwner || manager || (perms & (Permissions.MANAGE_CHANNELS | Permissions.MANAGE_ROLES)) !== 0n;
    return { standing, can: { structure, safety: isOwner || manager, rules: isOwner || manager, automations: isOwner || manager } };
}

async function mapLimit<T, R>(items: readonly T[], n: number, fn: (x: T) => Promise<R>): Promise<R[]> {
    const out: R[] = new Array(items.length);
    let i = 0;
    await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => {
        for (;;) { const k = i++; if (k >= items.length) return; out[k] = await fn(items[k]); }
    }));
    return out;
}

async function serversList(d: McpExecDeps): Promise<McpExecEnvelope> {
    const me = d.userId();
    if (!me) return { ok: false, status: 401 };
    const mine = await d.get('/servers');
    const rows = (Array.isArray(mine) ? mine : []).map(rec).filter((s) => isUuid(s.server_id)).slice(0, 100);
    const out = await mapLimit(rows, 4, async (s) => {
        try {
            const p = rec(await d.get(api`/servers/${String(s.server_id)}/me/permissions`));
            const perms = typeof p.permissions === 'string' && /^\d{1,24}$/.test(p.permissions) ? BigInt(p.permissions) : 0n;
            const st = standingFor(s.owner_user_id === me, perms);
            return { server_id: s.server_id, name: typeof s.name === 'string' ? s.name : '', ...st };
        } catch { return null; }
    });
    return { ok: true, data: out.filter((x) => x && x.standing !== 'member') };
}

/** The blueprint (described form) plus the rules DECLARATIONS from the verified rule set: names, kinds, modes, entry COUNTS. */
async function serverSnapshot(d: McpExecDeps, serverId: string): Promise<McpExecEnvelope> {
    const blueprint = await d.get(api`/servers/${serverId}/blueprint`);
    let rules: unknown = null;
    try {
        const rt = await d.openRules(serverId);
        if (rt) {
            await rt.refresh().catch(() => undefined);
            const doc = rt.getDocument();
            if (doc) {
                rules = {
                    version: doc.version,
                    // Parameters are reduced to numbers, booleans and ids here (main's shaper does the same again): an inline term is a list entry.
                    rules: doc.rules.map((r) => ({
                        ...r,
                        params: Object.fromEntries(Object.entries(r.params ?? {}).filter(([, v]) => typeof v === 'number' || typeof v === 'boolean' || isUuid(v))),
                    })),
                    lists: (doc.lists ?? []).map((l) => ({ id: l.id, name: l.name, kind: l.kind, source: l.source, entry_count: Array.isArray(l.entries) ? l.entries.length : null, content_hash: l.content_hash })),
                };
            }
        }
    } catch { /* rules metadata is best effort: the structure is still useful */ }
    return { ok: true, data: { blueprint, rules } };
}

interface Sample { text: string; channel_id?: string; author?: { roles?: string[]; account_age_days?: number; member_age_days?: number; verified?: boolean } }

async function rulesSimulate(d: McpExecDeps, serverId: string, samples: Sample[]): Promise<McpExecEnvelope> {
    const rt = await d.openRules(serverId);
    if (!rt) return { ok: true, data: { unavailable: 'engine_unavailable' } };
    await rt.refresh().catch(() => undefined);
    const st = rt.getState();
    if (st.phase === 'none' || !rt.getDocument()) return { ok: true, data: { unavailable: 'no_rules' } };
    const now = d.now();
    const results = samples.slice(0, 50).map((s) => {
        const a = s.author ?? {};
        const author: RuleEvalAuthor = {
            roles: Array.isArray(a.roles) ? a.roles.filter(isUuid).slice(0, 20) : [],
            ...(typeof a.account_age_days === 'number' ? { account_created_at: now - Math.floor(a.account_age_days * 86400) } : {}),
            ...(typeof a.member_age_days === 'number' ? { member_joined_at: now - Math.floor(a.member_age_days * 86400) } : {}),
            ...(typeof a.verified === 'boolean' ? { verified: a.verified } : {}),
        };
        const v = rt.evaluate(isUuid(s.channel_id) ? s.channel_id : NIL_UUID, { text: String(s.text).slice(0, 4000) }, 'pre_send', author);
        if (!v) return { outcome: 'allow', alert: false, skipped: [{ rule_id: '', reason: 'engine_unavailable' }] };
        // Strip spans, hit details and replies here too: only what main's shaper names can leave.
        return {
            outcome: v.outcome, alert: v.alert,
            rule: v.reason ? { id: v.reason.rule_id, name: v.reason.rule_name, kind: v.reason.kind, explanation: v.reason.explanation } : null,
            reason_text: v.reason?.default_text ?? null,
            test_hits: v.test_hits.map((h) => ({ rule_id: h.rule_id })),
            skipped: v.skipped, fail_closed: v.fail_closed.map((f) => ({ rule_id: f.rule_id })),
        };
    });
    return { ok: true, data: { rule_set_version: st.version, results, lists_pending: st.listsPending } };
}

export async function runMcpOp(d: McpExecDeps, op: string, args: Record<string, unknown>): Promise<McpExecEnvelope> {
    try {
        if (op === 'servers.list') return await serversList(d);
        if (isBatchOp(op)) return d.batch ? await runBatchOp(d.batch, op, args) : { ok: false, status: 503 };
        const sid = args.server_id;
        if (!isUuid(sid)) return { ok: false, status: 400 };
        switch (op) {
            case 'server.snapshot': return await serverSnapshot(d, sid);
            case 'rules.simulate': return Array.isArray(args.samples) ? await rulesSimulate(d, sid, args.samples as Sample[]) : { ok: false, status: 400 };
            case 'audit.read': return { ok: true, data: await d.get(api`/servers/${sid}/audit_log`, pick(args, ['limit', 'before', 'action'])) };
            case 'cases.list': return { ok: true, data: await d.get(api`/servers/${sid}/cases`, pick(args, ['limit', 'status', 'action', 'before_number'])) };
            case 'runs.read': return { ok: true, data: await d.get(api`/servers/${sid}/automations/runs`, pick(args, ['limit', 'automation_id', 'outcome'])) };
            default: return { ok: false, status: 400 };
        }
    } catch (e) {
        return failure(e);
    }
}

function pick(args: Record<string, unknown>, keys: string[]): Record<string, unknown> {
    const o: Record<string, unknown> = {};
    for (const k of keys) {
        const v = args[k];
        if (typeof v === 'string' || typeof v === 'number') o[k] = v;
    }
    return o;
}

/** Answer the ops main asks for. Nothing runs unless main sends a request. Returns an unsubscribe (a no-op without a bridge). */
export function installMcpExecutor(api: AiAssistantApi | undefined, deps: McpExecDeps): () => void {
    if (!api) return () => undefined;
    return api.onExec((req) => {
        void runMcpOp(deps, req.op, req.args)
            .then((env) => api.execResult(req.request_id, env))
            .catch(() => { void api.execResult(req.request_id, { ok: false, status: 0 }); });
    });
}
