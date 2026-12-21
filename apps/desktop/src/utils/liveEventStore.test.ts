import { describe, it, expect, vi, afterEach } from 'vitest';
import { liveTyping, liveReceipts, voiceStateBus, resetLiveEvents } from './liveEventStore';

afterEach(() => { resetLiveEvents(); vi.useRealTimers(); });

describe('liveTyping', () => {
    it('notifies on a new typer, keeps the same Set until membership changes', () => {
        const l = vi.fn();
        const un = liveTyping.subscribe(l);
        liveTyping.start('c1', 'u1', 1000, 400);
        expect(l).toHaveBeenCalledTimes(1);
        const s1 = liveTyping.snapshot('c1');
        expect([...s1]).toEqual(['u1']);
        liveTyping.start('c1', 'u1', 1500, 400); // refresh: no notify
        liveTyping.start('c1', 'u1', 1600, 400);
        expect(l).toHaveBeenCalledTimes(1);
        expect(liveTyping.snapshot('c1')).toBe(s1);
        liveTyping.start('c1', 'u2', 1700, 400);
        expect(l).toHaveBeenCalledTimes(2);
        expect(liveTyping.snapshot('c1')).not.toBe(s1);
        liveTyping.stop('c1', 'u1'); liveTyping.stop('c1', 'u2');
        expect(liveTyping.snapshot('c1').size).toBe(0);
        un();
    });
    it('other conversations keep their snapshot identity', () => {
        liveTyping.start('a', 'u1', 1, 400);
        const a = liveTyping.snapshot('a');
        liveTyping.start('b', 'u2', 2, 400);
        expect(liveTyping.snapshot('a')).toBe(a);
    });
    it('expires stale entries without a stop', () => {
        vi.useFakeTimers();
        vi.setSystemTime(10_000);
        liveTyping.start('c', 'u', Date.now(), 400);
        expect(liveTyping.snapshot('c').size).toBe(1);
        vi.advanceTimersByTime(7000);
        expect(liveTyping.snapshot('c').size).toBe(0);
    });
    it('clears a user everywhere', () => {
        liveTyping.start('a', 'u', 1, 400); liveTyping.start('b', 'u', 1, 400);
        liveTyping.clearUser('u');
        expect(liveTyping.snapshot('a').size + liveTyping.snapshot('b').size).toBe(0);
    });
});

describe('liveReceipts', () => {
    it('updates one conversation; others keep identity', () => {
        liveReceipts.set('a', 'u', 5);
        const a = liveReceipts.snapshot('a');
        liveReceipts.set('b', 'u', 6);
        expect(liveReceipts.snapshot('a')).toBe(a);
        expect(liveReceipts.snapshot('b')).toEqual({ u: 6 });
        const l = vi.fn(); liveReceipts.subscribe(l);
        liveReceipts.set('b', 'u', 6);
        expect(l).not.toHaveBeenCalled();
    });
});

describe('voiceStateBus', () => {
    it('delivers every event in order', () => {
        const got: string[] = [];
        const un = voiceStateBus.subscribe(e => got.push(e.action));
        voiceStateBus.emit({ channel_id: 'c', user_id: 'u', action: 'join' });
        voiceStateBus.emit({ channel_id: 'c', user_id: 'u', action: 'leave' });
        un();
        voiceStateBus.emit({ channel_id: 'c', user_id: 'u', action: 'join' });
        expect(got).toEqual(['join', 'leave']);
    });
});
