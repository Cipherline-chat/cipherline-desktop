import { describe, expect, it } from 'vitest';
import { ANSWER_MS, SizeMemory } from './sizeMemory';

const small = { x: 0, y: 0, width: 400, height: 225 };
const full = { x: 0, y: 0, width: 1600, height: 900 };

describe('what the app said about its layout, across a change of size', () => {
    it('leaving full size: the video is drawn where it was at this size, not at the full-size spot', () => {
        const m = new SizeMemory<typeof small>();
        expect(m.pick(small, '800x660', 0).value).toBe(small);
        expect(m.pick(small, '1920x1000', 100).value).toBe(small);
        expect(m.pick(full, '1920x1000', 150).value).toBe(full);
        // Out of full size: the app has not answered yet.
        expect(m.pick(full, '800x660', 5_000)).toEqual({ value: small, until: 5_000 + ANSWER_MS });
        const again = { ...small };
        expect(m.pick(again, '800x660', 5_050)).toEqual({ value: again, until: null });
    });

    it('an app that says nothing new is taken at its word after a moment', () => {
        const m = new SizeMemory<typeof small>();
        m.pick(small, '800x660', 0);
        m.pick(full, '1920x1000', 10);
        m.pick(full, '800x660', 100);
        expect(m.pick(full, '800x660', 100 + ANSWER_MS).value).toBe(full);
    });

    it('a size never seen keeps the latest word, and giving the choice back forgets everything', () => {
        const m = new SizeMemory<typeof small | null>();
        m.pick(small, '800x660', 0);
        expect(m.pick(small, '1040x660', 1).value).toBe(small);
        expect(m.pick(null, '1040x660', 2).value).toBeNull();
        expect(m.pick(null, '800x660', 3).value).toBeNull();
    });
});
