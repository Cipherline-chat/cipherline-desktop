// The update-survival gate on Linux runs under scripts/linux-scratch-keyring.sh.
// On a machine without libsecret-1.so.0 (the CI runner) the keyring daemon came
// up, but safeStorage could not talk to it and the app quit before the gate got
// a report. The script is run here with every system tool replaced by a stub:
// nothing is downloaded and no real keyring or bus is touched.
import { afterEach, describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
// The helper is an untyped .mjs, as in update-survival-gate.test.ts.
type Lib = any;
const lib: Lib = await import('../scripts/update-survival-lib.mjs');

const SCRIPT = join(__dirname, '..', 'scripts', 'linux-scratch-keyring.sh');
const CACHE_LINE = '\tlibsecret-1.so.0 (libc6,x86-64) => /lib/x86_64-linux-gnu/libsecret-1.so.0';

const made: string[] = [];
afterEach(() => { for (const d of made.splice(0)) rmSync(d, { recursive: true, force: true }); });

function runScript({ systemHasLibsecret }: { systemHasLibsecret: boolean }) {
    const root = mkdtempSync(join(tmpdir(), 'cl-kr-test-'));
    made.push(root);
    const bin = join(root, 'bin');
    spawnSync('mkdir', ['-p', bin]);
    const stub = (name: string, body: string) => {
        writeFileSync(join(bin, name), `#!/bin/sh\n${body}\n`);
        chmodSync(join(bin, name), 0o755);
    };
    stub('ldconfig', systemHasLibsecret ? `printf '%s\\n' '${CACHE_LINE}'` : `echo '\tlibc.so.6 (libc6,x86-64) => /lib/libc.so.6'`);
    // "apt-get download a b c" leaves one .deb per package; "dpkg -x deb dir" unpacks what that package holds.
    stub('apt-get', 'shift; for p in "$@"; do : > "$p.deb"; done');
    stub('dpkg', [
        'case "$2" in',
        '  */libsecret-1-0.deb) mkdir -p "$3/usr/lib/x86_64-linux-gnu"; : > "$3/usr/lib/x86_64-linux-gnu/libsecret-1.so.0" ;;',
        '  */gnome-keyring.deb) mkdir -p "$3/usr/bin"; printf "#!/bin/sh\\necho GNOME_KEYRING_CONTROL=stub\\n" > "$3/usr/bin/gnome-keyring-daemon"; chmod +x "$3/usr/bin/gnome-keyring-daemon" ;;',
        'esac',
    ].join('\n'));
    stub('ldd', 'exit 0');
    stub('dbus-run-session', 'shift; exec "$@"');
    stub('dbus-send', 'case "$*" in *NameHasOwner*) echo "boolean true" ;; esac');
    const dir = join(root, 'scratch');
    const env: Record<string, string> = { PATH: `${bin}:/usr/bin:/bin`, HOME: root };
    const r = spawnSync('bash', [SCRIPT, dir, 'sh', '-c', 'echo "LLP=[$LD_LIBRARY_PATH]"'], { env, encoding: 'utf8' });
    const llp = /LLP=\[(.*)\]/.exec(r.stdout)?.[1];
    return { r, llp, dir };
}

describe.skipIf(process.platform !== 'linux')('linux-scratch-keyring.sh', () => {
    it('gives the command a libsecret when the system has none', () => {
        const { r, llp, dir } = runScript({ systemHasLibsecret: false });
        expect(r.status, r.stderr).toBe(0);
        const clientDir = join(dir, 'client-root', 'usr', 'lib', 'x86_64-linux-gnu');
        expect(llp).toBe(clientDir);
        expect(existsSync(join(llp!, lib.LIBSECRET_SONAME))).toBe(true);
        // Only the client library: never the daemon's own libraries.
        expect(llp).not.toContain(join(dir, 'root') + '/');
    });

    it('leaves the command alone when the system has libsecret', () => {
        const { r, llp, dir } = runScript({ systemHasLibsecret: true });
        expect(r.status, r.stderr).toBe(0);
        expect(llp).toBe('');
        expect(existsSync(join(dir, 'client-root'))).toBe(false);
    });
});

describe('libsecretAvailable', () => {
    const none = () => false;
    it('finds it in the loader cache', () => {
        expect(lib.libsecretAvailable({ ldLibraryPath: '', ldconfigOutput: CACHE_LINE, exists: none })).toBe(true);
    });
    it('finds a scratch copy on LD_LIBRARY_PATH', () => {
        const exists = (p: string) => p === '/scratch/lib/libsecret-1.so.0';
        expect(lib.libsecretAvailable({ ldLibraryPath: '/a:/scratch/lib', ldconfigOutput: '\tlibc.so.6 (x) => /y', exists })).toBe(true);
    });
    it('says no when the cache lists other libraries only (a -dev symlink name is not the soname)', () => {
        const out = '\tlibsecret-1.so (libc6,x86-64) => /lib/libsecret-1.so\n\tlibc.so.6 (x) => /y';
        expect(lib.libsecretAvailable({ ldLibraryPath: undefined, ldconfigOutput: out, exists: none })).toBe(false);
    });
    it('cannot tell without a cache listing', () => {
        expect(lib.libsecretAvailable({ ldLibraryPath: '', ldconfigOutput: '', exists: none })).toBeNull();
    });
});

describe('describeSeedExit', () => {
    it('tells a quit from a hang', () => {
        expect(lib.describeSeedExit({ code: 0, signal: null })).toBe('the app had exited, code 0');
        expect(lib.describeSeedExit({ code: null, signal: 'SIGSEGV' })).toContain('SIGSEGV');
        expect(lib.describeSeedExit(null)).toContain('still running');
    });
});
