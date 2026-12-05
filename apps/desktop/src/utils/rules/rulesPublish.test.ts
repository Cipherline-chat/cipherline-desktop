import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { sign as nodeSign } from 'node:crypto';
import type { RuleSetDocument } from '@cipherline/shared';
import { loadRulesEngine, type RulesEngine } from './index';
import { RulesRuntime, type ListsFetch } from './rulesRuntime';
import { PRESET_IDS, buildRules, cleanWords, emptyPresetState, presetUnavailableReason, stateFromDocument, type PresetState } from './rulePresets';
import { FAILURE_COPY, publishRuleSet, type PublishIo } from './rulesPublish';
import { listsObjectHash, readLists, type PolicyCrypto, type PolicyRow } from './policyLists';
import { summariseRules } from './rulesCopy';
import { FakeServer, MemoryCache, SERVER, makeDevice, signerOf } from './rulesTestKit';

let engine: RulesEngine;
beforeAll(async () => { engine = await loadRulesEngine(); });
const made: RulesRuntime[] = [];
afterEach(() => { while (made.length) made.pop()!.dispose(); });

// ---------------------------------------------------------------------------------------------------- presets

describe('presets -> rules', () => {
    const on = (...ids: (typeof PRESET_IDS)[number][]): PresetState => ({ ...emptyPresetState(), enabled: Object.fromEntries(ids.map(i => [i, true])), customWords: ['darn'] });

    it('everything starts OFF: an untouched screen publishes no rules', () => {
        expect(buildRules(emptyPresetState()).rules).toEqual([]);
    });

    it('every preset that has something to enforce becomes ONE valid rule the real engine compiles', () => {
        const state = on(...PRESET_IDS);
        const built = buildRules(state);
        const ids = built.rules.map(r => r.id);
        expect(ids).toEqual(PRESET_IDS.filter(p => !presetUnavailableReason(p, state)).map(p => `preset.${p}`));
        const set = engine.loadUnverified({
            schema: 'cipherline.ruleset/v1', server_id: SERVER, version: 1, prev_hash: null, min_engine: 1, signer: { user_id: 'u', device_id: 'd' },
            created_at: 1, rules: built.rules,
            lists: built.lists.map(l => (l.source === 'client_part' ? { ...l, content_hash: engine.listHash(l.id === 'custom.words' ? ['darn'] : (built.extraClientLists?.[l.id] ?? built.slurList ?? [])) } : l)),
        } as never, { 'custom.words': ['darn'], 'preset.slurs': built.slurList ?? [], ...(built.extraClientLists ?? {}) });
        expect(set.info.warnings).toEqual([]);
        expect(set.info.unsupported).toEqual([]);
        set.dispose();
    });

    it('the slur preset is available now that the built-in list ships (it used to be refused as "not bundled yet")', () => {
        expect(presetUnavailableReason('slurs')).toBeNull();
        expect(buildRules(on('slurs')).rules.map(r => r.id)).toEqual(['preset.slurs']);
    });

    it('custom words need at least one word, are trimmed and de-duplicated, and stay out of the signed document', () => {
        expect(presetUnavailableReason('custom_words', { ...emptyPresetState(), customWords: ['  ', ''] })).toBeTruthy();
        expect(cleanWords([' Darn ', 'darn', 'a   b', 'x'.repeat(61)])).toEqual(['Darn', 'a b']);
        const built = buildRules({ ...on('custom_words'), customWords: ['secretword'] });
        expect(built.customList).toEqual(['secretword']);
        expect(JSON.stringify([built.rules, built.lists])).not.toContain('secretword');
    });

    it('advanced options: channel scope, role exemption, author note (capped at 200), test-only', () => {
        const state = on('invite_links');
        state.advanced.invite_links = { scope: { channels: 'exclude', channel_ids: ['c-mods'] }, exempt_roles: ['r-mod'], explanation: 'x'.repeat(500), test_only: true };
        const [r] = buildRules(state).rules;
        expect(r).toMatchObject({ scope: { channels: 'exclude', channel_ids: ['c-mods'] }, exempt_roles: ['r-mod'], mode: 'test' });
        expect(r.explanation).toHaveLength(200);
    });

    it('rules authored elsewhere (a phone builder) are carried through, never dropped by a desktop save', () => {
        const foreign = { id: 'phone.rule', kind: 'caps', actions: [{ type: 'block' }] };
        const built = buildRules(on('invite_links'), { rules: [foreign], lists: [{ id: 'phone.list', kind: 'keywords', source: 'inline', entries: ['x'] }] });
        expect(built.rules.map(r => r.id)).toEqual(['preset.invite_links', 'phone.rule']);
        expect(built.lists.map(l => l.id)).toEqual(['phone.list']);
    });

    it('a saved document reopens exactly as it was saved (round trip)', () => {
        const state = on('invite_links', 'mention_spam');
        state.advanced.mention_spam = { explanation: 'Ask a mod.', test_only: true };
        const built = buildRules(state);
        const back = stateFromDocument({ rules: built.rules, lists: built.lists }, null);
        expect(back.state.enabled).toEqual({ invite_links: true, mention_spam: true });
        expect(back.state.advanced.mention_spam).toEqual({ explanation: 'Ask a mod.', test_only: true });
        expect(back.foreignRules).toEqual([]);
    });

    it('members see every blocking rule in plain language, a custom list by NAME only, and nothing for test-only rules', () => {
        const state = on('invite_links', 'custom_words', 'caps_spam');
        state.customWords = ['hidden-word'];
        state.customListName = 'Harassment';
        state.advanced.caps_spam = { test_only: true };
        const built = buildRules(state);
        const doc = { ...built, schema: 'x' } as unknown as RuleSetDocument;
        const lines = summariseRules({ rules: built.rules, lists: built.lists } as unknown as RuleSetDocument, 'c1');
        expect(lines.map(l => l.text)).toEqual(['Blocks invite links to other servers', 'Blocks words on the list “Harassment”']);
        expect(JSON.stringify(lines)).not.toContain('hidden-word');
        void doc;
    });
});

// ---------------------------------------------------------------------------------------------------- policy lists

describe('encrypted custom lists (policy channel)', () => {
    const lists = { 'custom.words': ['one', 'two'] };
    const crypto = (store: Map<string, string>): PolicyCrypto => ({
        // A stand-in cipher: the REAL cipher is the channel sender key in the Electron main process (E2EE tests live there).
        encrypt: async (json) => { const id = `n${store.size}`; store.set(id, json); return { epoch: 3, nonce_b64: id, ciphertext_b64: 'ct', signature_b64: 'sig' }; },
        decrypt: async (row) => { const v = store.get(row.nonce_b64); if (v == null) throw new Error('no key'); return v; },
    });
    const row = (nonce: string, epoch = 3): PolicyRow => ({ id: 'm1', epoch, nonce_b64: nonce, ciphertext_b64: 'ct', signature_b64: 'sig' });

    it('round-trips and is bound by the manifest hash', async () => {
        const store = new Map<string, string>();
        const c = crypto(store);
        const enc = await c.encrypt(JSON.stringify({ schema: 'cipherline.ruleset.lists/v1', server_id: SERVER, version: 1, lists }), 'p');
        const ref = { channel_id: 'p', message_id: 'm1', epoch: 3, hash: await listsObjectHash(lists) };
        void enc;
        const got = await readLists({ crypto: c, channelId: 'p', ref, serverId: SERVER, fetchRow: async () => row('n0') });
        expect(got).toEqual({ kind: 'ok', lists });
    });

    it.each<[string, (ctx: { store: Map<string, string> }) => Parameters<typeof readLists>[0]['fetchRow'], ListsFetch['kind'], number?]>([
        ['the row is gone', () => async () => null, 'unavailable'],
        ['the channel key is not held yet (cannot decrypt)', () => async () => row('missing'), 'unavailable'],
        ['the fetch fails', () => async () => { throw new Error('offline'); }, 'unavailable'],
        ['a different epoch than the signed manifest names', () => async () => row('n0', 9), 'mismatch'],
    ])('%s', async (_n, mk, want) => {
        const store = new Map([['n0', JSON.stringify({ schema: 'cipherline.ruleset.lists/v1', server_id: SERVER, version: 1, lists })]]);
        const ref = { channel_id: 'p', message_id: 'm1', epoch: 3, hash: await listsObjectHash(lists) };
        expect((await readLists({ crypto: crypto(store), channelId: 'p', ref, serverId: SERVER, fetchRow: mk({ store }) })).kind).toBe(want);
    });

    it.each([
        ['a different list under a valid signature (hash mismatch)', { 'custom.words': ['evil'] }, SERVER],
        ['a list for another server', lists, 'other'],
    ])('refuses %s', async (_n, payloadLists, serverId) => {
        const store = new Map([['n0', JSON.stringify({ schema: 'cipherline.ruleset.lists/v1', server_id: serverId, version: 1, lists: payloadLists })]]);
        const ref = { channel_id: 'p', message_id: 'm1', epoch: 3, hash: await listsObjectHash(lists) };
        expect((await readLists({ crypto: crypto(store), channelId: 'p', ref, serverId: SERVER, fetchRow: async () => row('n0') })).kind).toBe('mismatch');
    });

    it('refuses malformed plaintext', async () => {
        const store = new Map([['n0', 'not json'], ['n1', JSON.stringify({ schema: 'cipherline.ruleset.lists/v1', server_id: SERVER, version: 1, lists: { a: [1] } })]]);
        const ref = { channel_id: 'p', message_id: 'm1', epoch: 3, hash: 'x' };
        for (const n of ['n0', 'n1']) expect((await readLists({ crypto: crypto(store), channelId: 'p', ref, serverId: SERVER, fetchRow: async () => row(n) })).kind).toBe('mismatch');
    });
});

// ---------------------------------------------------------------------------------------------------- publish

describe('publishRuleSet (signing + ordering), end to end through the real engine', () => {
    function world(opts: { putResult?: Awaited<ReturnType<PublishIo['putRuleSet']>>; signNull?: boolean; wrongKey?: boolean; keyFails?: boolean } = {}) {
        const mod = makeDevice('mod1', 'dev1');
        const server = new FakeServer();
        server.signers = [signerOf(mod)];
        const order: string[] = [];
        const store = new Map<string, string>();
        const crypto_: PolicyCrypto = {
            encrypt: async (json) => { order.push('encrypt'); store.set('n', json); return { epoch: 2, nonce_b64: 'n', ciphertext_b64: 'ct', signature_b64: 's' }; },
            decrypt: async () => store.get('n')!,
        };
        const io: PublishIo = {
            ensurePolicyChannel: async () => { order.push('channel'); return { channel_id: 'policy-1' }; },
            ensurePolicyKey: async () => { order.push('key'); if (opts.keyFails) throw new Error('no key'); },
            postPolicyMessage: async () => { order.push('post'); return { id: 'msg-1' }; },
            signBytes: async (b64) => {
                order.push('sign');
                if (opts.signNull) return null;
                const sig = nodeSign(null, Buffer.from(b64, 'base64'), mod.privateKey).toString('base64');
                return { identityPub: opts.wrongKey ? 'AAAA' : mod.publicKeyB64, sig };
            },
            putRuleSet: async (doc) => {
                order.push('put');
                if (opts.putResult) return opts.putResult;
                server.publish(engine, doc);
                return { ok: true, version: doc.version, hash: server.hash! };
            },
        };
        const publish = (state: PresetState, head = { version: 0, hash: null as string | null }) => publishRuleSet({
            engine, io, crypto: crypto_, serverId: SERVER, signer: { user_id: mod.user_id, device_id: mod.device_id }, head, built: buildRules(state),
            signers: server.signers, now: () => 1_800_000_000,
        });
        return { mod, server, order, store, publish };
    }
    const state = (): PresetState => ({ ...emptyPresetState(), enabled: { invite_links: true } });
    const withWords = (): PresetState => ({ ...emptyPresetState(), enabled: { invite_links: true, custom_words: true }, customWords: ['darn'] });

    it('a published set is accepted by a REAL verifying runtime (the signature chain works across the IPC boundary)', async () => {
        const w = world();
        expect(await w.publish(state())).toMatchObject({ ok: true, version: 1 });
        const rt = new RulesRuntime({ serverId: SERVER, engine, api: w.server.api, cache: new MemoryCache(), now: () => 1_800_000_050 });
        made.push(rt);
        await rt.refresh();
        expect(rt.getState()).toMatchObject({ phase: 'ready', version: 1, unverified: null });
        expect(rt.evaluate('c1', { text: 'https://discord.gg/xyz' }, 'pre_send')!.outcome).toBe('block');
    });

    it('version 2 links to version 1 by hash', async () => {
        const w = world();
        const r1 = await w.publish(state());
        if (!r1.ok) throw new Error('v1');
        const r2 = await w.publish(state(), { version: 1, hash: r1.hash });
        expect(r2).toMatchObject({ ok: true, version: 2 });
        expect(w.server.doc!.prev_hash).toBe(r1.hash);
    });

    it('custom words: channel + key + encrypt + post happen BEFORE signing, and the document names the message but holds no word', async () => {
        const w = world();
        const r = await w.publish(withWords());
        expect(r.ok).toBe(true);
        expect(w.order).toEqual(['channel', 'key', 'encrypt', 'post', 'sign', 'put']);
        expect(w.server.doc!.client_part).toMatchObject({ channel_id: 'policy-1', message_id: 'msg-1', epoch: 2 });
        expect(JSON.stringify(w.server.doc)).not.toContain('darn');
        expect(w.store.get('n')).toContain('darn'); // the plaintext exists only inside the encrypted message
        expect(w.server.doc!.lists.find(l => l.id === 'custom.words')!.content_hash).toBe(engine.listHash(['darn']));
    });

    it('the built-in slur list travels like a custom list: ONE encrypted message holds both lists, the signed document holds only hashes, and a real runtime enforces it', async () => {
        const w = world();
        const both: PresetState = { ...emptyPresetState(), enabled: { slurs: true, custom_words: true }, customWords: ['darn'] };
        expect((await w.publish(both)).ok).toBe(true);
        expect(w.order).toEqual(['channel', 'key', 'encrypt', 'post', 'sign', 'put']); // one message, not two
        const entries = buildRules(both).slurList!;
        const plain = JSON.parse(w.store.get('n')!) as { lists: Record<string, string[]> };
        expect(plain.lists).toEqual({ 'custom.words': ['darn'], 'preset.slurs': entries });
        const doc = JSON.stringify(w.server.doc).toLowerCase();
        expect(entries.filter(e => doc.includes(e)).length).toBe(0); // no entry in the server-readable document (counted, never printed)
        expect(w.server.doc!.lists.find(l => l.id === 'preset.slurs')).toMatchObject({ source: 'client_part', content_hash: engine.listHash(entries) });
        expect(w.server.doc!.client_part!.hash).toBe(await listsObjectHash(plain.lists));
        w.server.lists = { kind: 'ok', lists: plain.lists };
        const rt = new RulesRuntime({ serverId: SERVER, engine, api: w.server.api, cache: new MemoryCache(), now: () => 1_800_000_050 });
        made.push(rt);
        await rt.refresh();
        expect(rt.evaluate('c1', { text: `you ${entries[0].toUpperCase()}` }, 'pre_send')!.outcome).toBe('block');
        expect(rt.evaluate('c1', { text: 'oh darn it' }, 'pre_send')!.outcome).toBe('block');
        expect(rt.evaluate('c1', { text: 'a perfectly nice day' }, 'pre_send')!.outcome).toBe('allow');
    });

    it('a runtime that can read the lists enforces the custom words from a real publish', async () => {
        const w = world();
        await w.publish(withWords());
        w.server.lists = { kind: 'ok', lists: { 'custom.words': ['darn'] } };
        const rt = new RulesRuntime({ serverId: SERVER, engine, api: w.server.api, cache: new MemoryCache(), now: () => 1_800_000_050 });
        made.push(rt);
        await rt.refresh();
        expect(rt.evaluate('c1', { text: 'oh darn it' }, 'pre_send')!.outcome).toBe('block');
    });

    it('no custom list: nothing is posted to the policy channel', async () => {
        const w = world();
        await w.publish(state());
        expect(w.order).toEqual(['sign', 'put']);
        expect(w.server.doc!.client_part).toBeUndefined();
    });

    it.each<[string, Parameters<typeof world>[0], string]>([
        ['another moderator saved first (409)', { putResult: { ok: false, code: 'conflict', current: { version: 3, hash: 'h' } } }, 'conflict'],
        ['the device cannot sign', { signNull: true }, 'no_signature'],
        ['the device key is not the one the server lists', { wrongKey: true }, 'key_mismatch'],
        ['the policy channel key is not ready', { keyFails: true }, 'lists_failed'],
        ['the server refuses the shape', { putResult: { ok: false, code: 'invalid' } }, 'invalid'],
        ['the server has not applied the SQL', { putResult: { ok: false, code: 'pending_migration' } }, 'pending_migration'],
    ])('%s -> a plain message and nothing half-applied', async (_n, opts, code) => {
        const w = world(opts);
        const r = await w.publish(opts?.keyFails ? withWords() : state());
        expect(r).toMatchObject({ ok: false, code, message: FAILURE_COPY[code as keyof typeof FAILURE_COPY] });
        if (code === 'conflict') expect((r as { current?: unknown }).current).toEqual({ version: 3, hash: 'h' });
        expect(w.server.doc).toBeNull();
    });

    it('a thrown error anywhere becomes a plain failure, never an exception', async () => {
        const w = world();
        const spy = vi.spyOn(engine, 'signingBytes').mockImplementation(() => { throw new Error('boom'); });
        expect(await w.publish(state())).toMatchObject({ ok: false, code: 'error' });
        spy.mockRestore();
    });
});
