import { describe, it, expect } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import {
    decideUpdateSurvivalMode, readUpdateSurvivalProbe, checkStoredValue, buildUpdateSurvivalReport,
    readUpdateSurvivalRoot, isInsideRoot, hasUserDataDirArg, UPDATE_SURVIVAL_ROOT_ENV,
    UPDATE_SURVIVAL_ARG, UPDATE_SURVIVAL_ENV, UPDATE_SURVIVAL_PROBE_ENV, UPDATE_SURVIVAL_PROBE_KEY,
    SECURE_STORE_CANARY_KEY, SECURE_STORE_CANARY_VALUE, UPDATE_SURVIVAL_PROTOCOL, UPDATE_SURVIVAL_PORT,
    type SurvivalStoreView,
} from './update-survival';

const EXE = ['C:\\Program Files\\Cipherline\\Cipherline.exe'];
const PROFILE = '--user-data-dir=C:\\t\\cl-survival-1\\profile';

describe('update-survival mode selection', () => {
    it('packaged: env var + argument + separate profile selects the phase (positive control)', () => {
        expect(decideUpdateSurvivalMode({ [UPDATE_SURVIVAL_ENV]: 'seed' }, [...EXE, UPDATE_SURVIVAL_ARG, PROFILE], true)).toBe('seed');
        expect(decideUpdateSurvivalMode({ [UPDATE_SURVIVAL_ENV]: 'verify' }, [...EXE, UPDATE_SURVIVAL_ARG, PROFILE], true)).toBe('verify');
    });

    it('the env var alone (e.g. a persistent user variable) never does anything, in any build', () => {
        expect(decideUpdateSurvivalMode({ [UPDATE_SURVIVAL_ENV]: 'seed' }, EXE, true)).toBeNull();
        expect(decideUpdateSurvivalMode({ [UPDATE_SURVIVAL_ENV]: 'seed' }, ['electron', '.'], false)).toBeNull();
    });

    it('argument without a separate profile, or profile without the argument, is not enough', () => {
        expect(decideUpdateSurvivalMode({ [UPDATE_SURVIVAL_ENV]: 'verify' }, [...EXE, UPDATE_SURVIVAL_ARG], true)).toBeNull();
        expect(decideUpdateSurvivalMode({ [UPDATE_SURVIVAL_ENV]: 'verify' }, [...EXE, PROFILE], true)).toBeNull();
    });

    it('argument and profile without the env var, or with an unknown phase, is not survival mode', () => {
        expect(decideUpdateSurvivalMode({}, [...EXE, UPDATE_SURVIVAL_ARG, PROFILE], true)).toBeNull();
        expect(decideUpdateSurvivalMode({ [UPDATE_SURVIVAL_ENV]: '1' }, [...EXE, UPDATE_SURVIVAL_ARG, PROFILE], true)).toBeNull();
    });

    it('smoke mode wins: its store is inert, so a report from it would prove nothing', () => {
        const argv = [...EXE, UPDATE_SURVIVAL_ARG, '--cipherline-smoke-test', PROFILE];
        expect(decideUpdateSurvivalMode({ [UPDATE_SURVIVAL_ENV]: 'verify', CIPHERLINE_SMOKE_TEST: '1' }, argv, true)).toBeNull();
    });

    it('default-path mode: env + argument + an absolute scratch root, with no --user-data-dir', () => {
        const env = { [UPDATE_SURVIVAL_ENV]: 'verify', [UPDATE_SURVIVAL_ROOT_ENV]: '/tmp/cl-survival-1/home' };
        expect(decideUpdateSurvivalMode(env, ['/opt/Cipherline/cipherline', UPDATE_SURVIVAL_ARG], true)).toBe('verify');
        // The root alone (no argument) or a relative root is not enough.
        expect(decideUpdateSurvivalMode(env, ['/opt/Cipherline/cipherline'], true)).toBeNull();
        expect(decideUpdateSurvivalMode({ ...env, [UPDATE_SURVIVAL_ROOT_ENV]: 'home' }, ['/opt/Cipherline/cipherline', UPDATE_SURVIVAL_ARG], true)).toBeNull();
        expect(hasUserDataDirArg([...EXE, PROFILE])).toBe(true);
        expect(hasUserDataDirArg([...EXE, UPDATE_SURVIVAL_ARG])).toBe(false);
    });

    it('the scratch root must be absolute; containment allows no escape', () => {
        expect(readUpdateSurvivalRoot({ [UPDATE_SURVIVAL_ROOT_ENV]: '/tmp/w/home/' })).toBe(path.resolve('/tmp/w/home'));
        expect(readUpdateSurvivalRoot({ [UPDATE_SURVIVAL_ROOT_ENV]: 'relative/home' })).toBeNull();
        expect(readUpdateSurvivalRoot({ [UPDATE_SURVIVAL_ROOT_ENV]: '' })).toBeNull();
        expect(readUpdateSurvivalRoot({ [UPDATE_SURVIVAL_ROOT_ENV]: '/tmp/a\0b' })).toBeNull();
        expect(readUpdateSurvivalRoot({})).toBeNull();
        expect(isInsideRoot('/tmp/w/home/.config/Cipherline', '/tmp/w/home')).toBe(true);
        expect(isInsideRoot('/tmp/w/home', '/tmp/w/home')).toBe(true);
        expect(isInsideRoot('/tmp/w/home/../../etc', '/tmp/w/home')).toBe(false);
        expect(isInsideRoot('/tmp/w/home2/.config', '/tmp/w/home')).toBe(false);
        expect(isInsideRoot('/home/runner/.config/Cipherline', '/tmp/w/home')).toBe(false);
    });

    it('the probe must be a plain token', () => {
        expect(readUpdateSurvivalProbe({ [UPDATE_SURVIVAL_PROBE_ENV]: 'probe-0123456789abcdef' })).toBe('probe-0123456789abcdef');
        expect(readUpdateSurvivalProbe({})).toBeNull();
        expect(readUpdateSurvivalProbe({ [UPDATE_SURVIVAL_PROBE_ENV]: 'short' })).toBeNull();
        expect(readUpdateSurvivalProbe({ [UPDATE_SURVIVAL_PROBE_ENV]: 'has spaces in it' })).toBeNull();
        expect(readUpdateSurvivalProbe({ [UPDATE_SURVIVAL_PROBE_ENV]: 'x'.repeat(129) })).toBeNull();
    });
});

/** In-memory stand-in for SecureStore with the failure modes the report must name. */
function fakeStore(opts: {
    status?: 'uninitialized' | 'ok' | 'locked';
    data?: Record<string, string>;
    undecryptable?: string[];
    corrupt?: boolean;
    throwOnKeys?: boolean;
    throwOnSet?: boolean;
} = {}): SurvivalStoreView & { data: Record<string, string> } {
    const data = { ...(opts.data ?? {}) };
    const bad = new Set(opts.undecryptable ?? []);
    return {
        data,
        status: () => opts.status ?? 'ok',
        corruptionInfo: () => (opts.corrupt ? { backupFileName: 'secure-store.json.corrupt-1' } : null),
        keyProtection: () => ({ level: 'os_keystore' }),
        entryCount: () => Object.keys(data).length + bad.size,
        keys: () => { if (opts.throwOnKeys) throw new Error('boom'); return [...Object.keys(data), ...bad]; },
        get: (k) => (bad.has(k) ? null : (data[k] ?? null)),
        set: (k, v) => { if (opts.throwOnSet) throw new Error('disk full'); data[k] = v; },
        whenDurable: async () => {},
    };
}

const META = { appVersion: '0.1.11', electronVersion: '43.8.7', platform: 'win32', userDataDir: 'C:\\t\\profile', appName: 'Cipherline' };
const canary = { [SECURE_STORE_CANARY_KEY]: SECURE_STORE_CANARY_VALUE };

describe('checkStoredValue', () => {
    it('names each way a value can fail to come back', () => {
        const s = fakeStore({ data: { ...canary, other: 'x' }, undecryptable: ['bad'] });
        expect(checkStoredValue(s, SECURE_STORE_CANARY_KEY, SECURE_STORE_CANARY_VALUE)).toBe('match');
        expect(checkStoredValue(s, 'other', 'y')).toBe('mismatch');
        expect(checkStoredValue(s, 'absent', 'y')).toBe('missing');
        expect(checkStoredValue(s, 'bad', 'y')).toBe('unreadable');
        expect(checkStoredValue(fakeStore({ status: 'locked', data: canary }), SECURE_STORE_CANARY_KEY, SECURE_STORE_CANARY_VALUE)).toBe('not-checked');
        expect(checkStoredValue(fakeStore({ data: canary, throwOnKeys: true }), SECURE_STORE_CANARY_KEY, SECURE_STORE_CANARY_VALUE)).toBe('unreadable');
    });
});

describe('buildUpdateSurvivalReport', () => {
    const base = { storeInit: { ok: true as const }, windowLoaded: true, meta: META, profileMode: 'pinned' as const, outsideRoot: false, elapsedMs: () => 1234 };

    it('seed: stores the probe and reports it written', async () => {
        const s = fakeStore({ data: canary });
        const r = await buildUpdateSurvivalReport({ ...base, phase: 'seed', probe: 'probe-abcdef123456', store: s });
        expect(s.data[UPDATE_SURVIVAL_PROBE_KEY]).toBe('probe-abcdef123456');
        expect(r).toMatchObject({ protocol: UPDATE_SURVIVAL_PROTOCOL, phase: 'seed', status: 'ok', canary: 'match', probe: 'written', corrupt: false, storeInit: 'resolved', initError: null, profileMode: 'pinned', outsideRoot: false, ...META });
    });

    it('default-path seed whose profile resolved OUTSIDE the scratch root writes nothing (a real profile)', async () => {
        const s = fakeStore({ data: canary });
        const r = await buildUpdateSurvivalReport({ ...base, profileMode: 'default', outsideRoot: true, phase: 'seed', probe: 'probe-abcdef123456', store: s });
        expect(s.data[UPDATE_SURVIVAL_PROBE_KEY]).toBeUndefined();
        expect(r).toMatchObject({ profileMode: 'default', outsideRoot: true, probe: 'write-failed' });
    });

    it('seed on a locked store writes nothing', async () => {
        const s = fakeStore({ status: 'locked', data: canary });
        const r = await buildUpdateSurvivalReport({ ...base, phase: 'seed', probe: 'probe-abcdef123456', store: s });
        expect(s.data[UPDATE_SURVIVAL_PROBE_KEY]).toBeUndefined();
        expect(r).toMatchObject({ status: 'locked', canary: 'not-checked', probe: 'write-failed' });
    });

    it('seed: a failing write is reported, not thrown', async () => {
        const r = await buildUpdateSurvivalReport({ ...base, phase: 'seed', probe: 'probe-abcdef123456', store: fakeStore({ data: canary, throwOnSet: true }) });
        expect(r.probe).toBe('write-failed');
    });

    it('verify: the healthy update', async () => {
        const s = fakeStore({ data: { ...canary, [UPDATE_SURVIVAL_PROBE_KEY]: 'probe-abcdef123456' } });
        const r = await buildUpdateSurvivalReport({ ...base, phase: 'verify', probe: 'probe-abcdef123456', store: s });
        expect(r).toMatchObject({ phase: 'verify', status: 'ok', canary: 'match', probe: 'match' });
    });

    it('verify: the 2026-12-02 shape (key does not unwrap) reads as locked with nothing checked', async () => {
        const s = fakeStore({ status: 'locked', data: { ...canary, [UPDATE_SURVIVAL_PROBE_KEY]: 'probe-abcdef123456' } });
        const r = await buildUpdateSurvivalReport({ ...base, phase: 'verify', probe: 'probe-abcdef123456', store: s });
        expect(r).toMatchObject({ status: 'locked', canary: 'not-checked', probe: 'not-checked' });
    });

    it('verify: an envelope that was reset is visible (corrupt, canary rewritten, probe gone)', async () => {
        const s = fakeStore({ corrupt: true, data: canary });
        const r = await buildUpdateSurvivalReport({ ...base, phase: 'verify', probe: 'probe-abcdef123456', store: s });
        expect(r).toMatchObject({ corrupt: true, canary: 'match', probe: 'missing' });
    });

    it('verify without a probe (a hook-less previous build seeded) checks the canary only', async () => {
        const r = await buildUpdateSurvivalReport({ ...base, phase: 'verify', probe: null, store: fakeStore({ data: canary }) });
        expect(r).toMatchObject({ canary: 'match', probe: 'not-requested' });
    });

    it('an init that threw is reported with its message, and a throwing store never escapes', async () => {
        const s = fakeStore({ status: 'uninitialized' });
        s.status = () => { throw new Error('nope'); };
        const r = await buildUpdateSurvivalReport({ ...base, storeInit: { ok: false, error: new Error('EACCES: store.key\nline two') }, phase: 'verify', probe: null, store: s });
        expect(r).toMatchObject({ storeInit: 'rejected', initError: 'Error: EACCES: store.key line two', status: 'uninitialized' });
    });

    it('the report carries enums, counts and versions only: never a stored value', async () => {
        const secret = 'probe-SHOULD-NOT-LEAK-0000';
        const s = fakeStore({ data: { ...canary, [UPDATE_SURVIVAL_PROBE_KEY]: secret, identity_priv: 'hunter2-private-key' } });
        const r = await buildUpdateSurvivalReport({ ...base, phase: 'verify', probe: 'probe-something-else', store: s });
        const text = JSON.stringify(r);
        expect(text).not.toContain(secret);
        expect(text).not.toContain('hunter2');
        expect(text).not.toContain(SECURE_STORE_CANARY_VALUE);
        expect(r.probe).toBe('mismatch');
    });
});

describe('the canary this checks is the one SecureStore writes', () => {
    it('storage.ts writes __canary__ = cipherline-keycheck-v1 on first launch', () => {
        const storage = fs.readFileSync(path.join(__dirname, 'storage.ts'), 'utf8');
        expect(storage).toContain(`this.set('${SECURE_STORE_CANARY_KEY}', '${SECURE_STORE_CANARY_VALUE}')`);
    });
});

describe('main.ts wiring (update-survival mode)', () => {
    const MAIN = fs.readFileSync(path.join(__dirname, 'main.ts'), 'utf8');

    it('selects the mode with the shared decision and installs the hook before any window', () => {
        expect(MAIN).toMatch(/const UPDATE_SURVIVAL_PHASE = decideUpdateSurvivalMode\(process\.env, process\.argv, IS_PACKAGED\);/);
        expect(MAIN).toMatch(/readUpdateSurvivalRoot\(process\.env\), hasUserDataDirArg\(process\.argv\),/);
        const install = MAIN.indexOf('installUpdateSurvivalHook(');
        expect(install).toBeGreaterThan(-1);
        expect(install).toBeLessThan(MAIN.indexOf('function createWindow'));
    });

    it('attaches to the very storeReady promise startup uses', () => {
        expect(MAIN).toMatch(/const storeReady = freezeMonitor\.track\('startup:securestore', \(\) => secureStore\.initialize\(\)\);\n\s*updateSurvivalHook\?\.attach\(secureStore, storeReady\);/);
    });

    it('keeps the REAL startup path: the session marker / crash reporter and SecureStore are not switched off', () => {
        expect(MAIN).toMatch(/const SESSION_MARKER_ENABLED = !IS_SMOKE_TEST && \(/);
        const storage = fs.readFileSync(path.join(__dirname, 'storage.ts'), 'utf8');
        expect(storage).not.toMatch(/UPDATE_SURVIVAL|update-survival/);
    });

    it('switches off what would reach outside the scratch profile', () => {
        expect(MAIN).toMatch(/const UPDATER_ENABLED = IS_PACKAGED && !IS_SMOKE_TEST && !IS_UPDATE_SURVIVAL;/);
        expect(MAIN).toMatch(/if \(!IS_UPDATE_SURVIVAL && !NEXT_EXE_PATH\) \{\n\s*if \(process\.defaultApp[\s\S]{0,200}setAsDefaultProtocolClient\('cipherline'\);\n\s*\}\n\}/);
        expect(MAIN.match(/setAsDefaultProtocolClient\(/g)?.length).toBe(2);
        expect(MAIN).toMatch(/let flagReadable = storeOk && !IS_SMOKE_TEST && !IS_UPDATE_SURVIVAL;/);
        expect(MAIN).toMatch(/process\.platform === 'linux' && IS_PACKAGED && !IS_SMOKE_TEST && !IS_UPDATE_SURVIVAL\) \{\n\s*try \{\n\s*app\.setDesktopName/);
    });

    it('uses its own loopback port, distinct from a real client (42917) and the smoke test (42918)', () => {
        expect(UPDATE_SURVIVAL_PORT).toBe(42919);
        expect(MAIN).toMatch(/const CIPHERLINE_PROD_PORT = IS_SMOKE_TEST \? 42918 : IS_UPDATE_SURVIVAL \? UPDATE_SURVIVAL_PORT : 42917;/);
    });
});

describe('the hook never resolves the profile path early', () => {
    it('no app.getPath() before the report (it runs at module load, before app.setName)', () => {
        const src = fs.readFileSync(path.join(__dirname, 'update-survival.ts'), 'utf8');
        const install = src.indexOf('export function installUpdateSurvivalHook');
        const attach = src.indexOf('attach(store, storeReady)', install);
        expect(install).toBeGreaterThan(-1);
        expect(attach).toBeGreaterThan(install);
        // Between the function head and attach(): event wiring only, no path resolution.
        expect(src.slice(install, attach)).not.toMatch(/getPath\(|getName\(|setPath\(/);
        // And everywhere it is used, getPath('userData') sits after storeReady settled.
        const firstGetPath = src.indexOf("app.getPath('userData')");
        expect(firstGetPath).toBeGreaterThan(src.indexOf('await storeReady.then('));
    });
});

describe('the gate script speaks the same protocol', () => {
    it('scripts/update-survival-lib.mjs constants match this module', async () => {
        const lib = await import('../scripts/update-survival-lib.mjs');
        expect(lib.UPDATE_SURVIVAL_PROTOCOL).toBe(UPDATE_SURVIVAL_PROTOCOL);
        expect(lib.UPDATE_SURVIVAL_ENV).toBe(UPDATE_SURVIVAL_ENV);
        expect(lib.UPDATE_SURVIVAL_PROBE_ENV).toBe(UPDATE_SURVIVAL_PROBE_ENV);
        expect(lib.UPDATE_SURVIVAL_ROOT_ENV).toBe(UPDATE_SURVIVAL_ROOT_ENV);
        expect(lib.UPDATE_SURVIVAL_ARG).toBe(UPDATE_SURVIVAL_ARG);
        expect(lib.UPDATE_SURVIVAL_PROBE_KEY).toBe(UPDATE_SURVIVAL_PROBE_KEY);
        expect(lib.SECURE_STORE_CANARY_KEY).toBe(SECURE_STORE_CANARY_KEY);
        expect(lib.UPDATE_SURVIVAL_PORT).toBe(UPDATE_SURVIVAL_PORT);
        // The gate finds the hook in a published build by this compiled file's asar path.
        expect(lib.HOOK_ASAR_PATH).toBe('dist-electron/update-survival.js');
        expect(fs.existsSync(path.join(__dirname, 'update-survival.ts'))).toBe(true);
        const tsconfig = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'tsconfig.electron.json'), 'utf8'));
        expect(tsconfig.compilerOptions.outDir).toBe('./dist-electron');
        expect(tsconfig.compilerOptions.rootDir).toBe('./electron');
    });
});
