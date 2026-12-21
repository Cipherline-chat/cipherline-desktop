/**
 * The cloud change-set state machine (docs/plans/cloud-mcp.md sections 5 and 8) with the API and the renderer pipeline mocked:
 * fetch -> review -> claim -> apply -> result; claim 409; a conflict re-plans and shows the NEW review; reject with a reason; expiry and
 * sets that disappear; and the fingerprint / idempotency key.
 */
import { describe, it, expect, vi } from 'vitest';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { CloudReviewController, UNREADABLE, cloudCode, cloudOutcomeOf, type CloudEvent, type CloudReviewDeps } from './cloudReviews';
import type { CloudApi, CloudChangeSet } from './cloudApi';
import type { McpExecEnvelope } from './types';

const SID = '11111111-1111-4111-8111-111111111111';
const A = '3f2a0000-0000-4000-8000-00000000000a';
const B = 'b0b00000-0000-4000-8000-00000000000b';
const T0 = 1_800_000_000_000;
const items = [{ key: 'channel:announcements', tool: 'upsert_channel', args: { server_id: SID, name: 'announcements', kind: 'text' } }];

const cs = (over: Partial<CloudChangeSet> = {}): CloudChangeSet => ({
    id: A, connection_id: 'conn1', client_name: 'ChatGPT', server_id: SID, new_server: false, note: 'Adding announcements', items,
    requested_at: T0, expires_at: T0 + 24 * 3600_000, ...over,
});
const planOk = (over: Record<string, unknown> = {}): McpExecEnvelope => ({ ok: true, data: { can_apply: true, problems: [], plan_fingerprint: 'apifp.rulesfp', title: 'Changes', server_name: 'Raid Night', plan: null, dangerous: [], changes: 1, ...over } });
const applyOk: McpExecEnvelope = { ok: true, data: { title: 'Changes', counts: { new_channels: 1 }, ref_map: { channels: { 'c:announcements': SID } }, warnings: [], steps: { rules: 'none', cards_done: 0, cards_failed: 0, lockdown: 'none' }, server_id: SID } };

const sha = async (s: string) => createHash('sha256').update(s).digest('hex');
const flush = async () => { for (let i = 0; i < 20; i++) await Promise.resolve(); await new Promise((r) => setTimeout(r, 0)); for (let i = 0; i < 20; i++) await Promise.resolve(); };

function setup(list: CloudChangeSet[] = [cs()], over: Partial<CloudReviewDeps> = {}) {
    let now = T0 + 1000;
    const state = { list };
    const api = {
        listAwaiting: vi.fn(async () => state.list),
        claim: vi.fn(async (id: string) => state.list.find((x) => x.id === id) ?? null),
        reject: vi.fn(async (_id: string, _reason?: string) => undefined),
        result: vi.fn(async (_id: string, _body: unknown) => undefined),
        release: vi.fn(async (_id: string) => undefined),
        connections: vi.fn(async () => []), updateConnection: vi.fn(async () => undefined), disconnect: vi.fn(async () => undefined),
    } satisfies CloudApi;
    const plan = vi.fn(async (_a: Record<string, unknown>): Promise<McpExecEnvelope> => planOk());
    const apply = vi.fn(async (_a: Record<string, unknown>): Promise<McpExecEnvelope> => applyOk);
    const events: CloudEvent[] = [];
    const ctl = new CloudReviewController({
        api, plan, apply, sha256Hex: sha, now: () => now, onChange: () => undefined, onEvent: (e) => { events.push(e); }, sleep: async () => undefined, ...over,
    });
    return { ctl, api, plan, apply, events, state, advance: (ms: number) => { now += ms; } };
}

describe('CloudReviewController: fetch and review', () => {
    it('a notice the review already showed does not read as unfinished; a new warning does', async () => {
        const notice = 'Members will be asked to accept the rules before they can chat.';
        for (const [warnings, expected] of [[[notice], false], [[notice, 'The message filters could not be saved yet.'], true]] as const) {
            const { ctl, plan, apply, events } = setup();
            plan.mockResolvedValue(planOk({ warnings: [notice] }));
            apply.mockResolvedValueOnce({ ok: true, data: { ...applyOk.data as object, warnings } });
            await ctl.refresh(); await flush();
            await ctl.decide(A, 'approve', ctl.reviews()[0].fingerprint);
            await flush();
            expect(events.at(-1)).toMatchObject({ kind: 'applied', needsAttention: expected });
        }
    });

    it('builds the review with the renderer dry run, exactly as main asks for it, and wraps it as the local window expects', async () => {
        const { ctl, plan, events } = setup();
        await ctl.refresh(); await flush();
        expect(plan).toHaveBeenCalledWith({ change_set_id: A, server_id: SID, new_server: false, items, seq: 1 });
        const [r] = ctl.reviews();
        expect(r).toMatchObject({ change_set_id: A, client: 'ChatGPT (web)', code: '3F2A', server_id: SID, new_server: false, note: 'Adding announcements', seq: 1, replanned: false, item_count: 1, requested_at: T0 });
        expect(r.fingerprint).toMatch(/^[0-9a-f]{64}$/);
        expect(events.filter((e) => e.kind === 'ready')).toHaveLength(1);
    });

    it('the review fingerprint is sha256(id, sha256(canonical items), plan fingerprint, seq)', async () => {
        const { ctl } = setup();
        await ctl.refresh(); await flush();
        const canon = (v: unknown): unknown => Array.isArray(v) ? v.map(canon) : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, canon((v as Record<string, unknown>)[k])])) : v;
        const draft = createHash('sha256').update(JSON.stringify(canon(items))).digest('hex');
        expect(ctl.reviews()[0].fingerprint).toBe(createHash('sha256').update(`${A}\0${draft}\0apifp.rulesfp\0${1}`).digest('hex'));
    });

    it('several waiting sets: one review per set, oldest first; each is announced once', async () => {
        const { ctl, events } = setup([cs({ id: B, requested_at: T0 + 500 }), cs({ id: A, requested_at: T0 })]);
        await ctl.refresh(); await flush();
        expect(ctl.reviews().map((r) => r.change_set_id)).toEqual([A, B]);
        await ctl.refresh(); await flush();
        expect(events.filter((e) => e.kind === 'ready')).toHaveLength(2);
    });

    it('a set whose items this app cannot read is shown with the problem and cannot be applied', async () => {
        const { ctl, plan, api } = setup([cs({ items: [] })]);
        await ctl.refresh(); await flush();
        expect(plan).not.toHaveBeenCalled();
        const [a] = ctl.reviews();
        expect(a.payload).toMatchObject({ can_apply: false, problems: [UNREADABLE] });
        expect(await ctl.decide(A, 'approve', a.fingerprint)).toEqual({ ok: false, code: 'NOT_AWAITING' });
        expect(api.claim).not.toHaveBeenCalled();
    });

    it('a dry run that cannot run (offline, signed out) shows nothing and is retried on the next tick', async () => {
        const { ctl, plan } = setup();
        plan.mockResolvedValueOnce({ ok: false, status: 0 });
        await ctl.refresh(); await flush();
        expect(ctl.reviews()).toHaveLength(0);
        ctl.tick(); await flush();
        expect(plan).toHaveBeenCalledTimes(2);
        expect(ctl.reviews()).toHaveLength(1);
    });

    it('the connector switched off on the API (404) means nothing is waiting', async () => {
        const { ctl, api, plan } = setup();
        api.listAwaiting.mockRejectedValueOnce({ status: 404 });
        await ctl.refresh(); await flush();
        expect(plan).not.toHaveBeenCalled();
        expect(ctl.reviews()).toHaveLength(0);
    });
});

describe('CloudReviewController: Apply', () => {
    it('claim -> batch.apply with main’s arguments (plan fingerprint, idempotency key cs-<id>.<seq>, via mcp) -> result applied', async () => {
        const { ctl, api, apply, events } = setup();
        await ctl.refresh(); await flush();
        const r = ctl.reviews()[0];
        expect(await ctl.decide(A, 'approve', r.fingerprint)).toEqual({ ok: true });
        await flush();
        expect(api.claim).toHaveBeenCalledWith(A);
        expect(apply).toHaveBeenCalledWith({ change_set_id: A, server_id: SID, new_server: false, items, plan_fingerprint: 'apifp.rulesfp', idempotency_key: `cs-${A}.1`, via: 'mcp' });
        expect(api.claim.mock.invocationCallOrder[0]).toBeLessThan(apply.mock.invocationCallOrder[0]);
        expect(api.result).toHaveBeenCalledWith(A, { status: 'applied', outcome: expect.objectContaining({ server_id: SID, counts: { new_channels: 1 }, ref_map: { channels: { 'c:announcements': SID } }, done: [], failed: [] }) });
        expect(ctl.reviews()).toHaveLength(0);
        expect(events.at(-1)).toMatchObject({ kind: 'applied', id: A, needsAttention: false });
    });

    it('"Leave this out" is passed through and gets its own idempotency key (main’s .lo-<8 hex>)', async () => {
        const { ctl, apply } = setup();
        await ctl.refresh(); await flush();
        await ctl.decide(A, 'approve', ctl.reviews()[0].fingerprint, undefined, ['lockdown', 'filters']);
        await flush();
        const lo = createHash('sha256').update('filters,lockdown').digest('hex').slice(0, 8);
        expect(apply.mock.calls[0][0]).toMatchObject({ leave_out: ['lockdown', 'filters'], idempotency_key: `cs-${A}.1.lo-${lo}` });
        expect((apply.mock.calls[0][0].idempotency_key as string).length).toBeLessThanOrEqual(64);
    });

    it('refuses a click for a review that is not the one on screen, an unknown group, or a leave-out on a new server; nothing is claimed', async () => {
        const { ctl, api } = setup([cs(), cs({ id: B, server_id: null, new_server: true, requested_at: T0 + 1 })]);
        await ctl.refresh(); await flush();
        const [a, b] = ctl.reviews();
        expect(await ctl.decide(A, 'approve', 'f'.repeat(64))).toEqual({ ok: false, code: 'STALE_REVIEW' });
        expect(await ctl.decide(A, 'approve', a.fingerprint, undefined, ['everything'])).toEqual({ ok: false, code: 'BAD_SELECTION' });
        expect(await ctl.decide(A, 'approve', a.fingerprint, undefined, ['filters', 'filters'])).toEqual({ ok: false, code: 'BAD_SELECTION' });
        expect(await ctl.decide(B, 'approve', b.fingerprint, undefined, ['structure'])).toEqual({ ok: false, code: 'BAD_SELECTION' });
        expect(await ctl.decide('nope', 'approve', a.fingerprint)).toEqual({ ok: false, code: 'UNKNOWN' });
        expect(api.claim).not.toHaveBeenCalled();
    });

    it('claim 409 (another device took it, or it expired): dropped quietly with a "taken" event, nothing applied, no result', async () => {
        const { ctl, api, apply, events } = setup();
        api.claim.mockRejectedValueOnce({ status: 409 });
        await ctl.refresh(); await flush();
        expect(await ctl.decide(A, 'approve', ctl.reviews()[0].fingerprint)).toEqual({ ok: true });
        await flush();
        expect(apply).not.toHaveBeenCalled();
        expect(api.result).not.toHaveBeenCalled();
        expect(ctl.reviews()).toHaveLength(0);
        expect(events.at(-1)).toMatchObject({ kind: 'taken', id: A });
    });

    it('claim with no answer (offline): the window says it could not record the answer and the review stays', async () => {
        const { ctl, api, apply } = setup();
        api.claim.mockRejectedValueOnce({ status: 0 });
        await ctl.refresh(); await flush();
        const fp = ctl.reviews()[0].fingerprint;
        await expect(ctl.decide(A, 'approve', fp)).rejects.toMatchObject({ status: 0 });
        expect(apply).not.toHaveBeenCalled();
        expect(ctl.reviews().map((r) => r.fingerprint)).toEqual([fp]);
    });

    it('a claimed set that is not what was reviewed is never applied: it is re-planned and the NEW list is shown', async () => {
        const { ctl, api, apply, plan } = setup();
        await ctl.refresh(); await flush();
        const before = ctl.reviews()[0].fingerprint;
        const other = [{ key: 'role:mods', tool: 'upsert_role', args: { server_id: SID, name: 'Mods', permissions: ['BAN_MEMBERS'] } }];
        api.claim.mockResolvedValueOnce(cs({ items: other }));
        expect(await ctl.decide(A, 'approve', before)).toEqual({ ok: true });
        await flush();
        expect(apply).not.toHaveBeenCalled();
        expect(plan.mock.calls.at(-1)?.[0]).toMatchObject({ items: other, seq: 2 });
        expect(api.release).toHaveBeenCalledWith(A);
        const after = ctl.reviews()[0];
        expect(after.fingerprint).not.toBe(before);
        expect(after).toMatchObject({ replanned: true, seq: 2, item_count: 1 });
    });

    it('conflict (409 BLUEPRINT_CONFLICT): re-plan with seq 2, hand the claim back, show the NEW review; the next Apply uses the new key', async () => {
        const { ctl, api, apply, plan, events } = setup();
        apply.mockResolvedValueOnce({ ok: false, status: 409, code: 'BLUEPRINT_CONFLICT' });
        await ctl.refresh(); await flush();
        const first = ctl.reviews()[0].fingerprint;
        plan.mockResolvedValueOnce(planOk({ plan_fingerprint: 'apifp2.rulesfp' }));
        await ctl.decide(A, 'approve', first, undefined, ['lockdown']);
        await flush();
        expect(plan.mock.calls.at(-1)?.[0]).toMatchObject({ seq: 2 });
        expect(api.release).toHaveBeenCalledWith(A);
        expect(api.result).not.toHaveBeenCalled();
        const second = ctl.reviews()[0];
        expect(second).toMatchObject({ replanned: true, seq: 2 });
        expect(second.fingerprint).not.toBe(first);
        // the old review's fingerprint can no longer approve anything
        expect(await ctl.decide(A, 'approve', first)).toEqual({ ok: false, code: 'STALE_REVIEW' });
        await ctl.decide(A, 'approve', second.fingerprint);
        await flush();
        expect(api.claim).toHaveBeenCalledTimes(2);
        expect(apply.mock.calls[1][0]).toMatchObject({ plan_fingerprint: 'apifp2.rulesfp', idempotency_key: `cs-${A}.2` });
        expect(apply.mock.calls[1][0]).not.toHaveProperty('leave_out'); // the choice starts over on the new list
        expect(events.filter((e) => e.kind === 'ready')).toHaveLength(1);
        expect(events.at(-1)).toMatchObject({ kind: 'applied' });
    });

    it('a conflict whose re-plan can no longer be applied fails the set (result failed CONFLICT), applies nothing more', async () => {
        const { ctl, api, apply, plan, events } = setup();
        apply.mockResolvedValueOnce({ ok: false, status: 409, code: 'BLUEPRINT_CONFLICT' });
        await ctl.refresh(); await flush();
        plan.mockResolvedValueOnce(planOk({ can_apply: false, problems: ['The role Mods was deleted.'] }));
        await ctl.decide(A, 'approve', ctl.reviews()[0].fingerprint);
        await flush();
        expect(apply).toHaveBeenCalledTimes(1);
        expect(api.result).toHaveBeenCalledWith(A, { status: 'failed', error: { code: 'CONFLICT', message: expect.any(String) } });
        expect(JSON.stringify(api.result.mock.calls)).not.toContain('Mods'); // server-derived names never go back to the assistant
        expect(ctl.reviews()).toHaveLength(0);
        expect(events.at(-1)).toMatchObject({ kind: 'failed', code: 'CONFLICT' });
    });

    it('a failed apply reports the code; an unreadable answer reports UNKNOWN_OUTCOME', async () => {
        const { ctl, api, apply, events } = setup([cs(), cs({ id: B, requested_at: T0 + 1 })]);
        apply.mockResolvedValueOnce({ ok: false, status: 403, code: 'AI_CHANGES_DISABLED' }).mockResolvedValueOnce({ ok: true, data: 'garbage' });
        await ctl.refresh(); await flush();
        await ctl.decide(A, 'approve', ctl.reviews()[0].fingerprint); await flush();
        await ctl.decide(B, 'approve', ctl.reviews()[0].fingerprint); await flush();
        expect(api.result).toHaveBeenNthCalledWith(1, A, { status: 'failed', error: { code: 'AI_CHANGES_DISABLED', message: expect.any(String) } });
        expect(api.result).toHaveBeenNthCalledWith(2, B, { status: 'failed', error: { code: 'UNKNOWN_OUTCOME', message: expect.any(String) } });
        expect(events.filter((e) => e.kind === 'failed').map((e) => (e as { code: string }).code)).toEqual(['AI_CHANGES_DISABLED', 'UNKNOWN_OUTCOME']);
    });

    it('a result that cannot be posted is retried, then kept and sent on the next refresh', async () => {
        const { ctl, api } = setup();
        await ctl.refresh(); await flush();
        api.result.mockRejectedValueOnce({ status: 0 }).mockRejectedValueOnce({ status: 0 }).mockRejectedValueOnce({ status: 0 });
        await ctl.decide(A, 'approve', ctl.reviews()[0].fingerprint); await flush();
        expect(api.result).toHaveBeenCalledTimes(3);
        await ctl.refresh(); await flush();
        expect(api.result).toHaveBeenCalledTimes(4);
        expect(api.result.mock.calls[3][1]).toMatchObject({ status: 'applied' });
    });

    it('a result the API refuses as not ours (403 OTHER_DEVICE) is not retried or kept', async () => {
        const { ctl, api } = setup();
        await ctl.refresh(); await flush();
        api.result.mockRejectedValueOnce({ status: 403, code: 'OTHER_DEVICE' });
        await ctl.decide(A, 'approve', ctl.reviews()[0].fingerprint); await flush();
        await ctl.refresh(); await flush();
        expect(api.result).toHaveBeenCalledTimes(1);
    });

    it('a hand-back refused as not ours (403 OTHER_DEVICE) means this device no longer holds the claim: the next Apply claims again', async () => {
        const { ctl, api, apply } = setup();
        apply.mockResolvedValueOnce({ ok: false, status: 409, code: 'BLUEPRINT_CONFLICT' });
        api.release.mockRejectedValueOnce({ status: 403, code: 'OTHER_DEVICE' });
        await ctl.refresh(); await flush();
        await ctl.decide(A, 'approve', ctl.reviews()[0].fingerprint); await flush();
        const second = ctl.reviews()[0];
        expect(second.replanned).toBe(true);
        api.claim.mockRejectedValueOnce({ status: 409, code: 'NOT_AWAITING' }); // another device has it now
        expect(await ctl.decide(A, 'approve', second.fingerprint)).toEqual({ ok: true });
        await flush();
        expect(api.claim).toHaveBeenCalledTimes(2);
        expect(apply).toHaveBeenCalledTimes(1); // never applied a second time without the claim
        expect(ctl.reviews()).toHaveLength(0);
        ctl.dispose();
        expect(api.release).toHaveBeenCalledTimes(1);
    });

    it('edits, deletes and member actions: items reach batch.apply exactly as sent (member_user_id, icon_name); "direct" can be left out; done / failed reported', async () => {
        const direct = [
            { key: 'member:m_1:timeout', tool: 'member_action', args: { server_id: SID, member: 'm_1', member_user_id: '22222222-2222-4222-8222-222222222222', action: 'timeout', duration_seconds: 600 } },
            { key: 'edit_channel:c_1', tool: 'edit_channel', args: { server_id: SID, channel: 'c_1', icon_name: null } },
        ];
        const { ctl, api, apply, plan } = setup([cs({ items: [...items, ...direct] })]);
        await ctl.refresh(); await flush();
        expect(plan.mock.calls[0][0].items).toEqual([...items, ...direct]);
        await ctl.decide(A, 'approve', ctl.reviews()[0].fingerprint, undefined, ['direct']);
        await flush();
        expect(apply.mock.calls[0][0]).toMatchObject({ items: [...items, ...direct], leave_out: ['direct'] });
        // all nine groups is still a valid selection (main's argLeaveOut allows the whole list)
        const two = setup([cs({ items: [...items, ...direct] })]);
        two.apply.mockResolvedValueOnce({ ok: true, data: { ...applyOk.data as object, done: ['edit_channel:c_1'], failed: [{ key: 'member:m_1:timeout', code: 'MEMBER_GONE', message: 'That member left.' }] } });
        await two.ctl.refresh(); await flush();
        const all = ['structure', 'safety', 'rules', 'moderation', 'welcome', 'automations', 'direct', 'filters', 'lockdown'];
        expect(await two.ctl.decide(A, 'approve', two.ctl.reviews()[0].fingerprint, undefined, all)).toEqual({ ok: true });
        await flush();
        expect(two.api.result).toHaveBeenCalledWith(A, { status: 'applied', outcome: expect.objectContaining({ done: ['edit_channel:c_1'], failed: [{ key: 'member:m_1:timeout', code: 'MEMBER_GONE', message: 'That member left.' }] }) });
        expect(two.events.at(-1)).toMatchObject({ kind: 'applied', needsAttention: true });
        expect(api.claim).toHaveBeenCalledTimes(1);
    });

    it('a set being applied is not dropped by a refresh that no longer lists it (it is claimed, so it left the waiting list)', async () => {
        let release!: () => void;
        const { ctl, apply, state, api } = setup();
        apply.mockImplementationOnce(() => new Promise((res) => { release = () => res(applyOk); }));
        await ctl.refresh(); await flush();
        await ctl.decide(A, 'approve', ctl.reviews()[0].fingerprint); await flush();
        state.list = [];
        await ctl.refresh(); await flush();
        expect(ctl.inFlight()).toBe(1);
        release(); await flush();
        expect(api.result).toHaveBeenCalledWith(A, expect.objectContaining({ status: 'applied' }));
    });
});

describe('CloudReviewController: a decision answered in the review ("Keep yours" / "Use theirs")', () => {
    it('re-plans with the answer (seq 2), shows a NEW review whose fingerprint covers the answers, and Apply sends the same answers', async () => {
        const { ctl, plan, apply } = setup();
        await ctl.refresh(); await flush();
        const first = ctl.reviews()[0];
        expect(await ctl.choose(A, first.fingerprint, 'moderation.spam', 'use_template')).toEqual({ ok: true });
        expect(plan).toHaveBeenLastCalledWith({ change_set_id: A, server_id: SID, new_server: false, items, seq: 2, choices: { 'moderation.spam': 'use_template' } });
        const second = ctl.reviews()[0];
        expect(second.seq).toBe(2);
        expect(second.fingerprint).not.toBe(first.fingerprint);
        // the window keys by change set and keeps its state for a review that answers the person's own click
        expect(first.answered_from).toBeUndefined();
        expect(second.answered_from).toBe(first.fingerprint);
        const canon = (v: unknown): unknown => Array.isArray(v) ? v.map(canon) : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, canon((v as Record<string, unknown>)[k])])) : v;
        const draft = createHash('sha256').update(JSON.stringify(canon(items))).digest('hex');
        expect(second.fingerprint).toBe(createHash('sha256').update(`${A}\0${draft}\0apifp.rulesfp\0${2}\0${JSON.stringify({ 'moderation.spam': 'use_template' })}`).digest('hex'));
        // the old review can no longer be answered or applied
        expect(await ctl.choose(A, first.fingerprint, 'moderation.spam', 'keep_mine')).toEqual({ ok: false, code: 'STALE_REVIEW' });
        expect((await ctl.decide(A, 'approve', first.fingerprint)).ok).toBe(false);
        await ctl.decide(A, 'approve', second.fingerprint); await flush();
        expect(apply.mock.calls[0][0]).toMatchObject({ choices: { 'moderation.spam': 'use_template' }, idempotency_key: `cs-${A}.2` });
    });

    it('the same answer twice does nothing; a bad ref or resolution is refused; nothing is applied by answering', async () => {
        const { ctl, plan, apply } = setup();
        await ctl.refresh(); await flush();
        const fp = ctl.reviews()[0].fingerprint;
        expect(await ctl.choose(A, fp, 'r:mods', 'keep_mine')).toEqual({ ok: true });
        const calls = plan.mock.calls.length;
        expect(await ctl.choose(A, ctl.reviews()[0].fingerprint, 'r:mods', 'keep_mine')).toEqual({ ok: true });
        expect(plan.mock.calls.length).toBe(calls);
        expect(await ctl.choose(A, ctl.reviews()[0].fingerprint, '', 'keep_mine')).toEqual({ ok: false, code: 'BAD_SELECTION' });
        expect(await ctl.choose(A, ctl.reviews()[0].fingerprint, 'r:x', 'delete_everything' as never)).toEqual({ ok: false, code: 'BAD_SELECTION' });
        expect(apply).not.toHaveBeenCalled();
    });

    it('a re-plan that cannot run keeps the old review and the old answers', async () => {
        const { ctl, plan } = setup();
        await ctl.refresh(); await flush();
        const fp = ctl.reviews()[0].fingerprint;
        plan.mockImplementationOnce(async (): Promise<McpExecEnvelope> => ({ ok: false, status: 0, code: 'OFFLINE' }));
        expect((await ctl.choose(A, fp, 'moderation.spam', 'use_template')).ok).toBe(false);
        expect(ctl.reviews()[0].fingerprint).toBe(fp);
        expect(ctl.reviews()[0].seq).toBe(1);
        await ctl.choose(A, fp, 'r:mods', 'use_template');
        expect(plan).toHaveBeenLastCalledWith(expect.objectContaining({ seq: 2, choices: { 'r:mods': 'use_template' } }));
    });
});

describe('CloudReviewController: Cipherline\'s recommended settings', () => {
    it('re-plans with the groups (seq 2) as an answer to the click; Apply sends the same groups', async () => {
        const { ctl, plan, apply } = setup();
        await ctl.refresh(); await flush();
        const first = ctl.reviews()[0];
        expect(await ctl.setAssist(A, first.fingerprint, ['filters', 'safety'])).toEqual({ ok: true });
        expect(plan).toHaveBeenLastCalledWith(expect.objectContaining({ seq: 2, assist: ['safety', 'filters'] }));
        const second = ctl.reviews()[0];
        expect(second.answered_from).toBe(first.fingerprint);
        expect(second.fingerprint).not.toBe(first.fingerprint);
        // the same groups again do nothing
        const calls = plan.mock.calls.length;
        expect(await ctl.setAssist(A, second.fingerprint, ['safety', 'filters'])).toEqual({ ok: true });
        expect(plan.mock.calls.length).toBe(calls);
        expect(await ctl.setAssist(A, first.fingerprint, [])).toEqual({ ok: false, code: 'STALE_REVIEW' });
        await ctl.decide(A, 'approve', second.fingerprint); await flush();
        expect(apply.mock.calls[0][0]).toMatchObject({ assist: ['safety', 'filters'], idempotency_key: `cs-${A}.2` });
    });

    it('refuses an unknown group; a re-plan that cannot run keeps the old review and groups', async () => {
        const { ctl, plan, apply } = setup();
        await ctl.refresh(); await flush();
        const fp = ctl.reviews()[0].fingerprint;
        expect(await ctl.setAssist(A, fp, ['everything'])).toEqual({ ok: false, code: 'BAD_SELECTION' });
        plan.mockImplementationOnce(async (): Promise<McpExecEnvelope> => ({ ok: false, status: 0, code: 'OFFLINE' }));
        expect((await ctl.setAssist(A, fp, ['moderation'])).ok).toBe(false);
        expect(ctl.reviews()[0].fingerprint).toBe(fp);
        await ctl.decide(A, 'approve', fp); await flush();
        expect(apply.mock.calls[0][0].assist).toBeUndefined();
    });
});

describe('CloudReviewController: Reject, expiry, disappearance', () => {
    it('Reject sends the typed reason and drops the review', async () => {
        const { ctl, api, events } = setup();
        await ctl.refresh(); await flush();
        expect(await ctl.decide(A, 'reject', ctl.reviews()[0].fingerprint, '  not now, wrong server  ')).toEqual({ ok: true });
        expect(api.reject).toHaveBeenCalledWith(A, 'not now, wrong server');
        expect(api.claim).not.toHaveBeenCalled();
        expect(ctl.reviews()).toHaveLength(0);
        expect(events.at(-1)).toMatchObject({ kind: 'rejected', id: A });
    });

    it('Reject of a set that is no longer waiting (409) just drops it', async () => {
        const { ctl, api, events } = setup();
        api.reject.mockRejectedValueOnce({ status: 409 });
        await ctl.refresh(); await flush();
        expect(await ctl.decide(A, 'reject', ctl.reviews()[0].fingerprint)).toEqual({ ok: true });
        expect(api.reject).toHaveBeenCalledWith(A, undefined);
        expect(events.at(-1)).toMatchObject({ kind: 'gone', expired: false });
    });

    it('a set that leaves the waiting list while shown disappears with a "gone" event; one whose time is up expires on the tick', async () => {
        const { ctl, state, events, advance } = setup([cs(), cs({ id: B, requested_at: T0 + 1, expires_at: T0 + 60_000 })]);
        await ctl.refresh(); await flush();
        state.list = [state.list[1]];
        await ctl.refresh(); await flush();
        expect(events.at(-1)).toMatchObject({ kind: 'gone', id: A, expired: false });
        advance(120_000);
        ctl.tick();
        expect(events.at(-1)).toMatchObject({ kind: 'gone', id: B, expired: true });
        expect(ctl.reviews()).toHaveLength(0);
    });

    it('an approval after the review expired is refused and the review goes away', async () => {
        const { ctl, api, advance } = setup([cs({ expires_at: T0 + 60_000 })]);
        await ctl.refresh(); await flush();
        const fp = ctl.reviews()[0].fingerprint;
        advance(120_000);
        expect(await ctl.decide(A, 'approve', fp)).toEqual({ ok: false, code: 'NOT_AWAITING' });
        expect(api.claim).not.toHaveBeenCalled();
        expect(ctl.reviews()).toHaveLength(0);
    });

    it('dispose hands back a claim still held after a failed hand-back, and stops everything', async () => {
        const { ctl, api, apply } = setup();
        apply.mockResolvedValueOnce({ ok: false, status: 409 });
        api.release.mockRejectedValueOnce({ status: 0 });
        await ctl.refresh(); await flush();
        await ctl.decide(A, 'approve', ctl.reviews()[0].fingerprint); await flush();
        expect(ctl.reviews()[0].replanned).toBe(true);
        // still ours: the next Apply does not claim again
        ctl.dispose();
        expect(api.release).toHaveBeenCalledTimes(2);
        expect(ctl.reviews()).toHaveLength(0);
    });
});

describe('structure: the cloud apply is reachable only from the approval click', () => {
    const strip = (src: string) => src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');
    it('`deps.apply` is called once, inside runApply; runApply is started only by decide(approve); the host names batch.apply once', () => {
        const ctl = strip(readFileSync(join(__dirname, 'cloudReviews.ts'), 'utf8'));
        expect(ctl.match(/this\.d\.apply\(/g)).toHaveLength(1);
        expect(ctl.indexOf('this.d.apply(')).toBeGreaterThan(ctl.indexOf('private async runApply('));
        expect(ctl.match(/this\.runApply\(/g)).toHaveLength(1);
        expect(ctl.indexOf('this.runApply(')).toBeGreaterThan(ctl.indexOf('async decide('));
        expect(ctl.indexOf('this.runApply(')).toBeLessThan(ctl.indexOf('private async reject('));
        const host = strip(readFileSync(join(__dirname, '../../components/mcp/CloudReviewHost.tsx'), 'utf8'));
        expect(host.match(/batch\.apply/g)).toHaveLength(1);
        expect(host.match(/\.decide\(/g)).toHaveLength(1); // only the review window's onDecide
    });
});

describe('helpers', () => {
    it('cloudCode and cloudOutcomeOf', () => {
        expect(cloudCode(A)).toBe('3F2A');
        expect(cloudOutcomeOf(null)).toBeNull();
        const o = cloudOutcomeOf({
            counts: { a: 1, b: 'x' }, ref_map: { channels: { r: 'id', bad: 5 }, x: 'nope' }, warnings: ['w', 3], steps: { rules: 'failed', evil: { x: 1 } },
            done: ['k1', 2, 'k'.repeat(121)], failed: [{ key: 'k2', code: 'NOT_FOUND', message: 'm' }, { nope: 1 }, { key: 'k3', code: 'lower case' }, { key: 'k4', code: 'E' }],
        });
        // done / failed read exactly as main's validateApplyOutcome reads them (keys <= 120, codes /^[A-Z0-9_]{2,40}$/)
        expect(o).toEqual({ counts: { a: 1 }, ref_map: { channels: { r: 'id' } }, warnings: ['w'], steps: { rules: 'failed' }, done: ['k1'], failed: [{ key: 'k2', code: 'NOT_FOUND', message: 'm' }] });
    });
});
