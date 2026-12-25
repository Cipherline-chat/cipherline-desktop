import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mem = vi.hoisted(() => new Map<string, string>());
vi.mock('../../utils/secureLocalStore', () => {
    const store = { getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => { mem.set(k, v); }, removeItem: (k: string) => { mem.delete(k); } };
    return { default: store, secureLocalStore: store };
});

import { firstOfTag, nextDue, setReminders, startReminderClock, takeDue, type DueReminder } from '../notify/reminders';

const app = { serverId: 's1', channelId: 'c1', appName: 'Event Calendar' };
const T = Date.parse('2026-12-23T18:00:00Z');
const MIN = 60_000;
const film = (at: number, until = at + 30 * MIN) => ({ tag: 'ev:film', at, until, text: 'Film starts at 19:00', open: { event: 'film' } });

describe('a member\'s own reminders', () => {
    beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(T); mem.clear(); });
    afterEach(() => { vi.useRealTimers(); });
    const clock = (over: Partial<Parameters<typeof startReminderClock>[0]> = {}) => {
        const shown: DueReminder[] = [];
        const stop = startReminderClock({ uid: 'u1', show: d => { shown.push(d); }, watching: () => false, ready: () => true, off: async () => false, ...over });
        return { shown, stop };
    };

    it('are shown once, at their time, with what the click opens', async () => {
        const c = clock();
        setReminders('u1', 'i1', app, [film(T + 10 * MIN)]);
        await vi.advanceTimersByTimeAsync(9 * MIN);
        expect(c.shown).toEqual([]);
        await vi.advanceTimersByTimeAsync(2 * MIN);
        expect(c.shown.map(d => [d.installId, d.serverId, d.reminder.text, d.reminder.open])).toEqual([['i1', 's1', 'Film starts at 19:00', { event: 'film' }]]);
        await vi.advanceTimersByTimeAsync(60 * MIN);
        expect(c.shown).toHaveLength(1);
        expect(mem.size).toBe(0);
        c.stop();
    });
    it('one that is due is shown even when the app sends its next list, without it, before the clock looked', async () => {
        const c = clock();
        setReminders('u1', 'i1', app, [film(T + 2_000), { ...film(T + 60 * MIN), tag: 'ev:next' }]);
        vi.setSystemTime(T + 2_100);
        setReminders('u1', 'i1', app, [{ ...film(T + 60 * MIN), tag: 'ev:next' }]);
        await vi.advanceTimersByTimeAsync(0);
        expect(c.shown.map(d => d.reminder.tag)).toEqual(['ev:film']);
        expect(nextDue('u1')).toBe(T + 60 * MIN);
        c.stop();
    });
    it('a new list replaces the old one, an empty one clears it, and another app\'s stay', () => {
        setReminders('u1', 'i1', app, [film(T + 10 * MIN)]);
        setReminders('u1', 'i2', app, [film(T + 50 * MIN)]);
        setReminders('u1', 'i1', app, [film(T + 20 * MIN)]);
        expect(nextDue('u1')).toBe(T + 20 * MIN);
        setReminders('u1', 'i1', app, []);
        expect(nextDue('u1')).toBe(T + 50 * MIN);
        expect(nextDue('u2')).toBeNull();
    });
    it('one that came due while Cipherline was closed shows at the next start, but not once it is over', async () => {
        setReminders('u1', 'i1', app, [film(T + 10 * MIN), { ...film(T + 5 * MIN, T + 8 * MIN), tag: 'ev:short' }]);
        vi.setSystemTime(T + 20 * MIN);
        const c = clock();
        await vi.advanceTimersByTimeAsync(0);
        expect(c.shown.map(d => d.reminder.tag)).toEqual(['ev:film']);
        expect(mem.size).toBe(0);
        c.stop();
    });
    it('waits for the app\'s server to be known, and lets go of one whose app never is', async () => {
        let there = false;
        const c = clock({ ready: () => there });
        setReminders('u1', 'i1', app, [film(T + MIN)]);
        await vi.advanceTimersByTimeAsync(5 * MIN);
        expect(c.shown).toEqual([]);
        there = true;
        await vi.advanceTimersByTimeAsync(MIN);
        expect(c.shown).toHaveLength(1);
        there = false;
        setReminders('u1', 'i1', app, [film(T + 10 * MIN, T + 12 * MIN)]);
        await vi.advanceTimersByTimeAsync(20 * MIN);
        expect(c.shown).toHaveLength(1);
        expect(mem.size).toBe(0);
        c.stop();
    });
    it('is quiet when the app is on screen or the member switched its notifications off; a question that fails does not silence it', async () => {
        const a = clock({ watching: () => true });
        setReminders('u1', 'i1', app, [{ ...film(T + MIN), tag: 'a' }]);
        await vi.advanceTimersByTimeAsync(3 * MIN); a.stop();
        expect(firstOfTag('i1', 'a', false)).toBe(false); // the calendar's own banner said it: the organiser's notice of it stays away
        const b = clock({ off: async () => true });
        setReminders('u1', 'i1', app, [{ ...film(T + 4 * MIN), tag: 'b' }]);
        await vi.advanceTimersByTimeAsync(3 * MIN); b.stop();
        const c = clock({ off: async () => { throw new Error('offline'); } });
        setReminders('u1', 'i1', app, [{ ...film(T + 7 * MIN), tag: 'c' }]);
        await vi.advanceTimersByTimeAsync(3 * MIN); c.stop();
        expect([a.shown.length, b.shown.length, c.shown.length]).toEqual([0, 0, 1]);
    });
    it('and the organiser\'s reminder of the same thing do not both show; two of one kind do', () => {
        expect(firstOfTag('i9', 'ev:x', true, T)).toBe(true);
        expect(firstOfTag('i9', 'ev:x', false, T + MIN)).toBe(false);
        expect(firstOfTag('i9', 'ev:x', false, T + 10 * MIN)).toBe(true);
        expect(firstOfTag('i9', 'ev:x', false, T + 11 * MIN)).toBe(true);
        expect(firstOfTag('i9', undefined, true, T)).toBe(true);
    });
    it('are bounded: 50 an app, 16 KB together', () => {
        const many = Array.from({ length: 60 }, (_, i) => ({ tag: `t${i}`, at: T + (i + 1) * MIN, until: T + 999 * MIN, text: 'x' }));
        setReminders('u1', 'i1', app, many);
        expect(takeDue('u1', T + 500 * MIN, () => true)).toHaveLength(50);
        expect(() => setReminders('u1', 'i1', app, many.slice(0, 40).map(r => ({ ...r, open: { pad: 'y'.repeat(900) } })))).toThrow(/16 KB/);
    });
});
