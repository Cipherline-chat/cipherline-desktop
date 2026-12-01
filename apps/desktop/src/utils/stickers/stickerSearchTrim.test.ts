import { describe, it, expect } from 'vitest';
// The SOURCE, not '@cipherline/shared' (which resolves to a built dist/ that may predate this change).
import { stickerMatches } from '../../../../../packages/shared/stickers';

describe('stickerMatches trims colons linearly (CodeQL js/polynomial-redos)', () => {
    const s = { name: 'party', description: 'Party time', tags: ['fun'] };
    it('":party:" and "party" find the same sticker; colons alone match everything', () => {
        expect(stickerMatches(':party:', s)).toBe(true);
        expect(stickerMatches('::fun::', s)).toBe(true);
        expect(stickerMatches(':nope:', s)).toBe(false);
        expect(stickerMatches(':::', s)).toBe(true);
    });
    it('a huge run of colons answers at once', () => {
        const q = ':'.repeat(200_000) + 'x' + ':'.repeat(200_000);
        const t = performance.now();
        expect(stickerMatches(q, s)).toBe(false);
        expect(performance.now() - t).toBeLessThan(100);
    });
});
