// Pure helpers for scripts/oscrypt-first-launch-repro.mjs (unit-tested in
// src/utils/oscryptRepro.test.ts). No I/O here.

/** The libsecret schema Chromium's os_crypt keeps safeStorage's key under: one item per app name. */
export const OS_CRYPT_SECRET_SCHEMA = 'chrome_libsecret_os_crypt_password_v2';
/** Chromium's "is the keyring really unlocked" dummy item (crbug.com/660005). Cleared between trials too. */
export const OS_CRYPT_DUMMY_SCHEMA = '_chrome_dummy_schema_for_unlocking';

/** `dbus-send --print-reply` output -> every `object path "…"` in it, in order, de-duplicated. */
export function parseDbusObjectPaths(text) {
    return [...new Set([...String(text).matchAll(/object path "([^"]*)"/g)].map(m => m[1]))];
}

/** `dbus-send --print-reply` of an a{ss} (a Secret Service item's Attributes) -> a plain object. */
export function parseDbusStringDict(text) {
    const out = {};
    for (const m of String(text).matchAll(/dict entry\(\s*string "([^"]*)"\s*string "([^"]*)"\s*\)/g)) out[m[1]] = m[2];
    return out;
}

/** How many os_crypt items name `app` (the `application` attribute). */
export function countAppKeys(items, app) {
    return items.filter(it => it.attrs?.['xdg:schema'] === OS_CRYPT_SECRET_SCHEMA && it.attrs?.application === app).length;
}

/**
 * What one launch's stdout/stderr says about the key store. `locked` wins over
 * `ok`: the main process logs "[Main] secureStore initialized" once init
 * resolves, and that happens for a locked store as well.
 */
export function classifyLaunchLog(text) {
    const t = String(text);
    if (/master key could not be unlocked|stored key is wrapped but safeStorage is unavailable/.test(t)) return 'locked';
    if (/\[Main\] secureStore initialized/.test(t)) return 'ok';
    return 'unknown';
}

/**
 * A fixed build logs how its wait for Chromium's async key provider ended
 * (electron/storage.ts): `[SecureStore] async key provider <result> after <n> ms`.
 * null for a build without the fix (or a launch that never got there).
 */
export function parseSettleLine(text) {
    const m = /\[SecureStore\] async key provider (\w[\w-]*) after (\d+) ms/.exec(String(text));
    return m ? { result: m[1], ms: Number(m[2]) } : null;
}

/**
 * Read a `dbus-monitor --session "type='method_call',destination='org.freedesktop.secrets'"`
 * capture of one launch. Per client (D-Bus sender): which of Chromium's two
 * key clients it is (`async` = OSCryptAsync's FreedesktopSecretKeyProvider,
 * which opens a "plain" session; `sync` = safeStorage's libsecret, which
 * opens a DH session), when it first searched for the app's key, and when it
 * created one. `raceWindowHit`: two clients each searched before the other
 * created, so on an empty keyring BOTH create (the double-key condition).
 */
export function analyzeSecretsTrace(text, app) {
    const calls = [];
    for (const line of String(text).split('\n')) {
        const m = /^method call time=([\d.]+) sender=(\S+) .*member=(\w+)/.exec(line);
        if (m) calls.push({ t: Number(m[1]), sender: m[2], member: m[3], body: '' });
        else if (calls.length) calls[calls.length - 1].body += line + '\n';
    }
    const by = new Map();
    for (const c of calls) {
        if (!by.has(c.sender)) by.set(c.sender, { sender: c.sender, kind: null, searchedAt: null, createdAt: null });
        const k = by.get(c.sender);
        if (c.member === 'OpenSession') k.kind = /"plain"/.test(c.body) ? 'async' : /dh-ietf/.test(c.body) ? 'sync' : 'other';
        if (c.member === 'SearchItems' && c.body.includes(`string "${app}"`) && k.searchedAt === null) k.searchedAt = c.t;
        if (c.member === 'CreateItem' && c.body.includes(OS_CRYPT_SECRET_SCHEMA) && k.createdAt === null) k.createdAt = c.t;
    }
    const clients = [...by.values()].filter(k => k.searchedAt !== null || k.createdAt !== null);
    let raceWindowHit = false;
    for (const a of clients) for (const b of clients) {
        if (a === b || a.searchedAt === null || b.searchedAt === null) continue;
        if (a.searchedAt < (b.createdAt ?? Infinity) && b.searchedAt < (a.createdAt ?? Infinity)) raceWindowHit = true;
    }
    return { clients, creators: clients.filter(k => k.createdAt !== null).length, raceWindowHit };
}

/** The launch is far enough along to judge: init finished (either way). */
export function launchSettled(text) {
    return classifyLaunchLog(text) !== 'unknown';
}

/**
 * Per-label totals. `trials` = [{ label, keys, relaunch }], keys = os_crypt
 * items for the app after the FIRST launch, relaunch = classifyLaunchLog of
 * the second launch on the same profile + keyring.
 */
export function summarize(trials) {
    const by = new Map();
    for (const t of trials) {
        if (!by.has(t.label)) by.set(t.label, { label: t.label, n: 0, twoOrMore: 0, noKey: 0, relaunchLocked: 0, relaunchUnknown: 0, traced: 0, raceWindowHits: 0 });
        const s = by.get(t.label);
        s.n++;
        if (t.keys >= 2) s.twoOrMore++;
        if (t.keys === 0) s.noKey++;
        if (t.relaunch === 'locked') s.relaunchLocked++;
        if (t.relaunch === 'unknown') s.relaunchUnknown++;
        if (t.trace) { s.traced++; if (t.trace.raceWindowHit) s.raceWindowHits++; }
    }
    return [...by.values()];
}

/** One line per label, for the console and the worklog. */
export function formatSummary(rows) {
    return rows.map(s =>
        `${s.label}: two keys in ${s.twoOrMore}/${s.n} first launches; relaunch LOCKED ${s.relaunchLocked}/${s.n}` +
        (s.noKey ? `; no key at all ${s.noKey}/${s.n}` : '') +
        (s.relaunchUnknown ? `; relaunch undecided ${s.relaunchUnknown}/${s.n}` : '') +
        (s.traced ? `; both clients searched before either created in ${s.raceWindowHits}/${s.traced} traced launches` : ''),
    ).join('\n');
}

/** ABAB order, so load drift on the box hits every build alike. */
export function interleave(labels, trials) {
    const out = [];
    for (let i = 1; i <= trials; i++) for (const l of labels) out.push({ label: l, i });
    return out;
}

/** `--bin label=/path` (repeatable), `--trials N`, `--json path`, `--app Name`, `--trace`. */
export function parseArgs(argv) {
    const o = { bins: [], trials: 20, json: null, app: 'Cipherline', settleMs: 2500, timeoutMs: 40_000, trace: false };
    for (let i = 0; i < argv.length; i++) {
        const a = argv[i];
        const v = () => { const x = argv[++i]; if (x === undefined) throw new Error(`${a} needs a value`); return x; };
        if (a === '--bin') {
            const s = v(); const eq = s.indexOf('=');
            if (eq <= 0) throw new Error(`--bin wants label=/path/to/cipherline, got ${s}`);
            o.bins.push({ label: s.slice(0, eq), bin: s.slice(eq + 1) });
        } else if (a === '--trials') o.trials = Number(v());
        else if (a === '--json') o.json = v();
        else if (a === '--app') o.app = v();
        else if (a === '--settle-ms') o.settleMs = Number(v());
        else if (a === '--timeout-ms') o.timeoutMs = Number(v());
        else if (a === '--trace') o.trace = true;
        else throw new Error(`unknown argument ${a}`);
    }
    if (o.bins.length === 0) throw new Error('give at least one --bin label=/path/to/cipherline');
    if (!Number.isInteger(o.trials) || o.trials < 1) throw new Error('--trials must be a positive integer');
    if (new Set(o.bins.map(b => b.label)).size !== o.bins.length) throw new Error('--bin labels must be unique');
    return o;
}
