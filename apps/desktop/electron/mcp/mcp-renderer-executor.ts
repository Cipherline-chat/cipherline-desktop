/**
 * The main-process half of the renderer executor (docs/plans/mcp-and-templates.md 6.4.5): main asks the app window to run one
 * allowed op with the user's own session, and waits for the answer. Main never makes API calls and never holds the JWT.
 *
 * - Only ops in the closed list (mcp-ops.ts) can be requested; the renderer never gets an arbitrary "call this route".
 * - Request ids are random and single-use; an answer for an unknown, expired or already-answered id is ignored.
 * - The answer is validated to the envelope shape and capped in size before anything uses it.
 * - No window (closed to tray, still loading, signed out) is a clear NOT_CONNECTED, never a hang: a request times out.
 *
 * No `electron` import: `send` is injected by mcp-ipc.ts.
 */
import { randomUUID } from 'crypto';
import { isExecOp, ToolError, type ExecEnvelope, type ExecOp, type Executor } from './mcp-ops';

export const EXEC_TIMEOUT_MS = 25_000;
export const MAX_RESULT_BYTES = 4 * 1024 * 1024;
export const MAX_INFLIGHT = 8;

export interface RendererExecutorOptions {
    /** Deliver a request to the app window. Returns false when there is no usable window. */
    send: (payload: { request_id: string; op: ExecOp; args: Record<string, unknown> }) => boolean;
    timeoutMs?: number;
}

export class RendererExecutor implements Executor {
    private readonly pending = new Map<string, { resolve: (e: ExecEnvelope) => void; timer: ReturnType<typeof setTimeout>; op: ExecOp }>();
    constructor(private readonly o: RendererExecutorOptions) {}

    get inflight(): number { return this.pending.size; }

    run(op: ExecOp, args: Record<string, unknown>, opts?: { timeoutMs?: number }): Promise<ExecEnvelope> {
        if (!isExecOp(op)) return Promise.reject(new ToolError('INVALID', 'That operation is not available.'));
        if (this.pending.size >= MAX_INFLIGHT) return Promise.reject(new ToolError('RATE_LIMITED', 'Cipherline is busy with earlier requests; try again shortly.', 5));
        const request_id = randomUUID();
        return new Promise<ExecEnvelope>((resolve, reject) => {
            const timer = setTimeout(() => {
                this.pending.delete(request_id);
                reject(new ToolError('UNAVAILABLE', 'Cipherline did not answer in time.'));
            }, opts?.timeoutMs ?? this.o.timeoutMs ?? EXEC_TIMEOUT_MS);
            timer.unref?.();
            this.pending.set(request_id, { resolve, timer, op });
            if (!this.o.send({ request_id, op, args })) {
                clearTimeout(timer);
                this.pending.delete(request_id);
                reject(new ToolError('NOT_CONNECTED', 'The Cipherline window is not available right now. Ask the user to open the Cipherline app and sign in.'));
            }
        });
    }

    /** The renderer's answer. Returns false (and does nothing) for an unknown id or a malformed / oversize envelope. */
    resolve(requestId: unknown, envelope: unknown): boolean {
        if (typeof requestId !== 'string') return false;
        const p = this.pending.get(requestId);
        if (!p) return false;
        const env = validateEnvelope(envelope);
        if (!env) return false; // stays pending: the real answer (or the timeout) still resolves it
        clearTimeout(p.timer);
        this.pending.delete(requestId);
        p.resolve(env);
        return true;
    }

    /** Fail everything in flight (the window went away, the feature was turned off). */
    cancelAll(): void {
        for (const [id, p] of this.pending) { clearTimeout(p.timer); this.pending.delete(id); p.resolve({ ok: false, status: 401 }); }
    }
}

export function validateEnvelope(v: unknown): ExecEnvelope | null {
    if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
    const o = v as Record<string, unknown>;
    if (o.ok === true) {
        let size = 0;
        try { size = JSON.stringify(o.data ?? null).length; } catch { return null; }
        return size <= MAX_RESULT_BYTES ? { ok: true, data: o.data ?? null } : null;
    }
    if (o.ok === false && typeof o.status === 'number' && Number.isInteger(o.status) && o.status >= 0 && o.status <= 599) {
        return { ok: false, status: o.status, ...(typeof o.code === 'string' ? { code: o.code.slice(0, 40) } : {}) };
    }
    return null;
}
