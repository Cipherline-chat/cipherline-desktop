// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';

// The cl/ primitives read window.matchMedia at import time; hoisted so it exists before the imports below run.
vi.hoisted(() => {
    window.matchMedia = ((q: string) => ({ matches: true, media: q, onchange: null, addEventListener: () => {}, removeEventListener: () => {}, addListener: () => {}, removeListener: () => {}, dispatchEvent: () => false })) as unknown as typeof window.matchMedia;
});
import { FILTER_META, FILTER_ORDER, RESPONSE_COPY, fromScopeValue, responseTone, skipSummary, splitWords, toScopeValue } from './filterMeta';
import { moveItem } from './moveItem';
import { highlightPieces } from './TestPanel';
import { exportWords } from './ListsPanel';
import { PRESET_IDS, responsesFor } from '../../../utils/rules/rulePresets';

describe('filter rows', () => {
    it('every preset has a row, an icon and a response copy, in a stable order with no duplicates', () => {
        expect([...FILTER_ORDER].sort()).toEqual([...PRESET_IDS].sort());
        expect(new Set(FILTER_ORDER).size).toBe(FILTER_ORDER.length);
        for (const p of PRESET_IDS) expect(FILTER_META[p].icon).toBeTruthy();
        for (const p of PRESET_IDS) for (const r of responsesFor(p)) expect(RESPONSE_COPY[r].detail.length).toBeGreaterThan(10);
    });
    it('Test only is its own tone and Off is neutral (never red)', () => {
        expect(responseTone('test')).toBe('test');
        expect(responseTone('off')).toBe('off');
        for (const r of ['block', 'hide', 'alert'] as const) expect(responseTone(r)).toBe('on');
    });
    it('names who a filter skips', () => {
        const n = (id: string) => ({ a: 'Mods', b: 'Admins', c: 'Helpers' }[id] ?? id);
        expect(skipSummary([], n)).toBe('Nobody');
        expect(skipSummary(['a'], n)).toBe('Mods');
        expect(skipSummary(['a', 'b'], n)).toBe('Mods and Admins');
        expect(skipSummary(['a', 'b', 'c'], n)).toBe('Mods and 2 more');
    });
});

describe('scope mapping (kit <-> rule)', () => {
    it('everywhere / only / except round-trip, and an empty pick means everywhere', () => {
        expect(toScopeValue(undefined)).toEqual({ mode: 'everywhere', ids: [] });
        expect(toScopeValue({ channels: 'include', channel_ids: ['c1'] })).toEqual({ mode: 'only', ids: ['c1'] });
        expect(fromScopeValue({ mode: 'except', ids: ['c1', 'c1', 'c2'] })).toEqual({ channels: 'exclude', channel_ids: ['c1', 'c2'] });
        expect(fromScopeValue({ mode: 'only', ids: [] })).toEqual({ channels: 'all', channel_ids: [] });
    });
});

describe('rules list reorder', () => {
    it('moves an item, clamps, and never mutates', () => {
        const l = ['a', 'b', 'c'];
        expect(moveItem(l, 0, 2)).toEqual(['b', 'c', 'a']);
        expect(moveItem(l, 2, 0)).toEqual(['c', 'a', 'b']);
        expect(moveItem(l, 1, 99)).toEqual(['a', 'c', 'b']);
        expect(moveItem(l, 1, -5)).toEqual(['b', 'a', 'c']);
        expect(moveItem(l, 9, 0)).toEqual(l);
        expect(l).toEqual(['a', 'b', 'c']);
    });
});

describe('word lists', () => {
    it('splits pasted text on newlines and commas and drops blanks', () => {
        expect(splitWords('a, b\n\n c ,, d')).toEqual(['a', 'b', 'c', 'd']);
        expect(splitWords('   ')).toEqual([]);
    });
    it('exports one entry per line', () => { expect(exportWords(['x', 'y z'])).toBe('x\ny z\n'); });
});

describe('matched text', () => {
    it('splits around spans, merges overlaps and clips out-of-range ones', () => {
        expect(highlightPieces('join https://x.gg now', [[5, 15]])).toEqual([{ text: 'join ', hit: false }, { text: 'https://x.', hit: true }, { text: 'gg now', hit: false }]);
        expect(highlightPieces('abcdef', [[1, 3], [2, 5]])).toEqual([{ text: 'a', hit: false }, { text: 'bcde', hit: true }, { text: 'f', hit: false }]);
        expect(highlightPieces('abc', [[2, 99], [-4, 0]])).toEqual([{ text: 'ab', hit: false }, { text: 'c', hit: true }]);
        expect(highlightPieces('abc', [])).toEqual([{ text: 'abc', hit: false }]);
        expect(highlightPieces('', [[0, 3]])).toEqual([]);
    });
});
