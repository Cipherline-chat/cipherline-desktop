import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as crypto from 'crypto';
import { runMove, rollbackMove, locateStoreDir, setAsideBootstrapProfile, measureStore, isSwitched, MoveError, type MoveProgress } from './storage-move';
import {
    readPointer, writePointer, readJournal, writeJournal, readMarker, writeMarker, POINTER_FILE, JOURNAL_FILE,
    SHELL_PROFILE_DIR, STORE_SUBDIR, MARKER_FILE, type MoveJournal,
} from './storage-location';

let root: string;
let boot: string;

/** A fake profile: a few files at several depths, some caches, a Chromium singleton symlink. */
function makeProfile(dir: string): Record<string, string> {
    const files: Record<string, string> = {
        'secure-store.json': JSON.stringify({ a: crypto.randomBytes(64).toString('base64') }),
        'store.key': crypto.randomBytes(48).toString('hex'),
        'Local State': '{"os_crypt":{"encrypted_key":"RFBBUEk="}}',
        'IndexedDB/http_127.0.0.1_0.indexeddb.leveldb/000003.log': crypto.randomBytes(300_000).toString('binary'),
        'IndexedDB/http_127.0.0.1_0.indexeddb.leveldb/CURRENT': 'MANIFEST-000001\n',
        'IndexedDB/http_127.0.0.1_0.indexeddb.leveldb/LOCK': '',
        'cipherline-gifs/abc.enc': crypto.randomBytes(5000).toString('binary'),
    };
    for (const [rel, body] of Object.entries(files)) {
        fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
        fs.writeFileSync(path.join(dir, rel), body, 'binary');
    }
    fs.mkdirSync(path.join(dir, 'Cache', 'Cache_Data'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'Cache', 'Cache_Data', 'f_000001'), 'cache');
    fs.mkdirSync(path.join(dir, 'empty-dir'), { recursive: true });
    if (process.platform !== 'win32') fs.symlinkSync('host-1234', path.join(dir, 'SingletonLock'));
    return files;
}

function readTree(dir: string): Record<string, string> {
    const out: Record<string, string> = {};
    const walk = (rel: string) => {
        for (const n of fs.readdirSync(path.join(dir, rel))) {
            const r = rel ? path.join(rel, n) : n;
            const st = fs.lstatSync(path.join(dir, r));
            if (st.isDirectory()) walk(r);
            else if (st.isFile()) out[r] = fs.readFileSync(path.join(dir, r), 'binary');
        }
    };
    walk('');
    return out;
}

function journal(over: Partial<MoveJournal>): MoveJournal {
    return {
        v: 1, id: 'm1', from: boot, to: path.join(root, 'D', STORE_SUBDIR), toDefault: false,
        storeId: 'new-store', pid: 999_999_999, phase: 'pending', createdAt: 1, ...over,
    };
}

const env = () => ({ bootstrapDir: boot, isPidAlive: () => false, freeBytes: async () => null });

beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'cl-storage-move-'));
    boot = path.join(root, 'Cipherline');
    fs.mkdirSync(boot);
    fs.mkdirSync(path.join(root, 'D'));
});
afterEach(() => {
    fs.rmSync(root, { recursive: true, force: true });
});

describe('runMove: default folder → chosen folder', () => {
    it('copies every profile file byte-for-byte, writes the marker and pointer, then deletes the old copy', async () => {
        const files = makeProfile(boot);
        // Of the safe copies (store-safety.ts) only what is known goes along, not the copies.
        const safety = path.join(boot, 'store-safety', 'http_127.0.0.1_0');
        fs.mkdirSync(path.join(safety, 'g1', 'good'), { recursive: true });
        fs.writeFileSync(path.join(safety, 'g1', 'good', 'CURRENT'), 'x');
        fs.writeFileSync(path.join(safety, 'state.json'), '{"v":1}');
        fs.mkdirSync(path.join(boot, SHELL_PROFILE_DIR));
        fs.writeFileSync(path.join(boot, SHELL_PROFILE_DIR, 'x'), 'shell');
        const j = journal({});
        writeJournal(fs, boot, j);
        const stages: string[] = [];
        let last: MoveProgress | null = null;
        const res = await runMove(j, env(), p => { if (stages[stages.length - 1] !== p.stage) stages.push(p.stage); last = p; });

        expect(res.leftover).toBeNull();
        const copied = readTree(j.to);
        for (const [rel, body] of Object.entries(files)) expect(copied[rel], rel).toBe(body);
        // caches and singleton locks are not carried; the marker is
        expect(Object.keys(copied).some(k => k.startsWith('Cache'))).toBe(false);
        expect(fs.existsSync(path.join(j.to, 'SingletonLock'))).toBe(false);
        expect(fs.readdirSync(path.join(j.to, 'store-safety', 'http_127.0.0.1_0'))).toEqual(['state.json']);
        expect(fs.existsSync(path.join(j.to, 'empty-dir'))).toBe(true);
        expect(readMarker(fs, j.to)).toEqual({ v: 1, storeId: 'new-store' });
        expect(readPointer(fs, boot)).toEqual({ v: 1, path: j.to, storeId: 'new-store' });
        expect(readJournal(fs, boot)).toBeNull();
        // the old profile is gone from the default folder; the bootstrap entries stay
        expect(fs.readdirSync(boot).sort()).toEqual([POINTER_FILE, SHELL_PROFILE_DIR].sort());
        expect(fs.readFileSync(path.join(boot, SHELL_PROFILE_DIR, 'x'), 'utf8')).toBe('shell');
        expect(stages).toEqual(['waiting', 'preparing', 'copying', 'verifying', 'switching', 'cleaning']);
        expect(last!.done).toBe(last!.total);
        expect(last!.total).toBeGreaterThan(0);
    });

    it('waits for the old app process to exit before touching anything', async () => {
        makeProfile(boot);
        let calls = 0;
        const j = journal({});
        writeJournal(fs, boot, j);
        await runMove(j, { ...env(), isPidAlive: () => ++calls < 3, sleep: async () => {} });
        expect(calls).toBe(3);
        expect(readPointer(fs, boot)?.path).toBe(j.to);
    });

    it('gives up (app-still-running) when the old process never exits, without touching the old copy', async () => {
        const files = makeProfile(boot);
        let t = 0;
        const j = journal({});
        writeJournal(fs, boot, j);
        await expect(runMove(j, { ...env(), isPidAlive: () => true, sleep: async () => { t += 1000; }, now: () => t, pidWaitMs: 5000 }))
            .rejects.toMatchObject({ code: 'app-still-running' });
        expect(readTree(boot)['store.key']).toBe(files['store.key']);
        expect(readPointer(fs, boot)).toBeNull();
    });

    it('refuses a non-empty target on a first run', async () => {
        makeProfile(boot);
        const j = journal({});
        fs.mkdirSync(j.to, { recursive: true });
        fs.writeFileSync(path.join(j.to, 'someone-elses.txt'), 'keep me');
        await expect(runMove(j, env())).rejects.toMatchObject({ code: 'target-not-empty' });
        expect(fs.readFileSync(path.join(j.to, 'someone-elses.txt'), 'utf8')).toBe('keep me');
    });

    it('refuses when there is not enough free space', async () => {
        makeProfile(boot);
        const j = journal({});
        await expect(runMove(j, { ...env(), freeBytes: async () => 1000 })).rejects.toMatchObject({ code: 'no-space' });
        expect(readPointer(fs, boot)).toBeNull();
    });

    it('reports source-missing when the source folder is gone', async () => {
        const j = journal({ from: path.join(root, 'nope') });
        await expect(runMove(j, env())).rejects.toMatchObject({ code: 'source-missing' });
    });
});

describe('failures before the switch leave the old copy untouched and the pointer unchanged', () => {
    it('a copy failure mid-way: old copy intact, no pointer, and rollback removes the partial target', async () => {
        const files = makeProfile(boot);
        const j = journal({});
        writeJournal(fs, boot, j);
        let n = 0;
        await expect(runMove(j, { ...env(), beforeCopyFile: () => { if (++n === 3) throw new Error('EIO: share went away'); } }))
            .rejects.toMatchObject({ code: 'copy-failed' });
        expect(readPointer(fs, boot)).toBeNull();
        expect(readJournal(fs, boot)?.phase).toBe('copying');
        for (const [rel, body] of Object.entries(files)) expect(readTree(boot)[rel]).toBe(body);
        expect(await rollbackMove(readJournal(fs, boot)!, { bootstrapDir: boot })).toBe(true);
        expect(fs.existsSync(j.to)).toBe(false);
        expect(readJournal(fs, boot)).toBeNull();
        for (const [rel, body] of Object.entries(files)) expect(readTree(boot)[rel]).toBe(body);
    });

    it('a copy that does not read back identically is never switched to (verify-failed)', async () => {
        makeProfile(boot);
        const j = journal({});
        writeJournal(fs, boot, j);
        await expect(runMove(j, {
            ...env(),
            afterCopy: () => { fs.appendFileSync(path.join(j.to, 'store.key'), 'x'); }, // silent corruption on the target
        })).rejects.toMatchObject({ code: 'verify-failed' });
        expect(readPointer(fs, boot)).toBeNull();
        expect(readMarker(fs, j.to)).toBeNull();
        expect(fs.existsSync(path.join(boot, 'store.key'))).toBe(true);
    });

    it('cancel (abort) stops the copy; rollback then restores the pre-move state', async () => {
        makeProfile(boot);
        const j = journal({});
        writeJournal(fs, boot, j);
        const ac = new AbortController();
        await expect(runMove(j, { ...env(), beforeCopyFile: () => ac.abort() }, () => {}, ac.signal))
            .rejects.toBeInstanceOf(MoveError);
        await rollbackMove(readJournal(fs, boot)!, { bootstrapDir: boot });
        expect(fs.existsSync(j.to)).toBe(false);
        expect(readPointer(fs, boot)).toBeNull();
        expect(fs.existsSync(path.join(boot, 'store.key'))).toBe(true);
    });

    it('an interrupted copy resumes: the partial target is replaced, then the move completes', async () => {
        const files = makeProfile(boot);
        const j = journal({ phase: 'copying' });
        writeJournal(fs, boot, j);
        fs.mkdirSync(j.to, { recursive: true });
        fs.writeFileSync(path.join(j.to, 'store.key'), 'half-written'); // what a crash left behind
        await runMove(j, env());
        expect(readTree(j.to)['store.key']).toBe(files['store.key']);
        expect(readPointer(fs, boot)?.path).toBe(j.to);
    });
});

describe('after the switch', () => {
    it('a crash between the pointer write and the journal update is recognised as switched: only cleanup runs', async () => {
        makeProfile(boot);
        const to = path.join(root, 'D', STORE_SUBDIR);
        fs.mkdirSync(to, { recursive: true });
        fs.writeFileSync(path.join(to, 'store.key'), 'NEW');
        writeMarker(fs, to, 'new-store');
        writePointer(fs, boot, { path: to, storeId: 'new-store' });
        const j = journal({ phase: 'verified' });
        writeJournal(fs, boot, j);
        expect(isSwitched(j, readPointer(fs, boot))).toBe(true);
        const res = await runMove(j, env());
        expect(res.leftover).toBeNull();
        expect(fs.readFileSync(path.join(to, 'store.key'), 'utf8')).toBe('NEW'); // the new copy is not re-copied over
        expect(fs.existsSync(path.join(boot, 'store.key'))).toBe(false);
        expect(readJournal(fs, boot)).toBeNull();
        expect(await rollbackMove(j, { bootstrapDir: boot })).toBe(false); // nothing to roll back once switched
    });
});

describe('chosen folder → default folder', () => {
    it('moves back, clears the pointer, and deletes the chosen folder only because it holds our marker', async () => {
        const src = path.join(root, 'D', STORE_SUBDIR);
        fs.mkdirSync(src, { recursive: true });
        const files = makeProfile(src);
        writeMarker(fs, src, 'old-store');
        writePointer(fs, boot, { path: src, storeId: 'old-store' });
        // a stale leftover in the default folder from an earlier failed cleanup
        fs.writeFileSync(path.join(boot, 'Preferences'), 'stale');
        const j = journal({ from: src, to: boot, toDefault: true });
        writeJournal(fs, boot, j);
        const res = await runMove(j, env());
        expect(res.leftover).toBeNull();
        expect(readPointer(fs, boot)).toBeNull();
        const back = readTree(boot);
        for (const [rel, body] of Object.entries(files)) expect(back[rel], rel).toBe(body);
        expect(back[MARKER_FILE]).toBeUndefined();
        expect(fs.existsSync(src)).toBe(false);
        // the stale leftover was set aside, never deleted
        const aside = fs.readdirSync(boot).find(n => n.startsWith('storage-set-aside-'))!;
        expect(fs.readFileSync(path.join(boot, aside, 'Preferences'), 'utf8')).toBe('stale');
    });

    it('never deletes an old folder that lacks our marker: it is reported as a leftover', async () => {
        const src = path.join(root, 'D', STORE_SUBDIR);
        fs.mkdirSync(src, { recursive: true });
        makeProfile(src);
        writeMarker(fs, src, 'old-store');
        writePointer(fs, boot, { path: src, storeId: 'old-store' });
        const j = journal({ from: src, to: boot, toDefault: true });
        writeJournal(fs, boot, j);
        // the marker vanishes before cleanup (e.g. the user swapped the folder)
        const res = await runMove(j, { ...env(), afterCopy: () => fs.rmSync(path.join(src, MARKER_FILE)) });
        expect(res.leftover).toBe(src);
        expect(fs.existsSync(path.join(src, 'store.key'))).toBe(true);
    });
});

describe('helpers', () => {
    it('locateStoreDir accepts the store folder or its parent, and nothing without a marker', () => {
        const store = path.join(root, 'D', STORE_SUBDIR);
        fs.mkdirSync(store, { recursive: true });
        expect(locateStoreDir(fs, path.join(root, 'D'))).toBeNull();
        writeMarker(fs, store, 'sid');
        expect(locateStoreDir(fs, store)).toEqual({ dir: store, storeId: 'sid' });
        expect(locateStoreDir(fs, path.join(root, 'D'))).toEqual({ dir: store, storeId: 'sid' });
    });

    it('setAsideBootstrapProfile moves everything but bootstrap entries, and deletes nothing', async () => {
        makeProfile(boot);
        writePointer(fs, boot, { path: '/x/Cipherline', storeId: 's' });
        fs.writeFileSync(path.join(boot, JOURNAL_FILE), '{}');
        const aside = await setAsideBootstrapProfile(boot, () => 0);
        expect(aside).not.toBeNull();
        expect(fs.readdirSync(boot).sort()).toEqual([path.basename(aside!), JOURNAL_FILE, POINTER_FILE].sort());
        expect(fs.existsSync(path.join(aside!, 'store.key'))).toBe(true);
        expect(await setAsideBootstrapProfile(boot)).toBeNull(); // nothing left to set aside
    });

    it('measureStore counts what a move would carry (no caches)', async () => {
        const files = makeProfile(boot);
        const m = await measureStore(boot);
        expect(m.files).toBe(Object.keys(files).length);
        expect(m.bytes).toBe(Object.values(files).reduce((s, b) => s + Buffer.byteLength(b, 'binary'), 0));
    });
});
