import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { RuleSetDocument } from '@cipherline/shared';
import { loadRulesEngine, type RulesEngine } from './index';
import { RulesRuntime } from './rulesRuntime';
import { composerNote, receiverDisposition, UPDATE_TO_CHAT, GETTING_RULES } from './rulesCopy';
import { BLOCK_INVITES, FakeServer, MemoryCache, SERVER, bodyOf, makeDevice, signDoc, signerOf } from './rulesTestKit';

let engine: RulesEngine;
beforeAll(async () => { engine = await loadRulesEngine(); });

const NOW = 1_800_000_100;
/** The engine allows 8 compiled sets per thread: every runtime a test makes is disposed afterwards. */
const made: RulesRuntime[] = [];
afterEach(() => { while (made.length) made.pop()!.dispose(); });
function setup() {
    const mod = makeDevice('mod1', 'dev1');
    const server = new FakeServer();
    server.signers = [signerOf(mod)];
    const cache = new MemoryCache();
    const make = () => { const r = new RulesRuntime({ serverId: SERVER, engine, api: server.api, cache, now: () => NOW }); made.push(r); return r; };
    return { mod, server, cache, rt: make(), make };
}
const v1 = (mod: ReturnType<typeof makeDevice>) => signDoc(engine, bodyOf(1, null, mod, [BLOCK_INVITES]), mod);
const chain = (prev: RuleSetDocument, mod: ReturnType<typeof makeDevice>, rules: unknown[], v = prev.version + 1) =>
    signDoc(engine, bodyOf(v, engine.contentHash(prev), mod, rules as never), mod);

const send = (rt: RulesRuntime, text: string, ch = 'c1') => rt.evaluate(ch, { text }, 'pre_send');
const INVITE = 'join https://discord.gg/abcdef now';

describe('RulesRuntime: load, enforce, declare', () => {
    it('no rule set: nothing is enforced and the post declares version 0 + the engine level', async () => {
        const { rt } = setup();
        await rt.refresh();
        expect(rt.getState()).toMatchObject({ phase: 'none', version: 0 });
        expect(send(rt, INVITE)).toBeNull();
        expect(rt.declare()).toEqual({ ruleset_version: 0, engine_level: 2 });
    });

    it('a verified set blocks before send with the engine sentence + the author’s note, and the post declares its version', async () => {
        const { rt, server, mod } = setup();
        server.publish(engine, v1(mod));
        await rt.refresh();
        expect(rt.getState()).toMatchObject({ phase: 'ready', version: 1, unverified: null });
        const v = send(rt, INVITE)!;
        expect(v.outcome).toBe('block');
        const note = composerNote(v)!;
        expect(note.kind).toBe('blocked');
        expect(note.text).toMatch(/^Invite links to other servers aren.t allowed here\. \u201cWe had a spam wave\.\u201d$/);
        expect(note.spans.length).toBeGreaterThan(0);
        expect(note.linkBlocked).toBe(true); // the composer shows no link preview for a link the filters stop
        expect(send(rt, 'hello there')!.outcome).toBe('allow');
        expect(rt.declare()).toEqual({ ruleset_version: 1, engine_level: 2 });
    });

    it('the receiver hides the same message, raises an alert, and never carries an action (M2)', async () => {
        const { rt, server, mod } = setup();
        server.publish(engine, v1(mod));
        await rt.refresh();
        const v = rt.evaluate('c1', { text: INVITE }, 'on_receipt')!;
        const d = receiverDisposition(v);
        expect(d).toMatchObject({ hidden: true, flagged: true, alert: true });
        expect(v.actions).toEqual([]);
        expect(receiverDisposition(rt.evaluate('c1', { text: 'hi' }, 'on_receipt'))).toMatchObject({ hidden: false, alert: false });
    });

    it('the second refresh is an ETag 304 and does not reload', async () => {
        const { rt, server, mod } = setup();
        server.publish(engine, v1(mod));
        await rt.refresh();
        const before = rt.getState();
        await rt.refresh();
        expect(rt.getState()).toBe(before);
        expect(server.calls.getSigners).toBe(1);
    });

    it('a new version replaces the running set (chain linked)', async () => {
        const { rt, server, mod } = setup();
        const d1 = v1(mod);
        server.publish(engine, d1);
        await rt.refresh();
        server.publish(engine, chain(d1, mod, [{ id: 'm', kind: 'mentions', params: { max: 1 }, actions: [{ type: 'block' }] }]));
        await rt.refresh();
        expect(rt.getState().version).toBe(2);
        expect(send(rt, INVITE)!.outcome).toBe('allow');
        expect(rt.evaluate('c1', { text: 'x', mentions: { user_ids: ['a', 'b'] } }, 'pre_send')!.outcome).toBe('block');
    });
});

describe('RulesRuntime: signature, signer and chain rejection (the previous set keeps running)', () => {
    it('refuses a TAMPERED document (a rule edited after signing)', async () => {
        const { rt, server, mod } = setup();
        const d1 = v1(mod);
        server.publish(engine, d1);
        await rt.refresh();
        const tampered = { ...chain(d1, mod, [BLOCK_INVITES]), rules: [] } as RuleSetDocument;
        server.publish(engine, tampered);
        await rt.refresh();
        expect(rt.getState()).toMatchObject({ version: 1, unverified: 'bad_signature' });
        expect(send(rt, INVITE)!.outcome).toBe('block');
    });

    it('refuses a ROLLED-BACK set (server serves an older version after a newer one was accepted)', async () => {
        const { rt, server, mod } = setup();
        const d1 = v1(mod);
        const d2 = chain(d1, mod, [{ id: 'm', kind: 'mentions', params: { max: 1 }, actions: [{ type: 'block' }] }]);
        server.publish(engine, d2);
        await rt.refresh();
        server.publish(engine, d1);
        await rt.refresh();
        expect(rt.getState()).toMatchObject({ version: 2, unverified: 'rollback' });
        expect(send(rt, INVITE)!.outcome).toBe('allow'); // still v2's rules, not v1's
    });

    it('refuses a FORK: a different document for the version already accepted', async () => {
        const { rt, server, mod } = setup();
        const d1 = v1(mod);
        server.publish(engine, d1);
        await rt.refresh();
        server.publish(engine, signDoc(engine, bodyOf(1, null, mod, [{ id: 'other', kind: 'caps', actions: [{ type: 'block' }] }]), mod));
        await rt.refresh(true);
        expect(rt.getState()).toMatchObject({ version: 1, unverified: 'rollback' });
        expect(send(rt, INVITE)!.outcome).toBe('block');
    });

    it('refuses a set signed by a device the server does not list as allowed to publish', async () => {
        const { rt, server } = setup();
        const stranger = makeDevice('eve', 'dev9');
        server.publish(engine, signDoc(engine, bodyOf(1, null, stranger, [BLOCK_INVITES]), stranger));
        await rt.refresh();
        expect(rt.getState()).toMatchObject({ phase: 'none', version: 0, unverified: 'unknown_signer' });
        expect(send(rt, INVITE)).toBeNull();
    });

    it('refuses another device of a trusted member (signers match user AND device)', async () => {
        const { rt, server, mod } = setup();
        const sameUserOtherDevice = makeDevice(mod.user_id, 'dev-other');
        server.publish(engine, signDoc(engine, bodyOf(1, null, sameUserOtherDevice, [BLOCK_INVITES]), sameUserOtherDevice));
        await rt.refresh();
        expect(rt.getState().unverified).toBe('unknown_signer');
    });

    it('a demoted moderator: the next verification of their document is refused and mods are told; the last verified set is kept', async () => {
        const { rt, server, mod } = setup();
        server.publish(engine, v1(mod));
        await rt.refresh();
        server.signers = []; // demoted
        await rt.refresh(true);
        expect(rt.getState()).toMatchObject({ version: 1, unverified: 'unknown_signer' });
        expect(send(rt, INVITE)!.outcome).toBe('block');
    });

    it('refuses a document for another server', async () => {
        const { rt, server, mod } = setup();
        server.publish(engine, signDoc(engine, bodyOf(1, null, mod, [BLOCK_INVITES], { server_id: 'other-server' }), mod));
        await rt.refresh();
        expect(rt.getState().unverified).toBe('wrong_server');
    });

    it('refuses an adjacent version whose prev_hash does not link', async () => {
        const { rt, server, mod } = setup();
        server.publish(engine, v1(mod));
        await rt.refresh();
        server.publish(engine, signDoc(engine, bodyOf(2, 'f'.repeat(64), mod, [BLOCK_INVITES]), mod));
        await rt.refresh();
        expect(rt.getState()).toMatchObject({ version: 1, unverified: 'chain_broken' });
    });

    it('accepts a forward gap (the client was offline for several saves)', async () => {
        const { rt, server, mod } = setup();
        const d1 = v1(mod);
        server.publish(engine, d1);
        await rt.refresh();
        const d2 = chain(d1, mod, [BLOCK_INVITES]);
        server.publish(engine, chain(d2, mod, [BLOCK_INVITES]));
        await rt.refresh();
        expect(rt.getState()).toMatchObject({ version: 3, unverified: null });
    });

    it('the server cannot "delete" a set we already trust by answering version 0', async () => {
        const { rt, server, mod } = setup();
        server.publish(engine, v1(mod));
        await rt.refresh();
        server.doc = null;
        await rt.refresh(true);
        expect(rt.getState()).toMatchObject({ version: 1, unverified: 'rollback' });
        expect(send(rt, INVITE)!.outcome).toBe('block');
    });

    it('a failed signers fetch falls back to the cached signers rather than dropping enforcement', async () => {
        const { rt, server, mod } = setup();
        const d1 = v1(mod);
        server.publish(engine, d1);
        await rt.refresh();
        server.failSigners = true;
        server.publish(engine, chain(d1, mod, [BLOCK_INVITES]));
        await rt.refresh();
        expect(rt.getState()).toMatchObject({ version: 2, unverified: null });
    });
});

describe('RulesRuntime: the encrypted cache', () => {
    it('restarts from the cache by RE-VERIFYING the signed document (offline start still enforces)', async () => {
        const { server, mod, cache, make } = setup();
        server.publish(engine, v1(mod));
        const first = make();
        await first.refresh();
        expect(cache.value?.highwater.version).toBe(1);
        const second = make();
        second.init();
        expect(second.getState()).toMatchObject({ phase: 'ready', version: 1 });
        expect(send(second, INVITE)!.outcome).toBe('block');
        expect(server.calls.getRuleSet).toBe(1); // no network needed
    });

    it('a cache whose document was edited on disk is DROPPED, not trusted', async () => {
        const { server, mod, cache, make } = setup();
        server.publish(engine, v1(mod));
        await make().refresh();
        cache.value!.doc = { ...cache.value!.doc, rules: [] } as RuleSetDocument;
        const rt = make();
        rt.init();
        // Caught as "a different document for a version already accepted" (the hash no longer matches the highwater).
        expect(rt.getState()).toMatchObject({ phase: 'idle', version: 0, unverified: 'rollback' });
        expect(cache.value).toBeNull();
        expect(send(rt, INVITE)).toBeNull();
    });

    it('the highwater survives a restart: the server cannot roll a restarted client back', async () => {
        const { server, mod, cache, make } = setup();
        const d1 = v1(mod);
        const d2 = chain(d1, mod, [{ id: 'm', kind: 'mentions', params: { max: 1 }, actions: [{ type: 'block' }] }]);
        server.publish(engine, d2);
        await make().refresh();
        const rt = make();
        rt.init();
        server.publish(engine, d1);
        server.doc = d1;
        await rt.refresh(true);
        expect(rt.getState()).toMatchObject({ version: 2, unverified: 'rollback' });
        expect(cache.value!.highwater.version).toBe(2);
    });

    it('stores no plaintext outside the document + lists (the cache is for secureLocalStore, which encrypts it)', async () => {
        const { server, mod, cache, make } = setup();
        server.publish(engine, v1(mod));
        await make().refresh();
        expect(Object.keys(cache.value!).sort()).toEqual(['doc', 'etag', 'highwater', 'lists', 'signers']);
    });
});

describe('RulesRuntime: fail closed per channel, custom lists', () => {
    it('a rule this engine cannot run: the channel says "Update Cipherline to chat here" and receivers skip it', async () => {
        const { rt, server, mod } = setup();
        server.publish(engine, signDoc(engine, bodyOf(1, null, mod, [{ id: 'future', kind: 'sentiment', requires: 'sent@2', actions: [{ type: 'block' }] }], { min_engine: 3 }), mod));
        await rt.refresh();
        expect(rt.getState().engineTooOld).toBe(true);
        const v = send(rt, 'hello')!;
        expect(v.outcome).toBe('fail_closed');
        expect(composerNote(v)).toMatchObject({ kind: 'update', text: UPDATE_TO_CHAT });
        expect(receiverDisposition(rt.evaluate('c1', { text: 'hello' }, 'on_receipt'))).toMatchObject({ hidden: false });
    });

    it('an unsupported rule scoped to ANOTHER channel does not stop this channel', async () => {
        const { rt, server, mod } = setup();
        server.publish(engine, signDoc(engine, bodyOf(1, null, mod, [{ id: 'future', kind: 'sentiment', requires: 'sent@2', scope: { channels: 'include', channel_ids: ['c9'] }, actions: [{ type: 'block' }] }], { min_engine: 3 }), mod));
        await rt.refresh();
        expect(send(rt, 'hello', 'c1')!.outcome).toBe('allow');
        expect(send(rt, 'hello', 'c9')!.outcome).toBe('fail_closed');
    });

    const withList = async (entries: string[]) => {
        const { rt, server, mod, make, cache } = setup();
        const lists = { 'custom.words': entries };
        const doc = signDoc(engine, bodyOf(1, null, mod,
            [{ id: 'preset.custom_words', kind: 'keywords', params: { lists: ['custom.words'], leet: true }, actions: [{ type: 'block' }] }],
            { lists: [{ id: 'custom.words', kind: 'keywords', source: 'client_part', content_hash: engine.listHash(entries) }], client_part: { channel_id: 'policy-1', message_id: 'm1', epoch: 1, hash: 'h' } }), mod);
        server.publish(engine, doc);
        return { rt, server, lists, make, cache };
    };

    it('keys still syncing: sending is held with "Getting this server’s rules..." and receivers skip the rule', async () => {
        const { rt, server } = await withList(['darn']);
        server.lists = { kind: 'unavailable' };
        await rt.refresh();
        expect(rt.getState().listsPending).toBe(true);
        const v = send(rt, 'what the darn')!;
        expect(v.outcome).toBe('fail_closed');
        expect(composerNote(v)).toMatchObject({ kind: 'lists', text: GETTING_RULES });
        expect(rt.evaluate('c1', { text: 'what the darn' }, 'on_receipt')!.outcome).toBe('allow');
    });

    it('the lists arrive later: the SAME verified document recompiles and blocks, with leetspeak tricks caught', async () => {
        const { rt, server, lists } = await withList(['darn']);
        server.lists = { kind: 'unavailable' };
        await rt.refresh();
        server.lists = { kind: 'ok', lists };
        await rt.refresh(); // 304: pending lists are retried
        expect(rt.getState().listsPending).toBe(false);
        expect(send(rt, 'what the d4rn')!.outcome).toBe('block');
        expect(send(rt, 'a clean message')!.outcome).toBe('allow');
    });

    it('restart while the lists were still waiting: the wait survives, is retried on the 304 and clears when the key arrives', async () => {
        // The bug behind "stuck on Getting this server's rules...": the cached set had no lists, the pending flag lived only in memory and
        // the restarted app's fetch was a 304, so nothing ever retried and every send in the channel stayed held.
        const { rt, server, lists, make, cache } = await withList(['darn']);
        server.lists = { kind: 'unavailable' };
        await rt.refresh();
        expect(cache.value!.lists).toEqual({});
        const restarted = make();
        restarted.init();
        expect(restarted.getState()).toMatchObject({ version: 1, listsPending: true });
        expect(restarted.getState().listsPendingSince).toEqual(expect.any(Number));
        expect(restarted.getPolicyChannelId()).toBe('policy-1'); // from the signed document: a 304 carries no body
        expect(restarted.channelHold('c1')).toBe('lists');
        server.lists = { kind: 'ok', lists };
        await restarted.refresh(); // 304
        expect(restarted.getState()).toMatchObject({ listsPending: false, listsPendingSince: null });
        expect(restarted.channelHold('c1')).toBeNull();
        expect(send(restarted, 'what the darn')!.outcome).toBe('block');
    });

    it('channelHold: a hold covers the whole channel (stickers, GIFs, reactions), a Block match does not', async () => {
        const { rt, server, mod } = setup();
        server.publish(engine, signDoc(engine, bodyOf(1, null, mod, [{ id: 'future', kind: 'sentiment', requires: 'sent@2', scope: { channels: 'include', channel_ids: ['c9'] }, actions: [{ type: 'block' }] }, BLOCK_INVITES], { min_engine: 3 }), mod));
        await rt.refresh();
        expect(rt.channelHold('c9')).toBe('update');
        expect(rt.channelHold('c1')).toBeNull();
    });

    it('lists that do not match the signed hash are NEVER used (a swapped list)', async () => {
        const { rt, server } = await withList(['darn']);
        server.lists = { kind: 'ok', lists: { 'custom.words': ['something', 'else'] } };
        await rt.refresh();
        expect(send(rt, 'something')!.outcome).toBe('fail_closed');
        expect(send(rt, 'darn')!.outcome).toBe('fail_closed');
    });
});

describe('RulesRuntime: duplicate window and speed', () => {
    it('the duplicate rule sees repeats through noteMessage (fingerprints only)', async () => {
        const { rt, server, mod } = setup();
        server.publish(engine, signDoc(engine, bodyOf(1, null, mod, [{ id: 'd', kind: 'duplicate', params: { count: 3, window_secs: 60 }, actions: [{ type: 'block' }] }]), mod));
        await rt.refresh();
        const ctxAuthor = { user_id: 'me' };
        expect(rt.evaluate('c1', { text: 'buy my stuff' }, 'pre_send', ctxAuthor)!.outcome).toBe('allow');
        rt.noteMessage('c1', 'me', 'buy my stuff', NOW - 5);
        rt.noteMessage('c1', 'me', 'buy my stuff', NOW - 3);
        expect(rt.evaluate('c1', { text: 'buy my stuff' }, 'pre_send', ctxAuthor)!.outcome).toBe('block');
        expect(rt.evaluate('c2', { text: 'buy my stuff' }, 'pre_send', ctxAuthor)!.outcome).toBe('allow'); // per channel
    });

    it('evaluateAsReceiver judges your own repeats as other members do: without this device\'s window', async () => {
        const { rt, server, mod } = setup();
        server.publish(engine, signDoc(engine, bodyOf(1, null, mod, [{ id: 'd', kind: 'duplicate', params: { count: 3, window_secs: 60 }, actions: [{ type: 'block' }] }]), mod));
        await rt.refresh();
        const me = { user_id: 'me' };
        // Two sends of the same text, both remembered on the sender's device.
        rt.noteMessage('c1', 'me', 'buy my stuff', NOW - 5);
        rt.noteMessage('c1', 'me', 'buy my stuff', NOW - 3);
        // The sender's own window counts them (with the message itself) and would wrongly say "hidden from others" ...
        expect(rt.evaluate('c1', { text: 'buy my stuff' }, 'on_receipt', me)!.outcome).not.toBe('allow');
        // ... while a receiver, who never remembers someone else's messages, lets the second copy through.
        expect(rt.evaluateAsReceiver('c1', { text: 'buy my stuff' }, me)!.outcome).toBe('allow');
    });

    it('typing-time evaluation is far inside the budget (no jank): 2,000 evaluations of a 300-char draft', async () => {
        const { rt, server, mod } = setup();
        server.publish(engine, v1(mod));
        await rt.refresh();
        const text = 'hello world this is a perfectly ordinary message '.repeat(6);
        const t0 = performance.now();
        for (let i = 0; i < 2000; i++) send(rt, text);
        const avg = (performance.now() - t0) / 2000;
        expect(avg).toBeLessThan(2);
    });
});
