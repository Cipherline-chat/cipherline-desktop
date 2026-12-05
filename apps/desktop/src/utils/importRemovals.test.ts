import { describe, expect, it } from 'vitest';
import {
    IMPORT_REMOVALS_MAX, IMPORT_REMOVALS_TTL_MS, addRemovals, importRemovalsKey, isRemovedImportRow, loadPendingRemovals,
    normalizeRemovals, parseRemovals, pruneRemovedImportRows, removalsFromServer, savePendingRemovals,
} from './importRemovals';

const NOW = 1_800_000_000_000;
const DEL = NOW - 5_000; // deletion instant
const BEFORE = new Date(DEL - 60_000).toISOString();
const AFTER = new Date(DEL + 60_000).toISOString();
const row = (id: string, mark?: { import_id?: string; import_author_id?: string }, timestamp: string = BEFORE) =>
    ({ id, timestamp, ...(mark ? { import_mark: mark } : {}) });

describe('pruneRemovedImportRows', () => {
    it('drops rows whose mark names a removed author or import, in every thread', () => {
        const threads = {
            a: [row('1', { import_id: 'I1', import_author_id: 'A1' }), row('2', { import_id: 'I1', import_author_id: 'A2' }), row('3')],
            b: [row('4', { import_id: 'I2', import_author_id: 'A2' })],
            c: [row('5')],
        };
        const out = pruneRemovedImportRows(threads, [{ import_author_id: 'a1', deleted_at: DEL }, { import_id: 'i2', deleted_at: DEL }]);
        expect(out.a.map(r => r.id)).toEqual(['2', '3']);
        expect(out.b).toEqual([]);
        expect(out.c).toBe(threads.c);
    });
    it('a row the SAME author got from a LATER import (created after deleted_at) is kept; one created before is pruned', () => {
        const threads = {
            a: [
                row('old', { import_id: 'I1', import_author_id: 'A1' }, BEFORE),
                row('exact', { import_id: 'I1', import_author_id: 'A1' }, new Date(DEL).toISOString()),
                row('new', { import_id: 'I9', import_author_id: 'A1' }, AFTER),
            ],
        };
        const out = pruneRemovedImportRows(threads, [{ import_author_id: 'A1', deleted_at: DEL }]);
        expect(out.a.map(r => r.id)).toEqual(['new']);
    });
    it('an import removal keeps rows created after it too', () => {
        const threads = { a: [row('1', { import_id: 'I1' }, BEFORE), row('2', { import_id: 'I1' }, AFTER)] };
        expect(pruneRemovedImportRows(threads, [{ import_id: 'I1', deleted_at: DEL }]).a.map(r => r.id)).toEqual(['2']);
    });
    it('never touches unmarked rows, however the removal reads', () => {
        const threads = { a: [row('1'), row('2')] };
        expect(pruneRemovedImportRows(threads, [{ import_id: 'I1', deleted_at: DEL }, { import_author_id: 'A1', deleted_at: DEL }])).toBe(threads);
    });
    it('keeps a marked row with no usable server time', () => {
        const threads = { a: [{ id: '1', import_mark: { import_id: 'I1' } }, { id: '2', timestamp: 'garbage', import_mark: { import_id: 'I1' } }] };
        expect(pruneRemovedImportRows(threads, [{ import_id: 'I1', deleted_at: DEL }])).toBe(threads);
    });
    it('returns the same object when nothing matches or the list is empty', () => {
        const threads = { a: [row('1', { import_id: 'I9', import_author_id: 'A9' })] };
        expect(pruneRemovedImportRows(threads, [{ import_id: 'I1', deleted_at: DEL }])).toBe(threads);
        expect(pruneRemovedImportRows(threads, [])).toBe(threads);
    });
    it('isRemovedImportRow ignores entries with neither id', () => {
        expect(isRemovedImportRow(row('1', { import_id: 'I1' }), [{ deleted_at: DEL }])).toBe(false);
    });
});

describe('pending list bounds', () => {
    it('drops entries older than 60 days, without deleted_at, and malformed ones', () => {
        const out = normalizeRemovals([
            { import_id: 'i1', at: NOW - 1000, deleted_at: DEL },
            { import_id: 'old', at: NOW - IMPORT_REMOVALS_TTL_MS - 1, deleted_at: DEL },
            { import_id: 'nodel', at: NOW },
            { at: NOW, deleted_at: DEL }, { import_id: 5, at: NOW, deleted_at: DEL }, 'x', null, { import_id: 'nots', at: 'x', deleted_at: DEL },
        ], NOW);
        expect(out.map(e => e.import_id)).toEqual(['i1']);
    });
    it('caps at the newest IMPORT_REMOVALS_MAX', () => {
        const many = Array.from({ length: IMPORT_REMOVALS_MAX + 50 }, (_, i) => ({ import_author_id: `a${i}`, at: NOW - i, deleted_at: DEL }));
        const out = normalizeRemovals(many, NOW);
        expect(out).toHaveLength(IMPORT_REMOVALS_MAX);
        expect(out[0].import_author_id).toBe('a0');
    });
    it('addRemovals dedupes, lower-cases and keeps the latest deleted_at', () => {
        const a = addRemovals([], [{ import_author_id: 'AA', deleted_at: 10 }, { import_author_id: 'aa', deleted_at: 20 }], NOW);
        expect(a).toHaveLength(1);
        expect(a[0].deleted_at).toBe(20);
        expect(addRemovals(a, [{ import_author_id: 'AA', deleted_at: 5 }], NOW + 5)[0].deleted_at).toBe(20);
    });
    it('parse tolerates garbage', () => {
        expect(parseRemovals('not json', NOW)).toEqual([]);
        expect(parseRemovals(null, NOW)).toEqual([]);
    });
});

describe('server list + store', () => {
    it('removalsFromServer maps both lists with their times and ignores junk', () => {
        const t = '2026-12-04T10:00:00.000Z';
        expect(removalsFromServer({ authors: [{ id: 'a', deleted_at: t }, { id: 3, deleted_at: t }, { id: 'b' }], imports: [{ id: 'i', deleted_at: t }] }))
            .toEqual([{ import_author_id: 'a', deleted_at: Date.parse(t) }, { import_id: 'i', deleted_at: Date.parse(t) }]);
        expect(removalsFromServer(undefined)).toEqual([]);
    });
    it('round-trips per account and clears when empty', () => {
        const mem = new Map<string, string>();
        const store = { getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => { mem.set(k, v); }, removeItem: (k: string) => { mem.delete(k); } };
        savePendingRemovals(store, 'u1', addRemovals([], [{ import_id: 'i1', deleted_at: DEL }], NOW));
        expect(mem.has(importRemovalsKey('u1'))).toBe(true);
        expect(loadPendingRemovals(store, 'u1', NOW)).toHaveLength(1);
        expect(loadPendingRemovals(store, 'u2', NOW)).toEqual([]);
        savePendingRemovals(store, 'u1', []);
        expect(mem.size).toBe(0);
    });
});
