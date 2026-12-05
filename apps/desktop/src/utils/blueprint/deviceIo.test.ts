// @vitest-environment jsdom
/**
 * Create-from-template, the DEVICE half, end to end on this device's real code: the rules registry, the one axios interceptor that
 * stamps every channel post, the real WASM engine and real Ed25519 signatures. Only the network is faked, by an axios adapter that
 * answers the routes the way the API does — including the channel-message route's rules gate (apps/api/src/servers/rules/
 * rules-post-gate.ts + ruleset.types.ts `summarise`): under a Block rule a post that declares an older rule-set version is
 * 409 RULESET_STALE, one that declares none is 412 RULESET_ENGINE_TOO_OLD.
 *
 * Regression (owner, 2026-12-01): "Your message filters are signed on this device and published. 1 info card couldn't be posted yet
 * (this server's keys are still syncing)." on a server created seconds earlier. The key was fine; the card was refused because this
 * device's rules runtime still declared the version it read BEFORE its own publish, and every failure read as "keys".
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { sign as nodeSign } from 'node:crypto';
import axios, { AxiosError, type AxiosAdapter, type AxiosResponse, type InternalAxiosRequestConfig } from 'axios';
import { TEMPLATES, type RuleSetDocument } from '@cipherline/shared';
import type { ClientSteps, BlueprintApi } from './blueprintApi';

const { loadRulesEngine } = await import('../rules/index');
const { RulesRuntime } = await import('../rules/rulesRuntime');
const reg = await import('../rules/rulesRegistry');
const kit = await import('../rules/rulesTestKit');
const { runClientSteps, describeOutcome } = await import('./clientSteps');
const { deviceClientStepsIo } = await import('./deviceIo');

type Engine = Awaited<ReturnType<typeof loadRulesEngine>>;
let engine: Engine;
beforeAll(async () => { engine = await loadRulesEngine(); });

const SID = kit.SERVER;
const WELCOME = '11111111-1111-4111-8111-111111111111';
const POLICY = '22222222-2222-4222-8222-222222222222';
const owner = kit.makeDevice('owner', 'owner-pc');
const otherMod = kit.makeDevice('mod2', 'mod2-pc');

// ------------------------------------------------------------------ the fake API

/** Mirrors the API's `summarise` + `requiredEngineFor`: the engine level a sender must declare to post here (0 = no Block rule covers it). */
function requiredEngine(doc: RuleSetDocument | null, channelId: string): number {
    let need = 0;
    for (const r of (doc?.rules ?? []) as unknown as Array<Record<string, unknown>>) {
        if (r.mode === 'test' || !(r.actions as Array<{ type: string }> ?? []).some(a => a.type === 'block')) continue;
        const scope = (r.scope ?? {}) as { channels?: string; channel_ids?: string[] };
        const ids = (scope.channel_ids ?? []).map(x => x.toLowerCase());
        const covered = scope.channels === 'include' ? ids.includes(channelId) : scope.channels === 'exclude' ? !ids.includes(channelId) : true;
        if (covered) need = Math.max(need, 1);
    }
    return need;
}

let server: InstanceType<typeof kit.FakeServer>;
let posts: Array<Record<string, unknown>>;
let refusals: string[];
/** Runs before a card post is judged (to let "another moderator" publish in between). */
let beforeCardPost: (() => void) | null;

const respond = (config: InternalAxiosRequestConfig, status: number, data: unknown): AxiosResponse => {
    const res = { data, status, statusText: String(status), headers: {}, config, request: {} } as AxiosResponse;
    if (status >= 400) throw new AxiosError(`Request failed with status code ${status}`, 'ERR_BAD_REQUEST', config, {}, res);
    return res;
};

const adapter: AxiosAdapter = async (config) => {
    const url = (config.url ?? '').split('?')[0];
    const method = (config.method ?? 'get').toLowerCase();
    const body = typeof config.data === 'string' ? JSON.parse(config.data) : (config.data ?? {});
    if (method === 'get' && url.endsWith(`/servers/${SID}/ruleset/signers`)) return respond(config, 200, { signers: server.signers });
    if (method === 'post' && url.endsWith(`/servers/${SID}/ruleset/policy-channel`)) return respond(config, 200, { channel_id: POLICY });
    if (method === 'post' && url.endsWith(`/channels/${POLICY}/messages`)) return respond(config, 201, { id: 'policy-msg' });
    if (method === 'put' && url.endsWith(`/servers/${SID}/ruleset`)) {
        const doc = body.doc as RuleSetDocument;
        if (doc.version !== (server.doc?.version ?? 0) + 1) return respond(config, 409, { code: 'RULESET_CONFLICT', version: server.doc?.version ?? 0 });
        server.publish(engine, doc);
        return respond(config, 200, { version: doc.version, hash: server.hash });
    }
    if (method === 'post' && url.endsWith(`/channels/${WELCOME}/messages`)) {
        beforeCardPost?.();
        const need = requiredEngine(server.doc, WELCOME);
        if (need > 0) {
            if (body.engine_level === undefined || body.engine_level < need || body.ruleset_version === undefined) {
                refusals.push('RULESET_ENGINE_TOO_OLD');
                return respond(config, 412, { code: 'RULESET_ENGINE_TOO_OLD', required_engine: need });
            }
            if (body.ruleset_version < server.doc!.version) {
                refusals.push('RULESET_STALE');
                return respond(config, 409, { code: 'RULESET_STALE', version: server.doc!.version });
            }
        }
        posts.push(body);
        return respond(config, 201, { id: `card-${posts.length}` });
    }
    return respond(config, 404, { message: `no fake route for ${method.toUpperCase()} ${url}` });
};

// ------------------------------------------------------------------ the fake device

/** Channel ids whose sender key this device holds (what the key ensurer mints / fetches). */
let keys: Map<string, number>;
const sign = (d: typeof owner, bytesB64: string) => ({ identityPub: d.publicKeyB64, sig: nodeSign(null, Buffer.from(bytesB64, 'base64'), d.privateKey).toString('base64') });

let rt: InstanceType<typeof RulesRuntime>;
const pinned: Array<[string, string, string]> = [];
const api = { pinCard: vi.fn(async (_sid: string, cid: string, mid: string, pos: string) => { pinned.push([cid, mid, pos]); }) } as unknown as BlueprintApi;

function gamingSteps(): ClientSteps {
    const bp = TEMPLATES.find(t => t.id === 'gaming')!.blueprint;
    const rules = bp.rules!.rules as unknown as Array<Record<string, unknown>>;
    const card = bp.info_cards![0];
    return {
        rules_to_publish: { rules, lists: bp.rules!.lists as unknown as Array<Record<string, unknown>>, rule_ids: rules.map(r => r.id as string) },
        info_cards: [{ ref: card.ref, channel_id: WELCOME, pin: card.pin ?? null, card: card.card as unknown as Record<string, unknown>, fallback_text: `${card.card.title}\n${card.card.body}` }],
        welcome_text: null,
    };
}

const realAdapter = axios.defaults.adapter;
beforeEach(() => {
    server = new kit.FakeServer();
    server.policyChannelId = POLICY;
    server.signers = [kit.signerOf(owner), kit.signerOf(otherMod)];
    posts = []; refusals = []; beforeCardPost = null; pinned.length = 0;
    keys = new Map();
    axios.defaults.adapter = adapter;
    (window as unknown as { electronAPI: unknown }).electronAPI = {
        signRuleSet: async (bytesB64: string) => sign(owner, bytesB64),
        encryptChannelMessage: async (json: string, channelId: string) => {
            const epoch = keys.get(channelId);
            if (epoch === undefined) throw new Error('no sender key for this channel');
            return { epoch, nonce_b64: 'bm9uY2U=', ciphertext_b64: Buffer.from(json).toString('base64'), signature_b64: 'c2ln' };
        },
    };
    reg.installRulesAxiosInterceptor();
    reg.bindRulesSession({ token: 't', userId: owner.user_id, deviceId: owner.device_id });
    reg.setPolicyKeyEnsurer(async (_sid, channelId) => { keys.set(channelId, 1); }); // the creator's device mints epoch 1
    rt = new RulesRuntime({ serverId: SID, engine, api: server.api, cache: new kit.MemoryCache() });
});
afterEach(() => {
    axios.defaults.adapter = realAdapter;
    reg.resetRulesRegistryForTests();
    rt.dispose();
});

const io = () => deviceClientStepsIo({ serverId: SID, token: 't', userId: owner.user_id, deviceId: owner.device_id, api });

describe('create from template: the info card posts on the first try', () => {
    it('the channel list has reached the rules host: the card declares the rule set this device JUST published (was 409 RULESET_STALE)', async () => {
        reg.setRuntimeForTests(SID, rt, [WELCOME]);
        const out = await runClientSteps(gamingSteps(), io());

        expect(out.rules).toBe('done');
        expect(server.doc?.version).toBe(1);
        expect(refusals).toEqual([]);
        expect(out.cards).toEqual([{ ref: 'i:welcome', state: 'done' }]);
        expect(out.pending).toBeNull();
        expect(posts).toHaveLength(1);
        expect(posts[0]).toMatchObject({ ruleset_version: 1, epoch: 1, sender_device_id: owner.device_id });
        expect(pinned).toEqual([[WELCOME, 'card-1', 'top']]);
        expect(describeOutcome(out)).toEqual({ tone: 'ok', lines: ['Your message filters are signed on this device and published.', '1 info card posted.'] });
    });

    it('a brand-new server whose channels the rules host has not seen yet: the card still declares a version (was 412 RULESET_ENGINE_TOO_OLD)', async () => {
        reg.setRuntimeForTests(SID, rt, []); // nothing noted for this server's channels
        const out = await runClientSteps(gamingSteps(), io());

        expect(refusals).toEqual([]);
        expect(out.cards).toEqual([{ ref: 'i:welcome', state: 'done' }]);
        expect(posts[0]).toMatchObject({ ruleset_version: 1 });
    });

    it('another moderator publishes between the catch-up and the post: one refetch and the same card goes through', async () => {
        reg.setRuntimeForTests(SID, rt, [WELCOME]);
        beforeCardPost = () => {
            beforeCardPost = null;
            const { sig_b64: _sig, ...v1 } = server.doc!;
            const body = { ...v1, version: 2, prev_hash: server.hash, signer: { user_id: otherMod.user_id, device_id: otherMod.device_id }, created_at: Math.floor(Date.now() / 1000) };
            server.publish(engine, kit.signDoc(engine, body, otherMod));
        };
        const out = await runClientSteps(gamingSteps(), io());

        expect(refusals).toEqual(['RULESET_STALE']);
        expect(out.cards).toEqual([{ ref: 'i:welcome', state: 'done' }]);
        expect(posts).toHaveLength(1);
        expect(posts[0]).toMatchObject({ ruleset_version: 2 });
    });

    it('when the key really is not there, the card is kept for the retry and the message says keys (and only then)', async () => {
        reg.setRuntimeForTests(SID, rt, [WELCOME]);
        reg.setPolicyKeyEnsurer(async (_sid, channelId) => { if (channelId === WELCOME) throw new Error('policy channel key not ready'); keys.set(channelId, 1); });
        const out = await runClientSteps(gamingSteps(), io());

        expect(out.rules).toBe('done');
        expect(out.cards).toEqual([{ ref: 'i:welcome', state: 'failed', reason: 'keys' }]);
        expect(out.pending?.info_cards.map(c => c.ref)).toEqual(['i:welcome']);
        expect(posts).toHaveLength(0); // never posted in plaintext, never posted at all
        expect(describeOutcome(out).lines.join(' ')).toMatch(/1 info card couldn’t be posted yet \(this server’s keys are still syncing\)/);
    });
});
