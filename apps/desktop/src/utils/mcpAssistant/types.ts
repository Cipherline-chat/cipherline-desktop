/**
 * Renderer-side types for the "Connect an AI assistant" bridge (electron/mcp/*). They MIRROR `McpPublicState` in
 * electron/mcp/mcp-service.ts: the renderer cannot import from electron/ (the rootDir trap), so mcpAssistantContract.test.ts
 * pins the two together by reading the source.
 */
export interface McpActivityEntry { at: number; via: 'ai_assistant'; client: string; tool: string; server_id: string | null; outcome: 'ok' | 'error'; code?: string }
export interface McpConnection { id: number; name: string; version: string; code: string; since: number; calls: number }
export interface McpConsent { id: number; kind: 'reveal_names'; client: string; code: string; server_id: string; server_name: string | null; count: number; reason: string; since: number }

/** One change set waiting for the user's review (electron/mcp/mcp-changesets.ts `Review`). `payload` is what the renderer's dry run returned (see batchModel.ts). */
export interface McpReview {
    change_set_id: string;
    session_id: number;
    client: string;
    code: string;
    server_id: string | null;
    new_server: boolean;
    note: string | null;
    payload: Record<string, unknown>;
    fingerprint: string;
    requested_at: number;
    expires_at: number;
    seq: number;
    replanned: boolean;
    item_count: number;
}
export interface McpOutcome { id: string; status: 'applied' | 'failed' | 'expired'; at: number; server_id: string | null; title: string | null; code: string | null; needs_attention: boolean }
export type McpDecideResult = { ok: boolean; code?: 'UNKNOWN' | 'NOT_AWAITING' | 'STALE_REVIEW' | 'BAD_SELECTION' };
export type McpClaudeConfigResult =
    | { ok: true; path: string; backup: string | null; replaced: boolean }
    | { ok: false; reason: 'not_installed' | 'no_relay' | 'invalid_json' | 'not_an_object' | 'bad_mcp_servers' | 'write_failed' };

export interface McpState {
    enabled: boolean;
    listening: boolean;
    error: string | null;
    notice: string | null;
    enabled_at: number | null;
    last_used_at: number | null;
    auto_off_at: number | null;
    pending: McpConnection[];
    connected: McpConnection[];
    no_ai_servers: string[];
    remembered: Array<{ name: string; until: number }>;
    claude_config_path: string | null;
    consents: McpConsent[];
    last_outcome: McpOutcome | null;
    reviews_waiting: number;
    relay: { available: boolean; command: string | null; args: string[]; bridge_file: string };
    snippets: { claude_desktop: string | null; claude_code: string | null; generic: string | null };
    activity: McpActivityEntry[];
    tools: string[];
}

export interface McpExecRequest { request_id: string; op: string; args: Record<string, unknown> }
export type McpExecEnvelope = { ok: true; data: unknown } | { ok: false; status: number; code?: string };

export interface AiAssistantApi {
    getState(): Promise<McpState>;
    setEnabled(enabled: boolean, userId: string): Promise<McpState>;
    bindAccount(userId: string): Promise<McpState>;
    signedOut(): Promise<McpState>;
    decide(id: number, decision: 'allow' | 'remember' | 'deny'): Promise<boolean>;
    getReviews(): Promise<McpReview[]>;
    /** `leaveOut`: the groups of the review the person left out of this approval ("Leave this out"); omitted or empty applies everything. */
    decideChangeSet(id: string, decision: 'approve' | 'reject', fingerprint: string, reason?: string, leaveOut?: string[]): Promise<McpDecideResult>;
    decideConsent(id: number, decision: 'allow' | 'deny'): Promise<boolean>;
    forget(name: string): Promise<McpState>;
    writeClaudeConfig(): Promise<McpClaudeConfigResult>;
    disconnect(id: number | 'all'): Promise<number>;
    setNoAiChanges(serverId: string, blocked: boolean): Promise<McpState>;
    execResult(requestId: string, envelope: McpExecEnvelope): Promise<boolean>;
    onState(cb: (s: McpState) => void): () => void;
    onReviews(cb: (reviews: McpReview[]) => void): () => void;
    onExec(cb: (req: McpExecRequest) => void): () => void;
}
