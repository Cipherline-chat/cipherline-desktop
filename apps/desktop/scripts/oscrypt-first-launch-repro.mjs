#!/usr/bin/env node
// Linux: how often does a FIRST launch against a keyring with no key for the
// app leave TWO safeStorage keys behind, and how often is the next launch
// then locked out of its own store? Before/after for the os_crypt race fixed
// in electron/oscrypt-settle.ts (worklog: docs/worklog, branch
// claude/linux-oscrypt-double-key).
//
//   scripts/linux-scratch-keyring.sh <scratch-dir> xvfb-run -a \
//     node scripts/oscrypt-first-launch-repro.mjs --trials 20 \
//       --bin before=/path/to/old/linux-unpacked/cipherline \
//       --bin after=/path/to/new/linux-unpacked/cipherline [--json out.json] [--trace]
//
// Every trial: delete every os_crypt item from the SCRATCH keyring (so the app
// has no key there), launch the build on a fresh HOME, wait for the key store
// to open plus --settle-ms (Chromium's async key provider is done by then even
// in a build that does not wait for it), quit it, count the app's os_crypt
// items, then launch it AGAIN on the same HOME + keyring and read whether the
// store opened or came back locked. Builds are interleaved (ABAB...) so load
// drift on the box hits each alike.
//
// It DELETES keyring items, so it refuses to run anywhere but inside
// linux-scratch-keyring.sh (a throwaway gnome-keyring on a private bus).
// Plain launches: no test hook, no network (host resolver maps everything to
// NOTFOUND), nothing written outside the temp HOMEs.
import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir, loadavg } from 'node:os';
import { join, dirname } from 'node:path';
import {
    OS_CRYPT_SECRET_SCHEMA, OS_CRYPT_DUMMY_SCHEMA, parseDbusObjectPaths, parseDbusStringDict, countAppKeys,
    classifyLaunchLog, launchSettled, parseSettleLine, analyzeSecretsTrace, summarize, formatSummary, interleave, parseArgs,
} from './oscrypt-repro-lib.mjs';

const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const log = (m) => console.log(`[oscrypt-repro] ${m}`);

function guard() {
    if (process.platform !== 'linux') throw new Error('Linux only');
    if (!process.env.SCRATCH_KEYRING_HOME || !process.env.DBUS_SESSION_BUS_ADDRESS) {
        throw new Error('refusing: this deletes keyring items. Run it under scripts/linux-scratch-keyring.sh (a throwaway keyring on a private bus).');
    }
    if (!process.env.DISPLAY && !process.env.WAYLAND_DISPLAY) throw new Error('no display: wrap the command in xvfb-run -a');
}

function secretsCall(path, method, ...args) {
    return spawnSync('dbus-send', ['--session', '--print-reply', '--dest=org.freedesktop.secrets', path, method, ...args], { encoding: 'utf8' });
}

function searchItems(schema) {
    const r = secretsCall('/org/freedesktop/secrets', 'org.freedesktop.Secret.Service.SearchItems', `dict:string:string:xdg:schema,${schema}`);
    if (r.status !== 0) throw new Error(`SearchItems failed: ${(r.stderr || '').trim()}`);
    return parseDbusObjectPaths(r.stdout);
}

function osCryptItems() {
    return searchItems(OS_CRYPT_SECRET_SCHEMA).map(path => ({
        path,
        attrs: parseDbusStringDict(secretsCall(path, 'org.freedesktop.DBus.Properties.Get',
            'string:org.freedesktop.Secret.Item', 'string:Attributes').stdout ?? ''),
    }));
}

/** Empty the scratch keyring of everything Chromium's os_crypt put there. */
function clearOsCrypt() {
    for (const schema of [OS_CRYPT_SECRET_SCHEMA, OS_CRYPT_DUMMY_SCHEMA]) {
        for (const p of searchItems(schema)) {
            const r = secretsCall(p, 'org.freedesktop.Secret.Item.Delete');
            if (r.status !== 0) throw new Error(`could not delete ${p}: ${(r.stderr || '').trim()}`);
        }
    }
    if (osCryptItems().length !== 0) throw new Error('keyring still holds os_crypt items after clearing');
}

function launch(bin, home) {
    const env = {
        ...process.env, HOME: home, XDG_CONFIG_HOME: join(home, '.config'), XDG_CACHE_HOME: join(home, '.cache'),
        XDG_DATA_HOME: join(home, '.local', 'share'), XDG_STATE_HOME: join(home, '.local', 'state'),
    };
    for (const k of Object.keys(env)) if (k.startsWith('SCRATCH_KEYRING_')) delete env[k];
    const child = spawn(bin, ['--no-sandbox', '--password-store=gnome-libsecret', '--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE localhost'], {
        cwd: dirname(bin), env, stdio: ['ignore', 'pipe', 'pipe'], detached: true,
    });
    const proc = { child, output: '', exited: false };
    const keep = (c) => { proc.output = (proc.output + c.toString()).slice(-200_000); };
    child.stdout.on('data', keep);
    child.stderr.on('data', keep);
    proc.exit = new Promise(r => child.on('exit', () => { proc.exited = true; r(); }));
    return proc;
}

async function waitFor(proc, cond, ms) {
    const until = Date.now() + ms;
    while (Date.now() < until && !proc.exited && !cond(proc.output)) await sleep(100);
    return cond(proc.output);
}

async function stop(proc) {
    if (proc.exited) return;
    try { process.kill(-proc.child.pid, 'SIGTERM'); } catch { /* gone */ }
    await Promise.race([proc.exit, sleep(10_000)]);
    if (!proc.exited) { try { process.kill(-proc.child.pid, 'SIGKILL'); } catch { /* gone */ } await Promise.race([proc.exit, sleep(5_000)]); }
}

/**
 * --trace: record every call to the Secret Service during the first launch.
 * Eavesdropping slows the bus a little, which widens the race window (the
 * published 0.1.10-staging.310 made two keys in 9/20 traced first launches).
 */
function startMonitor() {
    const child = spawn('dbus-monitor', ['--session', "type='method_call',destination='org.freedesktop.secrets'"], { stdio: ['ignore', 'pipe', 'ignore'] });
    const m = { child, text: '' };
    child.stdout.on('data', (c) => { m.text += c.toString(); });
    m.exit = new Promise(r => child.on('exit', r));
    return m;
}

async function stopMonitor(m) {
    await sleep(200);
    try { m.child.kill('SIGTERM'); } catch { /* gone */ }
    await Promise.race([m.exit, sleep(3000)]);
    return m.text;
}

async function trial(o, { label, i }) {
    const bin = o.bins.find(b => b.label === label).bin;
    clearOsCrypt();
    const home = mkdtempSync(join(tmpdir(), `oscrypt-repro-${label}-`));
    try {
        const monitor = o.trace ? startMonitor() : null;
        if (monitor) await sleep(300);
        const first = launch(bin, home);
        const settled = await waitFor(first, launchSettled, o.timeoutMs);
        await sleep(o.settleMs);
        await stop(first);
        const trace = monitor ? analyzeSecretsTrace(await stopMonitor(monitor), o.app) : null;
        const keys = countAppKeys(osCryptItems(), o.app);
        const firstState = classifyLaunchLog(first.output);
        const second = launch(bin, home);
        await waitFor(second, launchSettled, o.timeoutMs);
        await stop(second);
        const relaunch = classifyLaunchLog(second.output);
        const settle = parseSettleLine(first.output);
        const r = { label, i, keys, first: settled ? firstState : 'unknown', relaunch, settle, trace, load1: Number(loadavg()[0].toFixed(2)) };
        const tr = trace ? ` creators=${trace.creators} race-window=${trace.raceWindowHit ? 'HIT' : 'no'}` : '';
        log(`${label} #${i}: keys=${keys} first=${r.first} relaunch=${relaunch}${settle ? ` async-provider=${settle.result}/${settle.ms}ms` : ''}${tr} (load ${r.load1})`);
        return r;
    } finally {
        rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
    }
}

async function main() {
    const o = parseArgs(process.argv.slice(2));
    guard();
    log(`${o.trials} trials x ${o.bins.map(b => b.label).join(', ')}; app "${o.app}"`);
    const trials = [];
    for (const t of interleave(o.bins.map(b => b.label), o.trials)) trials.push(await trial(o, t));
    clearOsCrypt();
    const summary = summarize(trials);
    console.log(formatSummary(summary));
    if (o.json) writeFileSync(o.json, JSON.stringify({ when: new Date().toISOString(), bins: o.bins, trials, summary }, null, 1));
}

main().catch((e) => { console.error(`[oscrypt-repro] ${e.message}`); process.exit(2); });
