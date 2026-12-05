// @vitest-environment node
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, rmSync, existsSync, readFileSync, lstatSync } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';
import { McpService, parsePersisted, AUTO_OFF_MS, type McpPersisted, type McpPublicState } from './mcp-service';
import { readKeyFile } from './bridge-keyfile';
import { TestBridgeClient } from './__fixtures__/bridge-client';
import { MockExecutor, S1, S2, S_OTHER, SECRET_WORD, INJECTION, U_ALICE, U_BOB } from './__fixtures__/mock-executor';
import { READ_OPS } from './mcp-ops';
import { TOOL_NAMES } from './mcp-tools';
import { FORBIDDEN_TOOLS, isForbiddenToolName, WRITE_AND_CONTROL_TOOL_NAMES } from './mcp-write-tools';

const posix = process.platform !== 'win32';
const d = posix ? describe : describe.skip;

let dir: string;
let exec: MockExecutor;
let svc: McpService;
let stored: McpPersisted | null;
let states: McpPublicState[];
let clock: number;
let clients: TestBridgeClient[];

function make(extra: Partial<ConstructorParameters<typeof McpService>[0]> = {}): McpService {
    svc = new McpService({
        platform: process.platform, bridgeDir: join(dir, 'mcp'), executor: exec, appVersion: '9.9.9-test',
        store: { load: () => stored, save: (p) => { stored = p; } },
        relayPath: () => '/opt/Cipherline/resources/cipherline-mcp',
        onState: (s) => states.push(s), now: () => clock, timers: false, ...extra,
    });
    return svc;
}

beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'cl-mcpsvc-'));
    svc = undefined as unknown as McpService; exec = new MockExecutor(); stored = null; states = []; clock = 1_800_000_000_000; clients = [];
});
afterEach(async () => {
    for (const c of clients) c.destroy();
    await svc?.stop();
    rmSync(dir, { recursive: true, force: true });
});

const until = async (pred: () => boolean, ms = 3000) => {
    const end = Date.now() + ms;
    while (!pred()) { if (Date.now() > end) throw new Error('condition not met'); await new Promise((r) => setTimeout(r, 20)); }
};

let nextId = 1;
const rpc = async (c: TestBridgeClient, method: string, params?: Record<string, unknown>) => {
    const id = nextId++;
    c.rpc({ jsonrpc: '2.0', id, method, ...(params ? { params } : {}) });
    return c.response(id);
};
const call = async (c: TestBridgeClient, name: string, args: Record<string, unknown> = {}) => {
    const r = await rpc(c, 'tools/call', { name, arguments: args });
    return (r.result ?? r.error) as { isError?: boolean; content?: Array<{ text: string }>; structuredContent?: Record<string, any>; message?: string; code?: number };
};

/** Turn it on, connect a fake relay, run the MCP initialize handshake. `approve` decides the connection. */
async function connect(approve: boolean | 'leave' = true, name = 'Claude Desktop'): Promise<TestBridgeClient> {
    if (!svc) make();
    if (!svc.getState().enabled) await svc.setEnabled(true, 'user-1');
    const kf = await readKeyFile(join(dir, 'mcp', 'bridge.json'));
    if (!kf) throw new Error('no key file');
    const c = await TestBridgeClient.connect(kf.endpoint);
    clients.push(c);
    await c.handshake(Buffer.from(kf.key_b64, 'base64'), { name, version: '1.0' });
    await until(() => svc.getState().pending.length + svc.getState().connected.length > 0);
    const init = await rpc(c, 'initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name, version: '1.0' } });
    expect((init.result as { serverInfo: { name: string } }).serverInfo.name).toBe('cipherline');
    c.rpc({ jsonrpc: '2.0', method: 'notifications/initialized' });
    if (approve === true) { expect(svc.decide(svc.getState().pending[0].id, 'allow')).toBe(true); }
    return c;
}

const allText = (v: unknown) => JSON.stringify(v);

d('McpService: consent, kill switch, lifecycle', () => {
    it('is OFF by default: no listener, no key file, no socket', async () => {
        make();
        await svc.start();
        expect(svc.getState()).toMatchObject({ enabled: false, listening: false });
        expect(existsSync(join(dir, 'mcp', 'bridge.json'))).toBe(false);
        expect(existsSync(join(dir, 'mcp', 'bridge.sock'))).toBe(false);
    });

    it('turning it on opens the endpoint and writes a 0600 key file with the endpoint; off deletes both and drops sessions', async () => {
        make();
        await svc.setEnabled(true, 'user-1');
        const f = join(dir, 'mcp', 'bridge.json');
        expect(lstatSync(f).mode & 0o777).toBe(0o600);
        const kf = await readKeyFile(f);
        expect(kf?.endpoint).toBe(join(dir, 'mcp', 'bridge.sock'));
        expect(svc.getState().listening).toBe(true);
        const c = await connect(true);
        await svc.setEnabled(false, null);
        await c.closed;
        expect(existsSync(f)).toBe(false);
        expect(existsSync(join(dir, 'mcp', 'bridge.sock'))).toBe(false);
        expect(svc.getState()).toMatchObject({ enabled: false, listening: false, connected: [], pending: [] });
        expect(stored?.enabled).toBe(false);
    });

    it('rotates the key on every turn-on (an old key file no longer authenticates)', async () => {
        make();
        await svc.setEnabled(true, 'user-1');
        const k1 = (await readKeyFile(join(dir, 'mcp', 'bridge.json')))!.key_b64;
        await svc.setEnabled(false, null);
        await svc.setEnabled(true, 'user-1');
        const k2 = (await readKeyFile(join(dir, 'mcp', 'bridge.json')))!;
        expect(k2.key_b64).not.toBe(k1);
        const c = await TestBridgeClient.connect(k2.endpoint);
        clients.push(c);
        await expect(c.handshake(Buffer.from(k1, 'base64'))).rejects.toThrow();
    });

    it('refuses to turn on without a signed-in account', async () => {
        make();
        await svc.setEnabled(true, null);
        expect(svc.getState().enabled).toBe(false);
        expect(svc.getState().error).toMatch(/Sign in/);
    });

    it('a new connection is PENDING: no tool returns data and the executor is never called until the user allows it', async () => {
        const c = await connect('leave');
        expect(svc.getState().pending).toHaveLength(1);
        const st = await call(c, 'cipherline_status');
        expect(st.structuredContent).toMatchObject({ connected: false, state: 'awaiting_approval' });
        expect(st.structuredContent!.code).toBe(svc.getState().pending[0].code);
        for (const [tool, args] of [['list_servers', {}], ['describe_server', { server_id: S1 }], ['list_templates', {}]] as const) {
            const r = await call(c, tool, args as Record<string, unknown>);
            expect(r.isError, tool).toBe(true);
            expect(r.structuredContent!.error.code).toBe('CONNECTION_PENDING');
        }
        expect(exec.calls).toHaveLength(0);
        const res = await rpc(c, 'resources/read', { uri: 'cipherline://capabilities' });
        expect(res.error).toBeTruthy();
        svc.decide(svc.getState().pending[0].id, 'allow');
        expect((await call(c, 'list_servers')).isError).toBeFalsy();
    });

    it('Deny closes the connection', async () => {
        const c = await connect('leave');
        svc.decide(svc.getState().pending[0].id, 'deny');
        await c.closed;
        expect(svc.getState()).toMatchObject({ pending: [], connected: [] });
    });

    it('an unapproved connection is dropped after 5 minutes', async () => {
        make({ timers: false });
        const c = await connect('leave');
        clock += 6 * 60_000;
        (svc as unknown as { sweep(): void }).sweep();
        await c.closed;
    });

    it('auto-off: unused for 14 days turns it off at the next start and the sweep; use resets the clock', async () => {
        make();
        await svc.setEnabled(true, 'user-1');
        clock += AUTO_OFF_MS - 1000;
        (svc as unknown as { sweep(): void }).sweep();
        expect(svc.getState().enabled).toBe(true);
        const c = await connect(true);
        await call(c, 'list_templates'); // use
        clock += AUTO_OFF_MS - 1000;
        (svc as unknown as { sweep(): void }).sweep();
        expect(svc.getState().enabled).toBe(true);
        clock += 2000;
        (svc as unknown as { sweep(): void }).sweep();
        await until(() => !svc.getState().enabled);
        expect(svc.getState().notice).toMatch(/14 days/);
        expect(existsSync(join(dir, 'mcp', 'bridge.json'))).toBe(false);
        // And on app start with a persisted, expired setting.
        await svc.stop();
        stored = { v: 1, enabled: true, user_id: 'user-1', enabled_at: clock - AUTO_OFF_MS - 5000, last_used_at: clock - AUTO_OFF_MS - 5000, no_ai_servers: [] };
        make();
        await svc.start();
        expect(svc.getState()).toMatchObject({ enabled: false, listening: false });
        expect(svc.getState().notice).toMatch(/14 days/);
    });

    it('resumes listening at app start when left on and not expired', async () => {
        stored = { v: 1, enabled: true, user_id: 'user-1', enabled_at: clock, last_used_at: clock, no_ai_servers: [] };
        make();
        await svc.start();
        expect(svc.getState().listening).toBe(true);
        expect(existsSync(join(dir, 'mcp', 'bridge.json'))).toBe(true);
    });

    it('sign-out and a DIFFERENT account turn it off; the same account does not', async () => {
        make();
        await svc.setEnabled(true, 'user-1');
        await svc.bindAccount('user-1');
        expect(svc.getState().enabled).toBe(true);
        await svc.bindAccount('user-2');
        expect(svc.getState().enabled).toBe(false);
        expect(svc.getState().notice).toMatch(/different account/);
        await svc.setEnabled(true, 'user-1');
        await svc.signedOut();
        expect(svc.getState().enabled).toBe(false);
        expect(svc.getState().notice).toMatch(/signed out/);
    });

    it('disconnect(id) drops one assistant and tells it why', async () => {
        const c = await connect(true);
        const id = svc.getState().connected[0].id;
        expect(svc.disconnect(id)).toBe(1);
        await c.closed;
        expect(svc.getState().connected).toHaveLength(0);
        expect(svc.getState().enabled).toBe(true);
    });

    it('the per-server "no AI changes" flag is stored, survives a restart and shows in list_servers', async () => {
        make();
        await svc.setEnabled(true, 'user-1');
        svc.setNoAiChanges(S1.toUpperCase(), true);
        expect(stored?.no_ai_servers).toEqual([S1]);
        const c = await connect(true);
        const r = await call(c, 'list_servers');
        const byId = Object.fromEntries((r.structuredContent!.servers as any[]).map((s) => [s.server_id, s]));
        expect(byId[S1].ai_changes_blocked).toBe(true);
        expect(byId[S2].ai_changes_blocked).toBe(false);
        svc.setNoAiChanges(S1, false);
        expect(stored?.no_ai_servers).toEqual([]);
        expect(parsePersisted(JSON.stringify({ enabled: true, no_ai_servers: [S2, 'not-a-uuid', 5] })).no_ai_servers).toEqual([S2]);
    });

    it('exposes the client config snippets with the relay path and the bridge file, no secret in them', async () => {
        make();
        await svc.setEnabled(true, 'user-1');
        const s = svc.getState();
        expect(s.relay).toMatchObject({ available: true, command: '/opt/Cipherline/resources/cipherline-mcp' });
        expect(JSON.parse(s.snippets.claude_desktop!)).toEqual({ mcpServers: { cipherline: { command: '/opt/Cipherline/resources/cipherline-mcp', args: ['--bridge-file', join(dir, 'mcp', 'bridge.json')] } } });
        expect(s.snippets.claude_code).toContain('claude mcp add cipherline --');
        const key = (await readKeyFile(join(dir, 'mcp', 'bridge.json')))!.key_b64;
        expect(JSON.stringify(s)).not.toContain(key);
    });
});

d('McpService: MCP contract (read tools)', () => {
    it('tools/list is the closed set; read tools are read-only, write tools are non-destructive drafts, every input schema is STRICT (golden)', async () => {
        const c = await connect(true);
        const r = (await rpc(c, 'tools/list')).result as { tools: Array<{ name: string; annotations?: Record<string, unknown>; inputSchema: Record<string, unknown> }> };
        expect(r.tools.map((t) => t.name).sort()).toEqual([...TOOL_NAMES].sort());
        const WRITES = new Set<string>(WRITE_AND_CONTROL_TOOL_NAMES);
        for (const t of r.tools) {
            if (WRITES.has(t.name) && t.name !== 'get_change_set') expect(t.annotations, t.name).toMatchObject({ readOnlyHint: false, destructiveHint: false });
            else expect(t.annotations, t.name).toMatchObject({ readOnlyHint: true, destructiveHint: false });
            expect(t.inputSchema, t.name).toMatchObject({ type: 'object', additionalProperties: false });
        }
        const shape = Object.fromEntries(r.tools.map((t) => [t.name, Object.keys((t.inputSchema as { properties?: object }).properties ?? {}).sort()]));
        expect(shape).toEqual({
            cipherline_status: [], list_servers: [], list_templates: [],
            get_template: ['template_id'], validate_blueprint: ['blueprint'], plan_blueprint: ['blueprint', 'merge', 'parts', 'target', 'template_id'],
            reveal_member_names: ['pseudonyms', 'reason', 'server_id'],
            create_server_from_template: ['name', 'request_id', 'template_id'], apply_blueprint: ['blueprint', 'merge', 'parts', 'request_id', 'server_id', 'template_id'],
            upsert_category: ['category', 'kind', 'name', 'position', 'private', 'request_id', 'server_id'],
            upsert_channel: ['age_restricted', 'category', 'channel', 'kind', 'member_limit', 'name', 'position', 'request_id', 'server_id', 'slowmode_seconds', 'topic'],
            upsert_role: ['color', 'hoisted', 'mentionable', 'name', 'permissions', 'position', 'request_id', 'role', 'server_id'],
            set_overrides: ['allow', 'deny', 'request_id', 'role', 'server_id', 'target'],
            set_safety: ['allow_weaker', 'level', 'overrides', 'request_id', 'rules', 'rules_gate', 'server_id', 'server_kind'],
            set_moderation_settings: ['logs', 'moderation', 'request_id', 'server_id'],
            upsert_content_rule: ['exempt_roles', 'explanation', 'mode', 'preset', 'request_id', 'server_id'], remove_content_rule: ['preset', 'request_id', 'server_id'],
            set_custom_list: ['entries', 'mode', 'name', 'request_id', 'server_id'],
            upsert_automation: ['doc', 'ref', 'request_id', 'server_id'], upsert_role_menu: ['menu', 'ref', 'request_id', 'server_id'],
            set_welcome: ['request_id', 'server_id', 'welcome'], upsert_info_card: ['card', 'channel', 'fallback_text', 'pin', 'ref', 'request_id', 'server_id'],
            start_lockdown: ['duration_minutes', 'join_mode', 'quarantine_recent', 'request_id', 'server_id', 'slowmode_seconds'], end_lockdown: ['request_id', 'server_id'],
            request_approval: ['change_set_id', 'note', 'wait_seconds'], get_change_set: ['change_set_id', 'wait_seconds'], discard_change_set: ['change_set_id'],
            describe_server: ['sections', 'server_id'], export_blueprint: ['server_id'],
            simulate_rules: ['samples', 'server_id'],
            read_audit_log: ['actions', 'automated_only', 'category', 'cursor', 'limit', 'server_id', 'since', 'until'],
            list_cases: ['action', 'before_number', 'limit', 'server_id', 'status'],
            read_automation_runs: ['automation_id', 'limit', 'outcome', 'server_id'],
        });
    });

    it('FORBIDDEN tools do not exist and are refused by name; reads only ever reach read ops; a draft never reaches the executor', async () => {
        const c = await connect(true);
        const names = ((await rpc(c, 'tools/list')).result as { tools: Array<{ name: string }> }).tools.map((t) => t.name);
        for (const w of FORBIDDEN_TOOLS) {
            expect(names, w).not.toContain(w);
            const r = await rpc(c, 'tools/call', { name: w, arguments: { server_id: S1 } });
            const res = (r.result ?? r.error) as { isError?: boolean; message?: string };
            expect(res.isError === true || typeof res.message === 'string', w).toBe(true);
        }
        for (const n of names) expect(isForbiddenToolName(n), n).toBe(false);
        await call(c, 'list_servers');
        await call(c, 'describe_server', { server_id: S1 });
        await call(c, 'upsert_channel', { server_id: S1, channel: 'c:general', name: 'general' });
        for (const k of exec.calls) expect(READ_OPS as readonly string[]).toContain(k.op);
        expect(exec.calls.some((k) => k.op === 'batch.apply' || k.op === 'batch.plan')).toBe(false);
    });

    it('strict inputs: unknown fields, bad uuids, out-of-range limits and bad enums are rejected before anything runs', async () => {
        const c = await connect(true);
        const before = exec.calls.length;
        const bad: Array<[string, Record<string, unknown>]> = [
            ['describe_server', { server_id: S1, extra: 1 }], ['describe_server', { server_id: 'nope' }], ['describe_server', { server_id: S1, sections: ['automations'] }],
            ['list_servers', { x: 1 }], ['read_audit_log', { server_id: S1, limit: 101 }], ['read_audit_log', { server_id: S1, limit: 0 }],
            ['read_audit_log', { server_id: S1, since: 'yesterday' }], ['list_cases', { server_id: S1, status: 'deleted' }],
            ['simulate_rules', { server_id: S1, samples: [] }], ['simulate_rules', { server_id: S1, samples: [{ text: 'x', extra: 1 }] }],
            ['simulate_rules', { server_id: S1, samples: Array.from({ length: 51 }, () => ({ text: 'x' })) }],
            ['read_automation_runs', { server_id: S1, automation_id: 'nope' }],
        ];
        for (const [name, args] of bad) {
            const r = await rpc(c, 'tools/call', { name, arguments: args });
            const res = (r.result ?? r.error) as { isError?: boolean; message?: string };
            expect(res.isError === true || typeof res.message === 'string', `${name} ${JSON.stringify(args).slice(0, 60)}`).toBe(true);
        }
        // list_servers is allowed to resolve grants for later calls, but nothing above reached the executor with bad input.
        expect(exec.calls.filter((x) => x.op !== 'servers.list')).toHaveLength(before);
    });

    it('list_servers: only owner / manager / moderator servers, names untrusted-wrapped, tokens scrubbed', async () => {
        const c = await connect(true);
        const r = await call(c, 'list_servers');
        const servers = r.structuredContent!.servers as any[];
        expect(servers.map((s) => s.server_id).sort()).toEqual([S1, S2].sort());
        expect(servers.find((s) => s.server_id === S2).name).toEqual({ untrusted: INJECTION });
        expect(allText(r)).not.toMatch(/eyJhbGci/);
        expect(allText(r)).not.toContain(S_OTHER);
    });

    it('a server that is not granted is refused WITHOUT asking the app for it', async () => {
        const c = await connect(true);
        for (const tool of ['describe_server', 'export_blueprint', 'read_audit_log', 'list_cases', 'read_automation_runs']) {
            const r = await call(c, tool, { server_id: S_OTHER });
            expect(r.isError, tool).toBe(true);
            expect(r.structuredContent!.error.code).toBe('SERVER_NOT_GRANTED');
        }
        const r = await call(c, 'simulate_rules', { server_id: S_OTHER, samples: [{ text: 'hi' }] });
        expect(r.structuredContent!.error.code).toBe('SERVER_NOT_GRANTED');
        expect(exec.calls.filter((x) => x.op !== 'servers.list')).toHaveLength(0);
    });

    it('describe_server: structure and rule metadata only; free text is untrusted; NO list entries, NO automations, NO members', async () => {
        const c = await connect(true);
        const r = await call(c, 'describe_server', { server_id: S1 });
        const sc = r.structuredContent!;
        expect(sc.structure.channels[0].topic).toEqual({ untrusted: INJECTION });
        expect(sc.structure.roles[0].name).toEqual({ untrusted: INJECTION });
        expect(sc.safety.rules[0]).toEqual({ title: { untrusted: 'Be kind' }, detail: { untrusted: INJECTION } });
        expect(sc.automations).toMatchObject({ count: 1 });
        expect(sc.rules.rules[0]).toMatchObject({ id: 'r1', kind: 'custom_words', mode: 'on', params: { list_id: S1, threshold: 3 }, action_types: ['block'] });
        expect(sc.rules.rules[0].params.phrase).toBeUndefined();
        expect(sc.rules.lists[0]).toMatchObject({ kind: 'keywords', source: 'client_part', entry_count: 2, content_hash: 'abc123' });
        const text = allText(r);
        expect(text).not.toContain(SECRET_WORD);
        expect(text).not.toContain('another-secret');
        expect(text).not.toContain('alice_real_name');
        expect(text).not.toContain('alice@example.com');
        expect(text).not.toContain('Welcome'); // the automation is counted, not described
        expect(sc.summary).toMatch(/1 channels/);
        // sections narrows the answer
        const only = (await call(c, 'describe_server', { server_id: S1, sections: ['safety'] })).structuredContent!;
        expect(only.structure).toBeUndefined();
        expect(only.safety).toBeTruthy();
    });

    it('export_blueprint: the described blueprint, rules as declarations, automations included (it is the export), still no secrets', async () => {
        const c = await connect(true);
        const r = await call(c, 'export_blueprint', { server_id: S1 });
        const bp = r.structuredContent!.blueprint;
        expect(r.structuredContent!.form).toBe('described');
        expect(bp.automations[0].doc.actions[0].text).toEqual({ untrusted: INJECTION });
        expect(bp.rules.lists[0].entry_count).toBe(2);
        const text = allText(r);
        for (const s of [SECRET_WORD, 'another-secret', 'alice_real_name', 'alice@example.com']) expect(text).not.toContain(s);
    });

    it('list_templates is REAL (not static): the registry joined with what this API can apply, unavailable ones list what is missing', async () => {
        const c = await connect(true);
        const r = await call(c, 'list_templates');
        expect(r.structuredContent).toMatchObject({ static: false, source: 'capabilities', capabilities_available: true });
        const t = r.structuredContent!.templates as any[];
        expect(t.find((x) => x.template_id === 'gaming')).toMatchObject({ available: true, counts: { channels: 9 } });
        expect(t.find((x) => x.template_id === 'support')).toMatchObject({ available: false, missing_features: ['automations@1'] });
        expect(exec.calls.map((x) => x.op)).toEqual(['templates.list']);
    });

    it('get_template / validate_blueprint / plan_blueprint: shaped, server text untrusted, nothing written', async () => {
        const c = await connect(true);
        const g = await call(c, 'get_template', { template_id: 'gaming' });
        expect(g.structuredContent!.template).toMatchObject({ template_id: 'gaming', available: true });
        expect(allText(g)).not.toContain(U_ALICE); // the deny-listed "members" key is scrubbed even from a template document
        const v = await call(c, 'validate_blueprint', { blueprint: { schema: 'cipherline.blueprint/v1' } });
        expect(v.structuredContent).toMatchObject({ ok: false, errors: [{ path: 'structure.channels[0].name', code: 'NAME' }] });
        expect(allText(v)).not.toContain('"secret"');
        const p = await call(c, 'plan_blueprint', { target: { server_id: S1 }, template_id: 'gaming' });
        expect(p.structuredContent).toMatchObject({ can_apply: true, target: 'existing_server', left_alone: 3 });
        expect(p.structuredContent!.lines[1]).toEqual({ untrusted: INJECTION });
        expect((await call(c, 'plan_blueprint', { target: { server_id: S_OTHER }, template_id: 'gaming' })).structuredContent!.error.code).toBe('SERVER_NOT_GRANTED');
        expect((await call(c, 'plan_blueprint', { target: { new_server: true } })).isError).toBe(true); // needs a template or a blueprint
        for (const k of exec.calls) expect(['servers.list', 'templates.get', 'blueprint.validate', 'blueprint.plan']).toContain(k.op);
    });

    it('simulate_rules: verdicts without spans, matched text or list contents; the server id and samples reach the app untouched', async () => {
        const c = await connect(true);
        const r = await call(c, 'simulate_rules', { server_id: S1, samples: [{ text: 'hello world', author: { verified: true, account_age_days: 2 } }] });
        expect(r.structuredContent).toMatchObject({ available: true, rule_set_version: 7 });
        const v = r.structuredContent!.results[0];
        expect(v.outcome).toBe('block');
        expect(v.rule).toMatchObject({ id: 'r1', kind: 'custom_words' });
        expect(v.spans).toBeUndefined();
        expect(allText(r)).not.toContain(SECRET_WORD);
        expect(exec.calls.at(-1)).toMatchObject({ op: 'rules.simulate', args: { server_id: S1 } });
        exec.override['rules.simulate'] = { ok: true, data: { unavailable: 'no_rules' } };
        const u = await call(c, 'simulate_rules', { server_id: S1, samples: [{ text: 'x' }] });
        expect(u.structuredContent).toEqual({ available: false, reason: 'no_rules' });
    });

    it('read_audit_log: pseudonyms (stable in a session, different across sessions), no names, no data blob, filters applied', async () => {
        const c = await connect(true);
        const r = await call(c, 'read_audit_log', { server_id: S1, limit: 50 });
        const ev = r.structuredContent!.events as any[];
        expect(ev[0].actor).toMatch(/^moderator-[0-9a-f]{4,}$/);
        expect(ev[0].target).toMatch(/^member-[0-9a-f]{4,}$/);
        expect(ev[1]).toMatchObject({ actor: 'System', automated: true, target: null });
        const text = allText(r);
        for (const s of ['alice_real_name', 'bob_real_name', U_ALICE, U_BOB, '10.1.2.3', SECRET_WORD]) expect(text).not.toContain(s);
        const again = (await call(c, 'read_audit_log', { server_id: S1 })).structuredContent!.events as any[];
        expect(again[0].actor).toBe(ev[0].actor);
        const only = (await call(c, 'read_audit_log', { server_id: S1, automated_only: true })).structuredContent!.events as any[];
        expect(only).toHaveLength(1);
        const cat = (await call(c, 'read_audit_log', { server_id: S1, category: 'role' })).structuredContent!.events as any[];
        expect(cat.map((e) => e.action)).toEqual(['role.update']);
        const since = (await call(c, 'read_audit_log', { server_id: S1, since: '2026-11-26T09:30:00Z' })).structuredContent!.events as any[];
        expect(since).toHaveLength(1);
        // A second connection gets different pseudonyms for the same person.
        const c2 = await connect(true, 'Other Assistant');
        const ev2 = (await call(c2, 'read_audit_log', { server_id: S1 })).structuredContent!.events as any[];
        expect(ev2[0].actor).not.toBe(ev[0].actor);
        expect(exec.calls.filter((x) => x.op === 'audit.read').at(-1)!.args).toMatchObject({ server_id: S1, limit: 50 });
    });

    it('list_cases and read_automation_runs: pseudonymised, public reason untrusted, no evidence or names', async () => {
        const c = await connect(true);
        const cases = await call(c, 'list_cases', { server_id: S1, status: 'open' });
        const k = cases.structuredContent!.cases[0];
        expect(k).toMatchObject({ case_number: 3, action: 'warn', reason: { untrusted: INJECTION }, automatic: false });
        expect(k.target).toMatch(/^member-/);
        expect(allText(cases)).not.toMatch(/bob_real_name|alice_real_name|private notes/);
        expect(exec.calls.at(-1)).toMatchObject({ op: 'cases.list', args: { server_id: S1, status: 'open', limit: 50 } });
        const runs = await call(c, 'read_automation_runs', { server_id: S1, outcome: 'ok' });
        expect(runs.structuredContent!.runs[0]).toMatchObject({ automation: { untrusted: 'Welcome' }, outcome: 'ok', action: 'add_role' });
        expect(runs.structuredContent!.runs[0].target).toBe(k.target);
        expect(exec.calls.at(-1)).toMatchObject({ op: 'runs.read', args: { server_id: S1, outcome: 'ok' } });
    });

    it('redaction is INDEPENDENT of the executor: extra tokens, keys, emails, list entries and names it returns never get through', async () => {
        exec.override['audit.read'] = { ok: true, data: [{
            id: S1, created_at: '2026-11-26T10:00:00Z', action: 'member.kick', actor_user_id: U_ALICE, target_user_id: U_BOB,
            access_token: 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abcdefghijklmnop', private_key: '-----BEGIN ' + 'PRIVATE KEY-----abc', email: 'a@b.c',
            ciphertext_b64: 'AAAA', members: [{ user_id: U_ALICE }], message: 'hello there', target_role_name: 'sk-abcdefghijklmnopqrstuvwx',
        }] };
        const c = await connect(true);
        const r = await call(c, 'read_audit_log', { server_id: S1 });
        const text = allText(r);
        for (const s of ['eyJhbGci', 'PRIVATE KEY', 'a@b.c', 'AAAA', 'hello there', 'sk-abcdefghijklmnopqrstuvwx', U_ALICE]) expect(text).not.toContain(s);
    });

    it('executor failures map to stable error codes; a missing renderer is NOT_CONNECTED', async () => {
        const c = await connect(true);
        await call(c, 'list_servers'); // warm the grant cache
        exec.override['audit.read'] = { ok: false, status: 403 };
        expect((await call(c, 'read_audit_log', { server_id: S1 })).structuredContent!.error.code).toBe('FORBIDDEN');
        exec.override['audit.read'] = { ok: false, status: 429 };
        expect((await call(c, 'read_audit_log', { server_id: S1 })).structuredContent!.error).toMatchObject({ code: 'RATE_LIMITED', retry_after_s: 30 });
        exec.override['audit.read'] = { ok: false, status: 503, code: 'MIGRATION_PENDING' };
        expect((await call(c, 'read_audit_log', { server_id: S1 })).structuredContent!.error.code).toBe('FEATURE_NOT_LIVE');
        exec.override['audit.read'] = { ok: false, status: 401 };
        expect((await call(c, 'read_audit_log', { server_id: S1 })).structuredContent!.error.code).toBe('NOT_CONNECTED');
        exec.override['audit.read'] = () => { throw new Error('renderer gone'); };
        expect((await call(c, 'read_audit_log', { server_id: S1 })).structuredContent!.error.code).toBe('NOT_CONNECTED');
    });

    it('local rate limits sit below the server buckets: the 7th snapshot in a minute is RATE_LIMITED and never reaches the app', async () => {
        const c = await connect(true);
        for (let i = 0; i < 6; i++) expect((await call(c, 'describe_server', { server_id: S1 })).isError).toBeFalsy();
        const before = exec.calls.length;
        const r = await call(c, 'describe_server', { server_id: S1 });
        expect(r.structuredContent!.error).toMatchObject({ code: 'RATE_LIMITED' });
        expect(r.structuredContent!.error.retry_after_s).toBeGreaterThan(0);
        expect(exec.calls.length).toBe(before);
        clock += 70_000;
        expect((await call(c, 'describe_server', { server_id: S1 })).isError).toBeFalsy();
    });

    it('simulate_rules is metered by SAMPLES (it is a membership oracle for custom lists)', async () => {
        const c = await connect(true);
        const many = Array.from({ length: 50 }, (_, i) => ({ text: `sample ${i}` }));
        let granted = 0;
        for (let i = 0; i < 6; i++) { clock += 11_000; const r = await call(c, 'simulate_rules', { server_id: S1, samples: many }); if (!r.isError) granted++; }
        // 200 samples per 10 minutes: four full calls fit, the rest are refused.
        expect(granted).toBeGreaterThanOrEqual(3);
        expect(granted).toBeLessThanOrEqual(5);
    });

    it('the activity log records tool, server and outcome ("via AI assistant"), never arguments or results', async () => {
        const c = await connect(true);
        await call(c, 'read_audit_log', { server_id: S1, category: 'member' });
        await call(c, 'describe_server', { server_id: S_OTHER });
        const a = svc.getState().activity;
        expect(a[1]).toMatchObject({ via: 'ai_assistant', client: 'Claude Desktop', tool: 'read_audit_log', server_id: S1, outcome: 'ok' });
        expect(a[0]).toMatchObject({ tool: 'describe_server', outcome: 'error', code: 'SERVER_NOT_GRANTED' });
        const text = JSON.stringify(a);
        expect(text).not.toContain('member"');
        expect(text).not.toContain(INJECTION);
        expect(svc.getState().connected[0].calls).toBeGreaterThanOrEqual(2);
    });

    it('resources and prompts: capabilities, templates, docs, the blueprint template; the setup wizard prompt explains the approval step', async () => {
        const c = await connect(true);
        const list = (await rpc(c, 'resources/list')).result as { resources: Array<{ uri: string }> };
        expect(list.resources.map((r) => r.uri)).toEqual(expect.arrayContaining(['cipherline://templates', 'cipherline://capabilities', 'cipherline://docs/ai-assistant']));
        const caps = (await rpc(c, 'resources/read', { uri: 'cipherline://capabilities' })).result as { contents: Array<{ text: string }> };
        expect(JSON.parse(caps.contents[0].text)).toMatchObject({ mode: 'changes_need_approval', tools: [...TOOL_NAMES] });
        expect(JSON.stringify(JSON.parse(caps.contents[0].text).never_available)).toMatch(/kick, ban/);
        const doc = (await rpc(c, 'resources/read', { uri: 'cipherline://docs/e2ee-limits' })).result as { contents: Array<{ text: string }> };
        expect(doc.contents[0].text).toMatch(/end-to-end/);
        expect((await rpc(c, 'resources/read', { uri: 'cipherline://docs/__proto__' })).error).toBeTruthy();
        const bp = (await rpc(c, 'resources/read', { uri: `cipherline://servers/${S1}/blueprint` })).result as { contents: Array<{ text: string }> };
        expect(bp.contents[0].text).not.toContain(SECRET_WORD);
        expect((await rpc(c, 'resources/read', { uri: `cipherline://servers/${S_OTHER}/blueprint` })).error).toBeTruthy();
        const prompts = (await rpc(c, 'prompts/list')).result as { prompts: Array<{ name: string }> };
        expect(prompts.prompts.map((p) => p.name)).toEqual(expect.arrayContaining(['setup_wizard', 'safety_review', 'raid_response', 'from_discord']));
        const wiz = (await rpc(c, 'prompts/get', { name: 'setup_wizard', arguments: { kind: 'gaming', goals: 'raid protection' } })).result as { messages: Array<{ content: { text: string } }> };
        expect(wiz.messages[0].content.text).toMatch(/gaming/);
        expect(wiz.messages[0].content.text).toMatch(/request_approval/);
        expect(wiz.messages[0].content.text).toMatch(/never apply anything yourself|can never apply/);
        expect((await rpc(c, 'prompts/get', { name: 'setup_wizard', arguments: { kind: 'nonsense' } })).error).toBeTruthy();
    });

    it('server instructions carry the untrusted-text rule and the connection code', async () => {
        make();
        await svc.setEnabled(true, 'user-1');
        const kf = (await readKeyFile(join(dir, 'mcp', 'bridge.json')))!;
        const c = await TestBridgeClient.connect(kf.endpoint);
        clients.push(c);
        await c.handshake(Buffer.from(kf.key_b64, 'base64'));
        const init = (await rpc(c, 'initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'x', version: '1' } })).result as { instructions: string };
        expect(init.instructions).toMatch(/untrusted/);
        expect(init.instructions).toContain(c.code!);
        expect(readFileSync(join(dir, 'mcp', 'bridge.json'), 'utf8')).toContain('key_b64');
    });
});
