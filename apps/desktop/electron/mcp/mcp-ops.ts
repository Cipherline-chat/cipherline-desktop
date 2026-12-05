/**
 * The CLOSED list of operations the MCP bridge can ask the app's renderer to run (docs/plans/mcp-and-templates.md 2.3,
 * "a vocabulary of server-setup operations, not an account"). Reads are open to an approved connection; the one write op
 * (`batch.apply`) is behind the change-set approval gate (see WRITE_OPS).
 *
 * Main is the gatekeeper and never makes API calls itself (it holds no JWT): the renderer is the executor, using the
 * user's existing session and the same API client as the UI. Main validates what it asks for and shapes what comes back.
 */

export const READ_OPS = [
    'servers.list', 'server.snapshot', 'rules.simulate', 'audit.read', 'cases.list', 'runs.read',
    // Phase 5c reads: templates and blueprints (5a), and the dry-run of a change set. None of them writes anything.
    'templates.list', 'templates.get', 'blueprint.validate', 'blueprint.plan', 'batch.plan',
] as const;
export type ReadOp = (typeof READ_OPS)[number];
/**
 * The ONLY write op. It exists to apply a change set the user approved, and is reachable from exactly one place: McpService's
 * approval path (`decideChangeSet('approve')` with the fingerprint the review showed). Tool code can only call `runOp`, which
 * refuses anything that is not a read op, so no tool call, however it is phrased, can reach it.
 */
export const WRITE_OPS = ['batch.apply'] as const;
export type WriteOp = (typeof WRITE_OPS)[number];
export type ExecOp = ReadOp | WriteOp;
export const isReadOp = (v: unknown): v is ReadOp => typeof v === 'string' && (READ_OPS as readonly string[]).includes(v);
export const isWriteOp = (v: unknown): v is WriteOp => typeof v === 'string' && (WRITE_OPS as readonly string[]).includes(v);
export const isExecOp = (v: unknown): v is ExecOp => isReadOp(v) || isWriteOp(v);

/** The wire result the renderer returns to main for one op. */
export type ExecEnvelope =
    | { ok: true; data: unknown }
    | { ok: false; status: number; code?: string };

export interface Executor {
    /** Run one allowed op. Rejects (or resolves `{ok:false}`) when the renderer is unavailable or too slow. */
    run(op: ExecOp, args: Record<string, unknown>, opts?: { timeoutMs?: number }): Promise<ExecEnvelope>;
}

/** Stable error codes (plan 3.1). */
export type McpErrorCode =
    | 'NOT_CONNECTED' | 'CONNECTION_PENDING' | 'SERVER_NOT_GRANTED' | 'FORBIDDEN' | 'INVALID' | 'FEATURE_NOT_LIVE'
    | 'RATE_LIMITED' | 'NOT_FOUND' | 'UNAVAILABLE' | 'READ_ONLY'
    // Phase 5c: change sets
    | 'AI_CHANGES_BLOCKED' | 'CHANGE_SET_LIMIT' | 'CHANGE_SET_LOCKED' | 'CONSENT_DECLINED' | 'NOTHING_TO_APPLY';

export class ToolError extends Error {
    /** INVALID only: every problem found by the dry run (may quote server-derived names, so main wraps each as `untrusted` before the assistant sees it). */
    problems?: string[];
    constructor(readonly code: McpErrorCode, message: string, readonly retryAfterS?: number) {
        super(message);
        this.name = 'ToolError';
    }
}

/** The standing the app computed for the signed-in user in one server (renderer-side, from the real permission bits). */
export type Standing = 'owner' | 'manager' | 'moderator';
export interface GrantedServer {
    server_id: string;
    name: string;
    standing: Standing;
    can: { structure: boolean; safety: boolean; rules: boolean; automations: boolean };
}

/** Translate an executor failure into the error the assistant sees. */
export function errorFromEnvelope(e: { status: number; code?: string }): ToolError {
    // The server owner's "No AI changes" switch (API guard, 403 AI_CHANGES_DISABLED): say so, instead of "you lack permission" (the user has it).
    if (e.status === 403 && e.code === 'AI_CHANGES_DISABLED') return new ToolError('AI_CHANGES_BLOCKED', 'The owner of this server has turned off changes made through an AI assistant, so nothing was applied. Tell the user; do not retry.');
    if (e.status === 403) return new ToolError('FORBIDDEN', 'Your Cipherline account does not have the permission this needs on that server.');
    if (e.status === 404) return new ToolError('NOT_FOUND', 'Not found.');
    if (e.status === 429) return new ToolError('RATE_LIMITED', 'Cipherline is rate-limiting this; try again shortly.', 30);
    if (e.status === 503 || e.code === 'MIGRATION_PENDING') return new ToolError('FEATURE_NOT_LIVE', 'That feature is not live on this Cipherline server yet.');
    if (e.status === 400) return new ToolError('INVALID', 'Cipherline rejected the request as invalid.');
    return new ToolError('UNAVAILABLE', 'Cipherline could not complete that right now.');
}
