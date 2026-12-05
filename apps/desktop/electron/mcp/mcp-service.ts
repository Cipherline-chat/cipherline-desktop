/**
 * McpService: the desktop's "Connect an AI assistant" feature in Electron main (docs/plans/mod-phase5b-mcp.md).
 *
 * Owns the bridge listener, the per-connection MCP servers (the official SDK, `@modelcontextprotocol/server` v2, over a custom
 * transport on the bridge connection), the settings (off by default; auto-off after 14 days unused; kill switch; a per-server
 * "no AI changes" flag stored for Phase 5c), the connection approvals, the local rate limits and the content-free activity log.
 *
 * THE RULES THIS FILE ENFORCES (docs/plans/mcp-and-templates.md 2.4, 6.4):
 *  - OFF BY DEFAULT. Nothing listens and no key file exists until the user turns it on. Turning it off (or sign-out, account
 *    switch, 14 days unused) closes the endpoint, deletes the key file, drops every session. The key rotates on every turn-on.
 *  - EVERY NEW CONNECTION IS APPROVED in Cipherline's own window with a match code. Until then no tool returns data.
 *  - MAIN IS THE GATEKEEPER, THE RENDERER THE EXECUTOR: main never makes API calls and never holds the JWT. The assistant can
 *    only reach the closed op list in mcp-ops.ts; main checks the server is granted, rate-limits, then shapes and scrubs the
 *    executor's result (mcp-shape.ts, mcp-redact.ts) before anything goes back to the relay.
 *  - WRITES ONLY AS APPROVED CHANGE SETS (Phase 5c): the write tools build drafts in memory (mcp-changesets.ts). The one write op
 *    (`batch.apply`) is reachable only from `decideChangeSet('approve')`, which arrives over the guarded IPC from our own window with the
 *    exact fingerprint of the review the user was shown. "No AI changes" for a server and the user's own permission are re-checked at the
 *    draft, at the request and again at the click, here in main (not only in the renderer).
 *  - LOGGING WITHOUT CONTENT: the activity log and `log()` carry tool names, outcomes and server ids, never arguments or results.
 *
 * No `electron` import: the Electron wiring (IPC, file locations, the renderer executor) lives in main.ts / mcp-ipc.ts.
 */
import { McpServer } from '@modelcontextprotocol/server';
import type { Transport, JSONRPCMessage } from '@modelcontextprotocol/server';
import { join } from 'path';
import { BridgeListener, BridgeListenError, type BridgeSession, type BridgeListenerOptions } from './bridge-listener';
import { newKey } from './bridge-protocol';
import { removeKeyFile, writeKeyFile } from './bridge-keyfile';
import { Pseudonymizer } from './mcp-redact';
import { ToolError, errorFromEnvelope, isReadOp, type ExecEnvelope, type ReadOp, type Executor, type GrantedServer } from './mcp-ops';
import { ChangeSetManager, validateApplyOutcome, type Area, type ChangeSet, type Review } from './mcp-changesets';
import type { Snapshot } from './mcp-changesets';
import { shapeServers } from './mcp-shape';
import { registerCipherlineMcp, TOOL_NAMES, type Bucket, type ToolContext } from './mcp-tools';
import { SERVER_INSTRUCTIONS } from './mcp-content';

export const AUTO_OFF_MS = 14 * 24 * 3600 * 1000;
export const PENDING_APPROVAL_MS = 5 * 60_000;
export const GRANT_CACHE_MS = 30_000;
const ACTIVITY_MAX = 50;
const SAVE_THROTTLE_MS = 60_000;

export interface McpPersisted {
    v: 1;
    enabled: boolean;
    /** The account that turned it on; a different account (or a sign-out) turns it off. */
    user_id: string | null;
    enabled_at: number | null;
    last_used_at: number | null;
    /** Servers the user marked "AI changes are not allowed here". Stored for Phase 5c, which enforces it; reads are unaffected. */
    no_ai_servers: string[];
    /** "Allow and remember" (30 days): assistants that identify themselves by this NAME connect without the dialog. Self-reported, so it is a convenience, never trust. Reads only: writes always need a review. */
    remembered: Array<{ name: string; until: number }>;
}

export const REMEMBER_MS = 30 * 24 * 3600 * 1000;
export const MAX_REMEMBERED = 10;
export const DEFAULT_PERSISTED: McpPersisted = { v: 1, enabled: false, user_id: null, enabled_at: null, last_used_at: null, no_ai_servers: [], remembered: [] };

export function parsePersisted(raw: unknown): McpPersisted {
    try {
        const o = typeof raw === 'string' ? JSON.parse(raw) : raw;
        if (!o || typeof o !== 'object') return { ...DEFAULT_PERSISTED };
        const r = o as Record<string, unknown>;
        const ts = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
        return {
            v: 1, enabled: r.enabled === true, user_id: typeof r.user_id === 'string' ? r.user_id.slice(0, 64) : null,
            enabled_at: ts(r.enabled_at), last_used_at: ts(r.last_used_at),
            no_ai_servers: Array.isArray(r.no_ai_servers) ? r.no_ai_servers.filter((x): x is string => typeof x === 'string' && /^[0-9a-f-]{36}$/i.test(x)).map((x) => x.toLowerCase()).slice(0, 500) : [],
            remembered: Array.isArray(r.remembered)
                ? r.remembered.flatMap((x) => {
                    const o = x as { name?: unknown; until?: unknown };
                    return typeof o?.name === 'string' && o.name.length > 0 && o.name.length <= 80 && typeof o.until === 'number' && Number.isFinite(o.until) ? [{ name: o.name, until: o.until }] : [];
                }).slice(0, MAX_REMEMBERED)
                : [],
        };
    } catch { return { ...DEFAULT_PERSISTED }; }
}

export interface McpStore { load(): unknown; save(p: McpPersisted): void }

export interface ActivityEntry { at: number; via: 'ai_assistant'; client: string; tool: string; server_id: string | null; outcome: 'ok' | 'error'; code?: string }

/** The last change set outcome the user should be told about (the window shows a toast). Content-free: ids, status, the applied title and an error code. */
export interface PublicOutcome { id: string; status: 'applied' | 'failed' | 'expired'; at: number; server_id: string | null; title: string | null; code: string | null; needs_attention: boolean }

export interface PublicConnection { id: number; name: string; version: string; code: string; since: number; calls: number }

/** A small in-app question the assistant caused (today: "show real usernames this once?"). The reason is the ASSISTANT's words, shown as such. */
export interface PublicConsent { id: number; kind: 'reveal_names'; client: string; code: string; server_id: string; server_name: string | null; count: number; reason: string; since: number }

export interface RelayInfo { path: string | null; bridgeFile: string }

export interface McpPublicState {
    enabled: boolean;
    listening: boolean;
    error: string | null;
    /** Set when the feature turned itself off ("unused for 14 days", "you signed out"...), until the user acts. */
    notice: string | null;
    enabled_at: number | null;
    last_used_at: number | null;
    auto_off_at: number | null;
    pending: PublicConnection[];
    connected: PublicConnection[];
    no_ai_servers: string[];
    /** Assistants remembered for 30 days (by self-reported name), until they expire or the feature is turned off. */
    remembered: Array<{ name: string; until: number }>;
    /** Claude Desktop's config file (shown before "Add to Claude Desktop" edits it), or null when not found. */
    claude_config_path: string | null;
    consents: PublicConsent[];
    last_outcome: PublicOutcome | null;
    /** How many change sets are waiting for the user's review (the review itself comes over `mcp:reviews`). */
    reviews_waiting: number;
    relay: { available: boolean; command: string | null; args: string[]; bridge_file: string };
    snippets: { claude_desktop: string | null; claude_code: string | null; generic: string | null };
    activity: ActivityEntry[];
    tools: string[];
}

/** A token bucket shared by every connection: the server's own buckets are per USER, so ours must be too. */
export class TokenBucket {
    private tokens: number;
    private at: number;
    constructor(private readonly burst: number, private readonly perSec: number, private readonly now: () => number) { this.tokens = burst; this.at = now(); }
    /** 0 when granted, else seconds until `cost` tokens would be available. */
    take(cost = 1): number {
        const t = this.now();
        this.tokens = Math.min(this.burst, this.tokens + ((t - this.at) / 1000) * this.perSec);
        this.at = t;
        if (cost > this.burst) return Math.ceil(cost / this.perSec);
        if (this.tokens >= cost) { this.tokens -= cost; return 0; }
        return Math.max(1, Math.ceil((cost - this.tokens) / this.perSec));
    }
}

/** MCP Transport over one authenticated bridge session. */
export class BridgeTransport implements Transport {
    onclose?: () => void;
    onerror?: (e: Error) => void;
    onmessage?: (m: JSONRPCMessage) => void;
    sessionId?: string;
    private closed = false;
    constructor(private readonly s: BridgeSession) { this.sessionId = `bridge-${s.id}`; }
    async start(): Promise<void> { /* the session is already open */ }
    async send(m: JSONRPCMessage): Promise<void> { if (!this.closed) this.s.sendRpc(m as unknown as Record<string, unknown>); }
    async close(): Promise<void> { if (this.closed) return; this.closed = true; this.s.close('closed by the app'); this.onclose?.(); }
    /** A frame from the relay. Only well-formed JSON-RPC 2.0 objects reach the SDK. */
    feed(msg: Record<string, unknown>): void {
        if (this.closed || msg.jsonrpc !== '2.0') return;
        this.onmessage?.(msg as unknown as JSONRPCMessage);
    }
    /** The relay went away. */
    remoteClosed(): void { if (this.closed) return; this.closed = true; this.onclose?.(); }
}

interface SessionRec {
    s: BridgeSession;
    approved: boolean;
    ps: Pseudonymizer;
    server: McpServer;
    transport: BridgeTransport;
    calls: number;
    since: number;
}

interface ConsentRec { id: number; rec: SessionRec; serverId: string; pseudonyms: string[]; reason: string; since: number; resolve: (allowed: boolean) => void; timer: ReturnType<typeof setTimeout> }
export const CONSENT_TIMEOUT_MS = 60_000;
export const APPLY_TIMEOUT_MS = 180_000;

export interface McpServiceOptions {
    platform: NodeJS.Platform;
    /** Directory for bridge.json (and, off Windows, the socket unless `socketDir` is given). */
    bridgeDir: string;
    /** Unix only: 0700 directory for the socket. Default `<bridgeDir>`. */
    socketDir?: string;
    store: McpStore;
    executor: Executor;
    appVersion: string;
    relayPath: () => string | null;
    onState: (s: McpPublicState) => void;
    /** The change sets waiting for the user's review (full payloads, for the review window). Called whenever the set changes. */
    onReviews?: (reviews: Review[]) => void;
    /** Where Claude Desktop keeps its config on this machine, or null when unknown / not installed. */
    claudeConfigPath?: () => string | null;
    log?: (line: string) => void;
    now?: () => number;
    listenerOptions?: Partial<BridgeListenerOptions>;
    /** Set false in tests that drive time manually. */
    timers?: boolean;
}

export class McpService {
    private p: McpPersisted;
    private listener: BridgeListener | null = null;
    private key: Buffer | null = null;
    private readonly sessions = new Map<number, SessionRec>();
    private readonly activity: ActivityEntry[] = [];
    private notice: string | null = null;
    private error: string | null = null;
    private lastSave = 0;
    private grantCache: { at: number; servers: GrantedServer[] } | null = null;
    private sweepTimer: ReturnType<typeof setInterval> | null = null;
    private readonly now: () => number;
    private readonly buckets: Record<Bucket, TokenBucket>;
    /** Samples tested per 10 minutes, across connections: simulate_rules is a membership oracle for custom lists, so it is metered. */
    private readonly simulateBudget: TokenBucket;
    private opChain: Promise<unknown> = Promise.resolve();
    private lastOutcome: PublicOutcome | null = null;
    readonly changes: ChangeSetManager;
    private readonly consents = new Map<number, ConsentRec>();
    private consentSeq = 0;
    private readonly revealLog = new Map<number, number[]>();

    constructor(private readonly o: McpServiceOptions) {
        this.now = o.now ?? (() => Date.now());
        this.p = parsePersisted(o.store.load());
        // Below the server's own buckets (blueprintPlan 10/60s, modInboxRead 30/10s): the user's own UI never hits a 429 because of the assistant.
        this.buckets = {
            snapshot: new TokenBucket(6, 6 / 60, this.now),
            read: new TokenBucket(20, 2, this.now),
            simulate: new TokenBucket(6, 6 / 60, this.now),
            // The blueprint dry run (plan_blueprint, request_approval's review): below the server's blueprintPlan 10/60s.
            plan: new TokenBucket(6, 6 / 60, this.now),
        };
        this.simulateBudget = new TokenBucket(200, 200 / 600, this.now);
        this.changes = new ChangeSetManager({
            now: this.now,
            assertWritable: (sid, areas, fresh) => this.assertWritable(sid, areas, fresh),
            plan: (cs) => this.planChangeSet(cs),
            apply: (cs, key) => this.applyChangeSet(cs, key),
            onReviews: (r) => { try { this.o.onReviews?.(r); } catch { /* a dead window must not break the service */ } this.emit(); },
            onOutcome: (cs) => {
                const o = cs.outcome;
                this.lastOutcome = {
                    id: cs.id, status: cs.status as PublicOutcome['status'], at: this.now(), server_id: cs.server_id ?? o?.server_id ?? null, title: o?.title ?? null, code: cs.error?.code ?? null,
                    needs_attention: !!o && (o.steps.rules === 'failed' || o.steps.cards_failed > 0 || o.steps.lockdown === 'failed' || o.warnings.length > 0),
                };
                this.emit();
            },
            log: o.log,
        });
    }

    // ── lifecycle ────────────────────────────────────────────────────────────────

    /** App start: honour the 14-day auto-off, then resume listening if the user left it on. */
    async start(): Promise<void> {
        if (this.o.timers !== false) {
            this.sweepTimer = setInterval(() => this.sweep(), 30_000);
            this.sweepTimer.unref?.();
        }
        if (this.p.enabled && this.expired()) { await this.disable('Turned off: no AI assistant used it for 14 days.'); return; }
        if (this.p.enabled) await this.listen();
        this.emit();
    }

    async stop(): Promise<void> {
        if (this.sweepTimer) clearInterval(this.sweepTimer);
        this.sweepTimer = null;
        await this.close();
    }

    private expired(): boolean {
        return this.p.enabled && this.now() - (this.p.last_used_at ?? this.p.enabled_at ?? 0) > AUTO_OFF_MS;
    }

    /** Serialise enable/disable so a quick double click cannot leave a listener without a key file. */
    private serial<T>(fn: () => Promise<T>): Promise<T> {
        const r = this.opChain.then(fn, fn);
        this.opChain = r.catch(() => undefined);
        return r;
    }

    setEnabled(on: boolean, userId: string | null): Promise<void> {
        return this.serial(async () => {
            if (on) {
                if (!userId) { this.error = 'Sign in to Cipherline first.'; this.emit(); return; }
                this.notice = null;
                this.p = { ...this.p, enabled: true, user_id: userId, enabled_at: this.now(), last_used_at: this.now() };
                this.save(true);
                await this.listen();
            } else {
                await this.disable(null);
            }
            this.emit();
        });
    }

    private async disable(notice: string | null): Promise<void> {
        this.p = { ...this.p, enabled: false, user_id: null, enabled_at: null, remembered: [] };
        this.notice = notice;
        this.error = null;
        this.save(true);
        await this.close();
        this.emit();
    }

    /** The renderer reports who is signed in. A different account turns the feature off. */
    bindAccount(userId: string): Promise<void> {
        return this.serial(async () => {
            if (this.p.enabled && this.p.user_id && this.p.user_id !== userId) await this.disable('Turned off: a different account signed in.');
        });
    }

    /** Sign-out / account switch / keystore lock: turn it off. */
    signedOut(): Promise<void> {
        return this.serial(async () => { if (this.p.enabled) await this.disable('Turned off because you signed out.'); });
    }

    private async listen(): Promise<void> {
        await this.close();
        this.key = newKey();
        const bridgeFile = join(this.o.bridgeDir, 'bridge.json');
        const listener = new BridgeListener({
            platform: this.o.platform, key: this.key, socketDir: this.o.socketDir ?? this.o.bridgeDir, log: this.o.log,
            now: this.now,
            handlers: {
                onSession: (s) => this.onSession(s),
                onRpc: (s, m) => this.sessions.get(s.id)?.transport.feed(m),
                onClose: (s) => this.onSessionClosed(s),
            },
            onRateLimited: (s, m) => this.rateLimitedReply(s, m),
            ...this.o.listenerOptions,
        });
        try {
            const endpoint = await listener.start();
            await writeKeyFile(bridgeFile, { v: 1, endpoint, key_b64: this.key.toString('base64') });
            this.listener = listener;
            this.error = null;
        } catch (e) {
            await listener.stop().catch(() => undefined);
            await removeKeyFile(bridgeFile);
            this.key = null;
            this.error = e instanceof BridgeListenError && e.reason === 'in_use' ? 'Another copy of Cipherline is already using the connection.' : 'Cipherline could not open the local connection.';
            this.o.log?.(`[McpService] listen failed: ${e instanceof BridgeListenError ? e.reason : 'error'}`);
            this.p = { ...this.p, enabled: false, user_id: null, enabled_at: null };
            this.save(true);
        }
    }

    /** Close the endpoint, drop every session, delete the key file (the key is gone: the next turn-on rotates it). */
    private async close(): Promise<void> {
        const l = this.listener;
        this.listener = null;
        this.key = null;
        for (const rec of [...this.sessions.values()]) { rec.transport.remoteClosed(); void rec.server.close().catch(() => undefined); }
        this.sessions.clear();
        this.grantCache = null;
        this.changes.dropAll();
        this.cancelConsents(null);
        if (l) await l.stop();
        await removeKeyFile(join(this.o.bridgeDir, 'bridge.json'));
    }

    // ── connections ──────────────────────────────────────────────────────────────

    private onSession(s: BridgeSession): void {
        const transport = new BridgeTransport(s);
        const server = new McpServer({ name: 'cipherline', version: this.o.appVersion }, {
            instructions: `${SERVER_INSTRUCTIONS}\n\nConnection code: ${s.code}. The user must approve this connection in the Cipherline app before any tool returns data.`,
        });
        const rec: SessionRec = { s, approved: false, ps: new Pseudonymizer(), server, transport, calls: 0, since: this.now() };
        // "Allow and remember": the same self-reported name within 30 days connects without the dialog (reads only; every change set is still reviewed).
        if (this.isRemembered(s.client.name)) rec.approved = true;
        this.sessions.set(s.id, rec);
        registerCipherlineMcp(server, this.contextFor(rec));
        transport.onclose = () => { this.sessions.delete(s.id); this.changes.sessionClosed(s.id); this.cancelConsents(s.id); this.revealLog.delete(s.id); this.emit(); };
        void server.connect(transport).catch(() => { s.close('could not start'); });
        this.touch();
        this.emit();
    }

    private onSessionClosed(s: BridgeSession): void {
        const rec = this.sessions.get(s.id);
        if (!rec) return;
        rec.transport.remoteClosed();
        void rec.server.close().catch(() => undefined);
        this.sessions.delete(s.id);
        this.changes.sessionClosed(s.id);
        this.cancelConsents(s.id);
        this.revealLog.delete(s.id);
        this.emit();
    }

    private rateLimitedReply(s: BridgeSession, m: Record<string, unknown>): void {
        // A request over the budget gets a JSON-RPC error (so the assistant backs off); a notification is just dropped.
        if (m.id === undefined || m.id === null) return;
        s.sendRpc({ jsonrpc: '2.0', id: m.id, error: { code: -32000, message: 'RATE_LIMITED: too many requests; slow down', data: { code: 'RATE_LIMITED', retry_after_s: 5 } } });
    }

    /** The user's decision on a pending connection. */
    decide(id: number, decision: 'allow' | 'remember' | 'deny'): boolean {
        const rec = this.sessions.get(id);
        if (!rec || rec.approved) return false;
        if (decision === 'deny') { rec.s.close('The user denied this connection.'); return true; }
        rec.approved = true;
        if (decision === 'remember') this.remember(rec.s.client.name);
        this.touch();
        this.emit();
        return true;
    }

    private isRemembered(name: string): boolean {
        const t = this.now();
        return this.p.remembered.some((r) => r.name === name && r.until > t);
    }
    private remember(name: string): void {
        const t = this.now();
        const rest = this.p.remembered.filter((r) => r.until > t && r.name !== name);
        this.p = { ...this.p, remembered: [{ name: name.slice(0, 80), until: t + REMEMBER_MS }, ...rest].slice(0, MAX_REMEMBERED) };
        this.save(true);
    }
    /** "Forget": the next connection by this name asks again. */
    forget(name: string): void {
        this.p = { ...this.p, remembered: this.p.remembered.filter((r) => r.name !== name) };
        this.save(true);
        this.emit();
    }

    // ----- change sets: the user's decision, the dry run and the apply -----------------------------------------------

    /** The user's decision on a review, from our own window (guarded IPC). `fingerprint` must be the one the review showed. */
    decideChangeSet(id: string, decision: 'approve' | 'reject', fingerprint: string, reason: string | null, leaveOut: readonly string[] = []) {
        return this.changes.decide(id, decision, fingerprint, reason, leaveOut);
    }
    getReviews(): Review[] { return this.changes.reviews(); }

    /** The user's own permission and the server's "no AI changes" switch, checked from fresh data. Called at the draft, the request and the click. */
    private async assertWritable(serverId: string, areas: readonly Area[], fresh: boolean): Promise<void> {
        const id = serverId.toLowerCase();
        if (this.p.no_ai_servers.includes(id)) throw new ToolError('AI_CHANGES_BLOCKED', 'The user has blocked AI changes on this server in Cipherline (Settings, Advanced, Connect an AI assistant). Nothing can be changed here by an assistant.');
        if (fresh) this.grantCache = null; // at the request and at the click the grant is re-read: the user may have lost a role since the cached list
        const g = (await this.granted(null)).find((x) => x.server_id === id);
        if (!g) throw new ToolError('SERVER_NOT_GRANTED', 'That server is not available to the assistant: you must own it, manage it or moderate it, and it must be in list_servers.');
        for (const a of areas) if (!g.can[a]) throw new ToolError('FORBIDDEN', `Your Cipherline account does not have the permission this needs on that server (${a}).`);
    }

    private async planChangeSet(cs: ChangeSet): Promise<{ ok: true; payload: Record<string, unknown> & { can_apply: boolean; problems: string[]; plan_fingerprint: string | null } } | { ok: false; error: ToolError }> {
        try {
            const r = await this.runOp('batch.plan', { change_set_id: cs.id, server_id: cs.server_id, new_server: cs.new_server, items: cs.items, seq: cs.seq }, 'plan', 1);
            if (!r.ok) return { ok: false, error: r.status === 401 ? new ToolError('NOT_CONNECTED', 'Cipherline is not signed in. Ask the user to sign in to the Cipherline app.') : envelopeError(r) };
            return { ok: true, payload: r.data as never };
        } catch (e) { return { ok: false, error: e instanceof ToolError ? e : new ToolError('UNAVAILABLE', 'Cipherline could not prepare the review right now.') }; }
    }

    private async applyChangeSet(cs: ChangeSet, idempotencyKey: string): Promise<import('./mcp-changesets').ApplyResult> {
        // The ONLY place a write op is sent. We are here only because `decide()` accepted an approval whose fingerprint matched the review.
        const base = cs.plan_fingerprint;
        let r: ExecEnvelope;
        try {
            r = await this.o.executor.run('batch.apply', {
                change_set_id: cs.id, server_id: cs.server_id, new_server: cs.new_server, items: cs.items, plan_fingerprint: base, idempotency_key: idempotencyKey, via: 'mcp',
                // "Leave this out": the groups the user left out of THIS approval (validated at the IPC and again in `decide`). Absent when nothing was left out.
                ...(cs.leave_out.length ? { leave_out: cs.leave_out } : {}),
            }, { timeoutMs: APPLY_TIMEOUT_MS });
        } catch (e) {
            const te = e instanceof ToolError ? e : null;
            return { ok: false, code: te?.code ?? 'UNKNOWN_OUTCOME', message: te?.code === 'UNAVAILABLE' ? 'Cipherline did not confirm in time. Check the server before asking again: re-sending the same approval is safe.' : (te?.message ?? 'Cipherline could not apply the changes.'), partial: true };
        }
        if (r.ok) {
            const outcome = validateApplyOutcome(r.data);
            return outcome ? { ok: true, outcome } : { ok: false, code: 'UNKNOWN_OUTCOME', message: 'Cipherline gave an unreadable answer. Check the server before asking again.', partial: true };
        }
        if (r.status === 409 || r.code === 'BLUEPRINT_CONFLICT') return { ok: false, conflict: true };
        const te = envelopeError(r);
        return { ok: false, code: te.code, message: te.message };
    }

    // ----- one-time reveal of real usernames (per request, user's click) --------------------------------------------

    private revealNames(rec: SessionRec, serverId: string, pseudonyms: string[], reason: string | null): Promise<Record<string, string | null>> {
        const t = this.now();
        const log = (this.revealLog.get(rec.s.id) ?? []).filter((x) => t - x < 10 * 60_000);
        if (log.length >= 5) return Promise.reject(new ToolError('RATE_LIMITED', 'Too many requests to see names; ask the user instead.', 300));
        log.push(t);
        this.revealLog.set(rec.s.id, log);
        const known = pseudonyms.filter((p) => rec.ps.reveal(p) !== null);
        if (known.length === 0) return Promise.reject(new ToolError('NOT_FOUND', 'None of those pseudonyms were seen in this connection (read the audit log or cases first).'));
        return new Promise((resolve, reject) => {
            const id = ++this.consentSeq;
            const timer = setTimeout(() => { this.consents.delete(id); this.emit(); reject(new ToolError('CONSENT_DECLINED', 'The user did not allow showing names (no answer in time).')); }, CONSENT_TIMEOUT_MS);
            timer.unref?.();
            this.consents.set(id, {
                id, rec, serverId, pseudonyms: known, reason: (reason ?? '').slice(0, 200), since: t, timer,
                resolve: (allowed) => {
                    clearTimeout(timer);
                    this.consents.delete(id);
                    this.emit();
                    if (!allowed) { reject(new ToolError('CONSENT_DECLINED', 'The user did not allow showing names.')); return; }
                    resolve(Object.fromEntries(pseudonyms.map((p) => [p, known.includes(p) ? rec.ps.reveal(p) : null])));
                },
            });
            this.emit();
        });
    }
    decideConsent(id: number, decision: 'allow' | 'deny'): boolean {
        const c = this.consents.get(id);
        if (!c) return false;
        c.resolve(decision === 'allow');
        return true;
    }
    private cancelConsents(sessionId: number | null): void {
        for (const c of [...this.consents.values()]) if (sessionId === null || c.rec.s.id === sessionId) { clearTimeout(c.timer); this.consents.delete(c.id); c.resolve(false); }
    }

    disconnect(id: number | 'all'): number {
        const n = this.listener?.disconnect(id, 'Disconnected by the user.') ?? 0;
        this.emit();
        return n;
    }

    // ── settings ─────────────────────────────────────────────────────────────────

    setNoAiChanges(serverId: string, blocked: boolean): void {
        const id = serverId.toLowerCase();
        const set = new Set(this.p.no_ai_servers);
        if (blocked) set.add(id); else set.delete(id);
        this.p = { ...this.p, no_ai_servers: [...set].slice(0, 500) };
        this.save(true);
        this.emit();
    }

    // ── tool plumbing ────────────────────────────────────────────────────────────

    private contextFor(rec: SessionRec): ToolContext {
        return {
            appVersion: this.o.appVersion,
            ps: rec.ps,
            assertApproved: () => { if (!rec.approved) throw new ToolError('CONNECTION_PENDING', `Waiting for the user to approve this connection in the Cipherline app (code ${rec.s.code}).`); },
            granted: () => this.granted(rec),
            blockedServers: () => new Set(this.p.no_ai_servers),
            runOp: (op, args, bucket, cost) => this.runOp(op, args, bucket, cost ?? 1),
            note: (tool, serverId, outcome, code) => this.note(rec, tool, serverId, outcome, code),
            state: () => ({ approved: rec.approved, clientName: rec.s.client.name, code: rec.s.code, grantedCount: this.grantCache?.servers.length ?? null }),
            changes: this.changesFor(rec),
            revealNames: (sid, ps, reason) => this.revealNames(rec, sid, ps, reason),
        };
    }

    private changesFor(rec: SessionRec): ToolContext['changes'] {
        const who = { id: rec.s.id, client: rec.s.client.name, code: rec.s.code };
        const snap = (cs: ChangeSet): Snapshot => this.changes.snapshot(cs);
        return {
            add: async (target, tool, key, args, requestId) => snap((await this.changes.add(who, target, { key, tool, args }, requestId)).cs),
            request: async (id, note, waitS) => (await this.changes.request(who, id, note, waitS * 1000)).snapshot,
            get: (id, waitS) => this.changes.get(who.id, id, waitS * 1000),
            discard: async (id) => snap(this.changes.discard(who.id, id)),
        };
    }

    private async granted(_rec: SessionRec | null): Promise<GrantedServer[]> {
        if (this.grantCache && this.now() - this.grantCache.at < GRANT_CACHE_MS) return this.grantCache.servers;
        const r = await this.runOp('servers.list', {}, 'read', 1);
        if (!r.ok) throw r.status === 401 ? new ToolError('NOT_CONNECTED', 'Cipherline is not signed in. Ask the user to sign in to the Cipherline app.') : new ToolError('UNAVAILABLE', 'Cipherline could not list servers right now.');
        const servers = shapeServers(r.data);
        this.grantCache = { at: this.now(), servers };
        return servers;
    }

    private async runOp(op: ReadOp, args: Record<string, unknown>, bucket: Bucket, cost: number): Promise<ExecEnvelope> {
        // Defence in depth: tool code can only name a READ op. `batch.apply` has its own path (applyChangeSet) behind the user's approval.
        if (!isReadOp(op)) throw new ToolError('INVALID', 'That operation is not available.');
        const wait = this.buckets[bucket].take(1);
        if (wait > 0) throw new ToolError('RATE_LIMITED', `Cipherline is rate-limiting this assistant; try again in ${wait} s.`, wait);
        if (bucket === 'simulate') {
            const w = this.simulateBudget.take(cost);
            if (w > 0) throw new ToolError('RATE_LIMITED', `Too many sample messages tested recently; try again in ${w} s.`, w);
        }
        try { return await this.o.executor.run(op, args); } catch (e) {
            if (e instanceof ToolError) throw e;
            throw new ToolError('NOT_CONNECTED', 'The Cipherline window is not available right now. Ask the user to open the Cipherline app and sign in.');
        }
    }

    private note(rec: SessionRec, tool: string, serverId: string | null, outcome: 'ok' | 'error', code?: string): void {
        rec.calls++;
        // Content-free by construction: tool name, server id, outcome. Never arguments or results.
        this.activity.unshift({ at: this.now(), via: 'ai_assistant', client: rec.s.client.name, tool, server_id: serverId, outcome, ...(code ? { code } : {}) });
        if (this.activity.length > ACTIVITY_MAX) this.activity.length = ACTIVITY_MAX;
        this.o.log?.(`[McpService] session ${rec.s.id} ${tool} ${outcome}${code ? ` ${code}` : ''}`);
        this.touch();
        this.emit();
    }

    private touch(): void {
        this.p = { ...this.p, last_used_at: this.now() };
        this.save(false);
    }

    private save(force: boolean): void {
        const t = this.now();
        if (!force && t - this.lastSave < SAVE_THROTTLE_MS) return;
        this.lastSave = t;
        try { this.o.store.save(this.p); } catch (e) { this.o.log?.(`[McpService] could not save: ${(e as Error).message}`); }
    }

    private sweep(): void {
        if (this.expired()) { void this.serial(() => this.disable('Turned off: no AI assistant used it for 14 days.')); return; }
        this.changes.expireDue();
        const t = this.now();
        for (const rec of [...this.sessions.values()]) if (!rec.approved && t - rec.since > PENDING_APPROVAL_MS) rec.s.close('The connection was not approved in time.');
    }

    // ── state ────────────────────────────────────────────────────────────────────

    getState(): McpPublicState {
        const conns = [...this.sessions.values()].map((r) => ({ approved: r.approved, c: { id: r.s.id, name: r.s.client.name, version: r.s.client.version, code: r.s.code, since: r.since, calls: r.calls } }));
        const relayPath = this.o.relayPath();
        const bridgeFile = join(this.o.bridgeDir, 'bridge.json');
        const args = ['--bridge-file', bridgeFile];
        const entry = relayPath ? { command: relayPath, args } : null;
        const last = this.p.last_used_at ?? this.p.enabled_at;
        return {
            enabled: this.p.enabled, listening: this.listener?.listening === true, error: this.error, notice: this.notice,
            enabled_at: this.p.enabled_at, last_used_at: this.p.last_used_at,
            auto_off_at: this.p.enabled && last !== null ? last + AUTO_OFF_MS : null,
            pending: conns.filter((x) => !x.approved).map((x) => x.c), connected: conns.filter((x) => x.approved).map((x) => x.c),
            no_ai_servers: [...this.p.no_ai_servers],
            remembered: this.p.remembered.filter((r) => r.until > this.now()),
            claude_config_path: this.o.claudeConfigPath?.() ?? null,
            consents: [...this.consents.values()].map((c) => ({
                id: c.id, kind: 'reveal_names' as const, client: c.rec.s.client.name, code: c.rec.s.code, server_id: c.serverId,
                server_name: this.grantCache?.servers.find((x) => x.server_id === c.serverId)?.name ?? null, count: c.pseudonyms.length, reason: c.reason, since: c.since,
            })),
            last_outcome: this.lastOutcome,
            reviews_waiting: this.changes.reviews().length,
            relay: { available: !!relayPath, command: relayPath, args, bridge_file: bridgeFile },
            snippets: {
                claude_desktop: entry ? JSON.stringify({ mcpServers: { cipherline: entry } }, null, 2) : null,
                claude_code: entry ? `claude mcp add cipherline -- ${shellQuote(entry.command)} --bridge-file ${shellQuote(bridgeFile)}` : null,
                generic: entry ? JSON.stringify({ command: entry.command, args: entry.args }, null, 2) : null,
            },
            activity: this.activity.slice(0, ACTIVITY_MAX),
            tools: [...TOOL_NAMES],
        };
    }

    private emit(): void { try { this.o.onState(this.getState()); } catch { /* a dead window must not break the service */ } }
}

/** Quote one argument for a POSIX-ish shell and PowerShell alike (double quotes). */
export function shellQuote(s: string): string {
    // Backslashes are left alone: they are path separators on Windows.
    if (/^[A-Za-z0-9_./:\\@%+=,-]+$/.test(s)) return s;
    return `"${s.replace(/(["$`])/g, '\\$1')}"`;
}

/** Translate a non-2xx executor answer. */
function envelopeError(e: { status: number; code?: string }): ToolError {
    if (e.code === 'AI_CHANGES_BLOCKED') return new ToolError('AI_CHANGES_BLOCKED', 'AI changes are blocked on this server.');
    return errorFromEnvelope(e);
}
