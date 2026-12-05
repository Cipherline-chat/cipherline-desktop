#!/usr/bin/env node
// Linux: does a keyring that ALREADY holds two (or more) os_crypt keys for the
// app stop locking the store, whatever order the keyring returns them in and
// across keyring-daemon restarts? End-to-end check of
// electron/oscrypt-duplicate-repair.ts on a real build and a real (scratch)
// GNOME Keyring. Worklog: branch claude/linux-oscrypt-dup-repair.
//
//   scripts/linux-scratch-keyring.sh <scratch-dir> xvfb-run -a \
//     node scripts/oscrypt-duplicate-repair-repro.mjs --bin /path/to/linux-unpacked/cipherline \
//       [--restarts 3] [--json out.json]
//
// Seeding is python3-dbus (scripts/oscrypt-keyring-fixture.py), independent of
// the app's own D-Bus client: N items with random passwords, and a store.key
// wrapped (Chromium v11, via openssl) with ONE of them. The keyring's search
// order is not ours to set: the daemon is restarted until it returns the order
// a scenario needs (GNOME Keyring reshuffles on restart). Scenarios:
//
//   control-wrong-first  repair OFF (CIPHERLINE_OSCRYPT_REPAIR=off), the
//                        wrong item first: the store is LOCKED (the bug).
//   wrong-first          repair on, wrong item first: opens; then every
//                        daemon restart opens; then the duplicate is put back
//                        by hand and it is repaired again against a POPULATED
//                        vault (the AES-GCM check, not just the key's shape).
//   right-first          repair on, right item first: opens, duplicate set
//                        aside anyway; every restart opens.
//   three-items          three items, any order: two set aside.
//   no-candidate         store.key wrapped with a password in NO item: LOCKED,
//                        and the keyring + store.key are byte-for-byte as found.
//   after-failure        the right item is already quarantined and the wrong
//                        one active, so the pre-call pass sees one item and
//                        safeStorage fails: the after-failure pass restores the
//                        right one, sets the wrong one aside and relaunches
//                        ONCE; the next launch opens. (+ its repair-OFF control.)
//
// Every scenario checks store.key is byte-identical afterwards and that no
// keyring item disappeared (the repair never deletes). It DELETES items itself
// while seeding, so it refuses to run outside linux-scratch-keyring.sh.
import { spawn, spawnSync, execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, readFileSync, writeFileSync, mkdirSync, readdirSync, existsSync } from 'node:fs';
import { tmpdir, loadavg } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { classifyLaunchLog, launchSettled } from './oscrypt-repro-lib.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const FIXTURE = join(here, 'oscrypt-keyring-fixture.py');
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const log = (m) => console.log(`[dup-repair-repro] ${m}`);

function parseArgs(argv) {
    const o = { bin: null, restarts: 3, json: null, timeoutMs: 40_000, only: null };
    for (let i = 0; i < argv.length; i++) {
        const a = argv[i];
        const v = () => { const x = argv[++i]; if (x === undefined) throw new Error(`${a} needs a value`); return x; };
        if (a === '--bin') o.bin = v();
        else if (a === '--restarts') o.restarts = Number(v());
        else if (a === '--json') o.json = v();
        else if (a === '--timeout-ms') o.timeoutMs = Number(v());
        else if (a === '--only') o.only = v().split(',');
        else throw new Error(`unknown argument ${a}`);
    }
    if (!o.bin) throw new Error('--bin /path/to/cipherline is required');
    return o;
}

function guard() {
    if (process.platform !== 'linux') throw new Error('Linux only');
    if (!process.env.SCRATCH_KEYRING_HOME || !process.env.SCRATCH_KEYRING_DAEMON || !process.env.DBUS_SESSION_BUS_ADDRESS) {
        throw new Error('refusing: this deletes keyring items and restarts the keyring daemon. Run it under scripts/linux-scratch-keyring.sh.');
    }
    if (!process.env.DISPLAY && !process.env.WAYLAND_DISPLAY) throw new Error('no display: wrap the command in xvfb-run -a');
}

const fixture = (...args) => JSON.parse(execFileSync('python3', [FIXTURE, ...args], { encoding: 'utf8' }));

function dbusAsk(method, arg) {
    return spawnSync('dbus-send', ['--session', '--print-reply', '--dest=org.freedesktop.DBus', '/org/freedesktop/DBus',
        `org.freedesktop.DBus.${method}`, `string:${arg}`], { encoding: 'utf8' });
}
const secretsUp = () => /boolean true/.test(dbusAsk('NameHasOwner', 'org.freedesktop.secrets').stdout ?? '');

/** Kill the scratch daemon and start it again on the same keyring files (what a logout/reboot does to the order). */
async function restartDaemon() {
    const pid = /uint32 (\d+)/.exec(dbusAsk('GetConnectionUnixProcessID', 'org.freedesktop.secrets').stdout ?? '')?.[1];
    if (!pid) throw new Error('no keyring daemon to restart');
    process.kill(Number(pid), 'SIGTERM');
    for (let i = 0; i < 100 && secretsUp(); i++) await sleep(50);
    if (secretsUp()) throw new Error('keyring daemon did not stop');
    const env = {
        ...process.env, HOME: process.env.SCRATCH_KEYRING_HOME, XDG_DATA_HOME: join(process.env.SCRATCH_KEYRING_HOME, '.local', 'share'),
        LD_LIBRARY_PATH: process.env.SCRATCH_KEYRING_LIBS,
    };
    execFileSync(process.env.SCRATCH_KEYRING_DAEMON, ['--unlock', '--components=secrets', '--daemonize'], { input: 'scratch-keyring', env, stdio: ['pipe', 'ignore', 'ignore'] });
    for (let i = 0; i < 100 && !secretsUp(); i++) await sleep(50);
    if (!secretsUp()) throw new Error('keyring daemon did not come back');
}

/** Restart until Chromium's search (Service.SearchItems {application}) returns `first` first. */
async function arrangeFirst(storeKey, first, maxRestarts = 40) {
    for (let i = 0; i <= maxRestarts; i++) {
        if (fixture('state', '--store-key', storeKey).searchOrder[0] === first) return i;
        await restartDaemon();
    }
    throw new Error(`keyring never returned ${first} first in ${maxRestarts} restarts`);
}

function launch(bin, home, extraEnv = {}) {
    const env = {
        ...process.env, HOME: home, XDG_CONFIG_HOME: join(home, '.config'), XDG_CACHE_HOME: join(home, '.cache'),
        XDG_DATA_HOME: join(home, '.local', 'share'), XDG_STATE_HOME: join(home, '.local', 'state'), ...extraEnv,
    };
    for (const k of Object.keys(env)) if (k.startsWith('SCRATCH_KEYRING_')) delete env[k];
    const child = spawn(bin, ['--no-sandbox', '--password-store=gnome-libsecret', '--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE 127.0.0.1, EXCLUDE localhost'], {
        cwd: dirname(bin), env, stdio: ['ignore', 'pipe', 'pipe'], detached: true,
    });
    const proc = { child, output: '', exited: false };
    const keep = (c) => { proc.output = (proc.output + c.toString()).slice(-400_000); };
    child.stdout.on('data', keep);
    child.stderr.on('data', keep);
    proc.exit = new Promise(r => child.on('exit', () => { proc.exited = true; r(); }));
    return proc;
}

/** Until `cond` holds, the budget runs out, or 20 s after our child exited (a relaunched process may still write to our pipe). */
async function waitFor(proc, cond, ms) {
    const until = Date.now() + ms;
    let exitedAt = null;
    while (Date.now() < until && !cond(proc.output)) {
        if (proc.exited) { exitedAt ??= Date.now(); if (Date.now() - exitedAt > 20_000) break; }
        await sleep(100);
    }
    return cond(proc.output);
}

/** Every process of this HOME (a relaunch is not our child). */
function pidsOfHome(home) {
    const r = spawnSync('pgrep', ['-f', '--', `--no-sandbox --password-store=gnome-libsecret`], { encoding: 'utf8' });
    return (r.stdout || '').split('\n').filter(Boolean).map(Number).filter(pid => {
        try { return readFileSync(`/proc/${pid}/environ`, 'latin1').split('\0').includes(`HOME=${home}`); } catch { return false; }
    });
}

async function stopHome(proc, home) {
    try { process.kill(-proc.child.pid, 'SIGTERM'); } catch { /* gone */ }
    for (const pid of pidsOfHome(home)) { try { process.kill(pid, 'SIGTERM'); } catch { /* gone */ } }
    for (let i = 0; i < 100 && (pidsOfHome(home).length || !proc.exited); i++) await sleep(100);
    for (const pid of pidsOfHome(home)) { try { process.kill(pid, 'SIGKILL'); } catch { /* gone */ } }
    await Promise.race([proc.exit, sleep(3000)]);
}

const repairLines = (text) => [...String(text).matchAll(/\[SecureStore\] os_crypt duplicate-key check \(([\w-]+)\): (.*?) after (\d+) ms/g)]
    .map(m => ({ phase: m[1], what: m[2], ms: Number(m[3]) }));

/** One launch to a settled store. */
async function run(o, home, extraEnv) {
    const p = launch(o.bin, home, extraEnv);
    await waitFor(p, launchSettled, o.timeoutMs);
    await sleep(1500);
    const relaunching = /relaunching once to open it/.test(p.output);
    if (relaunching) {
        // The relaunched process inherits our pipes or not; either way it must settle.
        await waitFor(p, (t) => (t.match(/\[Main\] secureStore initialized/g) || []).length >= 2, o.timeoutMs);
        await sleep(1500);
    }
    await stopHome(p, home);
    const out = p.output;
    return { state: classifyLaunchLog(out.split(/relaunching once to open it/).pop() ?? out), firstState: classifyLaunchLog(out), relaunching, repair: repairLines(out), output: out };
}

const pathsOf = (st) => st.items.map(i => i.path).sort();
const activeOf = (st, app = 'Cipherline') => st.items.filter(i => i.attributes.application === app).map(i => i.path).sort();
const snapshot = (st) => JSON.stringify(st.items.map(i => ({ path: i.path, attributes: i.attributes, label: i.label })));

function check(results, name, cond, detail) {
    results.push({ name, ok: !!cond, detail });
    log(`${cond ? 'PASS' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`);
}

/**
 * Where this build keeps store.key, relative to HOME. Not assumed: packaged
 * builds have used both ~/.config/Cipherline and ~/.config/desktop (the
 * package name), so one throwaway launch finds out.
 */
async function discoverStoreDir(o) {
    const home = mkdtempSync(join(tmpdir(), 'dup-repair-discover-'));
    try {
        const p = launch(o.bin, home, {});
        await waitFor(p, launchSettled, o.timeoutMs);
        await stopHome(p, home);
        const cfg = join(home, '.config');
        const dir = existsSync(cfg) ? readdirSync(cfg).find(d => existsSync(join(cfg, d, 'store.key'))) : undefined;
        if (!dir) throw new Error(`the discovery launch wrote no store.key under ~/.config (found: ${existsSync(cfg) ? readdirSync(cfg).join(', ') : 'nothing'}); its output ended:\n${p.output.slice(-1500)}`);
        return join('.config', dir);
    } finally {
        rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
    }
}

async function scenario(o, name, body) {
    if (o.only && !o.only.includes(name)) return [];
    const home = mkdtempSync(join(tmpdir(), `dup-repair-${name}-`));
    const storeKey = join(home, o.storeDir, 'store.key');
    mkdirSync(dirname(storeKey), { recursive: true });
    const results = [];
    log(`── ${name} (load ${loadavg()[0].toFixed(1)})`);
    try {
        await body({ home, storeKey, results });
    } catch (e) {
        check(results, `${name}: ran to the end`, false, e.message);
    } finally {
        rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
    }
    return results.map(r => ({ scenario: name, ...r }));
}

async function main() {
    const o = parseArgs(process.argv.slice(2));
    guard();
    o.storeDir = await discoverStoreDir(o);
    log(`this build keeps store.key in ~/${o.storeDir}`);
    const all = [];
    const OFF = { CIPHERLINE_OSCRYPT_REPAIR: 'off' };

    all.push(...await scenario(o, 'control-wrong-first', async ({ home, storeKey, results }) => {
        const seed = fixture('seed', '--store-key', storeKey, '--n', '2', '--wrap-with', '2');
        const [one, two] = seed.items.map(i => i.path);
        const r0 = await arrangeFirst(storeKey, one);
        const before = fixture('state', '--store-key', storeKey);
        const keyBefore = readFileSync(storeKey);
        const r = await run(o, home, OFF);
        const after = fixture('state', '--store-key', storeKey);
        check(results, 'repair OFF, wrong item first: store LOCKED (the bug reproduces)', r.state === 'locked', `order ${before.searchOrder.join(' ')} after ${r0} restarts; ${two} wraps store.key`);
        check(results, 'repair OFF: no repair line logged', r.repair.length === 0);
        check(results, 'repair OFF: keyring unchanged', snapshot(before) === snapshot(after));
        check(results, 'repair OFF: store.key byte-identical', readFileSync(storeKey).equals(keyBefore));
    }));

    for (const [name, firstIs] of [['wrong-first', 'wrong'], ['right-first', 'right']]) {
        all.push(...await scenario(o, name, async ({ home, storeKey, results }) => {
            const seed = fixture('seed', '--store-key', storeKey, '--n', '2', '--wrap-with', '2');
            const [one, two] = seed.items.map(i => i.path);
            const r0 = await arrangeFirst(storeKey, firstIs === 'wrong' ? one : two);
            const before = fixture('state', '--store-key', storeKey);
            const keyBefore = readFileSync(storeKey);
            const r = await run(o, home, {});
            const after = fixture('state', '--store-key', storeKey);
            const pre = r.repair.find(x => x.phase === 'before-first-call');
            check(results, `${firstIs} item first: store OPENS`, r.state === 'ok', `order ${before.searchOrder.join(' ')} after ${r0} restarts`);
            check(results, `${firstIs} item first: repaired before the first safeStorage call, verified`, !!pre && /^repaired: 1 quarantined, 0 restored of 2 items.*: verified$/.test(pre.what), pre ? `${pre.what} (${pre.ms} ms)` : 'no line');
            check(results, `${firstIs} item first: no relaunch needed`, !r.relaunching);
            check(results, `${firstIs} item first: the wrapping item is the only one Chromium finds`, after.searchOrder.length === 1 && after.searchOrder[0] === two, after.searchOrder.join(' '));
            check(results, `${firstIs} item first: the other is quarantined, not deleted`, JSON.stringify(pathsOf(after)) === JSON.stringify(pathsOf(before))
                && after.items.find(i => i.path === one)?.attributes['cipherline:quarantined-from-application'] === 'Cipherline');
            check(results, `${firstIs} item first: store.key byte-identical`, readFileSync(storeKey).equals(keyBefore));
            for (let i = 1; i <= o.restarts; i++) {
                await restartDaemon();
                const rr = await run(o, home, {});
                check(results, `${firstIs} item first: daemon restart ${i}: store OPENS`, rr.state === 'ok', rr.repair.map(x => x.what).join(' | '));
            }
            if (firstIs === 'wrong') {
                // The vault now holds entries (the canary at least): put the duplicate back and
                // make the repair decide against the AES-GCM check, not only the key's shape.
                fixture('restore', one);
                const r1 = await arrangeFirst(storeKey, one);
                const rv = await run(o, home, {});
                const st = fixture('state', '--store-key', storeKey);
                check(results, 'duplicate put back, wrong first, populated vault: store OPENS after repair', rv.state === 'ok'
                    && /^repaired: 1 quarantined/.test(rv.repair.find(x => x.phase === 'before-first-call')?.what ?? ''), `${r1} restarts; ${rv.repair.map(x => x.what).join(' | ')}`);
                check(results, 'populated vault: only the wrapping item is active', JSON.stringify(activeOf(st)) === JSON.stringify([two]));
                check(results, 'populated vault: store.key byte-identical', readFileSync(storeKey).equals(keyBefore));
            }
        }));
    }

    all.push(...await scenario(o, 'three-items', async ({ home, storeKey, results }) => {
        const seed = fixture('seed', '--store-key', storeKey, '--n', '3', '--wrap-with', '2');
        const two = seed.items[1].path;
        const before = fixture('state', '--store-key', storeKey);
        const keyBefore = readFileSync(storeKey);
        const r = await run(o, home, {});
        const after = fixture('state', '--store-key', storeKey);
        check(results, 'three items: store OPENS', r.state === 'ok', `order ${before.searchOrder.join(' ')}; ${r.repair.map(x => x.what).join(' | ')}`);
        check(results, 'three items: two quarantined, the wrapping one active', JSON.stringify(activeOf(after)) === JSON.stringify([two])
            && after.items.filter(i => i.attributes['cipherline:quarantined-from-application'] === 'Cipherline').length === 2);
        check(results, 'three items: none deleted', pathsOf(after).length === 3);
        check(results, 'three items: store.key byte-identical', readFileSync(storeKey).equals(keyBefore));
        await restartDaemon();
        check(results, 'three items: after a daemon restart: store OPENS', (await run(o, home, {})).state === 'ok');
    }));

    all.push(...await scenario(o, 'no-candidate', async ({ home, storeKey, results }) => {
        fixture('seed', '--store-key', storeKey, '--n', '2', '--wrap-with', '0');
        const before = fixture('state', '--store-key', storeKey);
        const keyBefore = readFileSync(storeKey);
        const r = await run(o, home, {});
        const after = fixture('state', '--store-key', storeKey);
        check(results, 'no item opens store.key: store LOCKED, as before', r.state === 'locked', r.repair.map(x => `${x.phase}: ${x.what}`).join(' | '));
        check(results, 'no item opens store.key: both passes said no-candidate', r.repair.length === 2 && r.repair.every(x => /no-candidate/.test(x.what)));
        check(results, 'no item opens store.key: keyring byte-for-byte as found', snapshot(before) === snapshot(after));
        check(results, 'no item opens store.key: store.key byte-identical', readFileSync(storeKey).equals(keyBefore));
        check(results, 'no item opens store.key: no relaunch', !r.relaunching);
    }));

    for (const [name, env] of [['after-failure-control', OFF], ['after-failure', {}]]) {
        all.push(...await scenario(o, name, async ({ home, storeKey, results }) => {
            const seed = fixture('seed', '--store-key', storeKey, '--n', '2', '--wrap-with', '2');
            const [one, two] = seed.items.map(i => i.path);
            fixture('quarantine', two); // the right one is set aside, the wrong one active
            const before = fixture('state', '--store-key', storeKey);
            const keyBefore = readFileSync(storeKey);
            const r = await run(o, home, env);
            const after = fixture('state', '--store-key', storeKey);
            if (env === OFF) {
                check(results, 'after-failure, repair OFF: store LOCKED', r.state === 'locked' && !r.relaunching);
                check(results, 'after-failure, repair OFF: keyring unchanged', snapshot(before) === snapshot(after));
                return;
            }
            check(results, 'after-failure: the pre-call pass saw one active item and read nothing', r.repair[0]?.phase === 'before-first-call' && /single/.test(r.repair[0]?.what ?? ''));
            check(results, 'after-failure: safeStorage failed, the second pass restored + quarantined', r.firstState === 'locked'
                && /^repaired: 1 quarantined, 1 restored of 2 items.*verified$/.test(r.repair.find(x => x.phase === 'after-unlock-failure')?.what ?? ''),
                r.repair.map(x => `${x.phase}: ${x.what}`).join(' | '));
            check(results, 'after-failure: relaunched once', r.relaunching);
            check(results, 'after-failure: keyring now finds only the wrapping item', JSON.stringify(after.searchOrder) === JSON.stringify([two]), after.searchOrder.join(' '));
            check(results, 'after-failure: nothing deleted', JSON.stringify(pathsOf(after)) === JSON.stringify(pathsOf(before)));
            check(results, 'after-failure: store.key byte-identical', readFileSync(storeKey).equals(keyBefore));
            const rr = await run(o, home, {});
            check(results, 'after-failure: the next launch OPENS', rr.state === 'ok', rr.repair.map(x => x.what).join(' | '));
            await restartDaemon();
            check(results, 'after-failure: after a daemon restart: OPENS', (await run(o, home, {})).state === 'ok');
            // app.relaunch()'s process may or may not inherit our pipes; when it does, its own verdict counts too.
            if (r.state !== 'unknown') check(results, 'after-failure: the relaunched process itself OPENED', r.state === 'ok');
            else log(`after-failure: the relaunched process's output did not reach us (the next-launch check above covers it); first item ${one}`);
        }));
    }

    const failed = all.filter(r => !r.ok);
    log(`${all.length - failed.length}/${all.length} checks passed${failed.length ? `; FAILED: ${failed.map(f => `${f.scenario}: ${f.name}`).join('; ')}` : ''}`);
    if (o.json) writeFileSync(o.json, JSON.stringify({ when: new Date().toISOString(), bin: o.bin, restarts: o.restarts, results: all }, null, 1));
    process.exit(failed.length ? 1 : 0);
}

main().catch((e) => { console.error(`[dup-repair-repro] ${e.message}`); process.exit(2); });
