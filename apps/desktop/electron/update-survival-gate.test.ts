/**
 * The decisions behind scripts/update-survival-test.mjs (the release gate that
 * proves encrypted local storage survives an update). The gate itself only
 * runs on the release runners; everything it decides is pure and pinned here.
 */
import { describe, it, expect, afterAll } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

type Lib = any;
const lib: Lib = await import('../scripts/update-survival-lib.mjs');

const tmpRoots: string[] = [];
function tmpDir(): string {
    const d = fs.mkdtempSync(path.join(os.tmpdir(), 'cl-survival-test-'));
    tmpRoots.push(d);
    return d;
}
afterAll(() => { for (const d of tmpRoots) fs.rmSync(d, { recursive: true, force: true }); });

// Verbatim from https://updates.cipherline.chat/staging.yml and staging-linux.yml (2026-12-02).
const STAGING_WIN = `version: 0.1.10-staging.310
files:
  - url: Cipherline Setup 0.1.10-staging.310.exe
    sha512: Sv/wHCXql/E7ZHE9OKnRUasoBwhZAi4x6HGegLFS4QyvutEMf+5w2RYrCP2SA/Wq8lZGd+JAdM8w6rMVT9XinA==
    size: 217638568
path: Cipherline Setup 0.1.10-staging.310.exe
sha512: Sv/wHCXql/E7ZHE9OKnRUasoBwhZAi4x6HGegLFS4QyvutEMf+5w2RYrCP2SA/Wq8lZGd+JAdM8w6rMVT9XinA==
releaseDate: '2026-12-02T20:57:03.158Z'
`;
const STAGING_LINUX = `version: 0.1.10-staging.310
files:
  - url: Cipherline-0.1.10-staging.310.AppImage
    sha512: qmGjcf+ILKvqrjuMTwzON7FIyArUw/2kIka9o0Dzdnm3VMpywodtbJsA0lqPIH0Mx6+pr4xd/ocpnSiuCMsiKw==
    size: 261777827
    blockMapSize: 274343
  - url: cipherline_0.1.10-staging.310_amd64.deb
    sha512: U6f4X+hnktxSfk6Tzbv75drhGXh6H0YhvYca+lW0RfmOHtMujiyzdVU9E3lsQj2kVglKCkMN7yGgt8NU5RZgBA==
    size: 202911324
path: Cipherline-0.1.10-staging.310.AppImage
sha512: qmGjcf+ILKvqrjuMTwzON7FIyArUw/2kIka9o0Dzdnm3VMpywodtbJsA0lqPIH0Mx6+pr4xd/ocpnSiuCMsiKw==
releaseDate: '2026-12-02T21:06:26.585Z'
`;
const SHA = 'Sv/wHCXql/E7ZHE9OKnRUasoBwhZAi4x6HGegLFS4QyvutEMf+5w2RYrCP2SA/Wq8lZGd+JAdM8w6rMVT9XinA==';

describe('update feed manifest', () => {
    it('names the manifest each platform fetches, and nothing else', () => {
        expect(lib.manifestNameFor('staging', 'win32')).toBe('staging.yml');
        expect(lib.manifestNameFor('latest', 'linux')).toBe('latest-linux.yml');
        expect(lib.manifestNameFor('staging', 'darwin')).toBe('staging-mac.yml');
        expect(() => lib.manifestNameFor('beta', 'win32')).toThrow();
        expect(() => lib.manifestNameFor('staging', 'freebsd')).toThrow();
    });

    it('parses the real published manifests', () => {
        const w = lib.parseUpdateManifest(STAGING_WIN);
        expect(w.version).toBe('0.1.10-staging.310');
        expect(w.files).toHaveLength(1);
        expect(lib.pickArtifact(w, 'win32')).toEqual({ url: 'Cipherline Setup 0.1.10-staging.310.exe', sha512: SHA, size: 217638568 });

        const l = lib.parseUpdateManifest(STAGING_LINUX.replace(/\n/g, '\r\n'));
        expect(l.version).toBe('0.1.10-staging.310');
        expect(l.files.map((f: Record<string, string>) => f.url)).toEqual(['Cipherline-0.1.10-staging.310.AppImage', 'cipherline_0.1.10-staging.310_amd64.deb']);
        expect(lib.pickArtifact(l, 'linux').url).toBe('Cipherline-0.1.10-staging.310.AppImage');
    });

    it('accepts quoted scalars', () => {
        const m = lib.parseUpdateManifest(`version: '1.2.3'\nfiles:\n  - url: "a b.exe"\n    sha512: ${SHA}\n`);
        expect(m.version).toBe('1.2.3');
        expect(lib.pickArtifact(m, 'win32').url).toBe('a b.exe');
    });

    it('refuses an artifact name that could leave the download directory, or has no usable hash', () => {
        const one = (url: string, sha = SHA) => lib.parseUpdateManifest(`version: 1\nfiles:\n  - url: ${url}\n    sha512: ${sha}\n`);
        expect(() => lib.pickArtifact(one('../evil.exe'), 'win32')).toThrow(/refusing/);
        expect(() => lib.pickArtifact(one('sub/evil.exe'), 'win32')).toThrow(/refusing/);
        expect(() => lib.pickArtifact(one('sub\\evil.exe'), 'win32')).toThrow(/refusing/);
        expect(() => lib.pickArtifact(one('.evil.exe'), 'win32')).toThrow(/refusing/);
        expect(() => lib.pickArtifact(one('ok.exe', 'abc'), 'win32')).toThrow(/sha512/);
        expect(() => lib.pickArtifact(one('ok.exe', ''), 'win32')).toThrow(/sha512/);
        expect(lib.pickArtifact(one('ok.AppImage'), 'win32')).toBeNull();
        expect(() => lib.pickArtifact(one('ok.dmg'), 'darwin')).toThrow(/unsupported/);
    });

    it('trusts a manifest the way the client does', () => {
        const t = (channel: string, allowlistCount: number, sigPresent: boolean, sigOk: boolean) =>
            lib.decideManifestTrust({ channel, allowlistCount, sigPresent, sigOk });
        expect(t('staging', 2, true, true)).toBe('verified');
        expect(t('latest', 1, true, true)).toBe('verified');
        // A signature that is there but does not verify is never run, on any channel.
        expect(t('staging', 2, true, false)).toBe('reject');
        expect(t('latest', 1, true, false)).toBe('reject');
        // Missing: staging's grace period only.
        expect(t('staging', 2, false, false)).toBe('unsigned-allowed');
        expect(t('latest', 1, false, false)).toBe('reject');
        // No key embedded for the channel yet: nothing to check against.
        expect(t('latest', 0, false, false)).toBe('unsigned-allowed');
    });
});

describe('carving the app archive out of an NSIS installer', () => {
    it('crc32 is the standard one', () => {
        expect(lib.crc32(Buffer.from('123456789'))).toBe(0xcbf43926);
        expect(lib.crc32(Buffer.alloc(0))).toBe(0);
    });

    /** A structurally valid 7z container: start header + packed bytes + next header. */
    function fake7z(packed: Buffer, nextHeader: Buffer): Buffer {
        const start = Buffer.alloc(32);
        Buffer.from([0x37, 0x7a, 0xbc, 0xaf, 0x27, 0x1c, 0x00, 0x04]).copy(start, 0);
        start.writeBigUInt64LE(BigInt(packed.length), 12);
        start.writeBigUInt64LE(BigInt(nextHeader.length), 20);
        start.writeUInt32LE(lib.crc32(nextHeader), 28);
        start.writeUInt32LE(lib.crc32(start.subarray(12, 32)), 8);
        return Buffer.concat([start, packed, nextHeader]);
    }

    it('finds the real archive and ignores a stray signature', () => {
        const archive = fake7z(Buffer.alloc(5000, 7), Buffer.from('next-header-bytes'));
        // A decoy: the magic bytes followed by garbage (CRCs cannot match).
        const decoy = Buffer.concat([Buffer.from([0x37, 0x7a, 0xbc, 0xaf, 0x27, 0x1c]), Buffer.alloc(40, 0xff)]);
        const exe = Buffer.concat([Buffer.from('MZ stub...'), decoy, Buffer.alloc(300, 1), archive, Buffer.from('trailing nsis data')]);
        const at = 10 + decoy.length + 300;
        expect(lib.carve7z(exe)).toEqual({ offset: at, length: archive.length });
    });

    it('prefers the largest valid archive (the app, not a small embedded one)', () => {
        const small = fake7z(Buffer.alloc(10, 1), Buffer.from('h1'));
        const big = fake7z(Buffer.alloc(9000, 2), Buffer.from('h2'));
        const exe = Buffer.concat([small, Buffer.alloc(16), big]);
        expect(lib.carve7z(exe)).toEqual({ offset: small.length + 16, length: big.length });
    });

    it('returns null when there is no valid archive, including a truncated one', () => {
        expect(lib.carve7z(Buffer.from('no archive here'))).toBeNull();
        const archive = fake7z(Buffer.alloc(100, 3), Buffer.from('hdr'));
        expect(lib.carve7z(archive.subarray(0, archive.length - 1))).toBeNull();
    });
});

/** An asar in the real on-disk layout: pickled sizes, the JSON header, then file data. */
function writeAsar(file: string, files: Record<string, string>): void {
    type Node = { files?: Record<string, Node>; offset?: string; size?: number };
    const root: Node = { files: {} };
    const blobs: Buffer[] = [];
    let offset = 0;
    for (const [rel, text] of Object.entries(files)) {
        const parts = rel.split('/');
        let node = root;
        for (const p of parts.slice(0, -1)) node = (node.files![p] ??= { files: {} });
        const data = Buffer.from(text);
        node.files![parts[parts.length - 1]] = { offset: String(offset), size: data.length };
        blobs.push(data);
        offset += data.length;
    }
    const json = Buffer.from(JSON.stringify(root));
    const padded = Buffer.concat([json, Buffer.alloc((4 - (json.length % 4)) % 4)]);
    const headerPickle = Buffer.alloc(8 + padded.length);
    headerPickle.writeUInt32LE(4 + padded.length, 0);
    headerPickle.writeUInt32LE(json.length, 4);
    padded.copy(headerPickle, 8);
    const sizePickle = Buffer.alloc(8);
    sizePickle.writeUInt32LE(4, 0);
    sizePickle.writeUInt32LE(headerPickle.length, 4);
    fs.writeFileSync(file, Buffer.concat([sizePickle, headerPickle, ...blobs]));
}

describe('app.asar: does this build carry the hook, and which version is it', () => {
    it('reads the header and one small file without unpacking', () => {
        const asar = path.join(tmpDir(), 'app.asar');
        writeAsar(asar, {
            'package.json': '{"name":"cipherline-desktop","version":"0.1.11-staging.311"}',
            [lib.HOOK_ASAR_PATH]: '"use strict";',
            'dist/index.html': '<html></html>',
        });
        const { header } = lib.readAsarHeaderFile(asar);
        expect(lib.asarHasFile(header, lib.HOOK_ASAR_PATH)).toBe(true);
        expect(lib.asarHasFile(header, 'dist-electron/main.js')).toBe(false);
        expect(lib.asarHasFile(header, 'dist-electron')).toBe(false); // a directory is not the file
        expect(lib.asarHasFile(header, 'dist-electron/update-survival.js/x')).toBe(false);
        expect(JSON.parse(lib.readAsarFileText(asar, 'package.json')).version).toBe('0.1.11-staging.311');
        expect(lib.readAsarFileText(asar, 'dist/index.html')).toBe('<html></html>');
        expect(() => lib.readAsarFileText(asar, 'missing.json')).toThrow();
        expect(() => lib.readAsarFileText(asar, 'dist')).toThrow();
    });

    it('a build without the hook reads as such', () => {
        const asar = path.join(tmpDir(), 'app.asar');
        writeAsar(asar, { 'package.json': '{"version":"0.1.10"}', 'dist-electron/main.js': '' });
        expect(lib.asarHasFile(lib.readAsarHeaderFile(asar).header, lib.HOOK_ASAR_PATH)).toBe(false);
    });

    it('rejects a truncated header', () => {
        expect(() => lib.parseAsarHeader(Buffer.alloc(8))).toThrow();
        const bad = Buffer.alloc(32);
        bad.writeUInt32LE(4, 0); bad.writeUInt32LE(20, 4); bad.writeUInt32LE(16, 8); bad.writeUInt32LE(999, 12);
        expect(() => lib.parseAsarHeader(bad)).toThrow(/truncated/);
    });
});

describe('finding the app binary in an unpacked build', () => {
    const touch = (dir: string, name: string, mode = 0o755) => { fs.writeFileSync(path.join(dir, name), ''); fs.chmodSync(path.join(dir, name), mode); };

    it('Windows: Cipherline.exe or nothing', () => {
        const d = tmpDir();
        expect(lib.findAppBinary(d, 'win32')).toBeNull();
        touch(d, 'Cipherline.exe');
        expect(lib.findAppBinary(d, 'win32')).toBe(path.join(d, 'Cipherline.exe'));
        expect(lib.findAppBinary(path.join(d, 'nope'), 'win32')).toBeNull();
    });

    it('Linux: the app, never an Electron helper, a library, or the AppImage launcher', () => {
        const d = tmpDir();
        for (const n of ['AppRun', 'chrome-sandbox', 'chrome_crashpad_handler', 'libffmpeg.so', 'libvulkan.so.1']) touch(d, n);
        touch(d, 'resources.pak');
        touch(d, 'LICENSE.electron.txt', 0o644);
        expect(lib.findAppBinary(d, 'linux')).toBeNull();
        touch(d, 'zz-app');
        expect(lib.findAppBinary(d, 'linux')).toBe(path.join(d, 'zz-app'));
        touch(d, 'desktop');
        expect(lib.findAppBinary(d, 'linux')).toBe(path.join(d, 'desktop'));
    });
});

describe('plan and positive-control sabotage', () => {
    it('runs a hooked previous build in survival mode; a hook-less one as legacy unless told to skip', () => {
        expect(lib.planPreviousLaunch({ previousHasHook: true, legacyPolicy: 'skip' })).toBe('survival');
        expect(lib.planPreviousLaunch({ previousHasHook: false, legacyPolicy: undefined })).toBe('legacy');
        expect(lib.planPreviousLaunch({ previousHasHook: false, legacyPolicy: '' })).toBe('legacy');
        expect(lib.planPreviousLaunch({ previousHasHook: false, legacyPolicy: 'skip' })).toBe('skip');
    });

    it('Linux resolves profiles like a real install; Windows pins them (%APPDATA% is not redirectable)', () => {
        expect(lib.profileModeFor('linux')).toBe('default');
        expect(lib.profileModeFor('win32')).toBe('pinned');
    });

    it('finds the one profile a hook-less build wrote its key into', () => {
        expect(lib.pickProfileDir([])).toEqual({ name: null, ambiguous: false });
        expect(lib.pickProfileDir([{ name: 'autostart', hasStoreKey: false }, { name: 'Cipherline', hasStoreKey: false }])).toEqual({ name: null, ambiguous: false });
        expect(lib.pickProfileDir([{ name: 'autostart', hasStoreKey: false }, { name: 'Cipherline', hasStoreKey: true }])).toEqual({ name: 'Cipherline', ambiguous: false });
        expect(lib.pickProfileDir([{ name: 'desktop', hasStoreKey: true }, { name: 'Cipherline', hasStoreKey: true }])).toEqual({ name: null, ambiguous: true });
    });

    it('breaks the key where each platform keeps it', () => {
        expect(lib.sabotageFor('win32')).toBe('delete-local-state');
        expect(lib.sabotageFor('linux')).toBe('corrupt-store-key');
        expect(lib.sabotageFor('darwin')).toBe('corrupt-store-key');
    });
});

describe('Linux keyring: one safeStorage key per app', () => {
    // Verbatim dbus-send replies from the scratch keyring of a gate run whose seed
    // (the build's first launch on that keyring) created safeStorage's key twice.
    const SEARCH = `method return time=1764715000.1 sender=:1.0 -> destination=:1.3 serial=9 reply_serial=2
   array [
      object path "/org/freedesktop/secrets/collection/login/2"
      object path "/org/freedesktop/secrets/collection/login/3"
   ]
   array [
   ]
`;
    const ATTRS = `method return time=1764715000.2 sender=:1.0 -> destination=:1.4 serial=10 reply_serial=2
   variant       array [
         dict entry(
            string "application"
            string "Cipherline"
         )
         dict entry(
            string "xdg:schema"
            string "chrome_libsecret_os_crypt_password_v2"
         )
      ]
`;
    const DUMMY = `method return time=1764715000.3 sender=:1.0 -> destination=:1.5 serial=11 reply_serial=2
   variant       array [
         dict entry(
            string "explanation"
            string "Because of quirks in the gnome libsecret API, Chrome needs to store a dummy entry to guarantee that this keyring was properly unlocked. More details at http://crbug.com/660005."
         )
         dict entry(
            string "xdg:schema"
            string "_chrome_dummy_schema_for_unlocking"
         )
      ]
`;
    const osCrypt = lib.parseDbusStringDict(ATTRS);
    const item = (n: number, attrs = osCrypt) => ({ path: `/org/freedesktop/secrets/collection/login/${n}`, attrs });

    it('parses the item list (unlocked and locked arrays) and an item\'s attributes', () => {
        expect(lib.parseDbusObjectPaths(SEARCH)).toEqual(['/org/freedesktop/secrets/collection/login/2', '/org/freedesktop/secrets/collection/login/3']);
        expect(lib.parseDbusObjectPaths('method return\n   array [\n   ]\n   array [\n   ]\n')).toEqual([]);
        expect(osCrypt).toEqual({ application: 'Cipherline', 'xdg:schema': lib.OS_CRYPT_SECRET_SCHEMA });
        expect(lib.OS_CRYPT_SECRET_SCHEMA).toBe('chrome_libsecret_os_crypt_password_v2');
        expect(lib.parseDbusStringDict(DUMMY)['xdg:schema']).toBe('_chrome_dummy_schema_for_unlocking');
        expect(lib.parseDbusStringDict('')).toEqual({});
    });

    it('keeps the lowest-numbered key per app and removes the rest; other items are never touched', () => {
        const desktop = { ...osCrypt, application: 'desktop' };
        const plan = lib.planOsCryptDedupe([
            item(12), item(3), { path: '/org/freedesktop/secrets/collection/login/1', attrs: lib.parseDbusStringDict(DUMMY) }, item(2), item(7, desktop),
        ]);
        expect(plan.counts).toEqual({ Cipherline: 3, desktop: 1 });
        expect(plan.remove).toEqual(['/org/freedesktop/secrets/collection/login/3', '/org/freedesktop/secrets/collection/login/12']);
        expect(lib.planOsCryptDedupe([item(2)])).toEqual({ counts: { Cipherline: 1 }, remove: [] });
        expect(lib.planOsCryptDedupe([])).toEqual({ counts: {}, remove: [] });
    });

    it('describes the counts for the summary', () => {
        expect(lib.describeOsCryptCounts({ Cipherline: 1, desktop: 2 })).toBe('Cipherline×1, desktop×2');
        expect(lib.describeOsCryptCounts({})).toBe('none');
        expect(lib.describeOsCryptCounts(undefined)).toBe('none');
    });

    it('fails the verify when the new build ADDS a second key for an app (the run-C lock-out), not otherwise', () => {
        expect(lib.keyringVerifyReasons({ Cipherline: 1 }, { Cipherline: 1 })).toEqual([]);
        // A new name with ONE key is a moved key, which the store's own status already reports.
        expect(lib.keyringVerifyReasons({ Cipherline: 1 }, { Cipherline: 1, desktop: 1 })).toEqual([]);
        const r = lib.keyringVerifyReasons({ Cipherline: 1 }, { Cipherline: 2 });
        expect(r).toHaveLength(1);
        expect(r[0]).toMatch(/second safeStorage key .*"Cipherline" \(2 items\)/);
        expect(lib.keyringVerifyReasons({}, { desktop: 2 })).toHaveLength(1);
        // Already duplicated before the verify (the seed would have failed setup first): not blamed on the new build.
        expect(lib.keyringVerifyReasons({ Cipherline: 2 }, { Cipherline: 2 })).toEqual([]);
    });
});

describe('inspecting the profile the previous build left', () => {
    // Shaped like a real value (base64 of "DPAPI" + blob) but built at runtime: a key-looking
    // literal here trips gitleaks' generic-api-key rule in secret-scan.
    const FAKE_WRAPPED_KEY = Buffer.from(`DPAPI${'\u0001'.repeat(4)}update-survival test fixture, not a key`).toString('base64');
    const LOCAL_STATE = JSON.stringify({ os_crypt: { encrypted_key: FAKE_WRAPPED_KEY } });
    const ENVELOPE = JSON.stringify({ __canary__: 'v10…', __update_survival_probe__: 'v10…' });

    it('fingerprints the os_crypt key without revealing it', () => {
        const fp = lib.osCryptKeyFingerprint(LOCAL_STATE);
        expect(fp).toMatch(/^[0-9a-f]{16}$/);
        expect(LOCAL_STATE).not.toContain(fp);
        expect(lib.osCryptKeyFingerprint(JSON.stringify({ os_crypt: { encrypted_key: 'other' } }))).not.toBe(fp);
        expect(lib.osCryptKeyFingerprint(JSON.stringify({}))).toBeNull();
        expect(lib.osCryptKeyFingerprint('not json')).toBeNull();
        expect(lib.osCryptKeyFingerprint(null)).toBeNull();
    });

    it('a complete seed has no problems', () => {
        expect(lib.inspectSeededProfile({ storeKey: Buffer.from('k'), envelopeText: ENVELOPE, localStateText: LOCAL_STATE, platform: 'win32', expectProbe: true })).toEqual([]);
        expect(lib.inspectSeededProfile({ storeKey: Buffer.from('k'), envelopeText: ENVELOPE, localStateText: null, platform: 'linux', expectProbe: true })).toEqual([]);
    });

    it('names each missing piece', () => {
        const p = lib.inspectSeededProfile({ storeKey: Buffer.alloc(0), envelopeText: '[]', localStateText: '{}', platform: 'win32', expectProbe: true });
        expect(p).toEqual([
            'store.key is missing or empty',
            'secure-store.json is missing or not a JSON object',
            'Local State has no os_crypt.encrypted_key (safeStorage key never persisted)',
        ]);
        const q = lib.inspectSeededProfile({ storeKey: Buffer.from('k'), envelopeText: '{"other":"x"}', localStateText: null, platform: 'linux', expectProbe: true });
        expect(q).toEqual(['secure-store.json has no __canary__ entry', 'secure-store.json has no probe entry']);
    });

    it('a hook-less build is done once store, canary and (Windows) the safeStorage key are on disk', () => {
        const base = { storeKey: Buffer.from('k'), envelopeText: JSON.stringify({ __canary__: 'x' }), localStateText: LOCAL_STATE, platform: 'win32' };
        expect(lib.legacySeedIsDurable(base)).toBe(true);
        // Chromium writes Local State ~10 s after start: killing before then would make every update "fail".
        expect(lib.legacySeedIsDurable({ ...base, localStateText: '{"browser":{}}' })).toBe(false);
        expect(lib.legacySeedIsDurable({ ...base, envelopeText: null })).toBe(false);
        expect(lib.legacySeedIsDurable({ ...base, storeKey: null })).toBe(false);
    });
});

const okVerify = {
    protocol: 'cipherline-update-survival/1', phase: 'verify', appVersion: '0.1.11', electronVersion: '43', platform: 'linux',
    userDataDir: '/tmp/w/profile', storeInit: 'resolved', initError: null, status: 'ok', corrupt: false,
    keyProtection: 'os_keystore', entryCount: 3, canary: 'match', probe: 'match', windowLoaded: true, elapsedMs: 9000,
};

describe('reports and verdicts', () => {
    it('only reads reports that speak this protocol', () => {
        expect(lib.parseReport(JSON.stringify(okVerify))).toEqual(okVerify);
        expect(lib.parseReport(JSON.stringify({ ...okVerify, protocol: 'cipherline-update-survival/0' }))).toBeNull();
        expect(lib.parseReport('{')).toBeNull();
        expect(lib.parseReport(null)).toBeNull();
    });

    it('judgeSeed: a seed whose profile resolved outside the scratch root is refused', () => {
        const seed = { ...okVerify, phase: 'seed', probe: 'write-failed', outsideRoot: true, userDataDir: '/home/runner/.config/Cipherline' };
        expect(lib.judgeSeed(seed, { probeRequested: true }).reasons[0]).toMatch(/outside the scratch root/);
    });

    it('judgeSeed: the previous build must leave an open store with the probe in it', () => {
        const seed = { ...okVerify, phase: 'seed', probe: 'written' };
        expect(lib.judgeSeed(seed, { probeRequested: true })).toEqual({ ok: true, reasons: [] });
        expect(lib.judgeSeed(null, { probeRequested: true }).ok).toBe(false);
        expect(lib.judgeSeed({ ...seed, probe: 'write-failed' }, { probeRequested: true }).reasons).toEqual(['probe not stored ("write-failed")']);
        expect(lib.judgeSeed({ ...seed, probe: 'not-requested' }, { probeRequested: false }).ok).toBe(true);
        expect(lib.judgeSeed({ ...seed, status: 'locked', canary: 'not-checked' }, { probeRequested: false }).reasons).toHaveLength(2);
    });

    it('judgeVerify passes a healthy update', () => {
        expect(lib.judgeVerify(okVerify, { expectProbe: true, expectedUserDataDir: '/tmp/w/profile/', expectedVersion: '0.1.11' })).toEqual({ pass: true, reasons: [] });
        expect(lib.judgeVerify({ ...okVerify, probe: 'not-requested' }, { expectProbe: false }).pass).toBe(true);
    });

    it('judgeVerify fails each way the 2026-12-02 update could have looked', () => {
        const fails = (patch: object, opts: object = {}) => lib.judgeVerify({ ...okVerify, ...patch }, { expectProbe: true, ...opts });
        expect(lib.judgeVerify(null, { expectProbe: true }).pass).toBe(false);
        expect(fails({ status: 'locked', canary: 'not-checked', probe: 'not-checked' }).reasons[0]).toMatch(/store status is "locked".*recovery key/);
        expect(fails({ storeInit: 'rejected', initError: 'Error: EACCES', status: 'uninitialized' }).reasons[0]).toMatch(/initialize\(\) threw: Error: EACCES/);
        expect(fails({ corrupt: true, probe: 'missing' }).reasons).toEqual(['secure-store.json was unreadable and moved aside (local data reset)', 'seeded test value is "missing"']);
        expect(fails({ canary: 'unreadable' }).pass).toBe(false);
        expect(fails({ probe: 'mismatch' }).pass).toBe(false);
        expect(fails({ phase: 'seed' }).pass).toBe(false);
        // A build that ignored --user-data-dir (and so opened someone's real profile, or a fresh one) is not a pass.
        expect(fails({ profileMode: 'pinned' }, { expectedUserDataDir: '/tmp/other' }).reasons[0]).toMatch(/not the one it was given/);
        expect(fails({ outsideRoot: true }).reasons[0]).toMatch(/outside the scratch root/);
        expect(fails({}, { expectedVersion: '0.1.10' }).reasons[0]).toMatch(/expected 0\.1\.10/);
    });

    it('judgeVerify: THE 2026-12-02 BUG. The profile moved to a fresh folder whose new store opens fine', () => {
        // 306 used ~/.config/Cipherline; 310 resolved ~/.config/desktop (crashReporter.start before setName).
        const moved = { ...okVerify, profileMode: 'default', appName: 'Cipherline', userDataDir: '/w/home/.config/desktop', probe: 'missing' };
        const v = lib.judgeVerify(moved, { expectProbe: true, expectedUserDataDir: '/w/home/.config/Cipherline' });
        expect(v.pass).toBe(false);
        expect(v.reasons[0]).toBe('THE UPDATE MOVED THE PROFILE: the previous build used "/w/home/.config/Cipherline", the new build opened "/w/home/.config/desktop" (app name "Cipherline"); to the user their local data is gone');
        // Without the path check this exact report (status ok, canary match) would have passed a canary-only gate.
        expect(lib.judgeVerify(moved, { expectProbe: false }).pass).toBe(true);
    });

    it('judgeControl: a control run that opened some other (fresh) profile proves nothing', () => {
        const other = { ...okVerify, userDataDir: '/w/home-control/.config/desktop' };
        expect(lib.judgeControl(other, { expectedUserDataDir: '/w/home-control/.config/Cipherline' }).detected).toBe(false);
        expect(lib.judgeControl({ ...other, status: 'locked' }, { expectedUserDataDir: '/w/home-control/.config/desktop' }).detected).toBe(true);
    });

    it('judgeControl: the sabotaged profile must come back unusable', () => {
        expect(lib.judgeControl({ ...okVerify, status: 'locked' })).toEqual({ detected: true, reason: 'status "locked"' });
        expect(lib.judgeControl({ ...okVerify, canary: 'unreadable' }).detected).toBe(true);
        expect(lib.judgeControl({ ...okVerify, corrupt: true }).detected).toBe(true);
        expect(lib.judgeControl(okVerify).detected).toBe(false);
        expect(lib.judgeControl(null).detected).toBe(false);
    });

    it('finalOutcome: fail closed unless the break-glass variable says warn', () => {
        const pass = { pass: true, reasons: [] };
        const fail = { pass: false, reasons: ['store status is "locked"'] };
        const seen = { detected: true, reason: 'status "locked"' };
        const blind = { detected: false, reason: 'still opened' };
        expect(lib.finalOutcome({ plan: 'survival', verify: pass, control: seen })).toMatchObject({ exitCode: 0, level: 'pass' });
        expect(lib.finalOutcome({ plan: 'legacy', verify: fail, control: seen })).toMatchObject({ exitCode: 1, level: 'fail' });
        expect(lib.finalOutcome({ plan: 'legacy', verify: fail, control: seen }).headline).toMatch(/^UPDATE BREAKS LOCAL STORAGE: store status is "locked"/);
        expect(lib.finalOutcome({ plan: 'survival', verify: pass, control: blind })).toMatchObject({ exitCode: 1, level: 'fail' });
        expect(lib.finalOutcome({ plan: 'survival', verify: pass, control: undefined })).toMatchObject({ exitCode: 1 });
        expect(lib.finalOutcome({ plan: 'survival', setupError: 'download failed' })).toMatchObject({ exitCode: 1, headline: 'could not run the gate: download failed' });
        expect(lib.finalOutcome({ plan: 'survival', verify: fail, control: seen, gateMode: 'warn' })).toMatchObject({ exitCode: 0, level: 'warn' });
        expect(lib.finalOutcome({ plan: 'survival', verify: fail, control: seen, gateMode: 'enforce' })).toMatchObject({ exitCode: 1 });
        expect(lib.finalOutcome({ plan: 'skip' })).toMatchObject({ exitCode: 0, level: 'skip' });
    });
});

describe('the launched build gets no credentials', () => {
    it('strips secrets and inherited selectors, keeps the rest, adds ours', () => {
        const env = lib.childEnv({
            PATH: '/usr/bin', HOME: '/home/r', DISPLAY: ':99', GITHUB_RUN_ID: '1',
            GITHUB_TOKEN: 'x', ACTIONS_RUNTIME_TOKEN: 'x', MINIO_ROOT_USER: 'x', AWS_SECRET_ACCESS_KEY: 'x',
            UPDATE_MANIFEST_SIGNING_KEY: 'x', AZURE_CLIENT_ID: 'x', CSC_LINK: 'x', APPLE_ID: 'x', MAC_CSC_LINK: 'x',
            CLIENT_ATTEST_SECRET: 'x', KUBECONFIG_B64_PASSWORD: 'x', SOME_PRIVATE_THING: 'x', NPM_CONFIG_KEY: 'x',
            CIPHERLINE_SMOKE_TEST: '1', CIPHERLINE_UPDATE_SURVIVAL: 'verify', CIPHERLINE_UPDATE_SURVIVAL_PROBE: 'p',
            UNDEF: undefined,
        }, { CIPHERLINE_UPDATE_SURVIVAL: 'seed' });
        expect(env).toEqual({ PATH: '/usr/bin', HOME: '/home/r', DISPLAY: ':99', GITHUB_RUN_ID: '1', CIPHERLINE_UPDATE_SURVIVAL: 'seed' });
    });
});

describe('Windows registry guard', () => {
    // As reg.exe prints it: four-space indent, four spaces between name / type / data.
    const RUN = [
        '',
        'HKEY_CURRENT_USER\\Software\\Microsoft\\Windows\\CurrentVersion\\Run',
        '    OneDrive    REG_SZ    "C:\\Users\\r\\AppData\\Local\\Microsoft\\OneDrive\\OneDrive.exe" /background',
        '    com.cipherline.desktop    REG_SZ    "C:\\actions\\_temp\\cl-survival-9-1\\previous\\Cipherline.exe" --hidden',
        '    Some App    REG_EXPAND_SZ    %LOCALAPPDATA%\\app.exe',
        '    URL Protocol    REG_SZ    ',
        '    Empty    REG_SZ',
        '',
    ].join('\r\n');

    it('parses value lines, including names with spaces and empty data', () => {
        expect(lib.parseRegQuery(RUN)).toEqual([
            { name: 'OneDrive', type: 'REG_SZ', data: '"C:\\Users\\r\\AppData\\Local\\Microsoft\\OneDrive\\OneDrive.exe" /background' },
            { name: 'com.cipherline.desktop', type: 'REG_SZ', data: '"C:\\actions\\_temp\\cl-survival-9-1\\previous\\Cipherline.exe" --hidden' },
            { name: 'Some App', type: 'REG_EXPAND_SZ', data: '%LOCALAPPDATA%\\app.exe' },
            { name: 'URL Protocol', type: 'REG_SZ', data: '' },
            { name: 'Empty', type: 'REG_SZ', data: '' },
        ]);
    });

    it('only ever touches values that point into the gate\'s own work directory', () => {
        const values = lib.parseRegQuery(RUN);
        expect(lib.regValuesPointingInto(values, 'C:/actions/_temp/CL-SURVIVAL-9-1/')).toEqual(['com.cipherline.desktop']);
        expect(lib.regValuesPointingInto(values, 'C:\\actions\\_temp\\cl-survival-8-1')).toEqual([]);
        expect(lib.regValuesPointingInto(values, '')).toEqual([]);
    });
});
