import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { secureLocalStore } from './secureLocalStore';
import { dropDbConnection, KV_STORE, openDb } from './attachmentCache';
import * as messageStore from './messageStore';
import { _resetStoreSafetyForTest, onStoreLost, releaseStoreBackupHold, storeNoticeSeen, storeSafetyInfo, storeVerdict, type StoreSafetyBridge, type StoreVerdict } from './storeSafety';
import { KvCrypto } from '../../electron/kv-crypto';

/**
 * The page's half against the real store and (fake) IndexedDB. The host is
 * mocked here; electron/store-safety.test.ts has the real one.
 */
const USER = '11111111-1111-4111-8111-111111111111';
const THREAD = `cipherline_msgs_${USER}_conv-1`;
const win = () => (globalThis as unknown as { window: { electronAPI: Record<string, unknown> | undefined } }).window;
let safety: { [K in keyof StoreSafetyBridge]: ReturnType<typeof vi.fn> };
let answers: { opened: StoreVerdict; loaded: StoreVerdict; lost: boolean };

const wipeDb = () => new Promise<void>((resolve) => {
    dropDbConnection();
    const req = indexedDB.deleteDatabase('cipherline');
    req.onsuccess = req.onerror = req.onblocked = () => resolve();
});
const boot = async (): Promise<void> => {
    dropDbConnection();
    secureLocalStore._resetForTest();
    messageStore._resetForTest();
    _resetStoreSafetyForTest();
    await secureLocalStore.hydrate();
    await secureLocalStore.hydrateMessages();
};
const onDisk = async (): Promise<number> => {
    const db = await openDb();
    return new Promise((ok, no) => { const r = db.transaction(KV_STORE).objectStore(KV_STORE).count(); r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error!); });
};

beforeEach(async () => {
    answers = { opened: 'ok', loaded: 'ok', lost: false };
    safety = {
        info: vi.fn(async () => ({ lost: answers.lost, space: false, notice: null, hold: null })),
        opened: vi.fn(async () => answers.opened), loaded: vi.fn(async () => answers.loaded),
        retry: vi.fn(async () => true), accept: vi.fn(async () => true),
        seenNotice: vi.fn(async () => {}), releaseHold: vi.fn(async () => {}), forget: vi.fn(async () => {}), showFolder: vi.fn(async () => {}),
    };
    const key = Buffer.alloc(32, 7);
    const kv = new KvCrypto({ status: () => 'ok', keyBytes: () => key });
    win().electronAPI = {
        storeSafety: safety,
        getLocalMasterKeyStatus: async () => ({ status: 'ok' }),
        secureKvOpen: async (r: Parameters<KvCrypto['open']>[0]) => kv.open(r),
        secureKvSeal: async (r: Parameters<KvCrypto['seal']>[0]) => kv.seal(r),
    };
    await wipeDb();
});
afterEach(async () => {
    secureLocalStore._resetForTest();
    _resetStoreSafetyForTest();
    win().electronAPI = undefined;
    vi.restoreAllMocks();
    await wipeDb();
});

describe('what the page tells the host', () => {
    it('says a store was made on the first open, not on the next, and how many records it loaded', async () => {
        await boot();
        expect(safety.opened.mock.calls).toEqual([[true]]);
        expect(safety.loaded).toHaveBeenLastCalledWith({ status: 'ok', records: 0 });
        secureLocalStore.setItem('cipherline_user_id', USER);
        await secureLocalStore.flushNow();
        await boot();
        expect(safety.opened).toHaveBeenLastCalledWith(false);
        expect(safety.loaded).toHaveBeenLastCalledWith({ status: 'ok', records: 1 });
        expect(storeVerdict()).toBe('ok');
    });

    it('does not open the database at all when the host says the store is lost', async () => {
        answers.lost = true;
        const open = vi.spyOn(indexedDB, 'open');
        await boot();
        expect(open).not.toHaveBeenCalled();
        expect(storeVerdict()).toBe('lost');
        expect(secureLocalStore.isStoreUnread()).toBe(true);
    });

    it('opens as before when the host does not answer, and without a host', async () => {
        vi.spyOn(console, 'error').mockImplementation(() => {});
        safety.info.mockRejectedValue(new Error('no handler'));
        safety.opened.mockRejectedValue(new Error('no handler'));
        safety.loaded.mockRejectedValue(new Error('no handler'));
        await boot();
        expect([storeVerdict(), secureLocalStore.loadHealth().status]).toEqual(['ok', 'ok']);
        delete win().electronAPI!.storeSafety;
        await boot();
        expect([storeVerdict(), secureLocalStore.loadHealth().status]).toEqual(['ok', 'ok']);
    });

    it('a deliberate wipe removes the host\'s copies too', async () => {
        await boot();
        await secureLocalStore.wipeLocalData();
        expect(safety.forget).toHaveBeenCalledTimes(1);
    });
});

describe('a store that was emptied', () => {
    it.each(['opened', 'loaded'] as const)('is not used: nothing is written to it (noticed when it is %s)', async (when) => {
        answers[when] = 'restart';
        await boot();
        expect(storeVerdict()).toBe('restart');
        expect(secureLocalStore.isStoreUnread()).toBe(true);
        // What signing in would do.
        secureLocalStore.setItem('cipherline_user_id', USER);
        await secureLocalStore.flushNow();
        _resetStoreSafetyForTest();
        answers.opened = 'ok';
        dropDbConnection();
        expect(await onDisk()).toBe(0);
    });

    it('is told to whoever listens, also when it happens while the app runs', async () => {
        await boot();
        secureLocalStore.setItem('cipherline_user_id', USER);
        await secureLocalStore.flushNow();
        const told = vi.fn();
        onStoreLost(told);
        expect(told).not.toHaveBeenCalled();
        // The engine lost the store and made a new one on the next open.
        answers.opened = 'restart';
        dropDbConnection();
        await expect(openDb()).rejects.toMatchObject({ name: 'StoreLost' });
        expect(told).toHaveBeenCalledTimes(1);
        expect(secureLocalStore.isStoreUnread()).toBe(true);
        // It stays that way, whatever the host says next.
        answers.opened = 'ok';
        await expect(openDb()).rejects.toMatchObject({ name: 'StoreLost' });
        const late = vi.fn();
        onStoreLost(late);
        expect(late).toHaveBeenCalledTimes(1);
    });
});

describe('the notice and the backup hold', () => {
    it('are read after the load, when a copy that was put back is confirmed, and end once', async () => {
        const hold = { at: 5, copyAt: 3 };
        safety.info.mockResolvedValueOnce({ lost: false, space: false, notice: null, hold: null })
            .mockResolvedValue({ lost: false, space: false, notice: { kind: 'restored', at: 3 }, hold });
        await boot();
        expect(storeSafetyInfo()).toMatchObject({ notice: { kind: 'restored', at: 3 }, hold });
        storeNoticeSeen();
        await releaseStoreBackupHold();
        await releaseStoreBackupHold();
        expect(storeSafetyInfo()).toMatchObject({ notice: null, hold: null });
        expect(safety.seenNotice).toHaveBeenCalledTimes(1);
        expect(safety.releaseHold).toHaveBeenCalledTimes(1);
    });
});

describe('history that does not decrypt', () => {
    it('is counted and told, kept out of backups, and the chat still saves', async () => {
        await boot();
        secureLocalStore.setItem('cipherline_user_id', USER);
        await secureLocalStore.whenAccountReady();
        secureLocalStore.setItem(THREAD, '[{"id":"m1"}]');
        await secureLocalStore.flushNow();
        const db = await openDb();
        await new Promise<void>((ok) => {
            const tx = db.transaction(KV_STORE, 'readwrite');
            const os = tx.objectStore(KV_STORE);
            const r = os.get(THREAD);
            r.onsuccess = () => { const rec = r.result as { b: Uint8Array } | Uint8Array; const b = rec instanceof Uint8Array ? rec : rec.b; b[b.length - 20] ^= 0xff; os.put(r.result, THREAD); };
            tx.oncomplete = () => ok();
        });
        await boot();
        const told = vi.fn();
        secureLocalStore.onDamagedRecords(told);
        expect(told).toHaveBeenCalledTimes(1);
        expect(secureLocalStore.damagedRecordCount()).toBe(1);
        expect(secureLocalStore.unreadableKeyList()).toContain(THREAD);
        secureLocalStore.setItem(THREAD, '[{"id":"m2"}]');
        await secureLocalStore.flushNow();
        await boot();
        expect(secureLocalStore.getItem(THREAD)).toBe('[{"id":"m2"}]');
        expect(secureLocalStore.damagedRecordCount()).toBe(0);
    });
});

describe('wiring', () => {
    const read = (f: string) => fs.readFileSync(path.join(__dirname, '../..', f), 'utf8');
    it('main looks at the files before any page can open them', () => {
        const main = read('electron/main.ts');
        // (A window made again in the same process, on macOS, and a reload come after one of these.)
        const loads = [...main.matchAll(/mainWindow\.loadURL\(/g)].map(m => m.index).filter(at => !/else if \(prodServerListening\)|'shell reload', $/.test(main.slice(at - 700, at)));
        expect(loads).toHaveLength(2);
        for (const at of loads) expect(main.slice(Math.max(0, at - 700), at)).toContain('await storeSafety().prepare();');
        expect(main).toContain("app.on('will-quit', () => storeSafetyInstance?.noteNow());");
    });
    it('the app does not start on a store that is gone, and the notice covers sign-in too', () => {
        const main = read('src/main.tsx');
        const gate = main.indexOf('const store = storeVerdict();');
        expect(gate).toBeGreaterThan(0);
        expect(gate).toBeLessThan(main.indexOf('secureLocalStore.isStoreUnread()'));
        expect(gate).toBeLessThan(main.indexOf('<RouterProvider'));
        expect(read('src/App.tsx')).toMatch(/<StorageUnreachableHost \/>[\s\S]{0,200}<StoreSafety \/>/);
    });
});
