import { describe, it, expect, vi } from 'vitest';
import { createKeyedStore, shallowEqualRecord } from './keyedStore';

describe('keyedStore', () => {
    it('set accepts a value or an updater and returns the live record from get()', () => {
        const s = createKeyedStore<number[]>();
        s.set({ a: [1] });
        s.set(prev => ({ ...prev, b: [2] }));
        expect(s.get()).toEqual({ a: [1], b: [2] });
    });
    it('an updater that returns the same object is a no-op (no notify)', () => {
        const s = createKeyedStore<number>();
        s.set({ a: 1 });
        const all = vi.fn(); s.subscribe(all);
        s.set(prev => prev);
        expect(all).not.toHaveBeenCalled();
    });
    it('key subscribers wake only for their own key', () => {
        const s = createKeyedStore<number[]>();
        const a = vi.fn(), b = vi.fn(), all = vi.fn();
        s.subscribeKey('a', a); s.subscribeKey('b', b); s.subscribe(all);
        const thread = [1];
        s.set({ a: thread, b: [9] });
        expect([a.mock.calls.length, b.mock.calls.length, all.mock.calls.length]).toEqual([1, 1, 1]);
        // a change to b, with a's array kept by reference, must not wake a
        s.set(prev => ({ ...prev, b: [9, 10] }));
        expect([a.mock.calls.length, b.mock.calls.length, all.mock.calls.length]).toEqual([1, 2, 2]);
    });
    it('unsubscribe stops notifications and cleans the key table', () => {
        const s = createKeyedStore<number>();
        const f = vi.fn();
        const off = s.subscribeKey('a', f);
        off();
        s.set({ a: 1 });
        expect(f).not.toHaveBeenCalled();
    });
    it('reset clears and wakes subscribers of keys that held data', () => {
        const s = createKeyedStore<number>({ a: 1 });
        const f = vi.fn(); s.subscribeKey('a', f);
        s.reset();
        expect(s.get()).toEqual({});
        expect(f).toHaveBeenCalledTimes(1);
    });
    it('a listener that unsubscribes while being notified does not break delivery', () => {
        const s = createKeyedStore<number>();
        const second = vi.fn();
        const off = s.subscribe(() => off());
        s.subscribe(second);
        s.set({ a: 1 });
        expect(second).toHaveBeenCalledTimes(1);
    });
});

describe('shallowEqualRecord', () => {
    it('compares keys and values', () => {
        expect(shallowEqualRecord({ a: 1 }, { a: 1 })).toBe(true);
        expect(shallowEqualRecord({ a: 1 }, { a: 2 })).toBe(false);
        expect(shallowEqualRecord({ a: 1 }, { a: 1, b: 2 })).toBe(false);
    });
});
