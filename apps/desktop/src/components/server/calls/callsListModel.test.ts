import { describe, expect, it } from 'vitest';
import type { ChannelInfo, HuddleCallInfo } from '../../../hooks/useServers';
import { callsInOrder, countText, foldedCalls, isFull, keepIfSame, rowAction, runningTime, splitPeople, summarizeCalls } from './callsListModel';

const call = (id: string, participants: string[], at = '2026-12-24T10:00:00Z') => ({ call_id: id, huddle_id: 'r', name: id, spawner_user_id: null, spawned_at: at, participants }) as unknown as HuddleCallInfo;
const room = (id: string, kind = 'huddle') => ({ channel_id: id, kind }) as unknown as ChannelInfo;

describe('rowAction: a click never starts or leaves a call by accident', () => {
    const base = { calls: 0, mine: false, canConnect: true, canStart: true, cooling: false };
    it.each([
        ['empty', {}, 'start'], ['one call', { calls: 1 }, 'join'], ['several', { calls: 2 }, 'fold'], ['mine', { calls: 1, mine: true }, 'fold'],
        ['locked', { calls: 1, canConnect: false }, 'none'], ['empty, join-only', { canStart: false }, 'none'], ['running, join-only', { calls: 1, canStart: false }, 'join'],
        ['held back', { calls: 1, cooling: true }, 'none'], ['mine while held back', { calls: 1, mine: true, cooling: true }, 'fold'],
    ] as const)('%s', (_n, over, want) => expect(rowAction({ ...base, ...over })).toBe(want));
});

describe('splitPeople', () => {
    const ids = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'me'];
    it('you first, then whoever is on camera or sharing, the rest as they joined', () => {
        expect(splitPeople(ids, 'me', id => id === 'g', false)).toEqual({ shown: ['me', 'g', 'a', 'b', 'c'], rest: ['d', 'e', 'f'] });
        expect(splitPeople(ids, 'me', () => false, true).rest).toEqual([]);
    });
    it('six fit without "1 more", seven become five and two', () => {
        expect(splitPeople(ids.slice(0, 6), null, () => false, false).rest).toHaveLength(0);
        expect(splitPeople(ids.slice(0, 7), null, () => false, false).rest).toHaveLength(2);
    });
});

describe('summarizeCalls: what the channel list itself reads', () => {
    const rooms = [room('r'), room('q'), room('v', 'voice'), room('t', 'text')];
    const calls = { r: [call('c1', ['a']), call('c2', ['b'])] };
    const first = summarizeCalls({}, rooms, calls, { v: ['x'] }, 'c2', null);
    it('live calls, and which channel is mine', () => {
        expect(first).toEqual({ r: { live: 2, people: 1, mine: true }, v: { live: 1, people: 1, mine: false } });
        expect(foldedCalls(['r', 'q', 'v'], first)).toEqual({ live: 3, mine: ['r'] });
    });
    it('people coming and going keep the same object, so 200 rows are not redrawn', () => {
        expect(summarizeCalls(first, rooms, { r: [call('c1', ['a', 'z']), call('c2', ['b', 'y'])] }, { v: ['x', 'w'] }, 'c2', null)).toBe(first);
    });
    it('a call that ends changes only its channel', () => {
        const next = summarizeCalls(first, rooms, { r: [call('c1', ['a'])] }, { v: ['x'] }, null, null);
        expect(next).not.toBe(first);
        expect(next.r).toEqual({ live: 1, people: 1, mine: false });
        expect(next.v).toBe(first.v);
        expect(summarizeCalls(next, rooms, {}, {}, null, null)).toEqual({});
    });
    it('a voice channel I just joined counts before the server lists me', () => {
        expect(summarizeCalls({}, rooms, {}, {}, null, 'v').v).toEqual({ live: 1, people: 0, mine: true });
    });
});

describe('small things', () => {
    it('oldest call first, sorted once per array', () => {
        const list = [call('late', [], '2026-12-24T11:00:00Z'), call('early', [], '2026-12-24T09:00:00Z')];
        expect(callsInOrder(list).map(c => c.call_id)).toEqual(['early', 'late']);
        expect(callsInOrder(list)).toBe(callsInOrder(list));
        expect(callsInOrder(undefined)).toBe(callsInOrder([]));
    });
    it('limits, counts and clocks', () => {
        expect([isFull(2, 2), isFull(1, 2), isFull(9, null), isFull(9, 0)]).toEqual([true, false, false, false]);
        expect([countText(3, null), countText(3, 8)]).toEqual(['3', '3/8']);
        const at = '2026-12-24T10:00:00Z', t0 = Date.parse(at);
        expect([runningTime(at, t0 + 65_000), runningTime(at, t0 + 3_725_000), runningTime(at, t0 - 5_000), runningTime('?', t0)]).toEqual(['1:05', '1:02:05', '0:00', '0:00']);
    });
    it('keepIfSame', () => {
        const a = { x: 'Ada' };
        expect(keepIfSame(a, { x: 'Ada' })).toBe(a);
        expect(keepIfSame(a, { x: 'Ben' })).toEqual({ x: 'Ben' });
        expect(keepIfSame<string>(a, { x: 'Ada', y: 'B' })).not.toBe(a);
    });
});
