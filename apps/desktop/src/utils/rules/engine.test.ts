import { describe, it, expect, beforeAll } from 'vitest';
import { generateKeyPairSync, sign as nodeSign } from 'node:crypto';
import { canonicalJson, CanonicalJsonError, loadRulesEngine, RulesEngineError, type RulesEngine } from './index';
import type { RuleSetBody, RuleSetDocument, RuleVerifyInput } from '@cipherline/shared';

/** Wrapper behaviour: lazy singleton, handles, TS canonical JSON == Rust canonical JSON, and a cross-implementation Ed25519 check. */
let engine: RulesEngine;
beforeAll(async () => { engine = await loadRulesEngine(); });

function nodeKeypair() {
    const { publicKey, privateKey } = generateKeyPairSync('ed25519');
    const spki = publicKey.export({ format: 'der', type: 'spki' });
    return { privateKey, publicKeyB64: Buffer.from(spki.subarray(spki.length - 32)).toString('base64') };
}

const unsigned = (version: number, prev: string | null): RuleSetBody => ({
    schema: 'cipherline.ruleset/v1', server_id: 'srv', version, prev_hash: prev, min_engine: 1,
    signer: { user_id: 'alice', device_id: 'a1' }, created_at: 1_800_000_000,
    lists: [],
    rules: [{ id: 'r1', name: 'No scams', kind: 'keywords', params: { words: ['scam'] }, actions: [{ type: 'block' }], explanation: 'Be kind.' }],
});

describe('loadRulesEngine', () => {
    it('is a memoised singleton', async () => {
        expect(await loadRulesEngine()).toBe(engine);
        expect(loadRulesEngine()).toBe(loadRulesEngine());
    });

    it('reports its capabilities and limits', () => {
        const c = engine.capabilities();
        expect(c.engine_level).toBe(2);
        expect(c.schema).toBe('cipherline.ruleset/v1');
        expect(c.capabilities).toEqual(expect.arrayContaining(['kw@1', 'regex@1', 'link@1', 'reply@1']));
        expect(c.limits.max_rules).toBe(50);
    });
});

describe('rule-set handles', () => {
    it('evaluates, disposes, and refuses a disposed handle', () => {
        const set = engine.loadUnverified({ ...unsigned(1, null) } as never);
        expect(set.alive).toBe(true);
        expect(set.evaluate({ channel_id: 'c', now: 1 }, { text: 'a scam' }, 'pre_send').outcome).toBe('block');
        set.dispose();
        expect(set.alive).toBe(false);
        expect(() => set.evaluate({ channel_id: 'c', now: 1 }, { text: 'x' }, 'pre_send')).toThrowError(expect.objectContaining({ code: 'unknown_handle' }));
        set.dispose(); // idempotent
    });

    it('bounds the number of loaded sets', () => {
        const sets = [];
        for (let i = 0; i < 8; i++) sets.push(engine.loadUnverified(unsigned(1, null) as never));
        expect(() => engine.loadUnverified(unsigned(1, null) as never)).toThrowError(expect.objectContaining({ code: 'too_many_handles' }));
        for (const s of sets) s.dispose();
        engine.loadUnverified(unsigned(1, null) as never).dispose();
    });

    it('a hostile verdict request never throws a raw WebAssembly error', () => {
        const set = engine.loadUnverified(unsigned(1, null) as never);
        for (const text of ['', '\u0000', '\u{10FFFF}', 'x'.repeat(300_000), '‍'.repeat(50_000)]) {
            const v = set.evaluate({ channel_id: 'c', now: 1 }, { text }, 'on_receipt');
            expect(['allow', 'flag', 'hide']).toContain(v.outcome);
        }
        set.dispose();
    });
});

describe('canonical JSON: the TypeScript encoder equals the engine', () => {
    const samples: unknown[] = [
        { b: 1, a: [true, null, 'x'], c: { z: 2, y: 3 } },
        'a"b\\c\nd\u0001eé ',
        { '～': 2, '𐀀': 1, B: 1, b: 2, 1: 3 },
        [0, -1, 9007199254740991, -9007199254740991],
        { nested: { deeper: { list: [{ k: 'v' }, [], {}] } } },
        'emoji 😀 and \u0000',
    ];
    it.each(samples.map((s, i) => [i, s]))('sample %s', (_i, v) => {
        expect(canonicalJson(v)).toBe(engine.canonicalize(v));
    });

    it('both refuse floats and unsafe integers', () => {
        for (const v of [[1.5], [9007199254740992], [NaN]]) {
            expect(() => canonicalJson(v)).toThrow(CanonicalJsonError);
        }
        expect(() => engine.canonicalize([1.5])).toThrowError(expect.objectContaining({ code: 'non_canonical' }));
    });

    it('a randomised round trip agrees', () => {
        let seed = 12345;
        const rnd = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
        const pick = <T,>(a: T[]) => a[Math.floor(rnd() * a.length)];
        const gen = (d: number): unknown => {
            const t = d > 3 ? Math.floor(rnd() * 4) : Math.floor(rnd() * 6);
            if (t === 0) return Math.floor((rnd() - 0.5) * 2e6);
            if (t === 1) return pick(['', 'a', 'é', '😀', 'B', '\u0001"\\']);
            if (t === 2) return pick([true, false, null]);
            if (t === 3) return pick(['k', 'K', '𐀀', '～', '10', '9']);
            if (t === 4) return Array.from({ length: Math.floor(rnd() * 4) }, () => gen(d + 1));
            const o: Record<string, unknown> = {};
            for (let i = 0; i < Math.floor(rnd() * 4); i++) o[String(pick(['k', 'K', 'a', 'b', '𐀀', '～', '10', '9', 'é']))] = gen(d + 1);
            return o;
        };
        for (let i = 0; i < 300; i++) {
            const v = gen(0);
            expect(canonicalJson(v)).toBe(engine.canonicalize(v));
        }
    });
});

describe('signing from the desktop side (Node Ed25519) verifies in the engine (ed25519-dalek)', () => {
    it('sign signingBytes(), verify, chain to the next version, and reject an edit', () => {
        const { privateKey, publicKeyB64 } = nodeKeypair();
        const input: RuleVerifyInput = {
            expected_server_id: 'srv',
            signers: [{ user_id: 'alice', device_id: 'a1', public_key_b64: publicKeyB64, can_manage_safety: true, can_manage_automations: true }],
        };
        const signDoc = (u: RuleSetBody): RuleSetDocument =>
            ({ ...u, sig_b64: nodeSign(null, Buffer.from(engine.signingBytes(u)), privateKey).toString('base64') });

        const u1 = unsigned(1, null);
        const d1 = signDoc(u1);
        const v1 = engine.verify(d1, input);
        expect(v1.version).toBe(1);
        expect(v1.hash).toBe(engine.contentHash(u1));
        expect(engine.contentHash(d1)).toBe(v1.hash); // the signature is excluded from the chain hash

        const d2 = signDoc(unsigned(2, v1.hash));
        expect(engine.verify(d2, { ...input, cached: { version: 1, hash: v1.hash } }).version).toBe(2);
        expect(() => engine.verify(d1, { ...input, cached: { version: 2, hash: 'x' } })).toThrowError(expect.objectContaining({ code: 'rollback' }));
        expect(() => engine.verify(signDoc(unsigned(3, 'f'.repeat(64))), { ...input, cached: { version: 1, hash: v1.hash } })).toThrowError(expect.objectContaining({ code: 'chain_broken' }));

        const tampered = { ...d1, rules: [{ ...d1.rules[0], explanation: 'Be rude.' }] };
        let err: unknown;
        try { engine.verify(tampered, input); } catch (e) { err = e; }
        expect((err as RulesEngineError).code).toBe('bad_signature');

        // verify + compile in one call, then evaluate
        const set = engine.load(d1, input);
        expect(set.info.version).toBe(1);
        expect(set.evaluate({ channel_id: 'c', now: 1 }, { text: 'scam' }, 'pre_send').reason?.explanation).toBe('Be kind.');
        set.dispose();
    });

    it('custom lists: hash binding between listHash() and the compiled rule', () => {
        const entries = ['badword', 'other phrase'];
        const doc = {
            ...unsigned(1, null),
            lists: [{ id: 'l1', name: 'Mine', kind: 'keywords', source: 'client_part', content_hash: engine.listHash(entries) }],
            rules: [{ id: 'r1', kind: 'keywords', params: { lists: ['l1'] }, actions: [{ type: 'block' }] }],
        };
        const ok = engine.loadUnverified(doc as never, { l1: entries });
        expect(ok.evaluate({ channel_id: 'c', now: 1 }, { text: 'a badword!' }, 'pre_send').outcome).toBe('block');
        ok.dispose();
        const bad = engine.loadUnverified(doc as never, { l1: [...entries, 'extra'] });
        expect(bad.evaluate({ channel_id: 'c', now: 1 }, { text: 'hello' }, 'pre_send').outcome).toBe('fail_closed');
        bad.dispose();
    });
});
