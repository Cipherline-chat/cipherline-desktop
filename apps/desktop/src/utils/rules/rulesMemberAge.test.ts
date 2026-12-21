import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { loadRulesEngine, type RulesEngine } from './index';
import { RulesRuntime } from './rulesRuntime';
import { FakeServer, MemoryCache, SERVER, bodyOf, makeDevice, signDoc, signerOf } from './rulesTestKit';

/**
 * "Hold links from brand-new members" (member_age < 1 day) blocked EVERYONE: no caller sent the member's join date, and the engine
 * treats a missing fact as "the condition holds". The runtime now fills the join date in from what this device knows.
 */
let engine: RulesEngine;
beforeAll(async () => { engine = await loadRulesEngine(); });

const NOW = 1_800_000_100;
const DAY = 86_400;
const LINKS_NEW = { id: 'rule.links_new_members', name: 'Hold links from brand-new members', kind: 'links', params: { mode: 'allow', domains: [] },
    conditions: [{ type: 'member_age', op: 'lt', secs: DAY }], actions: [{ type: 'block' }], explanation: 'Links unlock after 1 day in the server.' };
const LINK = 'my server https://example.com/x';
const made: RulesRuntime[] = [];
afterEach(() => { while (made.length) made.pop()!.dispose(); });

async function runtime(joined: Record<string, number | undefined>) {
    const mod = makeDevice('mod1', 'dev1');
    const server = new FakeServer();
    server.signers = [signerOf(mod)];
    server.publish(engine, signDoc(engine, bodyOf(1, null, mod, [LINKS_NEW] as never), mod));
    const rt = new RulesRuntime({
        serverId: SERVER, engine, api: server.api, cache: new MemoryCache(), now: () => NOW,
        authorFacts: (u) => (joined[u] === undefined ? {} : { memberJoinedAt: joined[u] }),
        selfUserId: () => 'me',
    });
    made.push(rt);
    await rt.refresh();
    return rt;
}
const send = (rt: RulesRuntime, user: string) => rt.evaluate('c1', { text: LINK }, 'pre_send', { user_id: user })!.outcome;

describe('member_age rule uses the real join date', () => {
    it('a member of 8 days may post a link; one of 1 hour may not', async () => {
        const rt = await runtime({ me: NOW - 8 * DAY, newbie: NOW - 3600 });
        expect(send(rt, 'me')).toBe('allow');
        expect(send(rt, 'newbie')).toBe('block');
    });
    it('NEGATIVE CONTROL: with no join date known the engine still blocks (the old bug)', async () => {
        const rt = await runtime({});
        expect(send(rt, 'me')).toBe('block');
    });
    it('own join date unknown = hold ("still loading"); known = no hold; someone else is never held', async () => {
        const unknown = await runtime({});
        expect(unknown.channelHold('c1', { user_id: 'me' })).toBe('lists');
        expect(unknown.channelHold('c1', { user_id: 'other' })).toBeNull();
        const known = await runtime({ me: NOW - 8 * DAY });
        expect(known.channelHold('c1', { user_id: 'me' })).toBeNull();
    });
    it('receivers and the automod verifier see the same join date', async () => {
        const rt = await runtime({ old: NOW - 8 * DAY, newbie: NOW - 3600 });
        expect(rt.evaluate('c1', { text: LINK }, 'on_receipt', { user_id: 'old' })!.outcome).toBe('allow');
        expect(rt.evaluate('c1', { text: LINK }, 'on_receipt', { user_id: 'newbie' })!.outcome).not.toBe('allow');
        expect(rt.evaluateForVerifier('c1', { text: LINK }, 'verifier', { user_id: 'old' }, false)?.outcome).toBe('allow');
    });
});
