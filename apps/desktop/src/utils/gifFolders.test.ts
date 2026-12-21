import { describe, expect, it } from 'vitest';
import {
    cleanFolderName, createFolderIn, deleteFolderIn, effectiveFolderId, folderInitials, folderNameProblem,
    isValidFolder, liveFolders, mergeGifFolders, parseFolders, pruneGifFolders, renameFolderIn,
    GIF_FOLDERS_MAX, GIF_FOLDER_NAME_MAX, type GifFolder,
} from './gifFolders';
import { mergeGifLibraries, moveGifsToFolder, type GifEntry, type GifLibraryState } from './gifLibrarySync';
import { nextSectionedIndex } from './gifGridNav';

const f = (id: string, name: string, at: number, extra: Partial<GifFolder> = {}): GifFolder => ({ id, name, createdAt: 1, at, ...extra });
const gif = (id: string, addedAt = 10, folderId?: string): GifEntry => ({
    id, source: 'local', fileName: `${id}.enc`, mimeType: 'image/gif', addedAt, ...(folderId ? { folderId } : {}),
});

describe('folder names', () => {
    it('trims, collapses spaces, strips control characters, caps length', () => {
        expect(cleanFolderName('  Reaction \n  GIFs \u0007')).toBe('Reaction GIFs');
        expect(cleanFolderName('x'.repeat(99))).toHaveLength(GIF_FOLDER_NAME_MAX);
        expect(cleanFolderName('   ')).toBe('');
    });
    it('reports empty, duplicate (any case) and full', () => {
        const list = [f('a', 'Cats', 1)];
        expect(folderNameProblem(list, '  ')).toBe('empty');
        expect(folderNameProblem(list, 'cats')).toBe('duplicate');
        expect(folderNameProblem(list, 'CATS', 'a')).toBeNull(); // renaming itself
        expect(folderNameProblem(list, 'Dogs')).toBeNull();
        const full = Array.from({ length: GIF_FOLDERS_MAX }, (_, i) => f(`f${i}`, `F${i}`, 1));
        expect(folderNameProblem(full, 'One more')).toBe('full');
        // a deleted folder's name is free again and does not count
        expect(folderNameProblem([f('a', '', 2, { deleted: true })], 'Cats')).toBeNull();
    });
    it('initials', () => {
        expect(folderInitials('Reaction GIFs')).toBe('RG');
        expect(folderInitials('memes')).toBe('ME');
        expect(folderInitials('😀 happy')).toBe('😀H');
        expect(folderInitials('Cats & dogs')).toBe('CD');
        expect(folderInitials('!!!')).toBe('?');
    });
});

describe('validation (snapshots are untrusted)', () => {
    it('rejects malformed folders', () => {
        expect(isValidFolder(f('ok', 'Cats', 1))).toBe(true);
        expect(isValidFolder(f('../x', 'Cats', 1))).toBe(false);
        expect(isValidFolder(f('ok', '', 1))).toBe(false);
        expect(isValidFolder(f('ok', ' padded ', 1))).toBe(false);
        expect(isValidFolder(f('ok', '', 1, { deleted: true }))).toBe(true);
        expect(isValidFolder({ id: 'ok', name: 'Cats', createdAt: 1, at: NaN })).toBe(false);
        expect(parseFolders('nope')).toEqual([]);
        expect(parseFolders([f('b', 'B', 1), 7, f('a', 'A', 1), f('a', 'A2', 5)]).map(x => x.name)).toEqual(['A2', 'B']);
    });
});

describe('merge', () => {
    it('last write wins per folder; commutative and idempotent', () => {
        const a = [f('x', 'Old', 1), f('y', 'Y', 1)];
        const b = [f('x', 'New', 5), f('z', 'Z', 3)];
        const ab = mergeGifFolders(a, b), ba = mergeGifFolders(b, a);
        expect(ab).toEqual(ba);
        expect(ab.find(x => x.id === 'x')!.name).toBe('New');
        expect(mergeGifFolders(ab, ab)).toEqual(ab);
    });
    it('a later delete wins; on an exact tie the folder is kept', () => {
        expect(liveFolders(mergeGifFolders([f('x', 'X', 1)], [f('x', '', 2, { deleted: true })]))).toEqual([]);
        expect(liveFolders(mergeGifFolders([f('x', 'X', 2)], [f('x', '', 2, { deleted: true })]))).toHaveLength(1);
    });
    it('create / rename / delete stamp past the stored time (clock skew)', () => {
        let list = createFolderIn([], 'x', 'Cats', 100);
        list = renameFolderIn(list, 'x', 'Kats', 50); // device clock behind
        expect(list[0]).toMatchObject({ name: 'Kats', at: 101 });
        list = deleteFolderIn(list, 'x', 10);
        expect(list[0]).toMatchObject({ deleted: true, at: 102, name: '' });
    });
    it('prunes only old tombstones', () => {
        const list = [f('a', 'A', 0), f('b', '', 0, { deleted: true }), f('c', '', 990, { deleted: true })];
        expect(pruneGifFolders(list, 1000, 100).map(x => x.id)).toEqual(['a', 'c']);
        const same = [f('a', 'A', 0)];
        expect(pruneGifFolders(same, 1000, 1)).toBe(same);
    });
    it('a GIF in a folder that is gone shows as not in a folder', () => {
        expect(effectiveFolderId('x', new Set(['x']))).toBe('x');
        expect(effectiveFolderId('gone', new Set(['x']))).toBeNull();
        expect(effectiveFolderId(undefined, new Set())).toBeNull();
    });
});

describe('library merge carries folders and moves', () => {
    const base = (): GifLibraryState => ({ entries: [gif('g1'), gif('g2')], ledger: { g1: 10, g2: 10 }, folders: [f('x', 'X', 1)] });

    it('moving a GIF re-stamps it so the move wins on the other device', () => {
        const a = moveGifsToFolder(base(), ['g1'], 'x', 50);
        expect(a.entries.find(e => e.id === 'g1')!.folderId).toBe('x');
        expect(a.ledger.g1).toBe(50);
        const other = base();
        const merged = mergeGifLibraries(other, a);
        expect(merged.entries.find(e => e.id === 'g1')!.folderId).toBe('x');
        // and back out
        const out = moveGifsToFolder(a, ['g1'], null, 60);
        expect(out.entries.find(e => e.id === 'g1')!.folderId).toBeUndefined();
        expect(mergeGifLibraries(a, out).entries.find(e => e.id === 'g1')!.folderId).toBeUndefined();
    });
    it('a move that changes nothing is the same object', () => {
        const s = base();
        expect(moveGifsToFolder(s, ['g1'], null, 50)).toBe(s);
        expect(moveGifsToFolder(s, ['nope'], 'x', 50)).toBe(s);
    });
    it('a snapshot with no folders field (older client) leaves local folders alone', () => {
        const local = base();
        const merged = mergeGifLibraries(local, { entries: local.entries, ledger: local.ledger });
        expect(merged).toBe(local);
    });
    it('an older client republishing a GIF without folderId at the same stamp does not undo the folder', () => {
        const local = moveGifsToFolder(base(), ['g1'], 'x', 50);
        const stripped = { entries: local.entries.map(({ folderId: _drop, ...e }) => e), ledger: local.ledger };
        expect(mergeGifLibraries(local, stripped).entries.find(e => e.id === 'g1')!.folderId).toBe('x');
    });
    it('remote folders merge in', () => {
        const local: GifLibraryState = { entries: [], ledger: {}, folders: [] };
        const merged = mergeGifLibraries(local, { entries: [], ledger: {}, folders: [f('y', 'Y', 3)] });
        expect(merged.folders!.map(x => x.id)).toEqual(['y']);
    });
});

describe('sectioned grid keyboard', () => {
    // Favorites: 4 tiles, folder A: 2, folder B (empty): 0, folder C: 5; 3 columns
    const sizes = [4, 2, 0, 5];
    it('moves down within, then into the next non-empty section at the same column', () => {
        expect(nextSectionedIndex(0, 'ArrowDown', sizes, 3)).toBe(3);
        expect(nextSectionedIndex(1, 'ArrowDown', sizes, 3)).toBe(3);   // ragged row → last tile
        expect(nextSectionedIndex(3, 'ArrowDown', sizes, 3)).toBe(4);   // into A, col 0
        expect(nextSectionedIndex(5, 'ArrowDown', sizes, 3)).toBe(7);   // A col 1 → skip empty B → C col 1
        expect(nextSectionedIndex(10, 'ArrowDown', sizes, 3)).toBe(10); // bottom
    });
    it('moves up across sections and to the search box from the top row', () => {
        expect(nextSectionedIndex(7, 'ArrowUp', sizes, 3)).toBe(5);
        expect(nextSectionedIndex(4, 'ArrowUp', sizes, 3)).toBe(3);
        expect(nextSectionedIndex(2, 'ArrowUp', sizes, 3)).toBe('search');
    });
    it('left/right/home/end walk the flat order', () => {
        expect(nextSectionedIndex(3, 'ArrowRight', sizes, 3)).toBe(4);
        expect(nextSectionedIndex(0, 'End', sizes, 3)).toBe(10);
        expect(nextSectionedIndex(0, 'x', sizes, 3)).toBeNull();
    });
});
