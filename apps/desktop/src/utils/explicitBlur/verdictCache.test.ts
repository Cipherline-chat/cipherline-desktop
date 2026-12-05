import { describe, it, expect, vi } from 'vitest';
import { VerdictCache, isRevealed, reveal, resetRevealsForTests, subscribeReveals } from './verdictCache';
import type { ExplicitScores } from './classifier';

const S = (porn: number): ExplicitScores => ({ Drawing: 0, Hentai: 0, Neutral: 1 - porn, Porn: porn, Sexy: 0 });

describe('VerdictCache', () => {
    it('computes once per key, concurrently and afterwards', async () => {
        const c = new VerdictCache();
        const compute = vi.fn(async () => S(0.9));
        const [a, b] = await Promise.all([c.resolve('k', compute), c.resolve('k', compute)]);
        expect(a).toBe(b);
        expect(await c.resolve('k', compute)).toEqual(S(0.9));
        expect(compute).toHaveBeenCalledTimes(1);
        expect(c.peek('k')).toEqual(S(0.9));
    });

    it('peek distinguishes "unknown yet" (undefined) from "no verdict" (null)', async () => {
        const c = new VerdictCache();
        expect(c.peek('x')).toBeUndefined();
        await c.resolve('x', async () => null);
        expect(c.peek('x')).toBeNull();
    });

    it('a throwing classifier is cached as "no verdict", never retried in a loop', async () => {
        const c = new VerdictCache();
        const compute = vi.fn(async () => { throw new Error('boom'); });
        expect(await c.resolve('e', compute)).toBeNull();
        expect(await c.resolve('e', compute)).toBeNull();
        expect(compute).toHaveBeenCalledTimes(1);
    });

    it('is bounded: oldest entries fall out, recently read ones survive', async () => {
        const c = new VerdictCache(3);
        for (const k of ['a', 'b', 'c']) await c.resolve(k, async () => S(0));
        c.peek('a');                                  // touch a
        await c.resolve('d', async () => S(0));       // evicts b (oldest untouched)
        expect(c.size).toBe(3);
        expect(c.peek('a')).toBeDefined();
        expect(c.peek('b')).toBeUndefined();
        expect(c.peek('d')).toBeDefined();
    });

    it('lives in memory only: IndexedDB is never opened', async () => {
        const g = globalThis as unknown as { indexedDB: { open: () => unknown } };
        const open = vi.spyOn(g.indexedDB, 'open');
        await new VerdictCache().resolve('k', async () => S(1));
        expect(open).not.toHaveBeenCalled();
    });
});

describe('reveal set', () => {
    it('reveals per key, notifies subscribers once, and is session-only', () => {
        resetRevealsForTests();
        const fn = vi.fn();
        const off = subscribeReveals(fn);
        expect(isRevealed('att1')).toBe(false);
        reveal('att1'); reveal('att1');
        expect(isRevealed('att1')).toBe(true);
        expect(isRevealed('att2')).toBe(false);
        expect(fn).toHaveBeenCalledTimes(1);
        off();
        resetRevealsForTests();
        expect(isRevealed('att1')).toBe(false);
    });
});
