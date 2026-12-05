import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { sign as nodeSign } from 'node:crypto';
import type { RuleDef, RuleListDecl } from '@cipherline/shared';
import { loadRulesEngine, type RulesEngine } from './index';
import { RulesRuntime } from './rulesRuntime';
import { buildRules, emptyPresetState, stateFromDocument, type PresetState } from './rulePresets';
import { publishRuleSet, type PublishIo } from './rulesPublish';
import { listsObjectHash, type PolicyCrypto } from './policyLists';
import { FakeServer, MemoryCache, SERVER, makeDevice, signerOf } from './rulesTestKit';

/**
 * Lists the Rules screen does not manage (the Discord server import writes some: word lists, an allow list, patterns) must survive ANY later
 * save from any screen, and be enforced by a real verifying runtime. Before this, a re-save re-encrypted only the custom and slur lists and the
 * imported lists lost their words while their rules stayed: every member's engine then refused the rules ("list missing") and posting stopped.
 */
let engine: RulesEngine;
beforeAll(async () => { engine = await loadRulesEngine(); });
const made: RulesRuntime[] = [];
afterEach(() => { while (made.length) made.pop()!.dispose(); });

const RULE: RuleDef = { id: 'import.1.words', name: 'Imported', category: 'protect', kind: 'keywords', actions: [{ type: 'block' }], params: { lists: ['import.kw.1'], allow_lists: ['import.allow.1'], whole_word: true } };
const LISTS: RuleListDecl[] = [
    { id: 'import.kw.1', name: 'Imported words', kind: 'keywords', source: 'client_part' },
    { id: 'import.allow.1', name: 'Imported exceptions', kind: 'keywords', source: 'client_part' },
];
const ENTRIES = { 'import.kw.1': ['*orp*'], 'import.allow.1': ['blorp'] };

function world() {
    const mod = makeDevice('mod1', 'dev1');
    const server = new FakeServer();
    server.signers = [signerOf(mod)];
    const order: string[] = [];
    const store = new Map<string, string>();
    const crypto: PolicyCrypto = {
        encrypt: async (json) => { order.push('encrypt'); store.set('n', json); return { epoch: 2, nonce_b64: 'n', ciphertext_b64: 'ct', signature_b64: 's' }; },
        decrypt: async () => store.get('n')!,
    };
    const io: PublishIo = {
        ensurePolicyChannel: async () => ({ channel_id: 'policy-1' }),
        ensurePolicyKey: async () => undefined,
        postPolicyMessage: async () => { order.push('post'); return { id: 'msg-1' }; },
        signBytes: async (b64) => ({ identityPub: mod.publicKeyB64, sig: nodeSign(null, Buffer.from(b64, 'base64'), mod.privateKey).toString('base64') }),
        putRuleSet: async (doc) => { order.push('put'); server.publish(engine, doc); return { ok: true, version: doc.version, hash: server.hash! }; },
    };
    const publish = (state: PresetState, foreign: Parameters<typeof buildRules>[1], head = { version: 0, hash: null as string | null }) => publishRuleSet({
        engine, io, crypto, serverId: SERVER, signer: { user_id: mod.user_id, device_id: mod.device_id }, head, built: buildRules(state, foreign),
        signers: server.signers, now: () => 1_800_000_000,
    });
    const runtime = async () => {
        const plain = JSON.parse(store.get('n')!) as { lists: Record<string, string[]> };
        server.lists = { kind: 'ok', lists: plain.lists };
        const rt = new RulesRuntime({ serverId: SERVER, engine, api: server.api, cache: new MemoryCache(), now: () => 1_800_000_050 });
        made.push(rt);
        await rt.refresh();
        return rt;
    };
    return { server, order, store, publish, runtime };
}

describe('lists written by the Discord import', () => {
    it('travel in the ONE encrypted policy message; the signed document holds only their hashes; a real runtime enforces them (allow list included)', async () => {
        const w = world();
        const r = await w.publish(emptyPresetState(), { rules: [RULE], lists: LISTS, listEntries: ENTRIES });
        expect(r).toMatchObject({ ok: true, version: 1 });
        expect(w.order).toEqual(['encrypt', 'post', 'put']);
        const doc = JSON.stringify(w.server.doc);
        expect(doc).not.toContain('orp');
        expect(doc).not.toContain('blorp');
        expect(w.server.doc!.lists.find(l => l.id === 'import.kw.1')).toMatchObject({ source: 'client_part', content_hash: engine.listHash(ENTRIES['import.kw.1']) });
        const plain = JSON.parse(w.store.get('n')!) as { lists: Record<string, string[]> };
        expect(plain.lists).toEqual(ENTRIES);
        expect(w.server.doc!.client_part!.hash).toBe(await listsObjectHash(plain.lists));
        const rt = await w.runtime();
        expect(rt.getState()).toMatchObject({ phase: 'ready', version: 1 });
        expect(rt.evaluate('c1', { text: 'an orp appears' }, 'pre_send')!.outcome).toBe('block');
        expect(rt.evaluate('c1', { text: 'a blorp appears' }, 'pre_send')!.outcome).toBe('allow');
    });

    it('survive a later save from the Rules screen (stateFromDocument -> buildRules -> publish): same words, still enforced', async () => {
        const w = world();
        const first = await w.publish(emptyPresetState(), { rules: [RULE], lists: LISTS, listEntries: ENTRIES });
        if (!first.ok) throw new Error('v1');
        const rt1 = await w.runtime();
        // What the screen does on open: read the document + the decrypted lists back...
        const read = stateFromDocument(rt1.getDocument(), null, rt1.getLists());
        expect(read.foreignRules.map(r => r.id)).toEqual(['import.1.words']);
        expect(read.foreignListEntries).toEqual(ENTRIES);
        // ...the moderator switches on an unrelated preset and saves...
        const state: PresetState = { ...read.state, enabled: { invite_links: true } };
        const second = await w.publish(state, { rules: read.foreignRules, lists: read.foreignLists, listEntries: read.foreignListEntries }, { version: 1, hash: first.hash });
        expect(second).toMatchObject({ ok: true, version: 2 });
        const rt2 = await w.runtime();
        expect(rt2.getState()).toMatchObject({ phase: 'ready', version: 2 });
        expect(rt2.evaluate('c1', { text: 'an orp appears' }, 'pre_send')!.outcome).toBe('block');
        expect(rt2.evaluate('c1', { text: 'a blorp appears' }, 'pre_send')!.outcome).toBe('allow');
        expect(rt2.evaluate('c1', { text: 'https://discord.gg/xyz' }, 'pre_send')!.outcome).toBe('block');
    });

    it('a save that cannot read an encrypted list refuses (lists_failed) instead of publishing an empty promise', async () => {
        const w = world();
        const r = await w.publish(emptyPresetState(), { rules: [RULE], lists: LISTS /* no listEntries: the keys have not synced */ });
        expect(r).toMatchObject({ ok: false, code: 'lists_failed' });
        expect(w.server.doc).toBeNull();
        expect(w.order).toEqual([]); // nothing posted, nothing signed
    });

    it('buildRules only adopts entries for lists that are declared encrypted; inline lists stay inline', () => {
        const built = buildRules(emptyPresetState(), {
            rules: [], lists: [{ id: 'phone.list', kind: 'keywords', source: 'inline', entries: ['x'] }, ...LISTS],
            listEntries: { ...ENTRIES, 'phone.list': ['x'] },
        });
        expect(built.extraClientLists).toEqual(ENTRIES);
    });

    it('a document with no foreign lists is unchanged (no extra field)', () => {
        expect(buildRules(emptyPresetState()).extraClientLists).toBeUndefined();
    });
});
