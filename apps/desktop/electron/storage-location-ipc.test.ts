import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { registerStorageLocationIpc, decidePreflight, hasRoomFor, STORAGE_STATUS_CHANNEL, STORAGE_MOVE_ABORTED_CHANNEL, QUIT_GRACE_MS, MONITOR_INTERVAL_MS, type StorageIpcDeps, type StoragePreflight } from './storage-location-ipc';
import { readJournal, readPointer, readMarker, writePointer, STORE_SUBDIR } from './storage-location';

let root: string;
let boot: string;

function setup(over: Partial<StorageIpcDeps> = {}) {
    const handlers = new Map<string, (...a: unknown[]) => unknown>();
    const sent: { channel: string; payload: unknown }[] = [];
    const relaunch = vi.fn();
    const deps: StorageIpcDeps = {
        handle: (c, fn) => { handlers.set(c, fn); },
        bootstrapDir: boot,
        currentDir: boot,
        relocatedStoreId: null,
        platform: 'linux',
        pickFolder: async () => path.join(root, 'D'),
        pickExistingFolder: async () => path.join(root, 'D'),
        keyProtection: () => 'os_keystore',
        relaunch,
        send: (channel, payload) => sent.push({ channel, payload }),
        classify: async () => ({ kind: 'local', fsType: 'ext4' }),
        writeSpeed: async () => 200,
        freeBytes: async () => 10 * 1024 ** 3,
        measure: async () => ({ bytes: 1000 }),
        pid: 4242,
        now: () => 7,
        ...over,
    };
    const reg = registerStorageLocationIpc(deps);
    const call = <T>(c: string, ...a: unknown[]) => handlers.get(c)!({}, ...a) as Promise<T>;
    return { call, sent, relaunch, reg, handlers };
}

beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'cl-storage-ipc-'));
    boot = path.join(root, 'Cipherline');
    fs.mkdirSync(boot);
    fs.mkdirSync(path.join(root, 'D'));
});
afterEach(() => { fs.rmSync(root, { recursive: true, force: true }); vi.useRealTimers(); });

describe('decidePreflight', () => {
    const ok = { pathProblem: null, targetNonEmpty: false, writeMBps: 100, free: 1e12, needed: 1e6, kind: 'local' as const, keyProtection: 'os_keystore' as const };
    it('a good folder has no problem', () => expect(decidePreflight(ok)).toBeNull());
    it('path problems come first', () => expect(decidePreflight({ ...ok, pathProblem: 'inside-current', targetNonEmpty: true })).toBe('inside-current'));
    it('non-empty / unwritable / full', () => {
        expect(decidePreflight({ ...ok, targetNonEmpty: true })).toBe('not-empty');
        expect(decidePreflight({ ...ok, writeMBps: null })).toBe('not-writable');
        expect(decidePreflight({ ...ok, free: 1e6 })).toBe('no-space');
    });
    it('a weak (obfuscated / plaintext) master key may not go to a network share, but may go to a local drive', () => {
        expect(decidePreflight({ ...ok, kind: 'network', keyProtection: 'obfuscated' })).toBe('weak-key-network');
        expect(decidePreflight({ ...ok, kind: 'network', keyProtection: 'plaintext' })).toBe('weak-key-network');
        expect(decidePreflight({ ...ok, kind: 'network', keyProtection: 'os_keystore' })).toBeNull();
        expect(decidePreflight({ ...ok, kind: 'local', keyProtection: 'obfuscated' })).toBeNull();
    });
    it('unknown free space does not block', () => expect(hasRoomFor(null, 1e15)).toBe(true));
});

describe('choose → start-move', () => {
    it('a chosen folder is preflighted and its token starts the move: journal written, app relaunched', async () => {
        const { call, relaunch } = setup();
        const pf = await call<StoragePreflight>('storage-location:choose');
        expect(pf.problem).toBeNull();
        expect(pf.target).toBe(path.join(root, 'D', STORE_SUBDIR));
        expect(pf.token).toBeTruthy();
        expect(await call('storage-location:start-move', pf.token)).toEqual({ ok: true });
        const j = readJournal(fs, boot)!;
        expect(j).toMatchObject({ from: boot, to: pf.target, toDefault: false, pid: 4242, phase: 'pending', createdAt: 7 });
        expect(relaunch).toHaveBeenCalledTimes(1);
    });

    it('start-move accepts only the current token, once', async () => {
        const { call, relaunch } = setup();
        const pf = await call<StoragePreflight>('storage-location:choose');
        expect(await call('storage-location:start-move', 'forged')).toEqual({ ok: false });
        expect(await call('storage-location:start-move', { path: '/etc' })).toEqual({ ok: false });
        expect(readJournal(fs, boot)).toBeNull();
        expect(await call('storage-location:start-move', pf.token)).toEqual({ ok: true });
        expect(await call('storage-location:start-move', pf.token)).toEqual({ ok: false });
        expect(relaunch).toHaveBeenCalledTimes(1);
    });

    it('a blocked folder gets no token', async () => {
        const { call } = setup({ classify: async () => ({ kind: 'network', fsType: 'cifs' }), keyProtection: () => 'obfuscated' });
        const pf = await call<StoragePreflight>('storage-location:choose');
        expect(pf.problem).toBe('weak-key-network');
        expect(pf.token).toBeNull();
    });

    it('a slow write marks the location slow', async () => {
        const { call } = setup({ writeSpeed: async () => 3 });
        const pf = await call<StoragePreflight>('storage-location:choose');
        expect(pf.slow).toBe(true);
        expect(pf.problem).toBeNull();
    });

    it('a target that already holds files is refused', async () => {
        fs.mkdirSync(path.join(root, 'D', STORE_SUBDIR));
        fs.writeFileSync(path.join(root, 'D', STORE_SUBDIR, 'x'), '');
        const { call } = setup();
        expect((await call<StoragePreflight>('storage-location:choose')).problem).toBe('not-empty');
    });

    it('cancelling the picker returns null and starts nothing', async () => {
        const { call } = setup({ pickFolder: async () => null });
        expect(await call('storage-location:choose')).toBeNull();
    });

    it('a new preflight invalidates the previous token', async () => {
        const { call } = setup();
        const a = await call<StoragePreflight>('storage-location:choose');
        await call<StoragePreflight>('storage-location:choose');
        expect(await call('storage-location:start-move', a.token)).toEqual({ ok: false });
    });
});

describe('back to default', () => {
    it('is refused when already in the default folder', async () => {
        const { call } = setup();
        const pf = await call<StoragePreflight>('storage-location:preflight-default');
        expect(pf.problem).toBe('already-default');
        expect(pf.token).toBeNull();
    });
    it('from a chosen folder, writes a toDefault journal', async () => {
        const cur = path.join(root, 'D', STORE_SUBDIR);
        const { call } = setup({ currentDir: cur, relocatedStoreId: 'sid', check: async () => 'ok' });
        const pf = await call<StoragePreflight>('storage-location:preflight-default');
        expect(pf.problem).toBeNull();
        await call('storage-location:start-move', pf.token);
        expect(readJournal(fs, boot)).toMatchObject({ from: cur, to: boot, toDefault: true });
    });
});

describe('reachability monitor', () => {
    it('does not run for the default folder', async () => {
        const check = vi.fn(async () => 'missing-dir' as const);
        const { call, sent } = setup({ check });
        expect(await call('storage-location:recheck')).toEqual({ reachable: true, check: 'ok' });
        expect(check).not.toHaveBeenCalled();
        expect(sent).toHaveLength(0);
    });

    it('tells the renderer when a chosen folder goes away and when it comes back (only on change)', async () => {
        vi.useFakeTimers();
        let answer: 'ok' | 'timeout' = 'ok';
        const { sent, reg } = setup({ currentDir: '/mnt/nas/Cipherline', relocatedStoreId: 'sid', check: async () => answer });
        await vi.advanceTimersByTimeAsync(MONITOR_INTERVAL_MS);
        expect(sent).toHaveLength(0);
        answer = 'timeout';
        await vi.advanceTimersByTimeAsync(MONITOR_INTERVAL_MS);
        await vi.advanceTimersByTimeAsync(MONITOR_INTERVAL_MS);
        expect(sent).toEqual([{ channel: STORAGE_STATUS_CHANNEL, payload: { reachable: false, check: 'timeout' } }]);
        answer = 'ok';
        await vi.advanceTimersByTimeAsync(MONITOR_INTERVAL_MS);
        expect(sent[1]).toEqual({ channel: STORAGE_STATUS_CHANNEL, payload: { reachable: true, check: 'ok' } });
        reg.stop();
    });
});

describe('a cancelled quit', () => {
    it('withdraws the journal and tells the renderer when the app is still running after the grace period', async () => {
        vi.useFakeTimers();
        const { call, sent } = setup();
        const pf = await call<StoragePreflight>('storage-location:choose');
        await call('storage-location:start-move', pf.token);
        expect(readJournal(fs, boot)).not.toBeNull();
        await vi.advanceTimersByTimeAsync(QUIT_GRACE_MS);
        expect(readJournal(fs, boot)).toBeNull();
        expect(sent).toContainEqual({ channel: STORAGE_MOVE_ABORTED_CHANNEL, payload: { reason: 'quit-cancelled' } });
    });
});

describe('restore from an existing data folder', () => {
    const store = () => path.join(root, 'D', STORE_SUBDIR);
    const makeProfile = (dir: string) => {
        fs.mkdirSync(dir, { recursive: true });
        fs.writeFileSync(path.join(dir, 'store.key'), 'wrapped');
        fs.writeFileSync(path.join(dir, 'secure-store.json'), '{}');
    };

    it('an unmarked profile is marked, pointed at and opened; nothing in either folder is removed', async () => {
        makeProfile(store());
        fs.writeFileSync(path.join(boot, 'secure-store.json'), 'current');
        const { call, relaunch } = setup();
        const pf = await call<{ token: string; dir: string; problem: string | null }>('storage-location:attach-choose');
        expect(pf).toMatchObject({ dir: store(), problem: null });
        expect(await call('storage-location:attach-confirm', pf.token)).toEqual({ ok: true });
        const pointer = readPointer(fs, boot)!;
        expect(pointer.path).toBe(store());
        expect(readMarker(fs, store())!.storeId).toBe(pointer.storeId);
        expect(fs.readFileSync(path.join(boot, 'secure-store.json'), 'utf8')).toBe('current');
        expect(relaunch).toHaveBeenCalledTimes(1);
    });

    it('a folder with no Cipherline data gets no token, and a made-up token does nothing', async () => {
        const { call, relaunch } = setup();
        expect(await call('storage-location:attach-choose')).toMatchObject({ token: null, problem: 'no-data' });
        expect(await call('storage-location:attach-confirm', 'nope')).toEqual({ ok: false });
        expect(relaunch).not.toHaveBeenCalled();
    });

    it('refuses a folder written by the Rust app', async () => {
        const next = path.join(root, 'D', 'Cipherline-Next');
        makeProfile(next);
        fs.mkdirSync(path.join(next, 'WebView2'));
        const { call } = setup();
        expect(await call('storage-location:attach-choose')).toMatchObject({ token: null, problem: 'newer-app' });
    });

    it('refuses the folder already open', async () => {
        makeProfile(store());
        const { call } = setup({ currentDir: store(), relocatedStoreId: 'x' });
        expect(await call('storage-location:attach-choose')).toMatchObject({ token: null, problem: 'already-open' });
    });

    it('detach drops the pointer and leaves the folder alone', async () => {
        makeProfile(store());
        writePointer(fs, boot, { path: store(), storeId: 'x' });
        const { call, relaunch } = setup({ currentDir: store(), relocatedStoreId: 'x' });
        expect(await call('storage-location:detach')).toEqual({ ok: true });
        expect(readPointer(fs, boot)).toBeNull();
        expect(fs.existsSync(path.join(store(), 'store.key'))).toBe(true);
        expect(relaunch).toHaveBeenCalledTimes(1);
    });

    it('detach does nothing in the default folder', async () => {
        const { call, relaunch } = setup();
        expect(await call('storage-location:detach')).toEqual({ ok: false });
        expect(relaunch).not.toHaveBeenCalled();
    });
});
