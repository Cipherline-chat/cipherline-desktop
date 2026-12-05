import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { loadRulesEngine, type RulesEngine } from './index';
import { RulesRuntime } from './rulesRuntime';
import { FakeServer, MemoryCache, bodyOf, makeDevice, signDoc, signerOf } from './rulesTestKit';
import { countMentions } from './mentionCount';

/** Mention-raid protection end to end: the runtime remembers how many people each of YOUR messages mentioned, and the engine blocks the one that passes the window. */
let engine: RulesEngine;
beforeAll(async () => { engine = await loadRulesEngine(); });
const made: RulesRuntime[] = [];
afterEach(() => { while (made.length) made.pop()!.dispose(); });

async function runtime(now: () => number) {
    const mod = makeDevice();
    const server = new FakeServer();
    server.signers = [signerOf(mod)];
    server.publish(engine, signDoc(engine, bodyOf(1, null, mod, [
        { id: 'import.1.mentions', kind: 'mentions', params: { max: 5, count_everyone: false, window_secs: 60, window_max: 10 }, actions: [{ type: 'block' }] },
    ]), mod));
    const rt = new RulesRuntime({ serverId: 'srv-1', engine, api: server.api, cache: new MemoryCache(), now });
    made.push(rt);
    await rt.refresh();
    return rt;
}
const ids = (n: number) => Array.from({ length: n }, (_, i) => `u${i}`);
const msg = (n: number) => ({ text: 'hey', mentions: { user_ids: ids(n) } });
const author = { user_id: 'me', roles: [] };

describe('mention-raid protection in the runtime', () => {
    it('several small mention messages add up; the one over the window is blocked, and a minute later it is allowed again', async () => {
        let t = 1_800_000_100;
        const rt = await runtime(() => t);
        expect(rt.evaluate('c1', msg(4), 'pre_send', author)!.outcome).toBe('allow');
        rt.noteMessage('c1', 'me', 'hey', t, countMentions(msg(4).mentions));
        t += 5;
        expect(rt.evaluate('c1', msg(4), 'pre_send', author)!.outcome).toBe('allow');
        rt.noteMessage('c1', 'me', 'hey again', t, 4);
        t += 5;
        const v = rt.evaluate('c1', msg(3), 'pre_send', author)!;
        expect(v.outcome).toBe('block');
        expect(v.hits[0].detail).toBe('mention_flood');
        t += 70;
        expect(rt.evaluate('c1', msg(3), 'pre_send', author)!.outcome).toBe('allow');
    });

    it('another person\'s mentions are not yours', async () => {
        const t = 1_800_000_100;
        const rt = await runtime(() => t);
        rt.noteMessage('c1', 'someone-else', 'hey', t, 9);
        expect(rt.evaluate('c1', msg(3), 'pre_send', author)!.outcome).toBe('allow');
    });

    it('a message with mentions but no words still counts (an empty fingerprint never trips the repeated-message rule)', async () => {
        const t = 1_800_000_100;
        const rt = await runtime(() => t);
        rt.noteMessage('c1', 'me', '', t, 9);
        expect(rt.evaluate('c1', msg(3), 'pre_send', author)!.outcome).toBe('block');
    });

    it('countMentions: unique people + roles + @everyone', () => {
        expect(countMentions(undefined)).toBe(0);
        expect(countMentions({ user_ids: ['a', 'a', 'b'], role_ids: ['r'], everyone: true })).toBe(4);
    });
});
