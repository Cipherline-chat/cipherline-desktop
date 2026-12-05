/**
 * The automod loop on a moderator's device (moderation 5.3): claim -> fetch by id -> decrypt here -> re-run the signed rules -> report ->
 * act. Real WASM engine, real signatures, real RulesRuntime; the API, the crypto bridge and the clock are fakes.
 */
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { loadRulesEngine } from './index';
import { RulesRuntime } from './rulesRuntime';
import * as kit from './rulesTestKit';
import { verifierRulesOf, type VerifierRules } from './automodVerdict';
import { AUTOMOD_HEARTBEAT_MS, AutomodVerifier, actionsFor, settingsFrom, type AutomodClaim, type AutomodClaimItem, type AutomodIo, type AutomodReport, type AutomodRow } from './automodVerifier';

type Engine = Awaited<ReturnType<typeof loadRulesEngine>>;
let engine: Engine;
beforeAll(async () => { engine = await loadRulesEngine(); });

const SID = kit.SERVER;
const CH = '11111111-1111-4111-8111-111111111111';
const AUTHOR = '22222222-2222-4222-8222-222222222222';
const MSG = '44444444-4444-4444-8444-444444444444';
const ALERT = '55555555-5555-4555-8555-555555555555';
const SETTINGS = { allow_kick_ban: false, bypass_action: 'delete_timeout', bypass_timeout_s: 3600 };

const rts: RulesRuntime[] = [];
afterEach(() => { while (rts.length) rts.pop()!.dispose(); });

async function running(rules: unknown[] = [kit.BLOCK_INVITES]): Promise<VerifierRules> {
    const mod = kit.makeDevice();
    const server = new kit.FakeServer();
    server.signers = [kit.signerOf(mod)];
    server.publish(engine, kit.signDoc(engine, kit.bodyOf(1, null, mod, rules as never), mod));
    const rt = new RulesRuntime({ serverId: SID, engine, api: server.api, cache: new kit.MemoryCache(), now: () => 1_800_000_100 });
    rts.push(rt);
    await rt.refresh();
    return verifierRulesOf(rt);
}

interface World {
    io: AutomodIo;
    claims: AutomodClaim[];
    rows: Map<string, AutomodRow | null>;
    contents: Map<string, unknown>;
    reports: Array<{ alertId: string; body: AutomodReport }>;
    acts: Array<{ userId: string; kind: string; secs?: number; reason: string }>;
    order: string[];
    timers: Array<{ ms: number; fn: () => void; cancelled: boolean }>;
    claimCalls: number;
    leaseLost: boolean;
    fetchFails: boolean;
    rules: VerifierRules | null;
}

function world(rules: VerifierRules | null): World {
    const w: World = {
        claims: [], rows: new Map(), contents: new Map(), reports: [], acts: [], order: [], timers: [],
        claimCalls: 0, leaseLost: false, fetchFails: false, rules, io: null as unknown as AutomodIo,
    };
    w.io = {
        claim: async () => { w.claimCalls++; return w.claims.shift() ?? { items: [], retry_at: null, settings: SETTINGS }; },
        fetchRow: async (_c, id) => { if (w.fetchFails) throw new Error('offline'); return w.rows.has(id) ? w.rows.get(id)! : null; },
        decrypt: async (_s, _c, row) => (w.contents.has(row.id) ? w.contents.get(row.id) : null),
        rules: async () => w.rules,
        author: async () => ({ roles: [], isOwner: false }),
        report: async (_s, alertId, body) => { w.order.push(`report:${body.verdict}`); w.reports.push({ alertId, body }); return w.leaseLost ? 'lease_lost' : 'ok'; },
        act: async (_s, userId, a, reason) => {
            w.order.push(`act:${a.kind}`);
            w.acts.push({ userId, kind: a.kind, ...(a.kind === 'timeout' ? { secs: a.secs } : {}), reason });
            if (a.kind === 'warn') throw Object.assign(new Error('409'), { status: 409 });
        },
        schedule: (fn, ms) => { const t = { ms, fn, cancelled: false }; w.timers.push(t); return () => { t.cancelled = true; }; },
        now: () => Date.parse('2026-12-04T12:00:00.000Z'),
        random: () => 0.5,
    };
    return w;
}

const one = (over: Partial<AutomodRow> = {}, content: unknown = { type: 'text', text: 'join https://discord.gg/abcdef' },
    item: Partial<AutomodClaimItem> = { author_roles_stable: true, author_roles: [] }) => (w: World) => {
    w.claims.push({ items: [{ alert_id: ALERT, channel_id: CH, message_id: MSG, ...item }], settings: SETTINGS });
    w.rows.set(MSG, { id: MSG, sender_user_id: AUTHOR, ruleset_version: 1, ...over });
    w.contents.set(MSG, content);
};

async function run(w: World): Promise<AutomodVerifier> {
    const v = new AutomodVerifier(w.io);
    v.setServers([SID]);
    await new Promise((r) => setTimeout(r, 30));
    return v;
}

describe('the automod loop', () => {
    it('a modified-app send: reports "bypass" (the server redacts) FIRST, then times the author out with a reason naming the rule', async () => {
        const w = world(await running());
        one()(w);
        await run(w);
        expect(w.reports).toEqual([{ alertId: ALERT, body: {
            verdict: 'bypass', rule_id: 'preset.invite_links', version_used: 1, stamped_version: 1, delete: true, actions: ['timeout'],
        } }]);
        expect(w.acts).toEqual([{ userId: AUTHOR, kind: 'timeout', secs: 3600, reason: 'Automod: sent from a modified app (No invite links)' }]);
        expect(w.order).toEqual(['report:bypass', 'act:timeout']);
    });

    it('without the server saying the author\'s roles were stable around the send, a Block hit is an ordinary one (no bypass action)', async () => {
        for (const item of [{}, { author_roles_stable: false, author_roles: [] }, { author_roles_stable: true }]) {
            const w = world(await running());
            one({}, undefined, item)(w);
            await run(w);
            expect(w.reports[0].body).toMatchObject({ verdict: 'confirmed', stamped_version: 1, delete: false });
            expect(w.acts).toEqual([]);
        }
    });

    it('the bypass re-check uses the roles the server reported, not this device\'s member list', async () => {
        const rules = await running([{ ...kit.BLOCK_INVITES, exempt_roles: ['r-trusted'] }]);
        // The member list on this device is stale (still shows the exempt role); the server says they hold no role now, stable.
        const w = world(rules);
        w.io.author = async () => ({ roles: ['r-trusted'], isOwner: false });
        one({}, undefined, { author_roles_stable: true, author_roles: [] })(w);
        await run(w);
        expect(w.reports[0].body).toMatchObject({ verdict: 'bypass', delete: true });
        // And the other way round: the server says they hold the exempt role: nothing to judge.
        const w2 = world(rules);
        one({}, undefined, { author_roles_stable: true, author_roles: ['r-trusted'] })(w2);
        await run(w2);
        expect(w2.reports[0].body).toMatchObject({ verdict: 'not_confirmed' });
    });

    it('another device took the flag over (409 LEASE_LOST): nothing is carried out', async () => {
        const w = world(await running());
        one()(w);
        w.leaseLost = true;
        await run(w);
        expect(w.reports).toHaveLength(1);
        expect(w.acts).toEqual([]);
    });

    it('an ordinary hit with no server actions is reported "confirmed" and nothing else happens (it waits in the Mod inbox)', async () => {
        const w = world(await running());
        one({ ruleset_version: null })(w);
        await run(w);
        expect(w.reports[0].body).toMatchObject({ verdict: 'confirmed', rule_id: 'preset.invite_links', delete: false, stamped_version: null });
        expect(w.reports[0].body).not.toHaveProperty('actions');
        expect(w.acts).toEqual([]);
    });

    it('a clean message: "not_confirmed", no actions', async () => {
        const w = world(await running());
        one({}, { type: 'text', text: 'hello' })(w);
        await run(w);
        expect(w.reports[0].body).toEqual({ verdict: 'not_confirmed', version_used: 1, stamped_version: 1 });
        expect(w.acts).toEqual([]);
    });

    it('a deleted or missing message is "gone" (never decrypted); one this device cannot open is "unverifiable"', async () => {
        const w = world(await running());
        one({ deleted: true })(w);
        await run(w);
        expect(w.reports.map(r => r.body)).toEqual([{ verdict: 'gone' }]);

        const w2 = world(await running());
        one()(w2);
        w2.contents.clear();
        await run(w2);
        expect(w2.reports.map(r => r.body)).toEqual([{ verdict: 'unverifiable' }]);
    });

    it('a network failure fetching the message reports nothing (the lease runs out and the flag is offered again)', async () => {
        const w = world(await running());
        one()(w);
        w.fetchFails = true;
        await run(w);
        expect(w.reports).toEqual([]);
    });

    it('a refused moderation call is skipped, never thrown or retried', async () => {
        const w = world(await running([{ ...kit.BLOCK_INVITES, actions: [{ type: 'block' }, { type: 'warn' }, { type: 'timeout', duration_s: 120 }] }]));
        one({ ruleset_version: null })(w);
        await run(w);
        expect(w.order).toEqual(['report:confirmed', 'act:warn', 'act:timeout']);
    });

    it('nothing to claim: sleeps until the server says a leased flag frees up (plus jitter), else the heartbeat', async () => {
        const w = world(await running());
        w.claims.push({ items: [], retry_at: '2026-12-04T12:00:40.000Z', settings: SETTINGS });
        await run(w);
        expect(w.timers.at(-1)!.ms).toBe(40_000 + 2_500);

        const w2 = world(await running());
        await run(w2);
        expect(w2.timers.at(-1)!.ms).toBe(AUTOMOD_HEARTBEAT_MS);
    });

    it('rules not available yet: claims nothing (a claimed flag would only sit leased), tries again later', async () => {
        const w = world(null);
        one()(w);
        await run(w);
        expect(w.claimCalls).toBe(0);
        expect(w.timers.at(-1)!.ms).toBe(60_000);
    });

    it('works through a backlog claim after claim, and a poke during a drain runs one more pass', async () => {
        const w = world(await running());
        for (let i = 0; i < 3; i++) {
            const id = `4444444${i}-4444-4444-8444-444444444444`;
            w.claims.push({ items: [{ alert_id: ALERT, channel_id: CH, message_id: id }], settings: SETTINGS });
            w.rows.set(id, { id, sender_user_id: AUTHOR, ruleset_version: null });
            w.contents.set(id, { type: 'text', text: 'hello' });
        }
        const v = await run(w);
        expect(w.reports).toHaveLength(3);
        const before = w.claimCalls;
        v.poke(SID); v.poke(SID); v.poke(SID);
        await new Promise((r) => setTimeout(r, 30));
        expect(w.claimCalls - before).toBeLessThanOrEqual(2);
    });

    it('switching automod off for a server stops it and cancels its timer; other servers are never claimed', async () => {
        const w = world(await running());
        const v = await run(w);
        const t = w.timers.at(-1)!;
        v.setServers([]);
        expect(t.cancelled).toBe(true);
        const calls = w.claimCalls;
        v.poke(SID);
        v.poke('some-other-server');
        await new Promise((r) => setTimeout(r, 30));
        expect(w.claimCalls).toBe(calls);
    });
});

describe('settings and actions', () => {
    it('unknown or missing settings fall back to the safe defaults', () => {
        expect(settingsFrom(undefined)).toEqual({ allowKickBan: false, bypassAction: 'delete_timeout', bypassTimeoutSecs: 3600 });
        expect(settingsFrom({ bypass_action: 'nuke', allow_kick_ban: 'yes' as never })).toMatchObject({ bypassAction: 'delete_timeout', allowKickBan: false });
        expect(settingsFrom({ bypass_action: 'delete_ban', allow_kick_ban: true, bypass_timeout_s: 600 })).toEqual({ allowKickBan: true, bypassAction: 'delete_ban', bypassTimeoutSecs: 600 });
    });

    it('a ban needs nothing else; a kick replaces a timeout', () => {
        const base = { verdict: 'confirmed', ruleId: 'r', ruleName: 'r', versionUsed: 1, stampedVersion: 1, delete: true, editTargetId: null, reason: 'x' } as const;
        expect(actionsFor({ ...base, timeoutSecs: 60, warn: true, kick: false, ban: true })).toEqual([{ kind: 'ban' }]);
        expect(actionsFor({ ...base, timeoutSecs: 60, warn: true, kick: true, ban: false })).toEqual([{ kind: 'warn' }, { kind: 'kick' }]);
        expect(actionsFor({ ...base, timeoutSecs: 60, warn: false, kick: false, ban: false })).toEqual([{ kind: 'timeout', secs: 60 }]);
    });
});
