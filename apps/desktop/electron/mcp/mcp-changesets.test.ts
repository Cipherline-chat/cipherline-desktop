// @vitest-environment node
/**
 * The change-set state machine on its own (fake clock, fake plan / apply): drafting rules, the approval gate, fingerprints, conflict re-plan,
 * expiry, limits, idempotency keys and what an outcome may contain.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import {
    ChangeSetManager, LIMITS, TOOL_AREA, draftHash, reviewFingerprint, validateApplyOutcome, validatePlanPayload,
    type Area, type ApplyResult, type ChangeSetDeps, type PlanResult, type Review,
} from './mcp-changesets';
import { ToolError } from './mcp-ops';

const S1 = '11111111-1111-4111-8111-111111111111';
const SESSION = { id: 1, client: 'Claude Desktop', code: 'K7Q2' };
const OTHER = { id: 2, client: 'Other', code: 'ZZZZ' };

let t: number;
let planSeq: number;
let planResult: () => PlanResult;
let applyResult: (key: string) => ApplyResult | Promise<ApplyResult>;
let writable: (sid: string, areas: readonly Area[], fresh: boolean) => void;
let applies: Array<{ key: string; items: number }>;
let publishes: Review[][];
let mgr: ChangeSetManager;

const okPlan = (extra: Record<string, unknown> = {}): PlanResult => ({ ok: true, payload: { can_apply: true, problems: [], plan_fingerprint: `fp-${++planSeq}`, ...extra } });
const OUTCOME = { title: 'T', counts: { new_channels: 1 }, ref_map: { channels: { 'c:a': S1 } }, warnings: [], steps: { rules: 'none', cards_done: 0, cards_failed: 0, lockdown: 'none' }, server_id: S1 } as const;

beforeEach(() => {
    t = 1_800_000_000_000; planSeq = 0; applies = []; publishes = [];
    planResult = () => okPlan();
    applyResult = () => ({ ok: true, outcome: { ...OUTCOME } as never });
    writable = () => undefined;
    const deps: ChangeSetDeps = {
        now: () => t,
        assertWritable: async (sid, areas, fresh) => { writable(sid, areas, fresh); },
        plan: async () => planResult(),
        apply: async (cs, key) => { applies.push({ key, items: cs.items.length }); return applyResult(key); },
        onReviews: (r) => { publishes.push(r); },
    };
    mgr = new ChangeSetManager(deps);
});

const add = (tool: 'upsert_channel' | 'set_safety' | 'set_custom_list' | 'start_lockdown' = 'upsert_channel', key = 'channel:c:a', args: Record<string, unknown> = { name: 'a' }, s = SESSION, rid?: string) =>
    mgr.add(s, { server_id: S1, new_server: false }, { key, tool, args }, rid);
const settle = () => new Promise((r) => setTimeout(r, 0));

describe('drafting', () => {
    it('adds items to ONE draft per target; the same key replaces, a new key adds; nothing is planned or applied', async () => {
        const a = await add('upsert_channel', 'channel:c:a', { name: 'a' });
        const b = await add('upsert_channel', 'channel:c:b', { name: 'b' });
        const c = await add('upsert_channel', 'channel:c:a', { name: 'a2' });
        expect(a.cs.id).toBe(b.cs.id);
        expect(c.cs.items).toHaveLength(2);
        expect(c.cs.items.find((i) => i.key === 'channel:c:a')!.args.name).toBe('a2');
        expect(c.cs.status).toBe('draft');
        expect(applies).toHaveLength(0);
        expect(publishes).toHaveLength(0);
    });

    it('a repeated request_id for the same change is a no-op (assistants retry)', async () => {
        await add('upsert_channel', 'channel:c:a', { name: 'a' }, SESSION, 'r1');
        const again = await add('upsert_channel', 'channel:c:a', { name: 'CHANGED' }, SESSION, 'r1');
        expect(again.deduped).toBe(true);
        expect(again.cs.items[0].args.name).toBe('a');
    });

    it('drafts are per connection and a connection cannot see or touch another\'s change set', async () => {
        const a = await add();
        const b = await add('upsert_channel', 'channel:c:a', { name: 'a' }, OTHER);
        expect(a.cs.id).not.toBe(b.cs.id);
        expect(() => mgr.owned(OTHER.id, a.cs.id)).toThrow(/No such change set/);
        await expect(mgr.request(OTHER, a.cs.id, null, 0)).rejects.toThrow(/No such change set/);
        expect(() => mgr.discard(OTHER.id, a.cs.id)).toThrow(ToolError);
    });

    it('checks the server is writable (grant, "no AI changes", permission) at the draft, with the cached grant', async () => {
        writable = vi.fn(() => { throw new ToolError('AI_CHANGES_BLOCKED', 'blocked'); });
        await expect(add()).rejects.toMatchObject({ code: 'AI_CHANGES_BLOCKED' });
        expect(writable).toHaveBeenCalledWith(S1, [TOOL_AREA.upsert_channel], false);
        expect(mgr.size).toBe(0);
    });

    it('limits: 300 changes per set, and a clear error rather than a silent drop', async () => {
        for (let i = 0; i < LIMITS.maxItems; i++) await add('upsert_channel', `channel:c:${i}`, { name: `n${i}` });
        await expect(add('upsert_channel', 'channel:c:extra', { name: 'x' })).rejects.toMatchObject({ code: 'CHANGE_SET_LIMIT' });
        await add('upsert_channel', 'channel:c:5', { name: 'replace is still allowed at the cap' });
    });

    it('a new-server draft is its own target', async () => {
        const a = await add();
        const n = await mgr.add(SESSION, { server_id: null, new_server: true }, { key: 'new_server', tool: 'upsert_channel' as never, args: {} });
        expect(n.cs.id).not.toBe(a.cs.id);
        expect(n.cs.new_server).toBe(true);
    });
});

describe('request_approval: the dry run, the review, the wait', () => {
    it('plans, parks the draft as awaiting_approval and publishes ONE review; nothing is applied; the draft is then locked', async () => {
        const { cs } = await add();
        const waiting = mgr.request(SESSION, cs.id, 'please', 50);
        await settle();
        expect(cs.status).toBe('awaiting_approval');
        expect(publishes.at(-1)).toHaveLength(1);
        const r = publishes.at(-1)![0];
        expect(r).toMatchObject({ change_set_id: cs.id, client: 'Claude Desktop', code: 'K7Q2', note: 'please', seq: 1, replanned: false });
        expect(r.fingerprint).toBe(reviewFingerprint(cs.id, cs.items, 'fp-1', 1));
        expect(applies).toHaveLength(0);
        await expect(add('upsert_channel', 'channel:c:z', { name: 'z' })).rejects.toMatchObject({ code: 'CHANGE_SET_LOCKED' });
        expect((await waiting).snapshot.status).toBe('awaiting_approval'); // wait timed out: still waiting for the human
        expect(applies).toHaveLength(0);
    });

    it('an empty draft, a failing dry run and a plan with problems all leave the draft EDITABLE and publish no review', async () => {
        const { cs } = await add();
        planResult = () => ({ ok: false, error: new ToolError('UNAVAILABLE', 'down') });
        await expect(mgr.request(SESSION, cs.id, null, 0)).rejects.toMatchObject({ code: 'UNAVAILABLE' });
        expect(cs.status).toBe('draft');
        planResult = () => okPlan({ problems: ['The channel name is too long.'] });
        await expect(mgr.request(SESSION, cs.id, null, 0)).rejects.toMatchObject({ code: 'INVALID', problems: ['The channel name is too long.'] });
        await expect(mgr.request(SESSION, cs.id, null, 0)).rejects.toThrow(/1 problem\)/); // the message never quotes the problems themselves
        planResult = () => ({ ok: true, payload: { can_apply: false, problems: [], plan_fingerprint: 'x' } });
        await expect(mgr.request(SESSION, cs.id, null, 0)).rejects.toMatchObject({ code: 'INVALID' });
        expect(cs.status).toBe('draft');
        expect(publishes.flat()).toHaveLength(0);
        await add('upsert_channel', 'channel:c:fixed', { name: 'fixed' }); // still editable
        const emptyId = mgr.discard(SESSION.id, cs.id).id; // discard works on a draft
        await expect(mgr.request(SESSION, emptyId, null, 0)).resolves.toMatchObject({ snapshot: { status: 'discarded' } });
    });

    it('rejects a malformed dry-run answer (the renderer is not trusted)', async () => {
        const { cs } = await add();
        planResult = () => ({ ok: true, payload: { can_apply: 'yes', problems: [] } as never });
        await expect(mgr.request(SESSION, cs.id, null, 0)).rejects.toMatchObject({ code: 'UNAVAILABLE' });
        planResult = () => ({ ok: true, payload: { can_apply: true, problems: [], plan_fingerprint: 'x'.repeat(200) } as never });
        await expect(mgr.request(SESSION, cs.id, null, 0)).rejects.toMatchObject({ code: 'UNAVAILABLE' });
        expect(validatePlanPayload({ can_apply: true, problems: [], filler: 'x'.repeat(LIMITS.maxBytes) })).toBeNull();
    });

    it('limits: 3 waiting reviews per connection, 6 approval requests a minute', async () => {
        const ids: string[] = [];
        for (let i = 0; i < 4; i++) {
            const c = await mgr.add(SESSION, { server_id: `${S1.slice(0, -1)}${i}`, new_server: false }, { key: 'k', tool: 'upsert_channel', args: {} });
            ids.push(c.cs.id);
        }
        for (let i = 0; i < 3; i++) await mgr.request(SESSION, ids[i], null, 0);
        await expect(mgr.request(SESSION, ids[3], null, 0)).rejects.toMatchObject({ code: 'CHANGE_SET_LIMIT' });
        // the minute budget
        for (const id of ids.slice(0, 3)) mgr.discard(SESSION.id, id);
        mgr.discard(SESSION.id, ids[3]);
        const fresh: string[] = [];
        for (let i = 0; i < LIMITS.requestsPerMinute; i++) { fresh.push((await mgr.add(SESSION, { server_id: `${S1.slice(0, -2)}0${i}`, new_server: false }, { key: 'k', tool: 'upsert_channel', args: {} })).cs.id); }
        let used = 3;
        for (const id of fresh) { try { await mgr.request(SESSION, id, null, 0); used++; mgr.discard(SESSION.id, id); } catch (e) { expect((e as ToolError).code).toBe('RATE_LIMITED'); break; } }
        expect(used).toBeLessThanOrEqual(LIMITS.requestsPerMinute);
    });
});

describe('the approval gate', () => {
    async function park() {
        const { cs } = await add();
        const waiting = mgr.request(SESSION, cs.id, null, 30_000);
        await settle();
        return { cs, waiting, review: cs.review! };
    }

    it('approve with the review\'s fingerprint applies once with the idempotency key; the waiting call returns the outcome', async () => {
        const { cs, waiting, review } = await park();
        expect(await mgr.decide(cs.id, 'approve', review.fingerprint, null)).toEqual({ ok: true });
        const out = (await waiting).snapshot;
        expect(out.status).toBe('applied');
        expect(out.outcome).toMatchObject({ counts: { new_channels: 1 } });
        expect(applies).toEqual([{ key: `cs-${cs.id}.1`, items: 1 }]);
        expect(publishes.at(-1)).toEqual([]); // the review is gone
        expect(/^[A-Za-z0-9_.:-]{8,64}$/.test(applies[0].key)).toBe(true); // a valid API Idempotency-Key
    });

    it('a stale, wrong or malformed fingerprint is refused and applies nothing; so is a second approval', async () => {
        const { cs, review } = await park();
        for (const fp of ['0'.repeat(64), 'f'.repeat(64), '', review.fingerprint.toUpperCase().replace(/[A-F]/g, 'a')]) {
            if (fp === review.fingerprint) continue;
            expect((await mgr.decide(cs.id, 'approve', fp, null)).code).toBe('STALE_REVIEW');
        }
        expect(applies).toHaveLength(0);
        expect((await mgr.decide(cs.id, 'approve', review.fingerprint, null)).ok).toBe(true);
        expect((await mgr.decide(cs.id, 'approve', review.fingerprint, null)).code).toBe('NOT_AWAITING');
        await settle();
        expect(applies).toHaveLength(1);
    });

    it('an unknown id, a draft that was never requested and a finished change set cannot be approved', async () => {
        expect((await mgr.decide('00000000-0000-4000-8000-000000000000', 'approve', 'a'.repeat(64), null)).code).toBe('UNKNOWN');
        const { cs } = await add();
        expect((await mgr.decide(cs.id, 'approve', 'a'.repeat(64), null)).code).toBe('NOT_AWAITING');
        expect(applies).toHaveLength(0);
    });

    it('reject applies nothing, keeps the user\'s reason (capped) and is final', async () => {
        const { cs, waiting, review } = await park();
        await mgr.decide(cs.id, 'reject', review.fingerprint, 'x'.repeat(500));
        const out = (await waiting).snapshot;
        expect(out.status).toBe('rejected');
        expect(out.reason).toHaveLength(300);
        expect((await mgr.decide(cs.id, 'approve', review.fingerprint, null)).code).toBe('NOT_AWAITING');
        expect(applies).toHaveLength(0);
    });

    it('"no AI changes" turned on DURING the review refuses the approval at the click (checked fresh) and applies nothing', async () => {
        const { cs, waiting, review } = await park();
        writable = (_s, _a, fresh) => { expect(fresh).toBe(true); throw new ToolError('AI_CHANGES_BLOCKED', 'The user has blocked AI changes on this server.'); };
        await mgr.decide(cs.id, 'approve', review.fingerprint, null);
        const out = (await waiting).snapshot;
        expect(out).toMatchObject({ status: 'failed', error: { code: 'AI_CHANGES_BLOCKED' } });
        expect(applies).toHaveLength(0);
    });

    it('expires after 10 minutes: the waiting call returns "expired" and a late approval is refused', async () => {
        const { cs, waiting, review } = await park();
        t += LIMITS.expiryMs + 1000;
        mgr.expireDue();
        expect((await waiting).snapshot.status).toBe('expired');
        expect((await mgr.decide(cs.id, 'approve', review.fingerprint, null)).code).toBe('NOT_AWAITING');
        expect(applies).toHaveLength(0);
        expect(publishes.at(-1)).toEqual([]);
    });

    it('a late approval at the exact expiry instant is refused even if the sweep has not run yet', async () => {
        const { cs, review } = await park();
        t += LIMITS.expiryMs;
        expect((await mgr.decide(cs.id, 'approve', review.fingerprint, null)).code).toBe('NOT_AWAITING');
        expect(applies).toHaveLength(0);
    });
});

describe('conflict (409): re-plan, show the new list, keep waiting', () => {
    it('re-plans with a NEW fingerprint and a new idempotency key, republishes the review flagged replanned, and the old approval no longer works', async () => {
        const { cs } = await add();
        const waiting = mgr.request(SESSION, cs.id, null, 30_000);
        await settle();
        const first = cs.review!;
        let n = 0;
        applyResult = () => (n++ === 0 ? { ok: false, conflict: true } : { ok: true, outcome: { ...OUTCOME } as never });
        await mgr.decide(cs.id, 'approve', first.fingerprint, null);
        await settle(); await settle();
        expect(cs.status).toBe('awaiting_approval');
        const second = cs.review!;
        expect(second.seq).toBe(2);
        expect(second.replanned).toBe(true);
        expect(second.fingerprint).not.toBe(first.fingerprint);
        expect(publishes.at(-1)![0].fingerprint).toBe(second.fingerprint);
        expect((await mgr.decide(cs.id, 'approve', first.fingerprint, null)).code).toBe('STALE_REVIEW'); // the human never approves a list they did not see
        expect(applies).toHaveLength(1);
        await mgr.decide(cs.id, 'approve', second.fingerprint, null);
        const out = (await waiting).snapshot;
        expect(out).toMatchObject({ status: 'applied', replanned: true });
        expect(applies.map((a) => a.key)).toEqual([`cs-${cs.id}.1`, `cs-${cs.id}.2`]); // a different plan is a different request
    });

    it('if the re-plan finds the change set can no longer be applied, it fails (nothing applied) instead of looping', async () => {
        const { cs } = await add();
        const waiting = mgr.request(SESSION, cs.id, null, 30_000);
        await settle();
        applyResult = () => ({ ok: false, conflict: true });
        planResult = () => okPlan({ problems: ['The channel was deleted.'] });
        await mgr.decide(cs.id, 'approve', cs.review!.fingerprint, null);
        const out = (await waiting).snapshot;
        expect(out.status).toBe('failed');
        expect(out.error?.code).toBe('CONFLICT');
        expect(applies).toHaveLength(1);
    });
});

describe('apply outcomes', () => {
    it('a failed apply reports the code; a thrown / unknown result is reported as an UNKNOWN_OUTCOME so the assistant does not blindly retry', async () => {
        const { cs } = await add();
        const waiting = mgr.request(SESSION, cs.id, null, 30_000);
        await settle();
        applyResult = () => ({ ok: false, code: 'FORBIDDEN', message: 'no' });
        await mgr.decide(cs.id, 'approve', cs.review!.fingerprint, null);
        expect((await waiting).snapshot).toMatchObject({ status: 'failed', error: { code: 'FORBIDDEN' } });
        const b = await mgr.add(SESSION, { server_id: S1, new_server: false }, { key: 'x', tool: 'upsert_channel', args: {} });
        const w2 = mgr.request(SESSION, b.cs.id, null, 30_000);
        await settle();
        applyResult = () => { throw new Error('boom'); };
        await mgr.decide(b.cs.id, 'approve', b.cs.review!.fingerprint, null);
        expect((await w2).snapshot).toMatchObject({ status: 'failed', error: { code: 'UNKNOWN_OUTCOME' } });
    });

    it('validateApplyOutcome keeps only well-formed fields (ids, counts, bounded strings) and drops the rest', () => {
        const o = validateApplyOutcome({
            title: 'x'.repeat(500), counts: { new_channels: 2, 'bad key!': 3, evil: 'NaN' }, ref_map: { channels: { 'c:a': S1, 'c:b': 'not-an-id' }, 'Bad Group': { a: S1 } },
            warnings: ['w', 7, 'y'.repeat(900)], steps: { rules: 'sideways', cards_done: 9999 }, server_id: 'nope', token: 'eyJ',
        })!;
        expect(o.title).toHaveLength(120);
        expect(o.counts).toEqual({ new_channels: 2 });
        expect(o.ref_map).toEqual({ channels: { 'c:a': S1 } });
        expect(o.warnings.map((w) => w.length)).toEqual([1, 300]);
        expect(o.steps).toEqual({ rules: 'none', cards_done: 1000, cards_failed: 0, lockdown: 'none' });
        expect(o.server_id).toBeNull();
        expect(JSON.stringify(o)).not.toContain('eyJ');
        expect(validateApplyOutcome('nope')).toBeNull();
    });
});

describe('lifecycle', () => {
    it('a connection that goes away takes its drafts and unanswered reviews with it (the review disappears); an apply already in flight finishes', async () => {
        const { cs } = await add();
        const w = mgr.request(SESSION, cs.id, null, 10);
        await settle();
        expect(mgr.reviews()).toHaveLength(1);
        mgr.sessionClosed(SESSION.id);
        await w;
        expect(mgr.reviews()).toHaveLength(0);
        expect(mgr.size).toBe(0);
        expect((await mgr.decide(cs.id, 'approve', 'a'.repeat(64), null)).code).toBe('UNKNOWN');
    });

    it('the kill switch / sign-out drops every draft and waiting review', async () => {
        const a = await add();
        const b = await add('upsert_channel', 'channel:c:a', { name: 'a' }, OTHER);
        void mgr.request(SESSION, a.cs.id, null, 0);
        await settle();
        mgr.dropAll();
        expect(mgr.size).toBe(0);
        expect(b.cs.status).toBe('discarded');
        expect(publishes.at(-1)).toEqual([]);
    });

    it('discard is refused while applying', async () => {
        const { cs } = await add();
        void mgr.request(SESSION, cs.id, null, 0);
        await settle();
        let release!: () => void;
        applyResult = () => new Promise<ApplyResult>((res) => { release = () => res({ ok: true, outcome: { ...OUTCOME } as never }); });
        await mgr.decide(cs.id, 'approve', cs.review!.fingerprint, null);
        expect(() => mgr.discard(SESSION.id, cs.id)).toThrow(/being applied/);
        release();
        await settle();
        expect(cs.status).toBe('applied');
    });
});

describe('what the assistant can learn', () => {
    it('the snapshot never contains custom list entries, only a count; and the draft hash covers the items', async () => {
        const { cs } = await add('set_custom_list', 'custom_list', { entries: ['zebrafish-secret', 'other-secret'], mode: 'add' });
        const snap = mgr.snapshot(cs);
        expect(JSON.stringify(snap)).not.toContain('secret');
        expect(snap.custom_list_entries).toBe(2);
        expect(draftHash(cs.items)).toMatch(/^[0-9a-f]{64}$/);
        const h1 = draftHash(cs.items);
        await add('set_custom_list', 'custom_list', { entries: ['changed'], mode: 'add' });
        expect(draftHash(cs.items)).not.toBe(h1);
    });
});
