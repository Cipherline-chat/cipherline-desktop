import { describe, it, expect } from 'vitest';
import { findWords } from './composerSpell';

const words = (t: string) => findWords(t).map(w => w.word);

describe('findWords', () => {
    it('finds plain words with their offsets', () => {
        expect(findWords('helo wrold')).toEqual([{ word: 'helo', start: 0, end: 4 }, { word: 'wrold', start: 5, end: 10 }]);
    });
    it('keeps inner apostrophes, drops trailing ones', () => {
        expect(words("don't 'quoted' rock’n")).toEqual(["don't", 'quoted', 'rock’n']);
    });
    it('skips handles, tags, shortcodes, paths, addresses, file names', () => {
        expect(words('@alice #general :smile: C:\\temp a/b example.com notes.txt')).toEqual([]);
    });
    it('skips abbreviations, one-letter words and words glued to digits', () => {
        expect(words('NASA a abc123 4you fine')).toEqual(['fine']);
    });
    it('handles non-Latin letters', () => {
        expect(words('привет мир')).toEqual(['привет', 'мир']);
    });
});
