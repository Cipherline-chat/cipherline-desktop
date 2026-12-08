import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import {
    decideBoot, checkStoreSync, readPointer, writePointer, clearPointer, readJournal, writeJournal, parseJournal,
    targetPathProblem, isBootstrapEntry, isSkippedProfileEntry, writeMarker, StorageFileCorrupt,
    POINTER_FILE, JOURNAL_FILE, MARKER_FILE, type MoveJournal, type StoragePointer,
} from './storage-location';

const J: MoveJournal = { v: 1, id: 'a', from: '/f', to: '/t/Cipherline', toDefault: false, storeId: 's', pid: 1, phase: 'copying', createdAt: 1 };
const P: StoragePointer = { v: 1, path: '/mnt/nas/Cipherline', storeId: 'sid' };

describe('decideBoot', () => {
    const base = { readJournal: () => null, readPointer: () => null, checkStore: () => 'ok' as const, smokeTest: false };

    it('no pointer → the default folder, without checking anything', () => {
        let checked = false;
        expect(decideBoot({ ...base, checkStore: () => { checked = true; return 'ok'; } })).toEqual({ kind: 'default' });
        expect(checked).toBe(false);
    });

    it('a reachable chosen folder → relocated', () => {
        expect(decideBoot({ ...base, readPointer: () => P })).toEqual({ kind: 'relocated', dir: P.path, storeId: 'sid' });
    });

    it.each(['missing-dir', 'missing-marker', 'other-store', 'error', 'timeout'] as const)(
        'a chosen folder that is %s → the missing prompt, NEVER the default folder', (check) => {
            expect(decideBoot({ ...base, readPointer: () => P, checkStore: () => check }))
                .toEqual({ kind: 'missing', dir: P.path, storeId: 'sid', reason: check });
        });

    it('an unreadable pointer → the missing prompt (falling back to default would open an empty store)', () => {
        expect(decideBoot({ ...base, readPointer: () => { throw new StorageFileCorrupt('/x', 'json'); } }))
            .toEqual({ kind: 'missing', dir: null, storeId: null, reason: 'pointer-corrupt' });
    });

    it('a journal → the move shell, before anything else', () => {
        expect(decideBoot({ ...base, readJournal: () => J, readPointer: () => P })).toEqual({ kind: 'move', journal: J });
    });

    it('a corrupt journal is ignored; the pointer (the commit point) decides', () => {
        expect(decideBoot({ ...base, readJournal: () => { throw new Error('bad'); }, readPointer: () => P }).kind).toBe('relocated');
    });

    it('the CI smoke test always uses the default folder', () => {
        expect(decideBoot({ ...base, smokeTest: true, readJournal: () => J, readPointer: () => P })).toEqual({ kind: 'default' });
    });
});

describe('files', () => {
    let dir: string;
    beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cl-storage-loc-')); });
    afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }); });

    it('pointer round-trips atomically and clears', () => {
        expect(readPointer(fs, dir)).toBeNull();
        writePointer(fs, dir, { path: '/a/Cipherline', storeId: 'x' });
        expect(readPointer(fs, dir)).toEqual({ v: 1, path: '/a/Cipherline', storeId: 'x' });
        expect(fs.existsSync(path.join(dir, `${POINTER_FILE}.tmp`))).toBe(false);
        clearPointer(fs, dir);
        expect(readPointer(fs, dir)).toBeNull();
    });

    it('a malformed pointer throws instead of reading as "no pointer"', () => {
        fs.writeFileSync(path.join(dir, POINTER_FILE), '{"v":1,"path":"relative","storeId":"x"}');
        expect(() => readPointer(fs, dir)).toThrow(StorageFileCorrupt);
        fs.writeFileSync(path.join(dir, POINTER_FILE), '{nope');
        expect(() => readPointer(fs, dir)).toThrow(StorageFileCorrupt);
    });

    it('Windows paths are accepted in a pointer', () => {
        fs.writeFileSync(path.join(dir, POINTER_FILE), JSON.stringify({ v: 1, path: 'E:\\Data\\Cipherline', storeId: 'x' }));
        expect(readPointer(fs, dir)?.path).toBe('E:\\Data\\Cipherline');
        fs.writeFileSync(path.join(dir, POINTER_FILE), JSON.stringify({ v: 1, path: '\\\\nas\\share\\Cipherline', storeId: 'x' }));
        expect(readPointer(fs, dir)?.path).toBe('\\\\nas\\share\\Cipherline');
    });

    it('journal round-trips; a bad shape is rejected', () => {
        writeJournal(fs, dir, J);
        expect(readJournal(fs, dir)).toEqual(J);
        expect(parseJournal({ ...J, phase: 'done' })).toBeNull();
        expect(parseJournal({ ...J, pid: 'x' })).toBeNull();
        fs.writeFileSync(path.join(dir, JOURNAL_FILE), '[]');
        expect(() => readJournal(fs, dir)).toThrow(StorageFileCorrupt);
    });

    it('checkStoreSync tells the cases apart', () => {
        expect(checkStoreSync(fs, path.join(dir, 'nope'), 's')).toBe('missing-dir');
        expect(checkStoreSync(fs, dir, 's')).toBe('missing-marker');
        fs.writeFileSync(path.join(dir, MARKER_FILE), 'garbage');
        expect(checkStoreSync(fs, dir, 's')).toBe('missing-marker');
        writeMarker(fs, dir, 'other');
        expect(checkStoreSync(fs, dir, 's')).toBe('other-store');
        writeMarker(fs, dir, 's');
        expect(checkStoreSync(fs, dir, 's')).toBe('ok');
        fs.writeFileSync(path.join(dir, 'file'), '');
        expect(checkStoreSync(fs, path.join(dir, 'file'), 's')).toBe('missing-dir');
    });
});

describe('targetPathProblem', () => {
    const boot = '/home/u/.config/Cipherline';
    it('accepts an unrelated folder', () => {
        expect(targetPathProblem('/mnt/nas', boot, boot, 'linux')).toBeNull();
        expect(targetPathProblem('/home/u', boot, boot, 'linux')).toBeNull();
    });
    it('rejects relative, same, nested and bootstrap targets', () => {
        expect(targetPathProblem('nas', boot, boot, 'linux')).toBe('not-absolute');
        expect(targetPathProblem('/mnt/nas', '/mnt/nas/Cipherline', boot, 'linux')).toBe('same-as-current');
        expect(targetPathProblem('/mnt/nas/Cipherline/sub', '/mnt/nas/Cipherline', boot, 'linux')).toBe('inside-current');
        expect(targetPathProblem('/home/u/.config/Cipherline/IndexedDB', boot, boot, 'linux')).toBe('inside-current');
        expect(targetPathProblem('/home/u/.config', '/mnt/nas/Cipherline', boot, 'linux')).toBe('inside-bootstrap');
    });
    it('Windows: case-insensitive, drive letters and UNC', () => {
        const wb = 'C:\\Users\\u\\AppData\\Roaming\\Cipherline';
        expect(targetPathProblem('E:\\', wb, wb, 'win32')).toBeNull();
        expect(targetPathProblem('\\\\nas\\share', wb, wb, 'win32')).toBeNull();
        expect(targetPathProblem('e:\\data', 'E:\\Data\\Cipherline', wb, 'win32')).toBe('same-as-current');
        expect(targetPathProblem('c:\\users\\u\\appdata\\roaming', 'E:\\Data\\Cipherline', wb, 'win32')).toBe('inside-bootstrap');
    });
    it('a sibling with a shared prefix is not "inside"', () => {
        expect(targetPathProblem('/mnt/nas/Cipherline-old', '/mnt/nas/Cipherline', boot, 'linux')).toBeNull();
    });
});

describe('entry filters', () => {
    it('bootstrap entries are never copied or cleaned up', () => {
        for (const n of [POINTER_FILE, JOURNAL_FILE, 'storage-shell', 'storage-cache', 'storage-set-aside-2026']) expect(isBootstrapEntry(n)).toBe(true);
        expect(isBootstrapEntry('IndexedDB')).toBe(false);
    });
    it('caches, singletons and the marker are skipped; the stores are not', () => {
        for (const n of ['Cache', 'Code Cache', 'GPUCache', 'SingletonLock', 'lockfile', MARKER_FILE]) expect(isSkippedProfileEntry(n)).toBe(true);
        for (const n of ['IndexedDB', 'secure-store.json', 'store.key', 'Local State', 'Local Storage', 'cipherline-gifs']) expect(isSkippedProfileEntry(n)).toBe(false);
    });
});
