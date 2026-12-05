import { describe, it, expect, vi, beforeEach, afterEach, afterAll } from 'vitest';
import * as crypto from 'crypto';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

/**
 * The REAL SecureStore against a keyring that already holds duplicate os_crypt
 * keys (oscrypt-duplicate-repair.ts explains the problem).
 *
 * The model, kept faithful where it matters:
 *   - safeStorage's sync client takes the FIRST item whose `application` is
 *     the app's, in the keyring's current order, and caches its password for
 *     the life of the process; a "relaunch" is a new SecureStore with that
 *     cache cleared and the keyring + files kept;
 *   - store.key is a REAL Chromium v11 blob (PBKDF2-SHA1 "saltysalt" x1,
 *     AES-128-CBC, IV of spaces): the repair decodes what safeStorage wrote;
 *   - a "daemon restart" reshuffles the order;
 *   - the repair's keyring client is injected (setOsCryptKeyringOpener) and
 *     sees the same items. It can only change attributes.
 *
 * Pinned:
 *   1. POSITIVE CONTROL: repair off + the wrong item first = LOCKED, store.key
 *      untouched (the bug, in the model);
 *   2. repair on: opens in BOTH orders, the vault's contents read back, the
 *      other item is quarantined (not deleted), store.key byte-identical, and
 *      every later order / restart opens;
 *   3. no item opens store.key: locked, keyring and store.key as found;
 *   4. keyring locked until the sync call: the after-failure pass repairs and
 *      asks for ONE relaunch, which opens;
 *   5. people who recovered with the recovery key (re-wrapped with whichever
 *      item came first that session) are fixed too;
 *   6. two stores sharing one item namespace both keep opening (the
 *      quarantine reverses itself for the store that needs the item);
 *   7. KWallet / Windows / macOS / a refused wallet: the keyring is never touched.
 */

const { kr, safeStorageMock, ud } = vi.hoisted(() => {
    type Item = { attrs: Record<string, string>; password: string };
    const kr = {
        items: new Map<string, Item>(),
        order: [] as string[],
        next: 1,
        /** Items read as locked until the sync client's first call (which unlocks, like the GNOME prompt). */
        lockedUntilSyncCall: false,
        syncPassword: null as string | null,
        add(password = Math.random().toString(36).slice(2)) {
            const p = `/org/freedesktop/secrets/collection/login/${kr.next++}`;
            kr.items.set(p, { attrs: { application: 'Cipherline', 'xdg:schema': 'chrome_libsecret_os_crypt_password_v2' }, password });
            kr.order.push(p);
            return p;
        },
        firstActive(): string | undefined {
            return kr.order.find(p => kr.items.get(p)!.attrs.application === 'Cipherline');
        },
        snapshot(): string { return JSON.stringify([...kr.items].sort()); },
        relaunch() { kr.syncPassword = null; },
        // Called only after the imports are initialised (from the mock fns), so the top-level import is safe here.
        v11Key(pw: string) { return crypto.pbkdf2Sync(Buffer.from(pw), 'saltysalt', 1, 16, 'sha1'); },
    };
    const iv = Buffer.alloc(16, 0x20);
    const safeStorageMock: Record<string, unknown> = {
        getSelectedStorageBackend: vi.fn(() => 'gnome_libsecret'),
        isAsyncEncryptionAvailable: vi.fn(async () => true),
        isEncryptionAvailable: vi.fn(() => {
            kr.lockedUntilSyncCall = false;
            if (kr.syncPassword === null) {
                const p = kr.firstActive() ?? kr.add();
                kr.syncPassword = kr.items.get(p)!.password;
            }
            return true;
        }),
        encryptString: vi.fn((s: string) => {
            const c = crypto.createCipheriv('aes-128-cbc', kr.v11Key(kr.syncPassword!), iv);
            return Buffer.concat([Buffer.from('v11'), c.update(s, 'latin1'), c.final()]);
        }),
        decryptString: vi.fn((b: Buffer) => {
            try {
                const d = crypto.createDecipheriv('aes-128-cbc', kr.v11Key(kr.syncPassword!), iv);
                return Buffer.concat([d.update(b.subarray(3)), d.final()]).toString('latin1');
            } catch {
                throw new Error('Error while decrypting the ciphertext provided to safeStorage.decryptString.');
            }
        }),
    };
    return { kr, safeStorageMock, ud: { dir: '' } };
});

vi.mock('electron', () => ({
    app: { isPackaged: false, getPath: () => ud.dir, getName: () => 'Cipherline' },
    safeStorage: safeStorageMock,
    dialog: { showMessageBox: vi.fn(async () => ({ response: 0 })), showMessageBoxSync: vi.fn(() => 0) },
}));

import { SecureStore } from './storage';
import { shouldRelaunchAfterOsCryptRepair, OSCRYPT_REPAIR_RELAUNCH_ARG, QUARANTINE_FROM_ATTR } from './oscrypt-duplicate-repair';
import type { SecretItemsKeyring } from './secret-service-client';

/** The repair's view of the same keyring: search, attributes, secrets, set attributes. Nothing else exists. */
const opened = { count: 0 };
function client(): SecretItemsKeyring {
    opened.count++;
    return {
        async search(want) {
            const hit = kr.order.filter(p => Object.entries(want).every(([k, v]) => kr.items.get(p)!.attrs[k] === v));
            return kr.lockedUntilSyncCall ? { unlocked: [], locked: hit } : { unlocked: hit, locked: [] };
        },
        async attributes(p) { return { ...kr.items.get(p)!.attrs }; },
        async secrets(paths) {
            const m = new Map<string, Buffer>();
            if (!kr.lockedUntilSyncCall) for (const p of paths) m.set(p, Buffer.from(kr.items.get(p)!.password));
            return m;
        },
        async setAttributes(p, a) { kr.items.get(p)!.attrs = { ...a }; },
        close() { /* nothing */ },
    };
}

const realPlatform = process.platform;
function setPlatform(p: string) { Object.defineProperty(process, 'platform', { value: p, configurable: true }); }
const madeDirs: string[] = [];
function tempDir(): string { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'cl-osdup-')); madeDirs.push(d); return d; }
const keyFile = () => path.join(ud.dir, 'store.key');

beforeEach(() => {
    kr.items.clear(); kr.order = []; kr.next = 1; kr.lockedUntilSyncCall = false; kr.relaunch();
    opened.count = 0;
    (safeStorageMock.getSelectedStorageBackend as ReturnType<typeof vi.fn>).mockReturnValue('gnome_libsecret');
    ud.dir = tempDir();
    setPlatform('linux');
    delete process.env.CIPHERLINE_SMOKE_TEST;
    process.env.CIPHERLINE_OSCRYPT_REPAIR = 'on'; // vitest.config.ts turns it off for every other suite
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => { setPlatform(realPlatform); process.env.CIPHERLINE_OSCRYPT_REPAIR = 'off'; vi.restoreAllMocks(); });
afterAll(() => { for (const d of madeDirs) fs.rmSync(d, { recursive: true, force: true }); });

/** One app launch on the current keyring + files. */
async function launch(opts: { repair?: boolean; hook?: Parameters<SecureStore['setKeyringProbeHook']>[0] } = {}) {
    kr.relaunch();
    process.env.CIPHERLINE_OSCRYPT_REPAIR = opts.repair === false ? 'off' : 'on';
    const store = new SecureStore();
    store.setOsCryptKeyringOpener(async () => client());
    if (opts.hook) store.setKeyringProbeHook(opts.hook);
    await store.initialize();
    return store;
}

/**
 * The state the race left behind: a store that has been used (vault entries)
 * wrapped with key `right`, and a second item `wrong` for the same app.
 * Returns the item paths and the store's master key.
 */
async function duplicateState(): Promise<{ right: string; wrong: string; master: string }> {
    const right = kr.add();
    const first = await launch();
    expect(first.status()).toBe('ok');
    first.set('identity', 'someone-important');
    await first.whenDurable();
    const master = first.getMasterKeyB64()!;
    const wrong = kr.add();
    return { right, wrong, master };
}
const quarantined = (p: string) => kr.items.get(p)!.attrs[QUARANTINE_FROM_ATTR] === 'Cipherline';

describe('a keyring that already holds two keys', () => {
    it('POSITIVE CONTROL: repair off, wrong item first: LOCKED, store.key untouched', async () => {
        const { right, wrong } = await duplicateState();
        kr.order = [wrong, right];
        const key = fs.readFileSync(keyFile());
        const store = await launch({ repair: false });
        expect(store.status()).toBe('locked');
        expect(fs.readFileSync(keyFile()).equals(key)).toBe(true);
        expect(opened.count).toBe(0);
    });

    it.each([['wrong item first', true], ['right item first', false]])('%s: opens, contents intact, the other quarantined (not deleted), store.key byte-identical', async (_n, wrongFirst) => {
        const { right, wrong, master } = await duplicateState();
        kr.order = wrongFirst ? [wrong, right] : [right, wrong];
        const key = fs.readFileSync(keyFile());
        const vault = fs.readFileSync(path.join(ud.dir, 'secure-store.json'));
        const store = await launch();
        expect(store.status()).toBe('ok');
        expect(store.get('identity')).toBe('someone-important');
        expect(store.getMasterKeyB64()).toBe(master);
        expect(store.osCryptRepair().before).toEqual({ kind: 'repaired', items: 2, restored: 0, quarantined: 1, verified: true });
        expect(store.osCryptRepair().afterFailure).toBeNull();
        expect(quarantined(wrong)).toBe(true);
        expect(quarantined(right)).toBe(false);
        expect(kr.items.size).toBe(2);
        expect(fs.readFileSync(keyFile()).equals(key)).toBe(true);
        expect(fs.readFileSync(path.join(ud.dir, 'secure-store.json')).equals(vault)).toBe(true);
    });

    it('after the repair every order, every "restart", opens, and reads no more secrets', async () => {
        const { right, wrong, master } = await duplicateState();
        kr.order = [wrong, right];
        expect((await launch()).status()).toBe('ok');
        for (let i = 0; i < 6; i++) {
            kr.order = i % 2 ? [wrong, right] : [right, wrong];
            const s = await launch();
            expect(s.status()).toBe('ok');
            expect(s.getMasterKeyB64()).toBe(master);
            expect(s.osCryptRepair().before).toEqual({ kind: 'none', why: 'single', items: 2 });
        }
    });

    it('no item opens store.key: locked as before, keyring and store.key exactly as found', async () => {
        const { right } = await duplicateState();
        kr.items.get(right)!.password = 'not-the-password-any-more'; // store.key is wrapped by a key no item holds
        kr.add(); // three items now, none of which opens it
        const before = kr.snapshot();
        const key = fs.readFileSync(keyFile());
        const store = await launch();
        expect(store.status()).toBe('locked');
        expect(store.osCryptRepair().before).toEqual({ kind: 'none', why: 'no-candidate', items: 3 });
        expect(store.osCryptRepair().afterFailure).toEqual({ kind: 'none', why: 'no-candidate', items: 3 });
        expect(kr.snapshot()).toBe(before);
        expect(fs.readFileSync(keyFile()).equals(key)).toBe(true);
        expect(shouldRelaunchAfterOsCryptRepair({ platform: 'linux', afterFailure: store.osCryptRepair().afterFailure, storeStatus: store.status(), argv: [] })).toBe(false);
    });

    it('an item that unwraps store.key to a well-formed key that does NOT open the vault is no opener: nothing touched', async () => {
        const { right } = await duplicateState();
        // store.key re-written under `right` around a DIFFERENT master key: v11 + 64 hex decode fine, the vault does not.
        const c = crypto.createCipheriv('aes-128-cbc', kr.v11Key(kr.items.get(right)!.password), Buffer.alloc(16, 0x20));
        fs.writeFileSync(keyFile(), Buffer.concat([Buffer.from('v11'), c.update(crypto.randomBytes(32).toString('hex'), 'latin1'), c.final()]));
        const before = kr.snapshot();
        const key = fs.readFileSync(keyFile());
        const store = await launch();
        expect(store.osCryptRepair().before).toEqual({ kind: 'none', why: 'no-candidate', items: 2 });
        expect(kr.snapshot()).toBe(before);
        expect(fs.readFileSync(keyFile()).equals(key)).toBe(true);
    });

    it('keyring locked until the sync call: the after-failure pass repairs, ONE relaunch opens', async () => {
        const { right, wrong, master } = await duplicateState();
        kr.order = [wrong, right];
        kr.lockedUntilSyncCall = true;
        const first = await launch();
        expect(first.osCryptRepair().before).toEqual({ kind: 'none', why: 'items-locked', items: 2 });
        expect(first.status()).toBe('locked'); // safeStorage cached the wrong item for this process
        expect(first.osCryptRepair().afterFailure).toEqual({ kind: 'repaired', items: 2, restored: 0, quarantined: 1, verified: true });
        const argv = ['/opt/Cipherline/cipherline'];
        expect(shouldRelaunchAfterOsCryptRepair({ platform: 'linux', afterFailure: first.osCryptRepair().afterFailure, storeStatus: first.status(), argv })).toBe(true);
        // The relaunch (it carries the flag, so it would never relaunch again).
        const second = await launch();
        expect(second.status()).toBe('ok');
        expect(second.getMasterKeyB64()).toBe(master);
        expect(shouldRelaunchAfterOsCryptRepair({ platform: 'linux', afterFailure: second.osCryptRepair().afterFailure, storeStatus: second.status(), argv: [...argv, OSCRYPT_REPAIR_RELAUNCH_ARG] })).toBe(false);
    });

    it('people who recovered with the recovery key (re-wrapped with that session\'s first item) are fixed too', async () => {
        const { right, wrong, master } = await duplicateState();
        kr.order = [wrong, right];
        const locked = await launch({ repair: false });
        expect(locked.status()).toBe('locked');
        expect(locked.recoverWithKey(master)).toBe(true); // re-wraps with `wrong`, the item this session got
        await locked.whenDurable();
        for (const order of [[right, wrong], [wrong, right], [right, wrong]]) {
            kr.order = order;
            const s = await launch();
            expect(s.status()).toBe('ok');
            expect(s.get('identity')).toBe('someone-important');
        }
        expect(quarantined(right)).toBe(true); // `right` no longer opens THIS store.key
        expect(quarantined(wrong)).toBe(false);
    });

    it('two stores sharing one item namespace both keep opening: the quarantine reverses for the store that needs it', async () => {
        const dirA = ud.dir;
        const { right: kA } = await duplicateState(); // store A wrapped by kA; a second item exists
        const kB = kr.order.find(p => p !== kA)!;
        const dirB = tempDir();
        ud.dir = dirB;
        kr.order = [kB, kA];
        const b0 = await launch({ repair: false }); // store B created with kB first
        expect(b0.status()).toBe('ok');
        b0.set('b', '1');
        await b0.whenDurable();
        for (let round = 0; round < 3; round++) {
            for (const [dir, order] of [[dirA, [kB, kA]], [dirB, [kA, kB]], [dirA, [kA, kB]], [dirB, [kB, kA]]] as const) {
                ud.dir = dir;
                kr.order = [...order];
                let s = await launch();
                if (shouldRelaunchAfterOsCryptRepair({ platform: 'linux', afterFailure: s.osCryptRepair().afterFailure, storeStatus: s.status(), argv: [] })) {
                    s = await launch(); // the one relaunch
                }
                expect(s.status()).toBe('ok');
            }
        }
        expect(kr.items.size).toBe(2);
    });
});

describe('never touches the keyring outside Linux + Secret Service', () => {
    it.each([['kwallet6'], ['basic_text']])('Linux %s', async (backend) => {
        (safeStorageMock.getSelectedStorageBackend as ReturnType<typeof vi.fn>).mockReturnValue(backend);
        await duplicateState();
        expect(opened.count).toBe(0);
        expect((await launch()).osCryptRepair()).toEqual({ before: null, afterFailure: null });
        expect(opened.count).toBe(0);
    });
    it.each([['win32'], ['darwin']])('%s', async (platform) => {
        kr.add();
        setPlatform(platform);
        const s = await launch();
        expect(s.status()).toBe('ok');
        expect(opened.count).toBe(0);
    });
    it('a refused wallet', async () => {
        const { right, wrong } = await duplicateState();
        kr.order = [wrong, right];
        const s = await launch({ hook: async () => ({ refused: true }) });
        expect(s.status()).toBe('locked');
        expect(opened.count).toBe(0); // (duplicateState's first launch had no store.key yet: nothing to check)
        expect(s.osCryptRepair()).toEqual({ before: null, afterFailure: null });
    });
});
