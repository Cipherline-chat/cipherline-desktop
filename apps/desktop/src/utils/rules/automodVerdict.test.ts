/**
 * The automod verifier's decision (moderation 5.3) against the REAL WASM engine, real Ed25519 signatures and a real RulesRuntime; only the
 * network is faked. The question that matters most: "sent from a modified app" must only ever be claimed when an unmodified app could not
 * have sent the message, and every doubt must fall back to an ordinary hit.
 */
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { RuleVerdict } from '@cipherline/shared';
import { loadRulesEngine } from './index';
import { RulesRuntime } from './rulesRuntime';
import * as kit from './rulesTestKit';
import { decideAutomod, decisionActions, timeoutSecsOf, verifierRulesOf, type AutomodSettings, type FlaggedMessage, type VerifierRules } from './automodVerdict';

type Engine = Awaited<ReturnType<typeof loadRulesEngine>>;
let engine: Engine;
beforeAll(async () => { engine = await loadRulesEngine(); });

const CH = '11111111-1111-4111-8111-111111111111';
const AUTHOR = '22222222-2222-4222-8222-222222222222';
const TARGET = '33333333-3333-4333-8333-333333333333';
const INVITE = 'join us https://discord.gg/abcdef';

const rts: RulesRuntime[] = [];
afterEach(() => { while (rts.length) rts.pop()!.dispose(); });

/** A runtime running `rules` at `version` (earlier versions are published first so the chain is real). */
async function running(rules: unknown[], version = 1): Promise<VerifierRules> {
    const mod = kit.makeDevice();
    const server = new kit.FakeServer();
    server.signers = [kit.signerOf(mod)];
    let prev: string | null = null;
    for (let v = 1; v <= version; v++) {
        const doc = kit.signDoc(engine, kit.bodyOf(v, prev, mod, rules as never), mod);
        prev = engine.contentHash(doc);
        server.publish(engine, doc);
    }
    const rt = new RulesRuntime({ serverId: kit.SERVER, engine, api: server.api, cache: new kit.MemoryCache(), now: () => 1_800_000_100 });
    rts.push(rt);
    await rt.refresh();
    expect(rt.getState().version).toBe(version);
    return verifierRulesOf(rt);
}

const SETTINGS: AutomodSettings = { allowKickBan: false, bypassAction: 'delete_timeout', bypassTimeoutSecs: 3600 };

const flagged = (over: Partial<FlaggedMessage> = {}): FlaggedMessage => ({
    channelId: CH, content: { type: 'text', text: INVITE }, stampedVersion: 1, authorUserId: AUTHOR, authorRoles: [], authorRolesStable: true, ...over,
});

const rule = (over: Record<string, unknown>) => ({ ...kit.BLOCK_INVITES, ...over });

describe('bypass: an unmodified app could not have sent it', () => {
    it('a Block-rule hit stamped with the running version is "sent from a modified app": delete + the owner\'s timeout', async () => {
        const d = decideAutomod(flagged(), await running([kit.BLOCK_INVITES]), SETTINGS);
        expect(d).toMatchObject({
            verdict: 'bypass', ruleId: 'preset.invite_links', versionUsed: 1, stampedVersion: 1,
            delete: true, timeoutSecs: 3600, warn: false, kick: false, ban: false,
        });
        expect(d.reason).toBe('Automod: sent from a modified app (No invite links)');
        expect(decisionActions(d)).toEqual(['timeout']);
    });

    it('the owner\'s choice of bypass action applies; kick / ban fall back to a timeout unless content kick / ban is allowed', async () => {
        const rules = await running([kit.BLOCK_INVITES]);
        expect(decideAutomod(flagged(), rules, { ...SETTINGS, bypassAction: 'delete' })).toMatchObject({ delete: true, timeoutSecs: null, kick: false, ban: false });
        expect(decideAutomod(flagged(), rules, { ...SETTINGS, bypassAction: 'delete_ban' })).toMatchObject({ delete: true, timeoutSecs: 3600, ban: false });
        expect(decideAutomod(flagged(), rules, { ...SETTINGS, bypassAction: 'delete_kick' })).toMatchObject({ delete: true, timeoutSecs: 3600, kick: false });
        expect(decideAutomod(flagged(), rules, { ...SETTINGS, allowKickBan: true, bypassAction: 'delete_ban' })).toMatchObject({ delete: true, timeoutSecs: null, ban: true });
        expect(decideAutomod(flagged(), rules, { ...SETTINGS, allowKickBan: true, bypassAction: 'delete_kick' })).toMatchObject({ delete: true, timeoutSecs: null, kick: true });
    });

    it('the bypass timeout is clamped to the moderation route\'s range', async () => {
        const rules = await running([kit.BLOCK_INVITES]);
        expect(decideAutomod(flagged(), rules, { ...SETTINGS, bypassTimeoutSecs: 5 }).timeoutSecs).toBe(60);
        expect(decideAutomod(flagged(), rules, { ...SETTINGS, bypassTimeoutSecs: 10 ** 9 }).timeoutSecs).toBe(28 * 24 * 3600);
    });

    it('the owner and admins are never punished, but the message still goes', async () => {
        const rules = await running([kit.BLOCK_INVITES]);
        for (const who of [{ authorIsOwner: true }, { authorIsAdmin: true }]) {
            const d = decideAutomod(flagged(who), rules, { ...SETTINGS, allowKickBan: true, bypassAction: 'delete_ban' });
            expect(d).toMatchObject({ verdict: 'bypass', delete: true, timeoutSecs: null, warn: false, kick: false, ban: false });
        }
    });
});

describe('every doubt is an ordinary hit, never a bypass', () => {
    it('a stamp that differs from the running version (the rules changed in between)', async () => {
        const rules = await running([kit.BLOCK_INVITES], 2);
        const d = decideAutomod(flagged({ stampedVersion: 1 }), rules, SETTINGS);
        expect(d).toMatchObject({ verdict: 'confirmed', ruleId: 'preset.invite_links', versionUsed: 2, stampedVersion: 1, delete: false, timeoutSecs: null });
        expect(d.reason).toBe('Automod: No invite links');
    });

    it('no stamp at all (an older app, or a mod-log copy the server never stamps)', async () => {
        const d = decideAutomod(flagged({ stampedVersion: null }), await running([kit.BLOCK_INVITES]), SETTINGS);
        expect(d.verdict).toBe('confirmed');
    });

    it('the author\'s roles are unknown (a role could have exempted them)', async () => {
        const d = decideAutomod(flagged({ authorRoles: null }), await running([kit.BLOCK_INVITES]), SETTINGS);
        expect(d.verdict).toBe('confirmed');
    });

    it('the author\'s roles changed around or after the send, or the server could not say (their roles at send time are unknown)', async () => {
        const rules = await running([rule({ exempt_roles: ['r-trusted'] })]);
        // Sent while holding the exempt role (their app rightly let it through), the role was taken away before the check: the
        // current roles say "blocked", but this is an ordinary hit, never "sent from a modified app".
        for (const authorRolesStable of [false, undefined]) {
            const d = decideAutomod(flagged({ authorRoles: ['r-other'], authorRolesStable }), rules, SETTINGS);
            expect(d).toMatchObject({ verdict: 'confirmed', ruleId: 'preset.invite_links', delete: false, timeoutSecs: null });
        }
    });

    it('an edit (edits are not checked before sending)', async () => {
        const d = decideAutomod(flagged({ content: { type: 'edit', target_id: TARGET, text: INVITE } }), await running([kit.BLOCK_INVITES]), SETTINGS);
        expect(d).toMatchObject({ verdict: 'confirmed', delete: false, editTargetId: null });
    });

    it('a sticker (generated text)', async () => {
        const d = decideAutomod(flagged({ content: { type: 'text', text: INVITE, sticker: { id: 'x' } } }), await running([kit.BLOCK_INVITES]), SETTINGS);
        expect(d.verdict).toBe('confirmed');
    });

    it('a flag-only rule: an honest app sends it (pre-send only notes it), so it is never a bypass', async () => {
        const d = decideAutomod(flagged(), await running([rule({ id: 'watch.invites', name: 'Watch invites', actions: [{ type: 'flag' }] })]), SETTINGS);
        expect(d).toMatchObject({ verdict: 'confirmed', ruleId: 'watch.invites', delete: false });
    });
});

describe('no hit: nothing happens', () => {
    it('clean text', async () => {
        expect(decideAutomod(flagged({ content: { type: 'text', text: 'hello there' } }), await running([kit.BLOCK_INVITES]), SETTINGS).verdict).toBe('not_confirmed');
    });

    it('an exempt role (the author\'s current roles are applied)', async () => {
        const rules = await running([rule({ exempt_roles: ['r-trusted'] })]);
        expect(decideAutomod(flagged({ authorRoles: ['r-trusted'] }), rules, SETTINGS).verdict).toBe('not_confirmed');
        expect(decideAutomod(flagged({ authorRoles: ['r-other'] }), rules, SETTINGS).verdict).toBe('bypass');
    });

    it('a "Test only" rule never acts, even when it would block', async () => {
        const rules = await running([rule({ mode: 'test', actions: [{ type: 'block' }, { type: 'delete' }, { type: 'timeout', duration_s: 900 }] })]);
        const d = decideAutomod(flagged(), rules, SETTINGS);
        expect(d).toMatchObject({ verdict: 'not_confirmed', delete: false, timeoutSecs: null });
    });

    it('content a rule cannot have matched (an attachment, a malformed row)', async () => {
        const rules = await running([kit.BLOCK_INVITES]);
        expect(decideAutomod(flagged({ content: { type: 'attachment', filename: 'discord.gg' } }), rules, SETTINGS).verdict).toBe('not_confirmed');
        expect(decideAutomod(flagged({ content: null }), rules, SETTINGS).verdict).toBe('not_confirmed');
        expect(decideAutomod(flagged({ content: { type: 'text', text: 42 } }), rules, SETTINGS).verdict).toBe('not_confirmed');
    });

    it('a server with no rule set', () => {
        const none: VerifierRules = { version: 0, evaluate: () => { throw new Error('must not be called'); }, ruleName: () => null };
        expect(decideAutomod(flagged(), none, SETTINGS).verdict).toBe('not_confirmed');
    });

    it('an engine that could not answer is "unverifiable" (another device retries), never a pass or a conviction', () => {
        const broken: VerifierRules = { version: 1, evaluate: () => null, ruleName: () => null };
        expect(decideAutomod(flagged(), broken, SETTINGS)).toMatchObject({ verdict: 'unverifiable', delete: false });
    });
});

describe('ordinary hits carry out the rule\'s own server actions', () => {
    const acting = (actions: unknown[]) => rule({ id: 'act.invites', name: 'Invites', actions: [{ type: 'block' }, ...actions] });

    it('delete + timeout (the rule\'s duration) + warn', async () => {
        const rules = await running([acting([{ type: 'delete' }, { type: 'timeout', duration_s: 900 }, { type: 'warn' }])]);
        const d = decideAutomod(flagged({ stampedVersion: null }), rules, SETTINGS);
        expect(d).toMatchObject({ verdict: 'confirmed', ruleId: 'act.invites', delete: true, timeoutSecs: 900, warn: true });
        expect(decisionActions(d)).toEqual(['timeout', 'warn']);
    });

    it('an edit: deletes the edit and the message it edited', async () => {
        const rules = await running([acting([{ type: 'delete' }])]);
        const d = decideAutomod(flagged({ content: { type: 'edit', target_id: TARGET, text: INVITE } }), rules, SETTINGS);
        expect(d).toMatchObject({ verdict: 'confirmed', delete: true, editTargetId: TARGET });
    });

    it('kick / ban only when the owner allowed content kick / ban; a ban makes the timeout moot', async () => {
        const rules = await running([acting([{ type: 'timeout' }, { type: 'ban' }])]);
        expect(decideAutomod(flagged({ stampedVersion: null }), rules, SETTINGS)).toMatchObject({ ban: false, timeoutSecs: 600 });
        expect(decideAutomod(flagged({ stampedVersion: null }), rules, { ...SETTINGS, allowKickBan: true })).toMatchObject({ ban: true, timeoutSecs: null });
    });

    it('the owner and admins are never punished by a rule either (the engine drops it), but the delete stands', async () => {
        const rules = await running([acting([{ type: 'delete' }, { type: 'timeout' }, { type: 'warn' }, { type: 'ban' }])]);
        const d = decideAutomod(flagged({ stampedVersion: null, authorIsOwner: true }), rules, { ...SETTINGS, allowKickBan: true });
        expect(d).toMatchObject({ delete: true, timeoutSecs: null, warn: false, ban: false });
    });

    it('timeout durations: the usual parameter names, clamped, default 10 minutes', () => {
        expect(timeoutSecsOf({ duration_s: 120 })).toBe(120);
        expect(timeoutSecsOf({ seconds: 30 })).toBe(60);
        expect(timeoutSecsOf({ secs: 10 ** 9 })).toBe(28 * 24 * 3600);
        expect(timeoutSecsOf({})).toBe(600);
        expect(timeoutSecsOf(null)).toBe(600);
    });

    it('the reason names the rule and never quotes the message', async () => {
        const d = decideAutomod(flagged({ stampedVersion: null }), await running([acting([{ type: 'delete' }])]), SETTINGS);
        expect(d.reason).toBe('Automod: Invites');
        expect(d.reason).not.toContain('discord.gg');
    });
});

describe('the bypass check judges what the sender\'s app judged', () => {
    it('it re-runs the PRE-SEND check (block), not the receiver check (hide)', async () => {
        const seen: string[] = [];
        const real = await running([kit.BLOCK_INVITES]);
        const spy: VerifierRules = { ...real, evaluate: (c, m, mode, a, o) => { seen.push(mode); return real.evaluate(c, m, mode, a, o) as RuleVerdict; } };
        expect(decideAutomod(flagged(), spy, SETTINGS).verdict).toBe('bypass');
        expect(seen).toEqual(['verifier', 'pre_send']);
    });

    it('mention tokens are shown as @names, as in the composer', async () => {
        let preText = '';
        const real = await running([kit.BLOCK_INVITES]);
        const spy: VerifierRules = { ...real, evaluate: (c, m, mode, a, o) => { if (mode === 'pre_send') preText = m.text; return real.evaluate(c, m, mode, a, o); } };
        decideAutomod(flagged({ content: { type: 'text', text: `<@u:${TARGET}:Bob> ${INVITE}` } }), spy, SETTINGS);
        expect(preText).toBe(`@Bob ${INVITE}`);
    });
});
