// @vitest-environment node
/**
 * Integration: the REAL bridge + McpService + the REAL renderer executor (src/utils/mcpAssistant/executor.ts) against a MOCKED
 * Cipherline API. This is the whole read path except the Electron IPC hop between main and the window: the executor is plugged in
 * where RendererExecutor would be. It proves which routes an assistant can cause the app to call (and that no message, member or
 * list route is among them), that standing is computed from the real permission bits, and that API failures surface as the
 * documented error codes.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, rmSync } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';
import { Permissions } from '@cipherline/shared';
import { McpService } from './mcp-service';
import { readKeyFile } from './bridge-keyfile';
import { TestBridgeClient } from './__fixtures__/bridge-client';
import type { ExecEnvelope, ExecOp, Executor } from './mcp-ops';
import { runMcpOp, standingFor, type McpExecDeps, type McpRulesRuntime } from '../../src/utils/mcpAssistant/executor';

const ME = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const OWNED = '11111111-1111-4111-8111-111111111111';
const MANAGED = '22222222-2222-4222-8222-222222222222';
const MODERATED = '33333333-3333-4333-8333-333333333333';
const PLAIN = '44444444-4444-4444-8444-444444444444';
const SECRET = 'swordfish-list-entry';

const bits = (...b: bigint[]) => String(b.reduce((x, y) => x | y, 0n));

class FakeApi {
    readonly calls: Array<{ path: string; params?: Record<string, unknown> }> = [];
    failures = new Map<string, { status: number; code?: string }>();
    async get(path: string, params?: Record<string, unknown>): Promise<unknown> {
        this.calls.push({ path, params });
        for (const [frag, f] of this.failures) if (path.includes(frag)) throw f;
        if (path === '/servers') return [
            { server_id: OWNED, name: 'Owned', owner_user_id: ME }, { server_id: MANAGED, name: 'Managed', owner_user_id: 'x' },
            { server_id: MODERATED, name: 'Moderated', owner_user_id: 'x' }, { server_id: PLAIN, name: 'Plain', owner_user_id: 'x' },
        ];
        const perm = /^\/servers\/([^/]+)\/me\/permissions$/.exec(path);
        if (perm) return { permissions: { [OWNED]: String((1n << 40n) - 1n), [MANAGED]: bits(Permissions.MANAGE_SERVER), [MODERATED]: bits(Permissions.KICK_MEMBERS), [PLAIN]: bits(Permissions.SEND_MESSAGES) }[perm[1]] };
        if (path.endsWith('/blueprint')) return { schema: 'cipherline.blueprint/v1', meta: { title: 'T', features: [] }, server: { name: 'Owned' }, structure: { roles: [], categories: [], channels: [] } };
        if (path.endsWith('/audit_log')) return [{ id: OWNED, created_at: '2026-11-26T10:00:00Z', action: 'role.update', actor_user_id: ME, actor_username: 'real_name' }];
        if (path.endsWith('/cases')) return { pending_migration: false, next_before: null, cases: [] };
        if (path.endsWith('/automations/runs')) return { pending_migration: false, retention_days: 14, runs: [] };
        throw { status: 404 };
    }
}

function runtime(): McpRulesRuntime {
    return {
        refresh: async () => undefined,
        getState: () => ({ phase: 'ready', version: 4, listsPending: false }),
        getDocument: () => ({
            schema: 'cipherline.ruleset/v1', server_id: OWNED, version: 4, prev_hash: null, min_engine: 1, signer: { user_id: ME, device_id: 'd' }, created_at: 1,
            rules: [{ id: 'r1', name: 'Words', kind: 'custom_words', params: { list_id: OWNED, n: 3, phrase: SECRET, words: [SECRET] }, actions: [{ type: 'block' }] }],
            lists: [{ id: OWNED, name: 'Bad', kind: 'keywords', source: 'inline', entries: [SECRET, 'two'] }],
        }) as never,
        evaluate: (_c, m) => m.text.includes(SECRET)
            ? ({ outcome: 'block', alert: false, reason: { rule_id: 'r1', rule_name: 'Words', kind: 'custom_words', default_text: 'Blocked by a word list' }, hits: [{ rule_id: 'r1', detail: SECRET, spans: [[0, 3]] }], test_hits: [], actions: [], replies: [], fail_closed: [], skipped: [], truncated: false, rule_set_version: 4 })
            : ({ outcome: 'allow', alert: false, hits: [], test_hits: [], actions: [], replies: [], fail_closed: [], skipped: [], truncated: false, rule_set_version: 4 }),
    };
}

let dir: string;
let api: FakeApi;
let svc: McpService;
let client: TestBridgeClient | null;
let rt: McpRulesRuntime | null;
let userId: string | null;

beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'cl-mcpint-')); api = new FakeApi(); client = null; rt = runtime(); userId = ME; });
afterEach(async () => { client?.destroy(); await svc?.stop(); rmSync(dir, { recursive: true, force: true }); });

const deps = (): McpExecDeps => ({ get: (p, q) => api.get(p, q), userId: () => userId, openRules: async () => rt, now: () => 1_800_000_000 });
const executor: Executor = { run: (op: ExecOp, args) => runMcpOp(deps(), op, args) as Promise<ExecEnvelope> };

let nid = 1;
async function connect(): Promise<TestBridgeClient> {
    svc = new McpService({
        platform: process.platform, bridgeDir: join(dir, 'mcp'), executor, appVersion: '1', store: { load: () => null, save: () => undefined },
        relayPath: () => null, onState: () => undefined, timers: false,
    });
    await svc.setEnabled(true, ME);
    const kf = (await readKeyFile(join(dir, 'mcp', 'bridge.json')))!;
    const c = await TestBridgeClient.connect(kf.endpoint);
    await c.handshake(Buffer.from(kf.key_b64, 'base64'));
    c.rpc({ jsonrpc: '2.0', id: 0, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'it', version: '1' } } });
    await c.response(0);
    c.rpc({ jsonrpc: '2.0', method: 'notifications/initialized' });
    for (let i = 0; i < 100 && svc.getState().pending.length === 0; i++) await new Promise((r) => setTimeout(r, 20));
    svc.decide(svc.getState().pending[0].id, 'allow');
    client = c;
    return c;
}
const tool = async (c: TestBridgeClient, name: string, args: object = {}) => {
    const id = nid++;
    c.rpc({ jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: args } });
    return (await c.response(id)).result as { isError?: boolean; structuredContent: Record<string, any> };
};

const posix = process.platform !== 'win32';
(posix ? describe : describe.skip)('bridge + executor + mocked API', () => {
    it('standing and capabilities come from the real permission bits; plain members are never offered', async () => {
        const c = await connect();
        const r = (await tool(c, 'list_servers')).structuredContent.servers as any[];
        const by = Object.fromEntries(r.map((s) => [s.server_id, s]));
        expect(Object.keys(by).sort()).toEqual([OWNED, MANAGED, MODERATED].sort());
        expect(by[OWNED]).toMatchObject({ standing: 'owner', can: { structure: true, safety: true, rules: true, automations: true } });
        expect(by[MANAGED]).toMatchObject({ standing: 'manager', can: { safety: true } });
        expect(by[MODERATED]).toMatchObject({ standing: 'moderator', can: { structure: false, safety: false, rules: false, automations: false } });
        expect(standingFor(false, Permissions.ADMINISTRATOR).standing).toBe('manager');
        expect(standingFor(false, 0n).standing).toBe('member');
        expect(standingFor(false, Permissions.MANAGE_CHANNELS).can.structure).toBe(true);
    });

    it('the only API routes an assistant can make the app call are the closed read set: NEVER messages, members, DMs or list contents', async () => {
        const c = await connect();
        await tool(c, 'list_servers');
        await tool(c, 'describe_server', { server_id: OWNED });
        await tool(c, 'export_blueprint', { server_id: OWNED });
        await tool(c, 'read_audit_log', { server_id: OWNED, limit: 20 });
        await tool(c, 'list_cases', { server_id: OWNED });
        await tool(c, 'read_automation_runs', { server_id: OWNED });
        await tool(c, 'simulate_rules', { server_id: OWNED, samples: [{ text: 'hello' }] });
        const allowed = [
            /^\/servers$/, /^\/servers\/[^/]+\/me\/permissions$/, /^\/servers\/[^/]+\/blueprint$/, /^\/servers\/[^/]+\/audit_log$/,
            /^\/servers\/[^/]+\/cases$/, /^\/servers\/[^/]+\/automations\/runs$/,
        ];
        expect(api.calls.length).toBeGreaterThan(5);
        for (const call of api.calls) expect(allowed.some((re) => re.test(call.path)), call.path).toBe(true);
        expect(api.calls.some((x) => /messages|members|ruleset|channels\/|friends|conversations/.test(x.path))).toBe(false);
        // paging and filters reach the API as the documented query parameters only
        expect(api.calls.find((x) => x.path.endsWith('/audit_log'))!.params).toEqual({ limit: 20 });
    });

    it('describe_server: rule metadata from the verified rule set, entries reduced to a count before they leave the executor', async () => {
        const c = await connect();
        const r = await tool(c, 'describe_server', { server_id: OWNED });
        expect(r.structuredContent.rules.lists[0]).toMatchObject({ entry_count: 2, kind: 'keywords' });
        expect(r.structuredContent.rules.rules[0].params).toEqual({ list_id: OWNED, n: 3 });
        expect(JSON.stringify(r)).not.toContain(SECRET);
        // no rules runtime (e.g. rules unavailable): the structure is still returned
        rt = null;
        const r2 = await tool(c, 'describe_server', { server_id: OWNED });
        expect(r2.isError).toBeFalsy();
        expect(r2.structuredContent.rules).toBeUndefined();
    });

    it('simulate_rules runs the LOCAL engine on the assistant\'s sample; the verdict has no spans, hits or list contents', async () => {
        const c = await connect();
        const hit = await tool(c, 'simulate_rules', { server_id: OWNED, samples: [{ text: `say ${SECRET}` }, { text: 'fine' }] });
        const res = hit.structuredContent.results as any[];
        expect(res.map((x) => x.outcome)).toEqual(['block', 'allow']);
        expect(res[0].rule).toMatchObject({ id: 'r1', kind: 'custom_words' });
        expect(JSON.stringify(hit.structuredContent)).not.toContain(SECRET);
        expect(JSON.stringify(hit.structuredContent)).not.toContain('spans');
        rt = { ...runtime(), getState: () => ({ phase: 'none', version: 0, listsPending: false }), getDocument: () => null };
        expect((await tool(c, 'simulate_rules', { server_id: OWNED, samples: [{ text: 'x' }] })).structuredContent).toEqual({ available: false, reason: 'no_rules' });
    });

    it('API failures become the documented codes; a moderator cannot read the blueprint (the API says 403, we say FORBIDDEN)', async () => {
        const c = await connect();
        await tool(c, 'list_servers');
        api.failures.set('/blueprint', { status: 403 });
        expect((await tool(c, 'describe_server', { server_id: MODERATED })).structuredContent.error.code).toBe('FORBIDDEN');
        api.failures.clear();
        api.failures.set('/cases', { status: 429 });
        expect((await tool(c, 'list_cases', { server_id: OWNED })).structuredContent.error.code).toBe('RATE_LIMITED');
        api.failures.clear();
        api.failures.set('/automations/runs', { status: 503, code: 'MIGRATION_PENDING' });
        expect((await tool(c, 'read_automation_runs', { server_id: OWNED })).structuredContent.error.code).toBe('FEATURE_NOT_LIVE');
        api.failures.clear();
    });

    it('a signed-out window: no server is offered (NOT_CONNECTED)', async () => {
        const c = await connect();
        userId = null;
        const r = await tool(c, 'list_servers');
        expect(r.isError).toBe(true);
        expect(r.structuredContent.error.code).toBe('NOT_CONNECTED');
    });
});
