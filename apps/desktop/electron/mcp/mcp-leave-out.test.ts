// @vitest-environment node
/**
 * "Leave this out" in the main process (docs/plans/mod-phase5c-mcp.md): the IPC argument, the approval that carries the selection to the apply, its own
 * idempotency key, a re-plan that starts over, and the group list pinned to the renderer's.
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';
import { ChangeSetManager, type ApplyResult, type ChangeSetDeps, type ChangeSet } from './mcp-changesets';
import { LEAVE_OUT_GROUPS, argLeaveOut } from './mcp-ipc-args';

const S1 = '11111111-1111-4111-8111-111111111111';
const SESSION = { id: 1, client: 'Claude Desktop', code: 'K7Q2' };
const OUTCOME = { title: 'T', counts: { new_channels: 1 }, ref_map: { channels: { 'c:a': S1 } }, warnings: [], steps: { rules: 'none', cards_done: 0, cards_failed: 0, lockdown: 'none' }, server_id: S1 } as const;

describe('argLeaveOut (the IPC argument)', () => {
    it('absent or null means nothing left out; a list of known groups passes through in order', () => {
        expect(argLeaveOut(undefined)).toEqual([]);
        expect(argLeaveOut(null)).toEqual([]);
        expect(argLeaveOut([])).toEqual([]);
        expect(argLeaveOut(['lockdown', 'structure'])).toEqual(['lockdown', 'structure']);
        expect(argLeaveOut([...LEAVE_OUT_GROUPS])).toEqual([...LEAVE_OUT_GROUPS]);
    });
    it('refuses everything else instead of coercing it', () => {
        for (const bad of ['structure', {}, 7, true, [1], ['everything'], ['structure', 'structure'], [...LEAVE_OUT_GROUPS, 'structure'], [null], ['STRUCTURE'], [['structure']]]) expect(argLeaveOut(bad), JSON.stringify(bad)).toBeNull();
    });
});

describe('the group list is the renderer\'s list', () => {
    it('LEAVE_OUT_GROUPS equals BATCH_GROUPS in src/utils/mcpAssistant/batch.ts (read from source: electron cannot import src)', () => {
        const src = readFileSync(join(__dirname, '../../src/utils/mcpAssistant/batch.ts'), 'utf8');
        const m = /export const BATCH_GROUPS = \[([^\]]+)\] as const/.exec(src);
        expect(m).not.toBeNull();
        const ids = m![1].split(',').map((x) => x.trim().replace(/'/g, '')).filter(Boolean);
        expect(ids).toEqual([...LEAVE_OUT_GROUPS]);
    });
});

describe('decide() with a selection', () => {
    let t: number; let planSeq: number; let applied: Array<{ key: string; leave_out: string[] }>; let applyResult: () => ApplyResult; let mgr: ChangeSetManager;
    beforeEach(() => {
        t = 1_800_000_000_000; planSeq = 0; applied = [];
        applyResult = () => ({ ok: true, outcome: { ...OUTCOME } as never });
        const deps: ChangeSetDeps = {
            now: () => t, assertWritable: async () => undefined,
            plan: async () => ({ ok: true, payload: { can_apply: true, problems: [], plan_fingerprint: `fp-${++planSeq}` } }),
            apply: async (cs: ChangeSet, key: string) => { applied.push({ key, leave_out: [...cs.leave_out] }); return applyResult(); },
            onReviews: () => undefined,
        };
        mgr = new ChangeSetManager(deps);
    });
    const settle = () => new Promise((r) => setTimeout(r, 0));
    async function park(newServer = false) {
        const { cs } = await mgr.add(SESSION, newServer ? { server_id: null, new_server: true } : { server_id: S1, new_server: false }, { key: 'k', tool: 'upsert_channel', args: { name: 'a' } });
        const waiting = mgr.request(SESSION, cs.id, null, 30_000);
        await settle();
        return { cs, waiting, review: cs.review! };
    }

    it('nothing left out: exactly the old key and an empty selection', async () => {
        const { cs, review } = await park();
        expect(await mgr.decide(cs.id, 'approve', review.fingerprint, null)).toEqual({ ok: true });
        await settle();
        expect(applied).toEqual([{ key: `cs-${cs.id}.1`, leave_out: [] }]);
    });

    it('a selection reaches the apply, with its own valid idempotency key (a different selection is a different request)', async () => {
        const { cs, review } = await park();
        expect(await mgr.decide(cs.id, 'approve', review.fingerprint, null, ['structure', 'lockdown'])).toEqual({ ok: true });
        await settle();
        expect(applied[0].leave_out).toEqual(['structure', 'lockdown']);
        expect(applied[0].key).toMatch(/^cs-[0-9a-f-]{36}\.1\.lo-[0-9a-f]{8}$/);
        expect(/^[A-Za-z0-9_.:-]{8,64}$/.test(applied[0].key)).toBe(true);
        const other = await park();
        await mgr.decide(other.cs.id, 'approve', other.review.fingerprint, null, ['structure']);
        await settle();
        const sameIdKeyForOther = `cs-${other.cs.id}.1`;
        expect(applied[1].key.startsWith(sameIdKeyForOther)).toBe(true);
        expect(applied[1].key).not.toBe(sameIdKeyForOther);
    });

    it('the key does not depend on the order the groups were listed in', async () => {
        const a = await park(); await mgr.decide(a.cs.id, 'approve', a.review.fingerprint, null, ['structure', 'filters']);
        await settle();
        const b = await park(); await mgr.decide(b.cs.id, 'approve', b.review.fingerprint, null, ['filters', 'structure']);
        await settle();
        expect(applied[0].key.split('.lo-')[1]).toBe(applied[1].key.split('.lo-')[1]);
    });

    it('an unknown or repeated group, or any selection on a new server, is refused and applies nothing (the review stays waiting)', async () => {
        const { cs, review } = await park();
        expect((await mgr.decide(cs.id, 'approve', review.fingerprint, null, ['everything'])).code).toBe('BAD_SELECTION');
        expect((await mgr.decide(cs.id, 'approve', review.fingerprint, null, ['structure', 'structure'])).code).toBe('BAD_SELECTION');
        expect(applied).toHaveLength(0);
        expect((await mgr.decide(cs.id, 'approve', review.fingerprint, null)).ok).toBe(true);
        const ns = await park(true);
        expect((await mgr.decide(ns.cs.id, 'approve', ns.review.fingerprint, null, ['structure'])).code).toBe('BAD_SELECTION');
    });

    it('a stale fingerprint is still refused first, whatever the selection', async () => {
        const { cs } = await park();
        expect((await mgr.decide(cs.id, 'approve', '0'.repeat(64), null, ['structure'])).code).toBe('STALE_REVIEW');
        expect(applied).toHaveLength(0);
    });

    it('a reject carries no selection into anything', async () => {
        const { cs, review } = await park();
        expect((await mgr.decide(cs.id, 'reject', review.fingerprint, 'no', ['structure'])).ok).toBe(true);
        expect(applied).toHaveLength(0);
        expect(cs.leave_out).toEqual([]);
    });

    it('a conflict re-plan starts the choice over: the new review is applied only for what the person picks on it', async () => {
        let n = 0;
        applyResult = () => (n++ === 0 ? { ok: false, conflict: true } : { ok: true, outcome: { ...OUTCOME } as never });
        const { cs, review } = await park();
        await mgr.decide(cs.id, 'approve', review.fingerprint, null, ['structure']);
        await settle(); await settle();
        expect(cs.status).toBe('awaiting_approval');
        expect(cs.leave_out).toEqual([]);
        await mgr.decide(cs.id, 'approve', cs.review!.fingerprint, null);
        await settle();
        expect(applied[1].leave_out).toEqual([]);
        expect(applied[1].key).toBe(`cs-${cs.id}.2`);
    });
});
