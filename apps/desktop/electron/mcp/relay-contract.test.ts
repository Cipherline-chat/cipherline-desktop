// @vitest-environment node
/**
 * MCP contract test THROUGH THE REAL RELAY: the Rust `cipherline-mcp` binary is spawned, an MCP client speaks newline-delimited
 * JSON-RPC to it over stdio, and it reaches a real McpService (real bridge listener, real handshake, the official SDK server)
 * whose renderer executor is mocked. Lists the tools, calls every read tool, and drives a WRITE change set end to end (draft, review,
 * the user's approval, apply) plus the forbidden-tool refusals. Unix only here: the Windows named pipe is
 * proven by apps/desktop-host/mcp-relay/ci/ts-checks.ts on a Windows runner.
 *
 * The binary is built on demand (`cargo build --release`, offline-first). No cargo and no prebuilt binary = the suite is
 * skipped with a loud reason rather than silently passing.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { spawn, spawnSync, type ChildProcessWithoutNullStreams } from 'child_process';
import { existsSync, mkdtempSync, rmSync } from 'fs';
import { join, resolve } from 'path';
import { tmpdir } from 'os';
import { createInterface } from 'readline';
import { McpService } from './mcp-service';
import { MockExecutor, S1, S_OTHER, SECRET_WORD } from './__fixtures__/mock-executor';
import { TOOL_NAMES } from './mcp-tools';
import { FORBIDDEN_TOOLS, WRITE_AND_CONTROL_TOOL_NAMES } from './mcp-write-tools';

const crate = resolve(__dirname, '../../../desktop-host/mcp-relay');
const bin = join(crate, 'target', 'release', 'cipherline-mcp');
const hasCargo = spawnSync('cargo', ['--version']).status === 0;
const canRun = process.platform !== 'win32' && (existsSync(bin) || hasCargo);
if (!canRun) console.warn('[relay-contract] SKIPPED: no prebuilt relay and no cargo (or Windows: see ci/ts-checks.ts)');
const d = canRun ? describe : describe.skip;

class McpClient {
    private readonly lines: Array<Record<string, any>> = [];
    private waiters: Array<() => void> = [];
    private nextId = 1;
    constructor(private readonly p: ChildProcessWithoutNullStreams) {
        createInterface({ input: p.stdout }).on('line', (l) => { if (l.trim()) { this.lines.push(JSON.parse(l)); this.waiters.splice(0).forEach((w) => w()); } });
    }
    notify(method: string, params?: object) { this.p.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method, ...(params ? { params } : {}) })}\n`); }
    async request(method: string, params?: object, timeoutMs = 8000): Promise<any> {
        const id = this.nextId++;
        this.p.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, ...(params ? { params } : {}) })}\n`);
        const end = Date.now() + timeoutMs;
        for (;;) {
            const i = this.lines.findIndex((m) => m.id === id);
            if (i >= 0) return this.lines.splice(i, 1)[0];
            if (Date.now() > end) throw new Error(`no response to ${method}`);
            await new Promise<void>((r) => { this.waiters.push(r); setTimeout(r, 50); });
        }
    }
    tool(name: string, args: object = {}) { return this.request('tools/call', { name, arguments: args }).then((r) => r.result); }
}

let dir: string;
let svc: McpService;
let exec: MockExecutor;
let proc: ChildProcessWithoutNullStreams;
let client: McpClient;

beforeAll(async () => {
    if (!existsSync(bin)) {
        const r = spawnSync('cargo', ['build', '--release'], { cwd: crate, encoding: 'utf8', timeout: 280_000 });
        if (r.status !== 0) throw new Error(`could not build the relay:\n${r.stderr}`);
    }
    dir = mkdtempSync(join(tmpdir(), 'cl-relay-'));
    exec = new MockExecutor();
    svc = new McpService({
        platform: process.platform, bridgeDir: join(dir, 'mcp'), executor: exec, appVersion: '9.9.9-contract',
        store: { load: () => null, save: () => undefined }, relayPath: () => bin, onState: () => undefined, now: () => Date.now(), timers: false,
    });
    await svc.setEnabled(true, 'user-1');
    proc = spawn(bin, ['--bridge-file', join(dir, 'mcp', 'bridge.json')], { stdio: ['pipe', 'pipe', 'pipe'] });
    client = new McpClient(proc);
}, 300_000);

afterAll(async () => {
    proc?.kill();
    await svc?.stop();
    if (dir) rmSync(dir, { recursive: true, force: true });
});

const until = async (pred: () => boolean, ms = 4000) => { const e = Date.now() + ms; while (!pred()) { if (Date.now() > e) throw new Error('timeout'); await new Promise((r) => setTimeout(r, 25)); } };

d('real relay -> real McpService (mock executor)', () => {
    it('the MCP handshake works end to end and the connection waits for the user\'s approval', async () => {
        const init = await client.request('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'Contract Test Assistant', version: '0.0.1' } });
        expect(init.result.serverInfo).toMatchObject({ name: 'cipherline', version: '9.9.9-contract' });
        expect(init.result.instructions).toMatch(/untrusted/);
        client.notify('notifications/initialized');
        await until(() => svc.getState().pending.length === 1);
        expect(svc.getState().pending[0]).toMatchObject({ name: 'Contract Test Assistant', version: '0.0.1' });
        // the code the app will show is in the instructions the assistant got
        expect(init.result.instructions).toContain(svc.getState().pending[0].code);
        const st = await client.tool('cipherline_status');
        expect(st.structuredContent).toMatchObject({ connected: false, state: 'awaiting_approval' });
        const blocked = await client.tool('list_servers');
        expect(blocked.isError).toBe(true);
        expect(blocked.structuredContent.error.code).toBe('CONNECTION_PENDING');
        expect(exec.calls).toHaveLength(0);
        svc.decide(svc.getState().pending[0].id, 'allow');
    });

    it('tools/list returns exactly the closed tool set: reads read-only, writes non-destructive drafts, every schema strict, nothing forbidden', async () => {
        const r = (await client.request('tools/list')).result.tools as Array<{ name: string; annotations: any; inputSchema: any }>;
        expect(r.map((t) => t.name).sort()).toEqual([...TOOL_NAMES].sort());
        const writes = new Set<string>(WRITE_AND_CONTROL_TOOL_NAMES);
        for (const t of r) {
            expect(t.annotations.readOnlyHint, t.name).toBe(!(writes.has(t.name) && t.name !== 'get_change_set'));
            expect(t.annotations.destructiveHint, t.name).toBe(false);
            expect(t.inputSchema.additionalProperties, t.name).toBe(false);
        }
        for (const f of FORBIDDEN_TOOLS) expect(r.map((t) => t.name), f).not.toContain(f);
    });

    it('calls every read tool through the relay', async () => {
        expect((await client.tool('cipherline_status')).structuredContent).toMatchObject({ connected: true, mode: 'changes_need_approval', app_version: '9.9.9-contract' });
        const servers = (await client.tool('list_servers')).structuredContent.servers as Array<{ server_id: string }>;
        expect(servers.map((s) => s.server_id)).not.toContain(S_OTHER);
        const desc = await client.tool('describe_server', { server_id: S1 });
        expect(desc.structuredContent.automations.count).toBe(1);
        expect((await client.tool('export_blueprint', { server_id: S1 })).structuredContent.form).toBe('described');
        expect((await client.tool('list_templates')).structuredContent).toMatchObject({ static: false, source: 'capabilities' });
        expect((await client.tool('simulate_rules', { server_id: S1, samples: [{ text: 'hello' }] })).structuredContent.results[0].outcome).toBe('block');
        expect((await client.tool('read_audit_log', { server_id: S1 })).structuredContent.events.length).toBe(2);
        expect((await client.tool('list_cases', { server_id: S1 })).structuredContent.cases[0].case_number).toBe(3);
        expect((await client.tool('read_automation_runs', { server_id: S1 })).structuredContent.runs[0].outcome).toBe('ok');
    });

    it('nothing the executor held back-channel (names, list entries, tokens) reaches the assistant through the relay either', async () => {
        const all = JSON.stringify([
            await client.tool('describe_server', { server_id: S1 }), await client.tool('export_blueprint', { server_id: S1 }),
            await client.tool('read_audit_log', { server_id: S1 }), await client.tool('list_cases', { server_id: S1 }),
            await client.tool('simulate_rules', { server_id: S1, samples: [{ text: 'x' }] }),
        ]);
        for (const s of [SECRET_WORD, 'another-secret', 'alice_real_name', 'bob_real_name', 'alice@example.com', '10.1.2.3']) expect(all).not.toContain(s);
    });

    it('resources and prompts work through the relay, and forbidden tools do not exist', async () => {
        const res = (await client.request('resources/read', { uri: 'cipherline://capabilities' })).result.contents[0].text;
        expect(JSON.parse(res).mode).toBe('changes_need_approval');
        const p = (await client.request('prompts/get', { name: 'setup_wizard', arguments: { kind: 'creator' } })).result.messages[0].content.text as string;
        expect(p).toMatch(/creator/);
        for (const name of ['ban_member', 'kick_member', 'delete_channel', 'send_message', 'apply_change_set', 'approve_change_set']) {
            const w = await client.request('tools/call', { name, arguments: { server_id: S1 } });
            expect(w.result?.isError === true || w.error !== undefined, name).toBe(true);
        }
    });

    it('a WRITE change set through the relay: drafts send nothing, request_approval waits for the user\'s click in the app, then applies; a stale fingerprint is refused', async () => {
        const before = exec.calls.length;
        const d1 = await client.tool('upsert_channel', { server_id: S1, channel: 'c:announcements', name: 'announcements', topic: 'News' });
        expect(d1.structuredContent).toMatchObject({ status: 'draft', changes: 1 });
        const csId = d1.structuredContent.change_set_id as string;
        const d2 = await client.tool('set_custom_list', { server_id: S1, entries: [SECRET_WORD, 'another-secret'], mode: 'add' });
        expect(d2.structuredContent.change_set_id).toBe(csId); // one draft per server per connection
        expect(JSON.stringify(d2)).not.toContain(SECRET_WORD); // write-only
        expect(exec.calls.slice(before).every((c) => c.op === 'servers.list')).toBe(true); // a draft never reaches the executor except to check the grant

        const waiting = client.request('tools/call', { name: 'request_approval', arguments: { change_set_id: csId, note: 'Please add this channel', wait_seconds: 20 } }, 25_000);
        await until(() => svc.getReviews().length === 1, 6000);
        const review = svc.getReviews()[0];
        expect(review.note).toBe('Please add this channel');
        expect(JSON.stringify(review.payload)).toContain(SECRET_WORD); // the HUMAN sees the words in the review...
        expect(exec.calls.some((c) => c.op === 'batch.apply')).toBe(false); // ...and nothing has been applied

        expect((await svc.decideChangeSet(csId, 'approve', 'f'.repeat(64), null)).code).toBe('STALE_REVIEW');
        expect(exec.calls.some((c) => c.op === 'batch.apply')).toBe(false);
        expect((await svc.decideChangeSet(csId, 'approve', review.fingerprint, null)).ok).toBe(true);

        const out = (await waiting).result;
        expect(out.structuredContent).toMatchObject({ status: 'applied', applied: { counts: { new_channels: 1 }, ref_map: { channels: { 'c:general': S1 } } } });
        expect(JSON.stringify(out)).not.toContain(SECRET_WORD);
        expect(JSON.stringify(out)).not.toMatch(/eyJhbGci/);
        const applies = exec.calls.filter((c) => c.op === 'batch.apply');
        expect(applies).toHaveLength(1);
        expect(applies[0].args).toMatchObject({ change_set_id: csId, via: 'mcp', server_id: S1 });
    });

    it('a rejected change set applies nothing and the assistant sees the reason the user typed as untrusted text', async () => {
        await new Promise((r) => setTimeout(r, 4000)); // the connection's token bucket (burst 30, 5/s) has been drained by the calls above
        const d1 = await client.tool('upsert_role', { server_id: S1, role: 'r:helpers', name: 'Helpers' });
        const csId = d1.structuredContent.change_set_id as string;
        const applies = exec.calls.filter((c) => c.op === 'batch.apply').length;
        const waiting = client.request('tools/call', { name: 'request_approval', arguments: { change_set_id: csId, wait_seconds: 20 } }, 25_000);
        await until(() => svc.getReviews().length === 1, 6000);
        const review = svc.getReviews()[0];
        await svc.decideChangeSet(csId, 'reject', review.fingerprint, 'not now');
        const out = (await waiting).result;
        expect(out.structuredContent).toMatchObject({ status: 'rejected', rejection_reason: { untrusted: 'not now' } });
        expect(exec.calls.filter((c) => c.op === 'batch.apply')).toHaveLength(applies);
    });

    it('turning the feature off drops the relay\'s session; the relay then answers as the offline fallback', async () => {
        await svc.setEnabled(false, null);
        await until(() => svc.getState().connected.length === 0);
        const st = await client.tool('cipherline_status');
        expect(st.structuredContent.connected).toBe(false);
        expect(st.content[0].text).toMatch(/Cipherline|Connect an AI assistant/);
    });
});
