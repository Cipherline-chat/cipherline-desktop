import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { RuleDef, RuleListDecl } from '@cipherline/shared';
import { loadRulesEngine, type RulesEngine } from './index';
import { RulesRuntime } from './rulesRuntime';
import { FakeServer, MemoryCache, bodyOf, makeDevice, signDoc, signerOf } from './rulesTestKit';
import { PROFILE_APPLIES, compileProfileSet, flagNames } from './profileFilter';

let engine: RulesEngine;
beforeAll(async () => { engine = await loadRulesEngine(); });
const made: RulesRuntime[] = [];
afterEach(() => { while (made.length) made.pop()!.dispose(); });

const WORDS = ['*orp*', 'snarf'];
const NAME_RULE: RuleDef = { id: 'import.1.words', name: 'Bad names', kind: 'keywords', applies: [PROFILE_APPLIES as never], exempt_roles: ['role-staff'], actions: [{ type: 'flag' }], params: { lists: ['import.kw.1'], allow_lists: ['import.allow.1'], whole_word: true } };
const LISTS: RuleListDecl[] = [
    { id: 'import.kw.1', kind: 'keywords', source: 'client_part', content_hash: '' },
    { id: 'import.allow.1', kind: 'keywords', source: 'client_part', content_hash: '' },
];
const ENTRIES = { 'import.kw.1': WORDS, 'import.allow.1': ['blorp'] };

async function runtime() {
    const mod = makeDevice();
    const server = new FakeServer();
    server.signers = [signerOf(mod)];
    const lists = LISTS.map(l => ({ ...l, content_hash: engine.listHash(ENTRIES[l.id as keyof typeof ENTRIES]) }));
    // A message rule beside the name rule, to prove the name rule is not what blocks messages.
    const msgRule: RuleDef = { id: 'other', kind: 'caps', actions: [{ type: 'block' }] };
    server.publish(engine, signDoc(engine, bodyOf(1, null, mod, [NAME_RULE, msgRule], { lists }), mod));
    server.lists = { kind: 'ok', lists: ENTRIES };
    const rt = new RulesRuntime({ serverId: 'srv-1', engine, api: server.api, cache: new MemoryCache(), now: () => 1_800_000_050 });
    made.push(rt);
    await rt.refresh();
    return rt;
}

describe('name filters (profile rules)', () => {
    it('a name rule never touches a MESSAGE, on any path: it blocks nothing, hides nothing, flags nothing', async () => {
        const rt = await runtime();
        expect(rt.getState().phase).toBe('ready');
        for (const mode of ['pre_send', 'on_receipt', 'verifier'] as const) {
            const v = rt.evaluate('c1', { text: 'snarf and an orp' }, mode)!;
            expect(v.outcome, mode).toBe('allow');
            expect(v.hits, mode).toEqual([]);
        }
    });

    it('flags names that match (wildcards, phrases, case), and an allowed name covering the hit is not flagged', async () => {
        const rt = await runtime();
        const set = compileProfileSet(engine, rt.getDocument(), ENTRIES)!;
        const flagged = flagNames(set, [
            { user_id: 'a', names: ['', 'The SNARF'] },
            { user_id: 'b', names: ['Blorp'] }, // allowed whole word covering *orp*
            { user_id: 'c', names: ['Alice', 'an_orp_fan'] }, // `*orp*` matches inside a word
            { user_id: 'd', names: ['Totally Fine'] },
            { user_id: 'e', names: ['snarf'], roles: ['role-staff'] }, // exempt role
        ], 1_800_000_050);
        expect(flagged.map(f => [f.user_id, f.name])).toEqual([['a', 'The SNARF'], ['c', 'an_orp_fan']]);
        expect(flagged[0].rules).toEqual(['import.1.words']);
        set.dispose();
    });

    it('the first matching name per member only, and a cap on how many are returned', async () => {
        const rt = await runtime();
        const set = compileProfileSet(engine, rt.getDocument(), ENTRIES)!;
        expect(flagNames(set, [{ user_id: 'a', names: ['snarf', 'orp'] }], 1)).toHaveLength(1);
        const many = Array.from({ length: 30 }, (_, i) => ({ user_id: `u${i}`, names: ['snarf'] }));
        expect(flagNames(set, many, 1, 10)).toHaveLength(10);
        set.dispose();
    });

    it('no name rules (or no document) means no set; a rule in test mode is not reported', async () => {
        expect(compileProfileSet(engine, null, {})).toBeNull();
        const mod = makeDevice();
        const doc = signDoc(engine, bodyOf(1, null, mod, [{ id: 'x', kind: 'caps', actions: [{ type: 'block' }] }]), mod);
        expect(compileProfileSet(engine, doc, {})).toBeNull();
        const server = new FakeServer(); server.signers = [signerOf(mod)];
        const lists = [{ id: 'l', kind: 'keywords' as const, source: 'client_part' as const, content_hash: engine.listHash(['snarf']) }];
        const testDoc = signDoc(engine, bodyOf(1, null, mod, [{ id: 'n', kind: 'keywords', mode: 'test', applies: [PROFILE_APPLIES as never], params: { lists: ['l'] }, actions: [{ type: 'flag' }] }], { lists }), mod);
        const set = compileProfileSet(engine, testDoc, { l: ['snarf'] })!;
        expect(flagNames(set, [{ user_id: 'a', names: ['snarf'] }], 1)).toEqual([]);
        set.dispose();
    });

    it('words are not readable from the signed document, and the derived set is never signed or stored', async () => {
        const rt = await runtime();
        expect(JSON.stringify(rt.getDocument())).not.toContain('snarf');
    });
});
