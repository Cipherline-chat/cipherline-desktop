import { describe, it, expect } from 'vitest';
import {
    parseSentenceNumber, toSeconds, fromSeconds, unitPhrase, normaliseScope, scopeSummary, typedMatches, undoToast, UNDO_WINDOW_MS, EVERYWHERE,
} from './sentence';

describe('sentence numbers', () => {
    it('parses whole numbers inside the range', () => {
        expect(parseSentenceNumber('5', 1, 100)).toEqual({ value: 5, error: null });
        expect(parseSentenceNumber(' 12 ', 1, 100)).toEqual({ value: 12, error: null });
    });
    it('an empty box is "not set", not an error', () => {
        expect(parseSentenceNumber('', 1, 100)).toEqual({ value: null, error: null });
    });
    it.each(['abc', '1.5', '-3', '1e2', '٣'])('refuses %j in plain words', (t) => {
        expect(parseSentenceNumber(t, 1, 100).error).toBe('Use a whole number');
    });
    it('names the range when out of range, at both boundaries', () => {
        expect(parseSentenceNumber('0', 1, 100).error).toBe('Use 1 to 100');
        expect(parseSentenceNumber('101', 1, 100).error).toBe('Use 1 to 100');
        expect(parseSentenceNumber('1', 1, 100).value).toBe(1);
        expect(parseSentenceNumber('100', 1, 100).value).toBe(100);
        expect(parseSentenceNumber('2', 3, 3).error).toBe('Must be 3');
    });
});

describe('units', () => {
    it('converts both ways and picks the largest even unit', () => {
        expect(toSeconds(2, 'hours')).toBe(7200);
        expect(fromSeconds(7200)).toEqual({ amount: 2, unit: 'hours' });
        expect(fromSeconds(86400 * 28)).toEqual({ amount: 28, unit: 'days' });
        expect(fromSeconds(90)).toEqual({ amount: 90, unit: 'seconds' });
        expect(fromSeconds(60)).toEqual({ amount: 1, unit: 'minutes' });
    });
    it('uses the singular for exactly one', () => {
        expect(unitPhrase(1, 'hours')).toBe('1 hour');
        expect(unitPhrase(30, 'minutes')).toBe('30 minutes');
    });
});

describe('scope picker', () => {
    const name = (id: string) => ({ a: '#general', b: '#rules', c: '#memes' } as Record<string, string>)[id] ?? id;
    it('everywhere, only, except, with "and N more" past two', () => {
        expect(scopeSummary(EVERYWHERE, name)).toBe('Everywhere');
        expect(scopeSummary({ mode: 'only', ids: ['a'] }, name)).toBe('Only #general');
        expect(scopeSummary({ mode: 'only', ids: ['a', 'b'] }, name)).toBe('Only #general and #rules');
        expect(scopeSummary({ mode: 'except', ids: ['a', 'b', 'c'] }, name)).toBe('Everywhere except #general and 2 more');
    });
    it('only/except with nothing picked means everywhere (a rule can never apply to nothing)', () => {
        expect(normaliseScope({ mode: 'only', ids: [] })).toEqual(EVERYWHERE);
        expect(scopeSummary({ mode: 'except', ids: [] }, name)).toBe('Everywhere');
    });
    it('de-duplicates picks', () => {
        expect(normaliseScope({ mode: 'only', ids: ['a', 'a'] }).ids).toEqual(['a']);
    });
});

describe('type to confirm', () => {
    it('matches ignoring case and surrounding space, never an empty string', () => {
        expect(typedMatches(' 120 ', '120')).toBe(true);
        expect(typedMatches('game NIGHT', 'Game night')).toBe(true);
        expect(typedMatches('', '')).toBe(false);
        expect(typedMatches('12', '120')).toBe(false);
        expect(typedMatches('1200', '120')).toBe(false);
    });
});

describe('undo toast', () => {
    it('is a 10 second success toast with an Undo button that runs the undo', () => {
        let undone = 0;
        const t = undoToast({ message: 'Wren is timed out.', onUndo: () => { undone++; } });
        expect(t.durationMs).toBe(UNDO_WINDOW_MS);
        expect(UNDO_WINDOW_MS).toBe(10_000);
        expect(t.action.label).toBe('Undo');
        t.action.onClick();
        expect(undone).toBe(1);
    });
});
