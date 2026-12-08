// Update survival gate for the packaged Electron build.
//
// Runs in CI after electron-builder and the smoke test, BEFORE anything is
// signed or uploaded. It answers the one question the smoke test cannot:
// does a device that ran the PREVIOUS published build still open its
// encrypted local storage after updating to THIS build? (2026-12-02: staging
// 848d0be0b sent the owner to the recovery-key / start-fresh screen after an
// update, and nothing in CI looked at that.)
//
//   1. Fetch the channel's update manifest from the feed, check its signature
//      (sign-update-manifest.mjs) and the artifact's sha512, unpack it
//      (Windows: the app archive is carved out of the NSIS installer and
//      unpacked with 7zip-bin's 7za; Linux: AppImage --appimage-extract).
//   2. SEED: run the previous build on a scratch profile. A build that
//      carries electron/update-survival.ts runs in its self-reporting mode,
//      stores a random probe value and quits cleanly. An older, hook-less
//      build runs normally (network blocked, registry restored afterwards) and
//      is stopped once its store and safeStorage key are on disk.
//      Linux: NO --user-data-dir. Each build resolves its profile like a real
//      install, under a scratch HOME / XDG_CONFIG_HOME, so an update that MOVES
//      the profile fails the gate (2026-12-02: crashReporter.start() before
//      app.setName() moved it from "Cipherline" to "desktop"). Windows:
//      --user-data-dir (the profile is pinned; %APPDATA% cannot be redirected).
//   3. Copy the profile and break the copy's key (Windows: delete Local State;
//      Linux: corrupt store.key). That is the per-run POSITIVE CONTROL.
//   4. VERIFY: run the new build on the real profile. Its store must be 'ok',
//      the canary and the probe must read back, and it must have opened the
//      previous build's profile. Then on the broken copy: it must NOT come back
//      'ok'. A gate that cannot see a broken key fails too.
//
// Linux needs a Secret Service and libsecret: run it under
// scripts/linux-scratch-keyring.sh (a throwaway GNOME Keyring on a private bus,
// plus a scratch libsecret where the system has none). Without them the app stores the
// key in plaintext and waits on a dialog only a person can dismiss. Before
// step 2 the previous build is launched once more on a throwaway profile to
// WARM the keyring up: the first launch against an empty keyring can create
// safeStorage's key twice, and then any later launch may pick the wrong one
// (lib.planOsCryptDedupe). One key per app is kept, as on a real install. A
// second key appearing during the verify run fails the gate.
//
// Usage (from apps/desktop):
//   node scripts/update-survival-test.mjs --channel staging [--work DIR]
//   node scripts/update-survival-test.mjs --previous-dir DIR   (no download: e.g. the new build itself)
//   --new-dir DIR       the new build's unpacked tree (default release/{win,linux}-unpacked)
//   --break-main KIND   also break the REAL profile (delete-local-state | corrupt-store-key):
//                       the gate must then FAIL. For proving the gate, never used in CI.
//   --keep              keep the work dir (default: deleted)
// Env:
//   UPDATE_SURVIVAL_GATE=warn     report a failure as a warning instead of failing (break-glass)
//   UPDATE_SURVIVAL_LEGACY=skip   do not run a hook-less previous build (default: run it)
//   UPDATE_SURVIVAL_FEED=URL      update feed (default https://updates.cipherline.chat)
//
// Exit codes: 0 pass / skipped / downgraded to a warning; 1 the gate failed.
// (Reports and app logs: release/update-survival-<platform>/.)
// Windows and Linux only. macOS is not wired: on the persistent self-hosted
// Mac a real launch reads and writes the runner user's login Keychain.

import { spawn, spawnSync } from 'node:child_process';
import {
    chmodSync, copyFileSync, createWriteStream, existsSync, mkdirSync, mkdtempSync, readFileSync,
    readdirSync, renameSync, rmSync, statSync, unlinkSync, writeFileSync, appendFileSync,
} from 'node:fs';
import { createHash, randomBytes } from 'node:crypto';
import { createServer } from 'node:net';
import { createRequire } from 'node:module';
import { tmpdir, platform } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';
import * as lib from './update-survival-lib.mjs';
import { allowlistedKeys, verifySignature } from './sign-update-manifest.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = join(__dirname, '..');
const PL = platform();
const MODE = lib.profileModeFor(PL);
const REPORT_TIMEOUT_MS = 150_000;
const LEGACY_SEED_TIMEOUT_MS = 120_000;
const EXIT_WAIT_MS = 30_000;
const DEFAULT_FEED = 'https://updates.cipherline.chat';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (m) => console.log(`[survival] ${m}`);
const warn = (m) => console.log(`::warning::[survival] ${m}`);

class SetupError extends Error {}

function parseArgs(argv) {
    const o = { keep: false };
    for (let i = 0; i < argv.length; i++) {
        const a = argv[i];
        if (a === '--keep') o.keep = true;
        else if (a === '--channel') o.channel = argv[++i];
        else if (a === '--work') o.work = argv[++i];
        else if (a === '--previous-dir') o.previousDir = argv[++i];
        else if (a === '--new-dir') o.newDir = argv[++i];
        else if (a === '--break-main') o.breakMain = argv[++i];
        else throw new SetupError(`unknown argument ${a}`);
    }
    if (!o.previousDir && o.channel !== 'staging' && o.channel !== 'latest') throw new SetupError('--channel staging|latest is required (or --previous-dir)');
    if (o.breakMain && !['delete-local-state', 'corrupt-store-key'].includes(o.breakMain)) throw new SetupError(`--break-main ${o.breakMain}?`);
    return o;
}

// ── Builds ───────────────────────────────────────────────────────────────────

function describeBuild(dir, label) {
    const bin = lib.findAppBinary(dir, PL);
    if (!bin) throw new SetupError(`no ${label} app binary in ${dir}`);
    const asar = join(dirname(bin), 'resources', 'app.asar');
    if (!existsSync(asar)) throw new SetupError(`${label} build has no resources/app.asar (${asar})`);
    const { header } = lib.readAsarHeaderFile(asar);
    let version = null;
    try { version = JSON.parse(lib.readAsarFileText(asar, 'package.json')).version ?? null; } catch { /* reported as unknown */ }
    return { bin, version, hasHook: lib.asarHasFile(header, lib.HOOK_ASAR_PATH) };
}

async function fetchOk(url, timeoutMs) {
    const res = await fetch(url, { signal: AbortSignal.timeout(timeoutMs), redirect: 'error' });
    return res;
}

/** Download, verify and unpack the previous published build for this channel. */
async function fetchPrevious(channel, feed, work) {
    const name = lib.manifestNameFor(channel, PL);
    const mUrl = `${feed}/${name}`;
    const mRes = await fetchOk(mUrl, 30_000);
    if (mRes.status === 404) {
        // Fails closed on purpose: a manifest taken down to stop an update does not un-install that
        // build, and those devices update to whatever is published next. That is exactly what this gate checks.
        throw new SetupError(`${mUrl} is not on the feed (404), so there is no published previous build to update from. `
            + 'If the channel was emptied on purpose, devices that already installed its last build are NOT covered by this run: '
            + 'set the repo variable UPDATE_SURVIVAL_GATE=warn for this one release to ship anyway');
    }
    if (!mRes.ok) throw new SetupError(`GET ${mUrl} -> ${mRes.status}`);
    const mBytes = Buffer.from(await mRes.arrayBuffer());
    const sRes = await fetchOk(`${mUrl}.sig`, 30_000);
    const sigPresent = sRes.status === 200;
    const sigText = sigPresent ? await sRes.text() : '';
    const keys = allowlistedKeys(channel);
    const sigOk = sigPresent && verifySignature({ channel, fileName: name, bytes: mBytes, sigText, publicKeys: keys }).ok;
    const trust = lib.decideManifestTrust({ channel, allowlistCount: keys.length, sigPresent, sigOk });
    if (trust === 'reject') throw new SetupError(`refusing to run the previous build: ${name} signature is ${sigPresent ? 'INVALID' : 'missing'}`);
    if (trust === 'unsigned-allowed') warn(`${name} is not signature-verified (${keys.length ? 'no .sig published' : 'no key embedded'}); trusting TLS + sha512 only`);
    else log(`${name}: signature verified`);

    const manifest = lib.parseUpdateManifest(mBytes.toString('utf8'));
    const art = lib.pickArtifact(manifest, PL);
    if (!art) throw new SetupError(`${name} lists no ${PL === 'win32' ? '.exe' : '.AppImage'}`);
    log(`previous ${channel} build: ${manifest.version} (${art.url})`);

    const dlDir = join(work, 'download');
    mkdirSync(dlDir, { recursive: true });
    const local = join(dlDir, PL === 'win32' ? 'previous-installer.exe' : 'previous.AppImage');
    const res = await fetchOk(`${feed}/${encodeURIComponent(art.url)}`, 15 * 60_000);
    if (!res.ok || !res.body) throw new SetupError(`GET ${art.url} -> ${res.status}`);
    const hash = createHash('sha512');
    let size = 0;
    const tap = new Transform({ transform(chunk, _e, cb) { hash.update(chunk); size += chunk.length; cb(null, chunk); } });
    await pipeline(Readable.fromWeb(res.body), tap, createWriteStream(local));
    if (hash.digest('base64') !== art.sha512) throw new SetupError(`${art.url}: sha512 does not match the manifest`);
    if (art.size !== null && size !== art.size) throw new SetupError(`${art.url}: size ${size} != manifest ${art.size}`);
    log(`downloaded + sha512 verified (${(size / 1048576).toFixed(0)} MiB)`);

    const out = join(work, 'previous');
    if (PL === 'win32') {
        const buf = readFileSync(local);
        const found = lib.carve7z(buf);
        if (!found) throw new SetupError('no embedded 7z app archive found in the NSIS installer');
        const archive = join(dlDir, 'app.7z');
        writeFileSync(archive, buf.subarray(found.offset, found.offset + found.length));
        const sevenZip = createRequire(import.meta.url)('7zip-bin').path7za;
        const r = spawnSync(sevenZip, ['x', '-y', '-bd', `-o${out}`, archive], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
        if (r.status !== 0) throw new SetupError(`7za could not unpack the app archive: ${(r.stderr || r.stdout || '').slice(-500)}`);
        unlinkSync(archive);
    } else {
        chmodSync(local, 0o755);
        const r = spawnSync(local, ['--appimage-extract'], { cwd: dlDir, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });
        if (r.status !== 0 || !existsSync(join(dlDir, 'squashfs-root'))) throw new SetupError(`--appimage-extract failed: ${(r.stderr || '').slice(-500)}`);
        renameSync(join(dlDir, 'squashfs-root'), out);
    }
    unlinkSync(local);
    return { dir: out, manifestVersion: manifest.version };
}

// ── Processes ────────────────────────────────────────────────────────────────

const live = new Set();

/**
 * One launch. `slot` is where this run's profile lives: pinned mode passes
 * slot.profile as --user-data-dir; default mode points HOME / XDG_* at
 * slot.home and lets the build resolve its own profile inside it.
 */
function launch(bin, { slot, phase = null, probe = null, legacy = false, label, work }) {
    const args = MODE === 'pinned' ? [`--user-data-dir=${slot.profile}`] : [];
    if (phase) args.unshift(lib.UPDATE_SURVIVAL_ARG);
    // Linux CI: the unpacked tree's chrome-sandbox is not set-uid. Pin the Secret Service
    // backend (the scratch keyring) rather than let Chromium guess from the desktop name.
    if (PL === 'linux') args.push('--no-sandbox', '--password-store=gnome-libsecret');
    // A hook-less build runs its updater; give it no network so it cannot fetch (or install) anything.
    if (legacy) args.push('--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE localhost');
    const extra = {};
    if (phase) {
        extra[lib.UPDATE_SURVIVAL_ENV] = phase;
        if (probe) extra[lib.UPDATE_SURVIVAL_PROBE_ENV] = probe;
        if (MODE === 'default') extra[lib.UPDATE_SURVIVAL_ROOT_ENV] = slot.home;
    }
    if (PL === 'win32') extra.LOCALAPPDATA = join(work, 'localappdata'); // electron-updater's cache
    if (PL === 'linux') {
        const home = slot.home;
        Object.assign(extra, {
            HOME: home, XDG_CONFIG_HOME: join(home, '.config'), XDG_DATA_HOME: join(home, '.local', 'share'),
            XDG_CACHE_HOME: join(home, '.cache'), XDG_STATE_HOME: join(home, '.local', 'state'),
        });
    }
    for (const d of [extra.LOCALAPPDATA, extra.XDG_CONFIG_HOME, extra.XDG_DATA_HOME, extra.XDG_CACHE_HOME, extra.XDG_STATE_HOME]) {
        if (d) mkdirSync(d, { recursive: true });
    }
    log(`launch ${label}: ${bin}${phase ? ` (${phase})` : ' (legacy, no hook)'}`);
    const child = spawn(bin, args, {
        cwd: dirname(bin),
        env: lib.childEnv(process.env, extra),
        stdio: ['ignore', 'pipe', 'pipe'],
        // Own process group on Linux, so a force-stop takes the zygote/GPU/renderers too.
        detached: PL !== 'win32',
    });
    const proc = { child, label, output: '', exited: null };
    const keep = (c) => { proc.output = (proc.output + c.toString()).slice(-24_000); };
    child.stdout.on('data', keep);
    child.stderr.on('data', keep);
    proc.exit = new Promise((r) => {
        child.on('exit', (code, signal) => { proc.exited = { code, signal }; live.delete(proc); r(proc.exited); });
        child.on('error', (e) => { proc.exited = { code: null, signal: null, error: e.message }; live.delete(proc); r(proc.exited); });
    });
    live.add(proc);
    return proc;
}

async function waitExit(proc, ms) {
    if (proc.exited) return true;
    return Promise.race([proc.exit.then(() => true), sleep(ms).then(() => false)]);
}

function forceKill(proc) {
    if (proc.exited || proc.child.pid === undefined) return;
    try {
        if (PL === 'win32') spawnSync('taskkill', ['/pid', String(proc.child.pid), '/T', '/F'], { stdio: 'ignore' });
        else process.kill(-proc.child.pid, 'SIGKILL');
    } catch { try { proc.child.kill('SIGKILL'); } catch { /* gone */ } }
}

/** Ask nicely (SIGTERM is a clean quit in main.ts; Windows gets WM_CLOSE), then force. */
async function stop(proc, { graceful }) {
    if (proc.exited) return 'exited';
    if (graceful) {
        try {
            if (PL === 'win32') spawnSync('taskkill', ['/pid', String(proc.child.pid), '/T'], { stdio: 'ignore' });
            else process.kill(proc.child.pid, 'SIGTERM');
        } catch { /* fall through to force */ }
        if (await waitExit(proc, 15_000)) return 'graceful';
    }
    forceKill(proc);
    await waitExit(proc, 10_000);
    return 'forced';
}

function tail(proc, lines = 40) {
    return proc.output.trim().split('\n').slice(-lines).join('\n');
}

async function portFree(port) {
    return new Promise((r) => {
        const s = createServer();
        s.once('error', () => r(false));
        s.listen(port, '127.0.0.1', () => s.close(() => r(true)));
    });
}

async function waitPortFree(port, ms) {
    const until = Date.now() + ms;
    while (Date.now() < until) { if (await portFree(port)) return true; await sleep(500); }
    return portFree(port);
}

/** Where a survival-mode build writes its report: the pinned profile, or the default-mode root. */
function reportPath(slot) {
    return join(MODE === 'pinned' ? slot.profile : slot.home, lib.UPDATE_SURVIVAL_REPORT_FILENAME);
}

function readReport(slot) {
    try { return lib.parseReport(readFileSync(reportPath(slot), 'utf8')); } catch { return null; }
}

async function waitReport(proc, slot) {
    const t0 = Date.now();
    while (Date.now() - t0 < REPORT_TIMEOUT_MS) {
        const r = readReport(slot);
        if (r) return r;
        if (proc.exited) return readReport(slot);
        await sleep(300);
    }
    return null;
}

/** Default mode, hook-less build: the one folder under the scratch XDG_CONFIG_HOME holding a store.key. */
function discoverProfile(slot) {
    const config = join(slot.home, '.config');
    let names = [];
    try { names = readdirSync(config); } catch { return { name: null, ambiguous: false } }
    return lib.pickProfileDir(names.map((name) => ({ name, hasStoreKey: existsSync(join(config, name, 'store.key')) })));
}

/** Linux needs a Secret Service and its client library (scripts/linux-scratch-keyring.sh); without them the store waits on a dialog. */
function requireSecretService() {
    if (PL !== 'linux') return;
    if (!process.env.DBUS_SESSION_BUS_ADDRESS) {
        throw new SetupError('no D-Bus session bus: run this under scripts/linux-scratch-keyring.sh');
    }
    const r = spawnSync('dbus-send', ['--session', '--print-reply', '--dest=org.freedesktop.DBus', '/org/freedesktop/DBus',
        'org.freedesktop.DBus.NameHasOwner', 'string:org.freedesktop.secrets'], { encoding: 'utf8' });
    if (!/boolean true/.test(r.stdout ?? '')) {
        throw new SetupError('no Secret Service (org.freedesktop.secrets) on the session bus: run this under scripts/linux-scratch-keyring.sh');
    }
    const cache = spawnSync(existsSync('/sbin/ldconfig') ? '/sbin/ldconfig' : 'ldconfig', ['-p'], { encoding: 'utf8' });
    const found = lib.libsecretAvailable({
        ldLibraryPath: process.env.LD_LIBRARY_PATH, ldconfigOutput: cache.status === 0 ? cache.stdout : '', exists: existsSync,
    });
    if (found === false) {
        throw new SetupError(`${lib.LIBSECRET_SONAME} is not available, so safeStorage cannot reach the keyring: run this under scripts/linux-scratch-keyring.sh`);
    }
}

function secretsCall(path, method, ...args) {
    return spawnSync('dbus-send', ['--session', '--print-reply', '--dest=org.freedesktop.secrets', path, method, ...args], { encoding: 'utf8' });
}

/** Linux: safeStorage's keys in the scratch keyring, with their attributes. */
function keyringOsCryptItems() {
    const r = secretsCall('/org/freedesktop/secrets', 'org.freedesktop.Secret.Service.SearchItems',
        `dict:string:string:xdg:schema,${lib.OS_CRYPT_SECRET_SCHEMA}`);
    if (r.status !== 0) throw new SetupError(`could not search the keyring: ${(r.stderr || '').trim()}`);
    return [...new Set(lib.parseDbusObjectPaths(r.stdout))].map((path) => ({
        path,
        attrs: lib.parseDbusStringDict(secretsCall(path, 'org.freedesktop.DBus.Properties.Get',
            'string:org.freedesktop.Secret.Item', 'string:Attributes').stdout ?? ''),
    }));
}

function keyringCounts() {
    return lib.planOsCryptDedupe(keyringOsCryptItems()).counts;
}

function readMaybe(p, enc) {
    try { return readFileSync(p, enc); } catch { return null; }
}

function profileSnapshot(profile) {
    return {
        storeKey: readMaybe(join(profile, 'store.key')),
        envelopeText: readMaybe(join(profile, 'secure-store.json'), 'utf8'),
        localStateText: readMaybe(join(profile, 'Local State'), 'utf8'),
        platform: PL,
    };
}

/** Copy a tree file by file; a lock file held by a straggler must not abort the copy. */
function copyTree(src, dst, profileRel) {
    const skipped = [];
    const walk = (s, d) => {
        mkdirSync(d, { recursive: true });
        for (const name of readdirSync(s)) {
            const sp = join(s, name);
            const dp = join(d, name);
            let st;
            try { st = statSync(sp); } catch { skipped.push(sp); continue; }
            if (st.isDirectory()) walk(sp, dp);
            else { try { copyFileSync(sp, dp); } catch { skipped.push(sp); } }
        }
    };
    walk(src, dst);
    for (const critical of ['store.key', 'secure-store.json', ...(PL === 'win32' ? ['Local State'] : [])]) {
        if (!existsSync(join(dst, profileRel, critical))) throw new SetupError(`could not copy ${critical} for the positive control`);
    }
    return skipped;
}

function sabotage(profile, kind, slot) {
    if (kind === 'delete-local-state') {
        rmSync(join(profile, 'Local State'), { force: true });
    } else {
        const p = join(profile, 'store.key');
        const b = readFileSync(p);
        b[b.length - 1] ^= 0xff; // breaks the GCM tag / CBC padding, or changes a plaintext hex key
        writeFileSync(p, b);
    }
    rmSync(reportPath(slot), { force: true });
}

// ── Windows registry guard (for a hook-less previous build) ──────────────────

const REG = {
    protocol: 'HKCU\\Software\\Classes\\cipherline',
    run: 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run',
    approved: 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\StartupApproved\\Run',
};

function reg(...args) {
    return spawnSync('reg', args, { encoding: 'utf8' });
}

/**
 * A normal (pre-hook) launch registers the cipherline:// handler and, on a
 * fresh profile, a start-at-login entry, both pointing at the temp copy. On a
 * runner that also has a real Cipherline that would hijack it. Snapshot the
 * three keys first; afterwards undo only what now points into our work dir.
 */
function registryGuard(work) {
    const dir = join(work, 'registry');
    mkdirSync(dir, { recursive: true });
    const snap = {};
    for (const [k, key] of Object.entries(REG)) {
        const file = join(dir, `${k}.reg`);
        snap[k] = reg('query', key).status === 0 && reg('export', key, file, '/y').status === 0 ? file : null;
    }
    return function restore() {
        const notes = [];
        const cmd = lib.parseRegQuery(reg('query', `${REG.protocol}\\shell\\open\\command`, '/ve').stdout ?? '');
        if (lib.regValuesPointingInto(cmd, work).length > 0) {
            reg('delete', REG.protocol, '/f');
            if (snap.protocol) reg('import', snap.protocol);
            notes.push(`cipherline:// handler ${snap.protocol ? 'restored' : 'removed'}`);
        }
        const ours = lib.regValuesPointingInto(lib.parseRegQuery(reg('query', REG.run).stdout ?? ''), work);
        for (const name of ours) {
            reg('delete', REG.run, '/v', name, '/f');
            reg('delete', REG.approved, '/v', name, '/f');
        }
        if (ours.length > 0) {
            if (snap.run) reg('import', snap.run);
            if (snap.approved) reg('import', snap.approved);
            notes.push(`login item(s) ${ours.join(', ')} undone`);
        }
        return notes;
    };
}

// ── The gate ─────────────────────────────────────────────────────────────────

/**
 * Launch the previous build on `slot` and wait until its store is on disk.
 * Survival plan: it seeds (probe included), reports and quits by itself.
 * Legacy: a normal launch, stopped once its store, key and canary are durable.
 * Returns the profile folder it used.
 */
async function seedWith(prev, plan, { slot, probe, label, work, record, reportKey }) {
    const seed = launch(prev.bin, { slot, phase: plan === 'survival' ? 'seed' : null, probe, legacy: plan === 'legacy', label, work });
    record.procs.push(seed);
    let profile = slot.profile;
    if (plan === 'survival') {
        const rep = await waitReport(seed, slot);
        if (reportKey) record[reportKey] = rep;
        const s = lib.judgeSeed(rep, { probeRequested: true });
        if (!s.ok) throw new SetupError(`the previous build did not seed a usable store (${label}): ${s.reasons.join('; ')}${rep ? '' : ` (${lib.describeSeedExit(seed.exited)})`}`);
        if (MODE === 'default') profile = rep.userDataDir;
        if (!(await waitExit(seed, EXIT_WAIT_MS))) warn(`${label} build did not quit by itself (${await stop(seed, { graceful: true })})`);
    } else {
        const t0 = Date.now();
        for (;;) {
            if (MODE === 'default') {
                const found = discoverProfile(slot);
                if (found.ambiguous) throw new SetupError(`the previous build wrote a store.key into more than one profile under ${join(slot.home, '.config')}`);
                profile = found.name ? join(slot.home, '.config', found.name) : null;
            }
            if (profile && lib.legacySeedIsDurable(profileSnapshot(profile))) break;
            if (seed.exited) throw new SetupError(`the previous build exited before its store was on disk (${JSON.stringify(seed.exited)})`);
            if (Date.now() - t0 > LEGACY_SEED_TIMEOUT_MS) {
                throw new SetupError(`the previous build's store/key never reached disk: ${profile ? lib.inspectSeededProfile({ ...profileSnapshot(profile), expectProbe: false }).join('; ') : 'no profile folder holds a store.key'}`);
            }
            await sleep(500);
        }
        await sleep(3000); // let the rest of first-run startup land
        log(`${label} build stopped: ${await stop(seed, { graceful: true })}`);
    }
    return profile;
}

async function runGate(o, work, record) {
    const newDir = o.newDir ?? join(ROOT, 'release', PL === 'win32' ? 'win-unpacked' : 'linux-unpacked');
    const next = describeBuild(newDir, 'new');
    if (!next.hasHook) throw new SetupError(`the new build has no ${lib.HOOK_ASAR_PATH}: was electron/update-survival.ts compiled in?`);
    record.newVersion = next.version;

    let prevDir = o.previousDir ? resolve(o.previousDir) : null;
    let manifestVersion = null;
    if (!prevDir) {
        const fetched = await fetchPrevious(o.channel, process.env.UPDATE_SURVIVAL_FEED || DEFAULT_FEED, work);
        prevDir = fetched.dir;
        manifestVersion = fetched.manifestVersion;
    }
    const prev = describeBuild(prevDir, 'previous');
    record.previousVersion = prev.version;
    if (manifestVersion && prev.version !== manifestVersion) warn(`previous build says ${prev.version}, manifest said ${manifestVersion}`);
    log(`previous ${prev.version} (${prev.hasHook ? 'has the hook' : 'NO hook: legacy launch'}) -> new ${next.version}`);

    const plan = lib.planPreviousLaunch({ previousHasHook: prev.hasHook, legacyPolicy: process.env.UPDATE_SURVIVAL_LEGACY });
    record.plan = plan;
    if (plan === 'skip') return;

    const seedPort = plan === 'legacy' ? lib.REAL_CLIENT_PORT : lib.UPDATE_SURVIVAL_PORT;
    if (!(await portFree(seedPort))) {
        throw new SetupError(plan === 'legacy'
            ? `port ${seedPort} is taken (a Cipherline client is running on this runner?): a pre-hook build can only use that port. Close it and re-run, or set the repo variable UPDATE_SURVIVAL_LEGACY=skip for this one release`
            : `port ${seedPort} is taken (a stray update-survival run?)`);
    }

    requireSecretService();

    // A slot is one run's scratch location. Pinned: the profile IS the slot. Default (Linux): the
    // slot is a HOME; the profile is wherever the build resolves it inside, found after the seed.
    const main = { home: join(work, 'home'), profile: MODE === 'pinned' ? join(work, 'profile') : null };
    const ctlSlot = { home: join(work, 'home-control'), profile: MODE === 'pinned' ? join(work, 'profile-control') : null };
    mkdirSync(main.home, { recursive: true });
    if (main.profile) mkdirSync(main.profile, { recursive: true });

    // ── 0. Linux: warm the keyring up, so the seed below is not the keyring's first launch
    // (lib.planOsCryptDedupe says why). The warm-up profile is thrown away; one key per app is kept.
    if (PL === 'linux') {
        const warm = { home: join(work, 'home-warmup'), profile: null };
        mkdirSync(warm.home, { recursive: true });
        await seedWith(prev, plan, {
            slot: warm, probe: plan === 'survival' ? `probe-${randomBytes(12).toString('hex')}` : null, label: 'warm-up', work, record,
        });
        const { counts, remove } = lib.planOsCryptDedupe(keyringOsCryptItems());
        for (const p of remove) {
            const r = secretsCall(p, 'org.freedesktop.Secret.Item.Delete');
            if (r.status !== 0) throw new SetupError(`could not delete duplicate keyring item ${p}: ${(r.stderr || '').trim()}`);
        }
        record.keyring = { warmup: counts, pruned: remove.length };
        log(`keyring warm-up: safeStorage keys ${lib.describeOsCryptCounts(counts)}${remove.length ? `; first-launch race, removed ${remove.length} duplicate(s)` : ''}`);
        rmSync(warm.home, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 });
        if (!(await waitPortFree(seedPort, 15_000))) throw new SetupError(`port ${seedPort} still taken after the keyring warm-up`);
    }

    // ── 1. Seed with the previous build.
    const probe = plan === 'survival' ? `probe-${randomBytes(12).toString('hex')}` : null;
    const profile = await seedWith(prev, plan, { slot: main, probe, label: 'previous', work, record, reportKey: 'seedReport' });
    if (PL === 'linux') {
        record.keyring.afterSeed = keyringCounts();
        const dup = Object.entries(record.keyring.afterSeed).filter(([, n]) => n > 1);
        if (dup.length) throw new SetupError(`the previous build created another safeStorage key although the warm-up left one (${lib.describeOsCryptCounts(record.keyring.afterSeed)})`);
    }
    record.previousProfile = profile;
    log(`previous build's profile: ${profile}`);
    await sleep(1000); // file handles of a just-exited process tree (Windows)
    const seeded = lib.inspectSeededProfile({ ...profileSnapshot(profile), expectProbe: plan === 'survival' });
    if (seeded.length > 0) throw new SetupError(`the previous build did not leave a usable store: ${seeded.join('; ')}`);
    const keyBefore = lib.osCryptKeyFingerprint(readMaybe(join(profile, 'Local State'), 'utf8'));
    rmSync(reportPath(main), { force: true });

    // ── 2. Positive control: the same data, the key made unwrappable. Pinned: copy the profile.
    // Default: copy the whole scratch HOME, so the control build resolves the same relative profile.
    const ctlRoot = MODE === 'pinned' ? ctlSlot.profile : ctlSlot.home;
    const profileRel = MODE === 'pinned' ? '' : relative(main.home, profile);
    const skipped = copyTree(MODE === 'pinned' ? profile : main.home, ctlRoot, profileRel);
    if (skipped.length) log(`control copy skipped ${skipped.length} locked file(s)`);
    const ctlProfile = join(ctlRoot, profileRel);
    const kind = lib.sabotageFor(PL);
    sabotage(ctlProfile, kind, ctlSlot);
    if (o.breakMain) { sabotage(profile, o.breakMain, main); warn(`--break-main ${o.breakMain}: the REAL profile was broken on purpose, the gate must FAIL`); }

    // ── 3. Verify with the new build: the real profile, then the broken copy.
    if (!(await waitPortFree(lib.UPDATE_SURVIVAL_PORT, 15_000))) throw new SetupError(`port ${lib.UPDATE_SURVIVAL_PORT} still taken after the seed`);
    const ver = launch(next.bin, { slot: main, phase: 'verify', probe, label: 'new', work });
    record.procs.push(ver);
    record.verifyReport = await waitReport(ver, main);
    if (!(await waitExit(ver, EXIT_WAIT_MS))) warn(`new build did not quit by itself (${await stop(ver, { graceful: true })})`);
    record.verify = lib.judgeVerify(record.verifyReport, { expectProbe: probe !== null, expectedUserDataDir: profile, expectedVersion: next.version });
    const keyAfter = lib.osCryptKeyFingerprint(readMaybe(join(profile, 'Local State'), 'utf8'));
    if (PL === 'win32' && keyBefore && keyAfter && keyBefore !== keyAfter) {
        record.verify.reasons.push('the new build REPLACED Local State\'s os_crypt key (safeStorage can no longer unwrap the old store.key)');
        record.verify.pass = false;
    }
    if (PL === 'linux') {
        record.keyring.afterVerify = keyringCounts();
        const kr = lib.keyringVerifyReasons(record.keyring.afterSeed, record.keyring.afterVerify);
        if (kr.length) { record.verify.reasons.push(...kr); record.verify.pass = false; }
    }

    if (!(await waitPortFree(lib.UPDATE_SURVIVAL_PORT, 15_000))) throw new SetupError(`port ${lib.UPDATE_SURVIVAL_PORT} still taken after the verify run`);
    const ctl = launch(next.bin, { slot: ctlSlot, phase: 'verify', probe, label: `control (${kind})`, work });
    record.procs.push(ctl);
    record.controlReport = await waitReport(ctl, ctlSlot);
    if (!(await waitExit(ctl, EXIT_WAIT_MS))) await stop(ctl, { graceful: true });
    record.control = lib.judgeControl(record.controlReport, { expectedUserDataDir: ctlProfile });
}

function saveArtifacts(record) {
    const dir = join(ROOT, 'release', `update-survival-${PL}`);
    try {
        mkdirSync(dir, { recursive: true });
        for (const k of ['seedReport', 'verifyReport', 'controlReport']) {
            if (record[k]) writeFileSync(join(dir, `${k}.json`), JSON.stringify(record[k], null, 2));
        }
        record.procs.forEach((p, i) => writeFileSync(join(dir, `${i + 1}-${p.label.replace(/[^a-z0-9-]+/gi, '_')}.log`), p.output));
    } catch (e) {
        console.warn('[survival] could not save artifacts:', e?.message ?? e);
    }
}

function summarize(record, outcome) {
    const r = (x) => (x ? `status=${x.status} canary=${x.canary} probe=${x.probe} corrupt=${x.corrupt} keyProtection=${x.keyProtection} electron=${x.electronVersion} name=${x.appName ?? '?'} profile=${x.userDataDir}` : 'no report');
    const lines = [
        `previous ${record.previousVersion ?? '?'} -> new ${record.newVersion ?? '?'} on ${PL} (plan: ${record.plan ?? '?'}, profiles: ${MODE})`,
        `previous build's profile: ${record.previousProfile ?? '?'}`,
        `seed:    ${record.plan === 'legacy' ? 'legacy launch (no report)' : r(record.seedReport)}`,
        `verify:  ${r(record.verifyReport)}${record.verify ? (record.verify.pass ? '  PASS' : `  FAIL: ${record.verify.reasons.join('; ')}`) : ''}`,
        `control: ${r(record.controlReport)}${record.control ? (record.control.detected ? `  detected (${record.control.reason})` : `  NOT DETECTED: ${record.control.reason}`) : ''}`,
    ];
    if (record.keyring) {
        const k = record.keyring;
        lines.push(`keyring: safeStorage keys after warm-up ${lib.describeOsCryptCounts(k.warmup)} (duplicates removed: ${k.pruned}), after seed ${k.afterSeed ? lib.describeOsCryptCounts(k.afterSeed) : '?'}, after verify ${k.afterVerify ? lib.describeOsCryptCounts(k.afterVerify) : '?'}`);
    }
    for (const l of lines) log(l);
    const prefix = outcome.level === 'fail' ? '::error::' : outcome.level === 'warn' || outcome.level === 'skip' ? '::warning::' : '';
    console.log(`${prefix}[survival] ${outcome.level.toUpperCase()}: ${outcome.headline}`);
    if (process.env.GITHUB_STEP_SUMMARY) {
        try {
            appendFileSync(process.env.GITHUB_STEP_SUMMARY,
                `### Update survival (${PL}): ${outcome.level.toUpperCase()}\n\n${outcome.headline}\n\n\`\`\`\n${lines.join('\n')}\n\`\`\`\n\n`);
        } catch { /* best-effort */ }
    }
}

(async () => {
    let o;
    const record = { procs: [] };
    let setupError = null;
    let work = null;
    let restoreRegistry = null;
    try {
        o = parseArgs(process.argv.slice(2));
        if (PL !== 'win32' && PL !== 'linux') throw new SetupError(`${PL} is not supported (Windows and Linux only)`);
        work = resolve(o.work ?? mkdtempSync(join(tmpdir(), 'cl-survival-')));
        mkdirSync(work, { recursive: true });
        if (PL === 'win32') restoreRegistry = registryGuard(work);
        await runGate(o, work, record);
    } catch (e) {
        setupError = e instanceof SetupError ? e.message : `${e?.stack ?? e}`;
    } finally {
        for (const p of [...live]) forceKill(p);
        if (restoreRegistry) { try { for (const n of restoreRegistry()) log(`registry: ${n}`); } catch (e) { warn(`registry restore failed: ${e?.message ?? e}`); } }
    }
    const outcome = lib.finalOutcome({
        plan: record.plan, setupError, verify: record.verify, control: record.control,
        gateMode: process.env.UPDATE_SURVIVAL_GATE === 'warn' ? 'warn' : 'enforce',
    });
    if (outcome.level !== 'pass' && outcome.level !== 'skip') {
        for (const p of record.procs) if (p.output.trim()) console.log(`[survival] ${p.label} output (tail):\n${tail(p)}`);
    }
    summarize(record, outcome);
    saveArtifacts(record);
    if (work && !o?.keep) {
        await sleep(500);
        try { rmSync(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 }); } catch { /* best-effort */ }
    }
    process.exit(outcome.exitCode);
})();
