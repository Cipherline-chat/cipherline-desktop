import { describe, it, expect, vi, beforeEach, afterEach, afterAll } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

/**
 * SecureStore against a FAKE Secret Service keyring with the two clients the
 * real browser process has (oscrypt-settle.ts explains the bug):
 *
 *   - Chromium's async key provider (cookie encryption starts it at start-up):
 *     it searches for the app's item and, finding none, creates one
 *     `createGapMs` later (in the real app that step waits for the main
 *     thread, which may be parked in the sync call meanwhile);
 *   - safeStorage's sync API: search, and create when nothing was found, in one
 *     blocking call.
 *
 * Each process caches the key it got; a "relaunch" is a new SecureStore with
 * the caches cleared and the keyring + files kept. `pick` is the order the
 * keyring returns items in on later launches (real GNOME Keyring: stable per
 * keyring, but not necessarily creation order).
 *
 * Pinned:
 *   1. POSITIVE CONTROL: without the async API (the old code path) the model
 *      makes TWO items, and a relaunch that is handed the other one is locked
 *      — the bug, reproduced in the model;
 *   2. with it: ONE item, the sync call runs only after the provider settled,
 *      and every relaunch opens the store with the same master key whatever
 *      order the keyring answers in;
 *   3. bounded: a provider that never answers holds the store for
 *      ASYNC_SETTLE_MS (prompt: ASYNC_SETTLE_PROMPT_MS), then the old path;
 *   4. KWallet / basic_text / Windows / macOS / a refused wallet never wait.
 */

const { kr, safeStorageMock, ud } = vi.hoisted(() => {
    type Item = { id: number; secret: string; by: 'async' | 'sync' };
    const kr = {
        items: [] as Item[],
        events: [] as string[],
        nextId: 1,
        createGapMs: 40,
        /** Items order on SearchItems: 'creation' or 'async-first' (the bad case for a sync-wrapped store.key). */
        pick: 'creation' as 'creation' | 'async-first',
        /** Per-process caches. */
        syncKey: null as string | null,
        asyncDone: null as Promise<boolean> | null,
        /** Test switch: a provider that never answers. */
        hang: false,
        /** Test switch: a provider that answers only after this many ms (a password dialog). */
        answerAfterMs: 0,
        first(): Item | undefined {
            if (kr.items.length === 0) return undefined;
            if (kr.pick === 'async-first') return kr.items.find(i => i.by === 'async') ?? kr.items[0];
            return kr.items[0];
        },
        create(by: 'async' | 'sync'): Item {
            const it = { id: kr.nextId++, secret: `${by}-${kr.nextId}-${Math.random().toString(36).slice(2)}`, by };
            kr.items.push(it);
            kr.events.push(`${by}:create`);
            return it;
        },
        /** What Electron does at start-up (cookie encryption): one shared async provider per process. */
        startAsyncProvider(): Promise<boolean> {
            if (kr.asyncDone) return kr.asyncDone;
            kr.events.push('async:search');
            const found = kr.first();
            kr.asyncDone = new Promise<boolean>(resolve => {
                if (kr.hang) return;
                const delay = Math.max(found ? 5 : kr.createGapMs, kr.answerAfterMs);
                setTimeout(() => {
                    if (!found) kr.create('async');
                    kr.events.push('async:settled');
                    resolve(true);
                }, delay);
            });
            return kr.asyncDone;
        },
        relaunch() { kr.syncKey = null; kr.asyncDone = null; kr.events.length = 0; },
    };
    const safeStorageMock: Record<string, unknown> = {
        getSelectedStorageBackend: vi.fn(() => 'gnome_libsecret'),
        isEncryptionAvailable: vi.fn(() => {
            kr.events.push('sync:search');
            if (kr.syncKey === null) kr.syncKey = (kr.first() ?? kr.create('sync')).secret;
            return true;
        }),
        encryptString: vi.fn((s: string) => Buffer.from(`v11|${kr.syncKey}|${s}`)),
        decryptString: vi.fn((b: Buffer) => {
            const [, key, s] = b.toString('utf8').split('|');
            if (key !== kr.syncKey) throw new Error('Error while decrypting the ciphertext provided to safeStorage.decryptString.');
            return s;
        }),
        isAsyncEncryptionAvailable: vi.fn(() => { kr.events.push('async:awaited'); return kr.startAsyncProvider(); }),
    };
    return { kr, safeStorageMock, ud: { dir: '' } };
});

vi.mock('electron', () => ({
    app: { isPackaged: false, getPath: () => ud.dir, getName: () => 'Cipherline' },
    safeStorage: safeStorageMock,
    dialog: { showMessageBox: vi.fn(async () => ({ response: 0 })), showMessageBoxSync: vi.fn(() => 0) },
}));

import { SecureStore } from './storage';
import { ASYNC_SETTLE_MS, ASYNC_SETTLE_PROMPT_MS } from './oscrypt-settle';

const realPlatform = process.platform;
function setPlatform(p: string) { Object.defineProperty(process, 'platform', { value: p, configurable: true }); }
const realAsyncApi = safeStorageMock.isAsyncEncryptionAvailable;

const madeDirs: string[] = [];
function tempDir(): string { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'cl-oscrypt-')); madeDirs.push(d); return d; }

beforeEach(() => {
    kr.items = []; kr.nextId = 1; kr.pick = 'creation'; kr.hang = false; kr.answerAfterMs = 0; kr.relaunch();
    safeStorageMock.isAsyncEncryptionAvailable = realAsyncApi;
    (safeStorageMock.getSelectedStorageBackend as ReturnType<typeof vi.fn>).mockReturnValue('gnome_libsecret');
    (realAsyncApi as ReturnType<typeof vi.fn>).mockClear();
    ud.dir = tempDir();
    setPlatform('linux');
    delete process.env.CIPHERLINE_SMOKE_TEST;
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
    // Only setTimeout is faked: the store's real file I/O and setImmediate still run.
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
});
afterEach(() => { setPlatform(realPlatform); vi.useRealTimers(); vi.restoreAllMocks(); });
afterAll(() => { for (const d of madeDirs) fs.rmSync(d, { recursive: true, force: true }); });

/** Real event-loop turns (no fake time passes) until `cond` holds or the budget runs out. */
async function realTurns(cond: () => boolean, max = 400) {
    for (let i = 0; i < max && !cond(); i++) await new Promise<void>(r => setImmediate(r));
}
/** Advance the fake clock in steps, yielding to the real loop between them, until `p` settles. */
async function drive(p: Promise<unknown>) {
    let done = false;
    const settled = p.then(() => { done = true; }, () => { done = true; });
    for (let i = 0; i < 4000 && !done; i++) {
        await vi.advanceTimersByTimeAsync(50);
        await new Promise<void>(r => setImmediate(r));
    }
    await settled;
    await p;
}

/** One app launch: the async provider starts at start-up (as Electron's does), then the store opens. */
async function launch(opts: { hook?: Parameters<SecureStore['setKeyringProbeHook']>[0] } = {}) {
    kr.relaunch();
    void kr.startAsyncProvider();
    const store = new SecureStore();
    if (opts.hook) store.setKeyringProbeHook(opts.hook);
    await drive(store.initialize());
    return store;
}

describe('first launch on an empty keyring', () => {
    it('POSITIVE CONTROL: without the async API (old path) the model makes TWO keys, and a relaunch handed the other one is LOCKED', async () => {
        safeStorageMock.isAsyncEncryptionAvailable = undefined;
        kr.relaunch();
        void kr.startAsyncProvider();                 // start-up: the provider searched, found nothing
        const store = new SecureStore();
        const p = store.initialize();
        await realTurns(() => kr.events.includes('sync:search'));
        expect(kr.events).toEqual(['async:search', 'sync:search', 'sync:create']); // sync searched while the provider was mid-flight
        await drive(p);
        expect(store.status()).toBe('ok');
        expect(kr.items.map(i => i.by)).toEqual(['sync', 'async']); // two keys for one app
        // A later launch whose keyring hands the sync side the provider's key cannot unwrap store.key.
        kr.pick = 'async-first';
        const again = await launch();
        expect(again.status()).toBe('locked');
        // ...and the key file was left byte-for-byte alone (recoverable, never wiped).
        expect(fs.existsSync(path.join(ud.dir, 'store.key'))).toBe(true);
    });

    it('with the fix: ONE key; the sync call waits for the provider; every relaunch opens with the same master key in either keyring order', async () => {
        kr.relaunch();
        void kr.startAsyncProvider();
        const store = new SecureStore();
        const p = store.initialize();
        await realTurns(() => kr.events.includes('async:awaited'));
        await realTurns(() => false, 100);           // plenty of real turns, no fake time
        expect(kr.events).not.toContain('sync:search'); // held behind the provider
        await drive(p);
        expect(kr.events).toEqual(['async:search', 'async:awaited', 'async:create', 'async:settled', 'sync:search']);
        expect(kr.items.map(i => i.by)).toEqual(['async']);
        expect(store.status()).toBe('ok');
        expect(store.asyncKeyProviderSettle()).toBe('available');
        const key = store.getMasterKeyB64();
        expect(key).toBeTruthy();
        for (const pick of ['creation', 'async-first'] as const) {
            kr.pick = pick;
            const again = await launch();
            expect(again.status()).toBe('ok');
            expect(again.getMasterKeyB64()).toBe(key);
            expect(kr.items).toHaveLength(1);
        }
    });

    it('an Electron without the async API: recorded as no-api, the store opens as before', async () => {
        safeStorageMock.isAsyncEncryptionAvailable = undefined;
        const store = await launch();
        expect(store.asyncKeyProviderSettle()).toBe('no-api');
        expect(store.status()).toBe('ok');
    });

    it('many interleavings (provider gap 1..400 ms): always exactly one key', async () => {
        for (const gap of [1, 5, 20, 40, 120, 400]) {
            kr.items = []; kr.createGapMs = gap; ud.dir = tempDir();
            const store = await launch();
            expect(store.status()).toBe('ok');
            expect(kr.items).toHaveLength(1);
        }
    });
});

describe('bounded', () => {
    it('a provider that never answers holds the store for ASYNC_SETTLE_MS, then the old path (store opens)', async () => {
        kr.hang = true;
        kr.relaunch();
        void kr.startAsyncProvider();
        const store = new SecureStore();
        const p = store.initialize();
        await realTurns(() => kr.events.includes('async:awaited'));
        await vi.advanceTimersByTimeAsync(ASYNC_SETTLE_MS - 100);
        await realTurns(() => false, 50);
        expect(kr.events).not.toContain('sync:search');
        await drive(p);
        expect(kr.events).toContain('sync:search');
        expect(store.asyncKeyProviderSettle()).toBe('timeout');
        expect(store.status()).toBe('ok');
    });

    it('a password dialog the preflight announced: waits past ASYNC_SETTLE_MS for the person, then one key', async () => {
        kr.answerAfterMs = 60_000;                   // the person takes a minute to type the password
        const dispose = vi.fn();
        const store = new SecureStore();
        store.setKeyringProbeHook(() => ({ dispose, promptExpected: true }));
        kr.relaunch();
        void kr.startAsyncProvider();
        const p = store.initialize();
        await realTurns(() => kr.events.includes('async:awaited'));
        await vi.advanceTimersByTimeAsync(ASYNC_SETTLE_MS + 1000);
        await realTurns(() => false, 50);
        expect(kr.events).not.toContain('sync:search');
        expect(dispose).not.toHaveBeenCalled();      // the notice stays up while the dialog is
        await drive(p);
        expect(store.asyncKeyProviderSettle()).toBe('available');
        expect(kr.items.map(i => i.by)).toEqual(['async']);
        expect(dispose).toHaveBeenCalledTimes(1);
        expect(ASYNC_SETTLE_PROMPT_MS).toBeGreaterThan(60_000);
    });
});

describe('untouched paths: the async provider is never awaited', () => {
    for (const backend of ['kwallet6', 'kwallet5', 'basic_text']) {
        it(`linux + ${backend}`, async () => {
            (safeStorageMock.getSelectedStorageBackend as ReturnType<typeof vi.fn>).mockReturnValue(backend);
            const store = new SecureStore();
            await drive(store.initialize());
            expect(realAsyncApi).not.toHaveBeenCalled();
            expect(store.asyncKeyProviderSettle()).toBeNull();
            expect(store.status()).toBe('ok');
        });
    }
    for (const platform of ['win32', 'darwin']) {
        it(platform, async () => {
            setPlatform(platform);
            const store = new SecureStore();
            await drive(store.initialize());
            expect(realAsyncApi).not.toHaveBeenCalled();
            expect(store.asyncKeyProviderSettle()).toBeNull();
        });
    }
    it('a refused wallet (the preflight said no): no wait, no safeStorage call, nothing written', async () => {
        const store = new SecureStore();
        store.setKeyringProbeHook(() => ({ refused: true }));
        await drive(store.initialize());
        expect(realAsyncApi).not.toHaveBeenCalled();
        expect(kr.events).not.toContain('sync:search');
        expect(store.status()).toBe('locked');
        expect(fs.existsSync(path.join(ud.dir, 'store.key'))).toBe(false);
    });
    it('POSITIVE CONTROL for the above: linux + gnome_libsecret DOES await it', async () => {
        const store = new SecureStore();
        await drive(store.initialize());
        expect(realAsyncApi).toHaveBeenCalledTimes(1);
    });
});
