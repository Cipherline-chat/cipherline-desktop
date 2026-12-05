// @vitest-environment jsdom
import { describe, it, expect, beforeEach } from 'vitest';
import { RaidSessionStore, SESSION_MAX_MESSAGES } from './raidSession';
import { hasRaidTap, subscribeRaidTap, tapRaidMessage, tapRaidJoin, __resetRaidTap, type RaidTapEvent } from './raidTap';
import { createPacer } from './raidActions';
import { layoutBubbles, hitBubble, bubblesInBox, bubbleRadius, BUBBLE_MAX } from './bubbleLayout';
import { parseRoster } from './useRaidSession';

const S = 'srv';
const T0 = 1_800_000_000_000;
const msg = (id: string, userId: string, content: unknown, ts = T0, mentionsEveryone = false): RaidTapEvent =>
    ({ kind: 'message', serverId: S, channelId: 'c', messageId: id, userId, ts, content, mentionsEveryone });

describe('raid session store', () => {
    let s: RaidSessionStore;
    beforeEach(() => { s = new RaidSessionStore(); });

    it('keeps text messages and labelled attachments; drops control messages (reactions, keys, pins)', () => {
        s.apply(msg('1', 'a', { type: 'text', text: 'hi there' }));
        s.apply(msg('2', 'a', { type: 'attachment', filename: 'cat.png' }));
        s.apply(msg('3', 'a', { type: 'reaction', target_id: '1', emoji: 'x', action: 'add' }));
        s.apply(msg('4', 'a', { type: 'channel_key' }));
        expect(s.messages.map(m => [m.id, m.text, m.note ?? null])).toEqual([['1', 'hi there', null], ['2', '', 'Attachment · cat.png']]);
    });

    it('mentions: the structured array, @everyone on the wire, or an inline token', () => {
        s.apply(msg('1', 'a', { type: 'text', text: 'x', mentions: [{ type: 'user', id: 'b' }] }));
        s.apply(msg('2', 'a', { type: 'text', text: 'x' }, T0, true));
        s.apply(msg('3', 'a', { type: 'text', text: 'yo <@u:abc:bob>' }));
        s.apply(msg('4', 'a', { type: 'text', text: 'no ping' }));
        expect(s.messages.map(m => m.mentions)).toEqual([true, true, true, false]);
    });

    it('ghost ping: the author deletes their own mention within 5 s (by id or by client_msg_id)', () => {
        s.apply(msg('1', 'a', { type: 'text', text: '<@u:x:bob>', client_msg_id: 'cm1' }));
        s.apply(msg('d1', 'a', { type: 'delete', target_id: 'cm1' }, T0 + 3000));
        expect(s.messages[0]).toMatchObject({ deletedAt: T0 + 3000, deletedBy: 'author', ghostPing: true });
    });

    it('a moderator deleting it, or a late delete, is not a ghost ping; it stays visible as deleted', () => {
        s.apply(msg('1', 'a', { type: 'text', text: '<@u:x:bob>' }));
        s.apply(msg('d', 'mod', { type: 'delete', target_id: '1' }, T0 + 1000));
        s.apply(msg('2', 'b', { type: 'text', text: '<@u:x:bob>' }));
        s.apply(msg('d2', 'b', { type: 'delete', target_id: '2' }, T0 + 9000));
        expect(s.messages.map(m => [m.deletedBy, !!m.ghostPing])).toEqual([['moderator', false], ['author', false]]);
        expect(s.messages).toHaveLength(2);
    });

    it('edits by the author update the text; edits by anyone else are ignored', () => {
        s.apply(msg('1', 'a', { type: 'text', text: 'before' }));
        s.apply(msg('e', 'b', { type: 'edit', target_id: '1', text: 'hijack' }));
        expect(s.messages[0].text).toBe('before');
        s.apply(msg('e2', 'a', { type: 'edit', target_id: '1', text: 'after' }));
        expect(s.messages[0].text).toBe('after');
    });

    it('moderator redactions (channel:messages_redacted) mark rows; duplicates are ignored', () => {
        s.apply(msg('1', 'a', { type: 'text', text: 'x' }));
        s.apply(msg('1', 'a', { type: 'text', text: 'x again' }));
        expect(s.redact(['1', 'zz'], T0 + 5)).toBe(1);
        expect(s.messages).toHaveLength(1);
        expect(s.messages[0].deletedBy).toBe('moderator');
    });

    it('is bounded and clear() wipes text', () => {
        for (let i = 0; i < SESSION_MAX_MESSAGES + 10; i++) s.apply(msg(String(i), 'a', { type: 'text', text: `m${i}` }));
        expect(s.messages).toHaveLength(SESSION_MAX_MESSAGES);
        expect(s.messages[0].id).toBe('10');
        const held = s.messages[0];
        s.clear();
        expect(s.messages).toEqual([]);
        expect(held.text).toBe('');
    });

    it('seeds joins from the roster once, skipping ones the live stream already has', () => {
        s.apply({ kind: 'join', serverId: S, userId: 'a', ts: T0 });
        s.seedJoins([{ userId: 'a', ts: T0 - 2000 }, { userId: 'b', ts: T0 - 60_000 }, { userId: 'old', ts: T0 - 2 * 3600_000 }], T0);
        s.seedJoins([{ userId: 'b', ts: T0 - 60_000 }], T0);
        expect(s.joins.map(j => j.userId).sort()).toEqual(['a', 'b']);
    });
});

describe('raid tap', () => {
    beforeEach(() => __resetRaidTap());
    it('is a no-op until a view for THAT server subscribes, and stops on unsubscribe', () => {
        const got: RaidTapEvent[] = [];
        const evt = { server_id: S, channel_id: 'c', message_id: 'm', sender_user_id: 'u', created_at: new Date(T0).toISOString() };
        tapRaidMessage(evt, { type: 'text', text: 'x' });
        expect(hasRaidTap(S)).toBe(false);
        const off = subscribeRaidTap(S, e => got.push(e));
        tapRaidMessage({ ...evt, server_id: 'other' }, { type: 'text', text: 'x' });
        tapRaidMessage(evt, { type: 'text', text: 'x' });
        tapRaidJoin(S, 'j');
        tapRaidJoin(S, 42);
        off();
        tapRaidMessage(evt, { type: 'text', text: 'x' });
        expect(got.map(e => e.kind)).toEqual(['message', 'join']);
        expect(got[0]).toMatchObject({ ts: T0, userId: 'u' });
        expect(hasRaidTap(S)).toBe(false);
    });
    it('a throwing subscriber never breaks delivery', () => {
        subscribeRaidTap(S, () => { throw new Error('boom'); });
        expect(() => tapRaidJoin(S, 'x')).not.toThrow();
    });
});

describe('pacer (stays under the API buckets)', () => {
    it('lets `limit` calls through per window, then waits for the oldest to age out', async () => {
        let t = 0;
        const slept: number[] = [];
        const p = createPacer(2, 60_000, { now: () => t, sleep: async (ms) => { slept.push(ms); t += ms; }, marginMs: 0 });
        await p.take(); await p.take();
        expect(slept).toEqual([]);
        expect(p.waitMs()).toBe(60_000);
        await p.take();
        expect(slept).toEqual([60_000]);
        expect(t).toBe(60_000);
    });
});

describe('bubble layout', () => {
    const P = (userId: string, count: number, mainChannelId = 'c1') => ({ userId, count, mainChannelId, lastTs: 0 });
    it('radius grows with posts and is capped', () => {
        expect(bubbleRadius(1)).toBeLessThan(bubbleRadius(9));
        expect(bubbleRadius(10_000)).toBe(26);
    });
    it('fits the box, groups by channel, never overlaps', () => {
        const posters = [...Array.from({ length: 40 }, (_, i) => P(`a${i}`, (i % 7) + 1, 'c1')), ...Array.from({ length: 20 }, (_, i) => P(`b${i}`, 2, 'c2'))];
        const { bubbles, clusters } = layoutBubbles(posters, 600, 300);
        expect(bubbles).toHaveLength(60);
        expect(clusters.map(c => c.channelId).sort()).toEqual(['c1', 'c2']);
        for (const b of bubbles) {
            expect(b.x - b.r).toBeGreaterThanOrEqual(-0.5);
            expect(b.x + b.r).toBeLessThanOrEqual(600.5);
            expect(b.y + b.r).toBeLessThanOrEqual(300.5);
        }
        for (let i = 0; i < bubbles.length; i++) for (let j = i + 1; j < bubbles.length; j++) {
            const a = bubbles[i], c = bubbles[j];
            expect(Math.hypot(a.x - c.x, a.y - c.y)).toBeGreaterThanOrEqual(a.r + c.r - 0.01);
        }
        const b0 = bubbles[0];
        expect(hitBubble(bubbles, b0.x, b0.y)?.userId).toBe(b0.userId);
        expect(bubblesInBox(bubbles, 0, 0, 600, 300)).toHaveLength(60);
    });
    it('caps the number of bubbles and handles an empty box', () => {
        expect(layoutBubbles(Array.from({ length: BUBBLE_MAX + 50 }, (_, i) => P(`u${i}`, 1)), 900, 500).bubbles).toHaveLength(BUBBLE_MAX);
        expect(layoutBubbles([P('a', 1)], 0, 0).bubbles).toEqual([]);
    });
});

describe('roster parsing (never trust the wire)', () => {
    it('drops malformed rows and folds an unknown age bucket to "older"', () => {
        const r = parseRoster({ rows: [{ user_id: 'a', account_age: 'lt1h', left: 'yes' }, { nope: 1 }, { user_id: 'b', account_age: 'weird' }], moderator_ids: ['m', 3] });
        expect(r!.rows.map(x => [x.user_id, x.account_age, x.left])).toEqual([['a', 'lt1h', false], ['b', 'older', false]]);
        expect(r!.moderator_ids).toEqual(['m']);
        expect(parseRoster(null)).toBeNull();
        expect(parseRoster({ rows: 'x' })).toBeNull();
    });
});

describe('display helpers', () => {
    it('mention tokens read as @name, never as raw ids', async () => {
        const { displayText, ago } = await import('./raidFormat');
        expect(displayText('<@u:00000000-0000-4000-8000-000000001002:mira> check your DMs')).toBe('@mira check your DMs');
        expect(displayText('hi <@r:abc:mods> and <@u:x:>')).toBe('hi @mods and @someone');
        expect([ago(5_000), ago(90_000), ago(2 * 3600_000), ago(3 * 86400_000)]).toEqual(['5s', '1m', '2h', '3d']);
    });
});
