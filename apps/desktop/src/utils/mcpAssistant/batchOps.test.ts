import { describe, it, expect, beforeEach } from 'vitest';
import { BLUEPRINT_FEATURES_DESKTOP, BLUEPRINT_SCHEMA, type BlueprintV1, type Plan } from '@cipherline/shared';
import { runBatchOp, isBatchOp, BATCH_OPS, type McpBatchDeps } from './batchOps';
import type { PlanView, ApplyResult, CreateResult, BlueprintApi } from '../blueprint/blueprintApi';
import { emptyPresetState, type PresetState } from '../rules/rulePresets';
import type { RulesPatch } from './batch';

const S1 = '11111111-1111-4111-8111-111111111111';
const CS = '22222222-2222-4222-8222-222222222222';
const SECRET = 'zebrafish-banned-word';
const CURRENT: BlueprintV1 = {
    schema: BLUEPRINT_SCHEMA, meta: { title: 'Raid Night', features: ['structure@1'] }, server: { name: 'Raid Night' },
    structure: { roles: [{ ref: 'r:mods', id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', name: 'Mods', color: null, hoisted: false, mentionable: false, permissions: [], position: 2 }], categories: [], channels: [] }, safety: { level: 'balanced' },
};
const emptyPlan = (ops: Plan['ops'] = []): Plan => ({ ops, left_alone: [], matched: { roles: {}, categories: {}, channels: {}, menus: {}, automations: {} }, counts: { new_roles: 0, new_categories: 0, new_dividers: 0, new_channels: ops.filter((o) => o.op === 'create_channel').length, new_automations: 0, new_role_menus: 0, changed: 0, conflicts: 0, blocked: 0 }, warnings: [] });
const view = (over: Partial<PlanView> = {}, ops: Plan['ops'] = [{ op: 'create_channel', ref: 'c:a', name: 'announcements', kind: 'text', category: null }]): PlanView =>
    ({ ok: true, fingerprint: 'srv-fp', can_apply: true, plan: emptyPlan(ops), blocked: [], warnings: [], title: 'T', template: null, ...over });
const applied = (over: Partial<ApplyResult> = {}): ApplyResult => ({ ok: true, apply_id: 'ap1', replayed: false, title: 'Template applied', snapshot_id: 's', undo_until: 'x', ref_map: { channels: { 'c:a': S1 } }, counts: emptyPlan().counts, warnings: [], client_steps: { rules_to_publish: null, info_cards: [], welcome_text: null }, ...over });

class FakeBlueprint {
    caps: { live: string[]; not_live: Array<{ tag: string; reason: 'runner_off' }> } | null = { live: [...BLUEPRINT_FEATURES_DESKTOP], not_live: [] };
    planCalls: Array<{ sid: string; body: any }> = [];
    applyCalls: Array<{ sid: string; body: any; key: string }> = [];
    createCalls: Array<{ body: any; key: string }> = [];
    planResult: PlanView | Error = view();
    applyResult: ApplyResult | Error = applied();
    createResult: CreateResult = { ...applied(), server_id: S1, server: { server_id: S1, name: 'Raid Night' } } as unknown as CreateResult;
    async capabilities() { return this.caps ? { schema: 'cipherline.blueprint/v1' as const, live: this.caps.live, not_live: this.caps.not_live, limits: { max_new_channels: 50, max_new_roles: 25, max_bytes: 1 } } : null; }
    async exportDescribed() { return CURRENT; }
    async plan(sid: string, body: unknown) { this.planCalls.push({ sid, body }); if (this.planResult instanceof Error) throw this.planResult; return this.planResult; }
    async apply(sid: string, body: unknown, key: string) { this.applyCalls.push({ sid, body, key }); if (this.applyResult instanceof Error) throw this.applyResult; return this.applyResult; }
    async create(body: unknown, key: string) { this.createCalls.push({ body, key }); return this.createResult; }
}
const http = (status: number, data: Record<string, unknown> = {}) => Object.assign(new Error(`HTTP ${status}`), { response: { status, data } });

let bp: FakeBlueprint;
let order: string[];
let rulesState: { state: PresetState; fingerprint: string } | null;
let published: Array<{ sid: string; patch: RulesPatch }>;
let lockdowns: Array<{ sid: string; plan: unknown }>;
let lockdownError: unknown;
let steps: unknown[];
let created: CreateResult[];
let deps: McpBatchDeps;

beforeEach(() => {
    bp = new FakeBlueprint(); order = []; published = []; lockdowns = []; lockdownError = null; steps = []; created = [];
    rulesState = { state: { ...emptyPresetState(), enabled: { caps_spam: true }, customWords: ['old'] }, fingerprint: 'rules-fp' };
    const wrap = <T extends (...a: any[]) => any>(name: string, fn: T): T => ((...a: any[]) => { order.push(name); return fn(...a); }) as T;
    deps = {
        blueprint: () => bp as unknown as BlueprintApi,
        rules: { read: async () => rulesState, publish: wrap('rules', async (sid: string, patch: RulesPatch) => { published.push({ sid, patch }); return { ok: true as const }; }) },
        clientSteps: wrap('clientSteps', async (_sid: string, s: unknown) => { steps.push(s); return { rules: 'done' as const, cards: [{ ref: 'i:a', state: 'done' as const }], pending: null }; }),
        afterCreated: async (r: CreateResult) => { created.push(r); return { rules: 'done' as const, cards: [], pending: null }; },
        lockdown: wrap('lockdown', async (sid: string, plan: unknown) => { if (lockdownError) throw lockdownError; lockdowns.push({ sid, plan }); }),
    };
    const origApply = bp.apply.bind(bp);
    bp.apply = async (...a: Parameters<FakeBlueprint['apply']>) => { order.push('apply'); return origApply(...a); };
});

const item = (tool: string, args: Record<string, unknown>, key = tool) => ({ key, tool, args });
const planArgs = (items: unknown[], extra: Record<string, unknown> = {}) => ({ change_set_id: CS, server_id: S1, new_server: false, items, seq: 1, ...extra });
const run = (op: Parameters<typeof runBatchOp>[1], args: Record<string, unknown>) => runBatchOp(deps, op, args);
const data = async (p: ReturnType<typeof run>) => { const r = await p; if (!r.ok) throw new Error(`not ok: ${JSON.stringify(r)}`); return r.data as any; };
const CHANNEL = item('upsert_channel', { channel: 'c:announcements', name: 'announcements' });

describe('the op list', () => {
    it('is closed', () => {
        expect([...BATCH_OPS]).toEqual(['templates.list', 'templates.get', 'blueprint.validate', 'blueprint.plan', 'batch.plan', 'batch.apply']);
        expect(isBatchOp('batch.apply')).toBe(true);
        expect(isBatchOp('batch.delete')).toBe(false);
    });
});

describe('templates and blueprints (reads)', () => {
    it('templates.list: joins the registry with the API capabilities; a template needing a feature that is not live is unavailable and says what is missing', async () => {
        bp.caps = { live: ['structure@1', 'safety@1'], not_live: [{ tag: 'automations@1', reason: 'runner_off' }] };
        const d = await data(run('templates.list', {}));
        expect(d.capabilities_available).toBe(true);
        expect(d.not_live).toEqual([{ tag: 'automations@1', reason: 'runner_off' }]);
        expect(d.templates).toHaveLength(12);
        const gaming = d.templates.find((t: any) => t.id === 'gaming');
        expect(gaming).toMatchObject({ title: expect.any(String), counts: { channels: expect.any(Number) } });
        const unavailable = d.templates.filter((t: any) => !t.available);
        expect(unavailable.length).toBeGreaterThan(0);
        for (const t of unavailable) expect(t.missing.length).toBeGreaterThan(0);
    });

    it('templates.list FAILS CLOSED when the capabilities cannot be read: nothing is offered as available', async () => {
        bp.caps = null;
        const d = await data(run('templates.list', {}));
        expect(d.capabilities_available).toBe(false);
        expect(d.templates.every((t: any) => t.available === false)).toBe(true);
        expect(d.live).toEqual([]);
    });

    it('templates.get returns our blueprint; an unknown id is 404; signed out is 401', async () => {
        const g = await data(run('templates.get', { template_id: 'gaming' }));
        expect(g.blueprint.schema).toBe(BLUEPRINT_SCHEMA);
        expect(g.available).toBe(true);
        expect(await run('templates.get', { template_id: 'nope' })).toEqual({ ok: false, status: 404 });
        const signedOut = { ...deps, blueprint: () => null };
        expect(await runBatchOp(signedOut, 'templates.list', {})).toEqual({ ok: false, status: 401 });
    });

    it('blueprint.validate is LOCAL (no network at all) and lists every problem with its path', async () => {
        const bad = await data(run('blueprint.validate', { blueprint: { schema: BLUEPRINT_SCHEMA, meta: { title: '', features: [] }, structure: { roles: [], categories: [], channels: [{ ref: 'c:x', name: '', kind: 'text', category: null, position: 0, overrides: [] }] } } }));
        expect(bad.ok).toBe(false);
        expect(bad.errors.length).toBeGreaterThanOrEqual(2);
        expect(bad.errors.every((e: any) => typeof e.path === 'string' && typeof e.code === 'string')).toBe(true);
        expect(bp.planCalls).toHaveLength(0);
        expect((await data(run('blueprint.validate', { blueprint: 'x' }))).errors[0].code).toBe('INVALID');
        expect((await data(run('blueprint.validate', { blueprint: { schema: BLUEPRINT_SCHEMA, meta: { title: 'Mine', features: [] }, safety: { level: 'strict' } } }))).ok).toBe(true);
    });

    it('blueprint.plan: an existing server is planned by the API (nothing written); a new server is described locally; invalid blueprints answer can_apply false with reasons', async () => {
        const p = await data(run('blueprint.plan', { server_id: S1, template_id: 'gaming', merge: 'keep_stronger' }));
        expect(p).toMatchObject({ new_server: false, can_apply: true, left_alone: 0 });
        expect(p.lines).toEqual(['Add #announcements']);
        expect(bp.planCalls[0].body).toMatchObject({ merge: { safety: 'keep_stronger', objects: 'use_template' }, source: { kind: 'file' } });
        expect(bp.applyCalls).toHaveLength(0);
        const n = await data(run('blueprint.plan', { new_server: true, template_id: 'gaming' }));
        expect(n).toMatchObject({ new_server: true, can_apply: true });
        expect(n.counts.channels).toBeGreaterThan(0);
        expect(bp.planCalls).toHaveLength(1);
        const bad = await data(run('blueprint.plan', { server_id: S1, blueprint: { schema: 'nope' } }));
        expect(bad.can_apply).toBe(false);
        expect(bad.blocked.length).toBeGreaterThan(0);
        bp.planResult = http(403, { code: 'BLUEPRINT_BLOCKED', blocked: [{ reason: 'The role is above yours.' }] });
        expect((await data(run('blueprint.plan', { server_id: S1, template_id: 'gaming' }))).blocked).toEqual(['The role is above yours.']);
        bp.planResult = http(500);
        expect(await run('blueprint.plan', { server_id: S1, template_id: 'gaming' })).toEqual({ ok: false, status: 500 });
    });
});

describe('batch.plan (the dry run behind the review)', () => {
    it('plans the touched sections against the server: objects use the item\'s values, protection keeps the stronger, nothing is applied', async () => {
        const d = await data(run('batch.plan', planArgs([CHANNEL])));
        expect(d).toMatchObject({ can_apply: true, problems: [], plan_fingerprint: 'srv-fp.none', server_name: 'Raid Night', changes: 1 });
        expect(bp.planCalls).toHaveLength(1);
        expect(bp.planCalls[0].body).toMatchObject({ parts: ['structure'], merge: { safety: 'keep_stronger', objects: 'use_template' }, source: { kind: 'file' } });
        expect(bp.planCalls[0].body.bundle.structure.channels[0]).toMatchObject({ ref: 'c:announcements', name: 'announcements' });
        expect(bp.applyCalls).toHaveLength(0);
        expect(published).toHaveLength(0);
        expect(lockdowns).toHaveLength(0);
    });

    it('answers to "Keep yours / Use the assistant’s" reach the API plan; the review carries the server’s structure and the proposed one for the tree', async () => {
        const d = await data(run('batch.plan', planArgs([CHANNEL], { choices: { 'moderation.spam': 'use_template', 'r:mods': 'keep_mine' } })));
        expect(bp.planCalls[0].body.choices).toEqual({ 'moderation.spam': 'use_template', 'r:mods': 'keep_mine' });
        expect(d.current_structure.channels.length).toBeGreaterThanOrEqual(0);
        expect(d.desired_structure.channels.some((c: { name: string }) => c.name === 'announcements')).toBe(true);
        // no answers: no choices key at all (the API plan is unchanged for old callers)
        await data(run('batch.plan', planArgs([CHANNEL])));
        expect('choices' in bp.planCalls[1].body).toBe(false);
    });

    it('malformed answers refuse the whole call before the API is asked (never silently ignored)', async () => {
        for (const choices of [[], 'x', { 'r:a': 'delete' }, { '': 'keep_mine' }, { ['x'.repeat(201)]: 'keep_mine' }, Object.fromEntries(Array.from({ length: 101 }, (_, i) => [`r:${i}`, 'keep_mine']))]) {
            const r = await run('batch.plan', planArgs([CHANNEL], { choices }));
            expect(r.ok).toBe(false);
        }
        expect(bp.planCalls).toHaveLength(0);
    });

    it('problems stop the plan before the API is asked: invalid blueprint paths, unknown ids, renames, features that are not live', async () => {
        const bad = await data(run('batch.plan', planArgs([item('upsert_channel', { channel: 'c:x', name: '' })])));
        expect(bad.can_apply).toBe(false);
        expect(bad.problems.join(' ')).toMatch(/structure\.channels/);
        expect(bp.planCalls).toHaveLength(0);
        const missing = await data(run('batch.plan', planArgs([item('upsert_channel', { channel: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd', name: 'x' })])));
        expect(missing.problems.join(' ')).toMatch(/No channel with id/);
        bp.caps = { live: ['structure@1'], not_live: [] };
        const notLive = await data(run('batch.plan', planArgs([item('set_safety', { level: 'strict' })])));
        expect(notLive.can_apply).toBe(false);
        expect(notLive.problems.join(' ')).toMatch(/safety/i);
        bp.caps = null;
        expect((await data(run('batch.plan', planArgs([CHANNEL])))).problems.join(' ')).toMatch(/could not read what this server supports/);
    });

    it('sections this server cannot run yet (automations, welcome) are left out of the plan and the apply, with a plain note, instead of blocking the whole review', async () => {
        bp.caps = { live: BLUEPRINT_FEATURES_DESKTOP.filter((t) => t !== 'automations@1' && t !== 'welcome@1'), not_live: [{ tag: 'automations@1', reason: 'runner_off' }, { tag: 'welcome@1', reason: 'runner_off' }] };
        const items = [CHANNEL, item('set_welcome', { welcome: { notice: true } }), item('upsert_automation', { ref: 'a:greet', doc: { name: 'Greet' } })];
        const d = await data(run('batch.plan', planArgs(items)));
        expect(d.can_apply).toBe(true);
        expect(d.problems).toEqual([]);
        expect(d.warnings.join(' ')).toMatch(/Left out because this server cannot run them yet: automations, the welcome message/);
        const sent = bp.planCalls[0].body;
        expect(sent.parts).toEqual(['structure']);
        expect(sent.bundle.welcome).toBeUndefined();
        expect(sent.bundle.automations).toBeUndefined();
        expect(sent.bundle.meta.features).not.toContain('automations@1');
        expect(sent.bundle.meta.features).not.toContain('welcome@1');
        await data(run('batch.apply', planArgs(items, { plan_fingerprint: 'srv-fp.none', idempotency_key: `cs-${CS}.1`, via: 'mcp' })));
        expect(bp.applyCalls[0].body.parts).toEqual(['structure']);
        expect(bp.applyCalls[0].body.bundle.welcome).toBeUndefined();
    });


    it('an automation or welcome that did not land is reported as failed, never silently dropped', async () => {
        const doc = { schema: 'cipherline.automation/v1', name: 'Greet', enabled: true, mode: 'on', category: 'welcome', trigger: { kind: 'member_join' }, conditions: [], actions: [{ type: 'send_message', channel_id: 'c:announcements', text: 'hi' }] };
        const items = [CHANNEL, item('upsert_automation', { ref: 'a:greet', doc })];
        await data(run('batch.plan', planArgs(items)));
        const d = await data(run('batch.apply', planArgs(items, { plan_fingerprint: 'srv-fp.none', idempotency_key: `cs-${CS}.1`, via: 'mcp' })));
        expect(bp.applyCalls[0].body.parts).toEqual(expect.arrayContaining(['structure', 'automations']));
        // the fake server's export has no automation after the apply: that must come back as a failure
        expect(d.failed).toEqual([expect.objectContaining({ key: 'automation:a:greet', code: 'NOT_APPLIED' })]);
        expect(d.warnings.join(' ')).toMatch(/Greet/);
    });

    it('sections cut because the server cannot run them are reported on apply, not only on the plan', async () => {
        bp.caps = { live: BLUEPRINT_FEATURES_DESKTOP.filter((t) => t !== 'automations@1'), not_live: [{ tag: 'automations@1', reason: 'runner_off' }] };
        const items = [CHANNEL, item('upsert_automation', { ref: 'a:greet', doc: { name: 'Greet' } })];
        const d = await data(run('batch.apply', planArgs(items, { plan_fingerprint: 'srv-fp.none', idempotency_key: `cs-${CS}.2`, via: 'mcp' })));
        expect(d.failed).toEqual([expect.objectContaining({ code: 'FEATURE_NOT_AVAILABLE' })]);
    });

    it('a blueprint item with a parts list does not cut separate automation / welcome items of the same change set', async () => {
        const bpItem = item('apply_blueprint', { blueprint: { schema: BLUEPRINT_SCHEMA, meta: { title: 'X', features: [] }, structure: { roles: [], categories: [], channels: [{ ref: 'c:x', name: 'x', kind: 'text', category: null, position: 0, overrides: [] }] } }, parts: ['structure'] });
        const items = [bpItem, item('upsert_automation', { ref: 'a:greet', doc: { name: 'Greet' } })];
        await data(run('batch.apply', planArgs(items, { plan_fingerprint: 'srv-fp.none', idempotency_key: `cs-${CS}.3`, via: 'mcp' })));
        expect(bp.applyCalls[0].body.parts).toEqual(['structure', 'automations']);
    });

    it('API refusals become problems the assistant can act on (blocked list, validation errors)', async () => {
        bp.planResult = view({ can_apply: false, blocked: [{ op: 'blocked', ref: null, reason: 'You cannot give a role above your own.' }] }, [{ op: 'blocked', ref: null, reason: 'You cannot give a role above your own.' }]);
        const a = await data(run('batch.plan', planArgs([CHANNEL])));
        expect(a.can_apply).toBe(false);
        expect(a.problems).toContain('You cannot give a role above your own.');
        bp.planResult = http(400, { code: 'BLUEPRINT_INVALID', errors: [{ path: 'structure.roles[0].name', code: 'NAME', message: 'Too long' }] });
        expect((await data(run('batch.plan', planArgs([CHANNEL])))).problems).toEqual(['structure.roles[0].name: Too long']);
        bp.planResult = http(503, { code: 'MIGRATION_PENDING' });
        expect((await data(run('batch.plan', planArgs([CHANNEL])))).problems[0]).toMatch(/aren’t available yet/);
        bp.planResult = http(500);
        expect(await run('batch.plan', planArgs([CHANNEL]))).toEqual({ ok: false, status: 500 });
    });

    it('an apply that would change nothing says so (so no empty review is shown)', async () => {
        bp.planResult = view({}, []);
        expect((await data(run('batch.plan', planArgs([CHANNEL])))).problems).toEqual(['Everything in this change set is already how the server is set up, so there is nothing to apply.']);
    });

    it('red rows: a safety weakening, a role gaining powerful permissions and a lockdown each need the user\'s tick', async () => {
        bp.planResult = view({}, [
            { op: 'set_safety', level: { from: 'strict', to: 'relaxed', applied: 'relaxed' }, changes: [{ knob: 'join.approval', from: 'always', to: 'off', kind: 'weaker', applied: true }], rules_text: false, rules_gate: null },
            { op: 'update_role', ref: 'r:mods', id: 'x', name: 'Mods', fields: [{ field: 'permissions', from: ['SEND_MESSAGES'], to: ['SEND_MESSAGES', 'BAN_MEMBERS'] }] },
        ]);
        const d = await data(run('batch.plan', planArgs([item('set_safety', { level: 'relaxed', allow_weaker: true }), item('start_lockdown', {})])));
        expect(d.dangerous.some((x: string) => /less protected/.test(x))).toBe(true);
        expect(d.dangerous).toContain('The role Mods would gain: ban members.');
        expect(d.dangerous.some((x: string) => /LOCKDOWN/.test(x))).toBe(true);
        expect(d.lockdown).toEqual({ action: 'start', text: 'Start a lockdown' });
        expect(bp.planCalls[0].body.merge.safety).toBe('use_template');
    });

    it('the filters patch: rows for the human, the custom words LISTED for the user, a composite fingerprint, red when a filter goes off', async () => {
        const d = await data(run('batch.plan', planArgs([item('upsert_content_rule', { preset: 'invite_links' }), item('remove_content_rule', { preset: 'caps_spam' }), item('set_custom_list', { entries: [SECRET, 'second'], mode: 'add' })])));
        expect(bp.planCalls).toHaveLength(0); // no blueprint section is touched
        expect(d.plan_fingerprint).toBe('none.rules-fp');
        expect(d.filters.map((f: any) => f.kind)).toEqual(['add', 'remove', 'change']);
        expect(d.words).toEqual({ added: [SECRET, 'second'], removed: [], total_after: 3, mode: 'add' });
        expect(d.dangerous.join(' ')).toMatch(/switched OFF/);
        expect(d.can_apply).toBe(true);
        expect(published).toHaveLength(0);
    });

    it('if the filter engine / keys are not available the plan says so rather than risk overwriting a list it could not read', async () => {
        rulesState = null;
        const d = await data(run('batch.plan', planArgs([item('set_custom_list', { entries: ['x'] })])));
        expect(d.can_apply).toBe(false);
        expect(d.problems[0]).toMatch(/filters cannot be read on this device yet/);
    });

    it('a new server: the template is validated and summarised; no plan API call; the fingerprint is the template\'s alone', async () => {
        const d = await data(run('batch.plan', { change_set_id: CS, server_id: null, new_server: true, items: [item('create_server_from_template', { template_id: 'gaming', name: 'Raid Night' }, 'new_server')], seq: 1 }));
        expect(d).toMatchObject({ can_apply: true, problems: [], new_server_name: 'Raid Night', plan: null, plan_fingerprint: 'none.none' });
        expect(d.summary.counts.channels).toBeGreaterThan(0);
        expect(d.title).toBe('Create "Raid Night" from Gaming community');
        expect(bp.planCalls).toHaveLength(0);
    });

    it('malformed requests are 400 (the renderer does not trust main\'s arguments either)', async () => {
        for (const bad of [{}, planArgs([]), planArgs([{ tool: 'x' }]), { ...planArgs([CHANNEL]), server_id: 'not-a-uuid' }, { ...planArgs([CHANNEL]), server_id: null }, { ...planArgs(Array.from({ length: 301 }, (_, i) => item('upsert_channel', { channel: `c:a${i}`, name: 'a' }, `k${i}`))) }]) {
            expect(await run('batch.plan', bad as never)).toEqual({ ok: false, status: 400 });
        }
    });
});

describe('batch.apply (only ever requested after the user\'s Apply)', () => {
    const applyArgs = (items: unknown[], extra: Record<string, unknown> = {}) => planArgs(items, { plan_fingerprint: 'srv-fp.none', idempotency_key: `cs-${CS}.1`, via: 'mcp', ...extra });

    it('applies the blueprint with the plan\'s fingerprint and the idempotency key, then runs the device half; the answer carries only the outcome', async () => {
        bp.applyResult = applied({ client_steps: { rules_to_publish: { rules: [{ id: 'preset.x' }], lists: [], rule_ids: ['preset.x'] }, info_cards: [], welcome_text: null } });
        const d = await data(run('batch.apply', applyArgs([CHANNEL])));
        expect(bp.applyCalls).toHaveLength(1);
        expect(bp.applyCalls[0]).toMatchObject({ sid: S1, key: `cs-${CS}.1` });
        expect(bp.applyCalls[0].body).toMatchObject({ base_fingerprint: 'srv-fp', parts: ['structure'], merge: { safety: 'keep_stronger', objects: 'use_template' } });
        expect(order).toEqual(['apply', 'clientSteps']);
        expect(steps).toHaveLength(1);
        expect(d).toMatchObject({ title: 'Template applied', ref_map: { channels: { 'c:a': S1 } }, steps: { rules: 'done', cards_done: 1, cards_failed: 0, lockdown: 'none' }, server_id: S1 });
    });

    it('order is: structure, the device half (template rules and cards), the filters patch, then the lockdown LAST', async () => {
        const d = await data(run('batch.apply', applyArgs([CHANNEL, item('upsert_content_rule', { preset: 'invite_links' }), item('start_lockdown', { duration_minutes: 30 })], { plan_fingerprint: 'srv-fp.rules-fp' })));
        expect(order).toEqual(['apply', 'clientSteps', 'rules', 'lockdown']);
        expect(published[0].patch.set[0]).toMatchObject({ preset: 'invite_links', mode: 'on' });
        expect(lockdowns[0].plan).toEqual({ action: 'start', body: { duration_minutes: 30 } });
        expect(d.steps).toMatchObject({ rules: 'done', lockdown: 'started' });
    });

    it('a 409 from the API (the server changed) is reported as a CONFLICT and nothing else runs', async () => {
        bp.applyResult = http(409, { code: 'BLUEPRINT_CONFLICT' });
        expect(await run('batch.apply', applyArgs([CHANNEL, item('start_lockdown', {})]))).toEqual({ ok: false, status: 409, code: 'BLUEPRINT_CONFLICT' });
        expect(order).toEqual(['apply']);
        expect(steps).toHaveLength(0);
        expect(lockdowns).toHaveLength(0);
    });

    it('the filters changed during the review: a conflict BEFORE any change is made', async () => {
        const r = await run('batch.apply', applyArgs([CHANNEL, item('upsert_content_rule', { preset: 'invite_links' })], { plan_fingerprint: 'srv-fp.OLD-RULES-FP' }));
        expect(r).toEqual({ ok: false, status: 409, code: 'BLUEPRINT_CONFLICT' });
        expect(bp.applyCalls).toHaveLength(0);
        expect(published).toHaveLength(0);
    });

    it('a replayed apply (the same idempotency key answered from the store) does not post the cards or sign the template rules twice', async () => {
        bp.applyResult = applied({ replayed: true });
        const d = await data(run('batch.apply', applyArgs([CHANNEL])));
        expect(steps).toHaveLength(0);
        expect(d.warnings.join(' ')).toMatch(/already applied earlier/);
    });

    it('a failed filters publish or lockdown is reported, not thrown: the structure is already applied', async () => {
        deps.rules.publish = async () => ({ ok: false as const, message: 'Sign in again to publish the filters.' });
        lockdownError = { status: 500 };
        const d = await data(run('batch.apply', applyArgs([CHANNEL, item('upsert_content_rule', { preset: 'invite_links' }), item('start_lockdown', {})], { plan_fingerprint: 'srv-fp.rules-fp' })));
        expect(d.steps).toMatchObject({ rules: 'failed', lockdown: 'failed' });
        expect(d.warnings.join(' ')).toMatch(/message filters could not be saved/);
        expect(d.warnings.join(' ')).toMatch(/lockdown could not be started/);
    });

    it('starting a lockdown that is already on counts as started; ending one reports ended', async () => {
        lockdownError = { status: 409, code: 'LOCKDOWN_ALREADY_ACTIVE' };
        expect((await data(run('batch.apply', applyArgs([item('start_lockdown', {})], { plan_fingerprint: 'none.none' })))).steps.lockdown).toBe('started');
        lockdownError = null;
        expect((await data(run('batch.apply', applyArgs([item('end_lockdown', {})], { plan_fingerprint: 'none.none' })))).steps.lockdown).toBe('ended');
        expect(bp.applyCalls).toHaveLength(0); // a lockdown-only change set touches no blueprint section
    });

    it('a new server is created from the template with the idempotency key; the host finishes the job (keys, device half)', async () => {
        const d = await data(run('batch.apply', { change_set_id: CS, server_id: null, new_server: true, items: [item('create_server_from_template', { template_id: 'gaming', name: 'Raid Night' }, 'new_server')], idempotency_key: `cs-${CS}.1`, plan_fingerprint: 'none.none' }));
        expect(bp.createCalls).toHaveLength(1);
        expect(bp.createCalls[0]).toMatchObject({ key: `cs-${CS}.1`, body: { name: 'Raid Night', source: { kind: 'template', template_id: 'gaming' } } });
        expect(created).toHaveLength(1);
        expect(d).toMatchObject({ server_id: S1, steps: { rules: 'none' } });
    });

    it('refuses to apply a change set that has problems, without an idempotency key, or signed out; API refusals map to status codes', async () => {
        expect(await run('batch.apply', applyArgs([item('upsert_channel', { channel: 'c:x', name: 'x' }), item('delete_everything', {})]))).toEqual({ ok: false, status: 400, code: 'BLUEPRINT_INVALID' });
        expect(await run('batch.apply', planArgs([CHANNEL]))).toEqual({ ok: false, status: 400 });
        expect(await runBatchOp({ ...deps, blueprint: () => null }, 'batch.apply', applyArgs([CHANNEL]))).toEqual({ ok: false, status: 401 });
        bp.applyResult = http(403, { code: 'BLUEPRINT_BLOCKED' });
        expect(await run('batch.apply', applyArgs([CHANNEL]))).toEqual({ ok: false, status: 403, code: 'BLUEPRINT_BLOCKED' });
        expect(bp.applyCalls.length).toBe(1);
    });
});

describe('"Leave this out": batch.apply with leave_out (docs/plans/mod-phase5c-mcp.md)', () => {
    const applyArgs = (items: unknown[], extra: Record<string, unknown> = {}) => planArgs(items, { plan_fingerprint: 'srv-fp.rules-fp', idempotency_key: `cs-${CS}.1.lo-x`, via: 'mcp', ...extra });
    const SAFETY = item('set_safety', { level: 'strict' });
    const RULE = item('upsert_content_rule', { preset: 'invite_links' });
    const LOCK = item('start_lockdown', { duration_minutes: 30 });
    const ALL = [CHANNEL, SAFETY, RULE, LOCK];

    it('with nothing left out the request is exactly what it was: every part, the filters and the lockdown', async () => {
        await data(run('batch.apply', applyArgs(ALL)));
        expect(bp.applyCalls[0].body.parts).toEqual(['structure', 'safety']);
        expect(order).toEqual(['apply', 'clientSteps', 'rules', 'lockdown']);
    });

    it('a left-out blueprint part is simply not sent in `parts` (the apply API applies only the parts it is given); the base fingerprint is kept', async () => {
        await data(run('batch.apply', applyArgs(ALL, { leave_out: ['structure'] })));
        expect(bp.applyCalls).toHaveLength(1);
        expect(bp.applyCalls[0].body.parts).toEqual(['safety']);
        expect(bp.applyCalls[0].body.base_fingerprint).toBe('srv-fp');
        expect(order).toEqual(['apply', 'clientSteps', 'rules', 'lockdown']);
    });

    it('leaving out the filters drops the patch AND its pre-check; leaving out the lockdown drops the lockdown', async () => {
        const state = rulesState!.state;
        rulesState = { state, fingerprint: 'CHANGED' }; // would be a conflict if the filters were still being applied
        const d = await data(run('batch.apply', applyArgs(ALL, { leave_out: ['filters'] })));
        expect(published).toHaveLength(0);
        expect(order).toEqual(['apply', 'clientSteps', 'lockdown']);
        expect(d.steps.lockdown).toBe('started');
        order.length = 0; lockdowns.length = 0; rulesState = { state, fingerprint: 'rules-fp' };
        const e = await data(run('batch.apply', applyArgs(ALL, { leave_out: ['lockdown'] })));
        expect(lockdowns).toHaveLength(0);
        expect(order).toEqual(['apply', 'clientSteps', 'rules']);
        expect(e.steps.lockdown).toBe('none');
    });

    it('leaving out every blueprint part skips the blueprint apply entirely; the device steps that stay still run', async () => {
        const d = await data(run('batch.apply', applyArgs(ALL, { leave_out: ['structure', 'safety'] })));
        expect(bp.applyCalls).toHaveLength(0);
        expect(order).toEqual(['rules', 'lockdown']);
        expect(d.steps).toMatchObject({ rules: 'done', lockdown: 'started' });
    });

    it('leaving out EVERYTHING is refused (at least one group must stay), and nothing is touched', async () => {
        const r = await run('batch.apply', applyArgs(ALL, { leave_out: ['structure', 'safety', 'filters', 'lockdown'] }));
        expect(r).toEqual({ ok: false, status: 400, code: 'NOTHING_TO_APPLY' });
        expect(bp.applyCalls).toHaveLength(0);
        expect(order).toEqual([]);
    });

    it('anything that is not a known group refuses the call; a duplicate collapses; a new server has nothing to leave out', async () => {
        expect(await run('batch.apply', applyArgs(ALL, { leave_out: ['everything'] }))).toEqual({ ok: false, status: 400 });
        expect(await run('batch.apply', applyArgs(ALL, { leave_out: 'structure' }))).toEqual({ ok: false, status: 400 });
        expect(await run('batch.apply', applyArgs(ALL, { leave_out: Array(9).fill('structure') }))).toEqual({ ok: false, status: 400 });
        await data(run('batch.apply', applyArgs(ALL, { leave_out: ['structure', 'structure'] })));
        expect(bp.applyCalls[0].body.parts).toEqual(['safety']);
        const ns = await run('batch.apply', { change_set_id: CS, server_id: null, new_server: true, items: [item('create_server_from_template', { template_id: 'gaming', name: 'Raid Night' }, 'new_server')], idempotency_key: `cs-${CS}.1`, plan_fingerprint: 'none.none', leave_out: ['structure'] });
        expect(ns).toEqual({ ok: false, status: 400, code: 'NOTHING_TO_APPLY' });
        expect(bp.createCalls).toHaveLength(0);
    });

    it('the dry run tags every red row with its group (parallel to `dangerous`), so leaving a group out can drop its ticks', async () => {
        const d = await data(run('batch.plan', planArgs([item('upsert_role', { role: 'r:boss', name: 'Boss', permissions: ['BAN_MEMBERS'] }), item('remove_content_rule', { preset: 'invite_links' }), LOCK])));
        expect(d.dangerous.length).toBe(3);
        expect(d.dangerous_groups).toHaveLength(d.dangerous.length);
        expect([...d.dangerous_groups].sort()).toEqual(['filters', 'lockdown', 'structure']);
    });
});
