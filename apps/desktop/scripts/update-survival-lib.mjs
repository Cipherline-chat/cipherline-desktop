// Pure helpers for scripts/update-survival-test.mjs, kept apart so the
// decisions are unit testable (electron/update-survival-gate.test.ts).
//
// Wire protocol with the app: electron/update-survival.ts. Keep the constants
// below in step with it (the test pins that they match).
//
// No dependencies beyond node: builtins, so it runs on the bare CI runners.

import { createHash } from 'node:crypto';
import { closeSync, existsSync, openSync, readSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';

export const UPDATE_SURVIVAL_PROTOCOL = 'cipherline-update-survival/1';
export const UPDATE_SURVIVAL_ENV = 'CIPHERLINE_UPDATE_SURVIVAL';
export const UPDATE_SURVIVAL_PROBE_ENV = 'CIPHERLINE_UPDATE_SURVIVAL_PROBE';
export const UPDATE_SURVIVAL_ROOT_ENV = 'CIPHERLINE_UPDATE_SURVIVAL_ROOT';
export const UPDATE_SURVIVAL_ARG = '--cipherline-update-survival';
export const UPDATE_SURVIVAL_REPORT_FILENAME = 'update-survival-report.json';
export const UPDATE_SURVIVAL_PROBE_KEY = '__update_survival_probe__';
export const SECURE_STORE_CANARY_KEY = '__canary__';
export const UPDATE_SURVIVAL_PORT = 42919;
/** A real client's loopback port: a hook-less (legacy) build can only use this one. */
export const REAL_CLIENT_PORT = 42917;
/** Present in the app.asar of every build that carries electron/update-survival.ts. */
export const HOOK_ASAR_PATH = 'dist-electron/update-survival.js';

// ── Update feed manifest ─────────────────────────────────────────────────────

/** The electron-updater manifest the given platform's clients fetch. */
export function manifestNameFor(channel, platform) {
    if (channel !== 'latest' && channel !== 'staging') throw new Error(`unknown channel "${channel}"`);
    if (platform === 'win32') return `${channel}.yml`;
    if (platform === 'linux') return `${channel}-linux.yml`;
    if (platform === 'darwin') return `${channel}-mac.yml`;
    throw new Error(`unsupported platform "${platform}"`);
}

function unquote(v) {
    const t = v.trim();
    if (t.length >= 2 && ((t[0] === "'" && t.endsWith("'")) || (t[0] === '"' && t.endsWith('"')))) return t.slice(1, -1);
    return t;
}

/**
 * The subset of electron-builder's update manifest YAML we need. It is always
 * the same flat shape (top-level scalars plus a `files:` list of maps), so a
 * line parser is enough and keeps this dependency-free.
 * @returns {{ version: string|null, path: string|null, sha512: string|null, files: Array<Record<string,string>> }}
 */
export function parseUpdateManifest(text) {
    const out = { version: null, path: null, sha512: null, files: [] };
    let inFiles = false;
    let cur = null;
    for (const raw of String(text).split(/\r?\n/)) {
        if (!raw.trim() || raw.trimStart().startsWith('#')) continue;
        const item = /^\s+-\s+([A-Za-z0-9_]+):\s*(.*)$/.exec(raw);
        const nested = /^\s+([A-Za-z0-9_]+):\s*(.*)$/.exec(raw);
        const top = /^([A-Za-z0-9_]+):\s*(.*)$/.exec(raw);
        if (inFiles && item) { cur = { [item[1]]: unquote(item[2]) }; out.files.push(cur); continue; }
        if (inFiles && nested && cur) { cur[nested[1]] = unquote(nested[2]); continue; }
        if (top) {
            inFiles = top[1] === 'files';
            cur = null;
            if (top[1] === 'version' || top[1] === 'path' || top[1] === 'sha512') out[top[1]] = unquote(top[2]);
        }
    }
    return out;
}

/**
 * The installable artifact for this platform. Its name comes from the server,
 * so it must be a bare file name (no path, no traversal) before it is used in
 * a URL; the local copy is saved under a fixed name regardless.
 */
export function pickArtifact(manifest, platform) {
    const want = platform === 'win32' ? /\.exe$/i : platform === 'linux' ? /\.AppImage$/ : null;
    if (!want) throw new Error(`unsupported platform "${platform}"`);
    const f = manifest.files.find(x => typeof x.url === 'string' && want.test(x.url));
    if (!f) return null;
    if (!/^[^/\\]+$/.test(f.url) || f.url.startsWith('.')) throw new Error(`refusing artifact name "${f.url}"`);
    if (!/^[A-Za-z0-9+/]{86}==$/.test(f.sha512 ?? '')) throw new Error(`artifact "${f.url}" has no usable sha512`);
    const size = Number(f.size);
    return { url: f.url, sha512: f.sha512, size: Number.isFinite(size) && size > 0 ? size : null };
}

/**
 * Whether the downloaded manifest may be trusted enough to RUN the build it
 * names on the release runner. Mirrors the client: a present signature must
 * verify; a missing one is tolerated only on staging (its grace period) or
 * when the app embeds no key for the channel yet.
 * @returns {'verified'|'unsigned-allowed'|'reject'}
 */
export function decideManifestTrust({ channel, allowlistCount, sigPresent, sigOk }) {
    if (allowlistCount === 0) return 'unsigned-allowed';
    if (sigPresent) return sigOk ? 'verified' : 'reject';
    return channel === 'staging' ? 'unsigned-allowed' : 'reject';
}

// ── NSIS installer: carve the embedded app archive ───────────────────────────

const CRC_TABLE = (() => {
    const t = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
        let c = n;
        for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
        t[n] = c >>> 0;
    }
    return t;
})();

export function crc32(buf) {
    let c = 0xffffffff;
    for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
}

const SEVENZ_SIG = Buffer.from([0x37, 0x7a, 0xbc, 0xaf, 0x27, 0x1c]);

/**
 * electron-builder embeds the app as `app-64.7z` inside the NSIS installer
 * with `SetCompress off` (templates/nsis/include/extractAppPackage.nsh), so
 * the 7z archive sits in the .exe byte-for-byte. Find it without 7-Zip's NSIS
 * support: a 7z start header names the exact length of the archive, and both
 * header CRCs must check out, so a stray signature cannot be mistaken for it.
 * @returns {{ offset: number, length: number } | null} the largest valid archive
 */
export function carve7z(buf) {
    let best = null;
    for (let from = 0; ;) {
        const at = buf.indexOf(SEVENZ_SIG, from);
        if (at < 0) break;
        from = at + 1;
        if (at + 32 > buf.length) continue;
        if (crc32(buf.subarray(at + 12, at + 32)) !== buf.readUInt32LE(at + 8)) continue;
        const nextOff = buf.readBigUInt64LE(at + 12);
        const nextSize = buf.readBigUInt64LE(at + 20);
        const end = BigInt(at) + 32n + nextOff + nextSize;
        if (end > BigInt(buf.length) || nextSize === 0n) continue;
        const hStart = at + 32 + Number(nextOff);
        if (crc32(buf.subarray(hStart, Number(end))) !== buf.readUInt32LE(at + 28)) continue;
        const length = Number(end) - at;
        if (!best || length > best.length) best = { offset: at, length };
    }
    return best;
}

// ── app.asar: does this build carry the hook? ────────────────────────────────

/** Parse an asar header from its first bytes (Chromium pickle: sizes, then the JSON). */
export function parseAsarHeader(head) {
    if (head.length < 16) throw new Error('asar too short');
    const headerPickleSize = head.readUInt32LE(4);
    const jsonLen = head.readUInt32LE(12);
    if (16 + jsonLen > head.length || jsonLen > headerPickleSize) throw new Error('asar header truncated');
    return JSON.parse(head.subarray(16, 16 + jsonLen).toString('utf8'));
}

export function asarHasFile(header, relPath) {
    let node = header;
    for (const part of relPath.split('/')) {
        if (!node || typeof node !== 'object' || !node.files || !Object.hasOwn(node.files, part)) return false;
        node = node.files[part];
    }
    return !!node && typeof node === 'object' && !node.files;
}

/** Read just the header of an app.asar on disk (the archive itself is ~500 MB). */
export function readAsarHeaderFile(asarPath) {
    const fd = openSync(asarPath, 'r');
    try {
        const pre = Buffer.alloc(16);
        readSync(fd, pre, 0, 16, 0);
        const total = 8 + pre.readUInt32LE(4);
        if (total > 64 * 1024 * 1024) throw new Error('asar header implausibly large');
        const head = Buffer.alloc(total);
        readSync(fd, head, 0, total, 0);
        return { header: parseAsarHeader(head), dataOffset: total };
    } finally {
        closeSync(fd);
    }
}

/** One small packed file out of an app.asar (package.json, to learn a build's version). */
export function readAsarFileText(asarPath, relPath) {
    const { header, dataOffset } = readAsarHeaderFile(asarPath);
    let node = header;
    for (const part of relPath.split('/')) node = node?.files && Object.hasOwn(node.files, part) ? node.files[part] : null;
    if (!node || node.files || node.unpacked || typeof node.size !== 'number' || node.size > 1024 * 1024) {
        throw new Error(`${relPath} is not a small packed file in ${asarPath}`);
    }
    const fd = openSync(asarPath, 'r');
    try {
        const buf = Buffer.alloc(node.size);
        readSync(fd, buf, 0, node.size, dataOffset + Number(node.offset));
        return buf.toString('utf8');
    } finally {
        closeSync(fd);
    }
}

// ── Finding the app binary in an unpacked tree ───────────────────────────────

const ELECTRON_HELPERS = new Set([
    'chrome-sandbox', 'crashpad_handler', 'chrome_crashpad_handler',
    'chrome_child', 'nacl_helper', 'nacl_helper_bootstrap', 'AppRun',
]);

/** Cipherline.exe on Windows; on Linux the one executable that is not an Electron helper or a library. */
export function findAppBinary(dir, platform) {
    if (!existsSync(dir)) return null;
    if (platform === 'win32') {
        const p = join(dir, 'Cipherline.exe');
        return existsSync(p) ? p : null;
    }
    const preferred = ['desktop', 'cipherline', 'Cipherline'];
    for (const name of preferred) {
        const p = join(dir, name);
        try { if (statSync(p).isFile()) return p; } catch { /* next */ }
    }
    for (const f of readdirSync(dir).sort()) {
        if (ELECTRON_HELPERS.has(f) || /\.so(\.|$)/.test(f) || f.endsWith('.pak') || f.endsWith('.bin') || f.endsWith('.dat')) continue;
        const p = join(dir, f);
        try { const st = statSync(p); if (st.isFile() && (st.mode & 0o111)) return p; } catch { /* skip */ }
    }
    return null;
}

// ── Plan ─────────────────────────────────────────────────────────────────────

/**
 * How to run the PREVIOUS build.
 *   survival  it carries the hook: same safe, self-reporting mode as the new build.
 *   legacy    it predates the hook: a normal launch, made as harmless as the
 *             harness can make it (scratch profile, network blocked, registry
 *             restored, force-quit once its store is on disk).
 *   skip      it predates the hook and policy says do not run it.
 */
export function planPreviousLaunch({ previousHasHook, legacyPolicy }) {
    if (previousHasHook) return 'survival';
    return legacyPolicy === 'skip' ? 'skip' : 'legacy';
}

/**
 * Where a launched build's profile comes from.
 *   default  Linux: like a real install. No --user-data-dir; HOME / XDG_CONFIG_HOME
 *            point into the gate's scratch home, so each build resolves its own
 *            profile folder and the gate can see an update that MOVES it (the
 *            2026-12-02 lock-out: the profile moved from "Cipherline" to "desktop").
 *   pinned   Windows: --user-data-dir=<scratch>. %APPDATA% comes from the shell
 *            known-folder API, not the environment, so it cannot be redirected per
 *            process, and a default launch would use the runner account's real
 *            profile. Pinned runs are blind to a moved profile; Linux covers that
 *            (Electron resolves the profile with the same code on every platform).
 */
export function profileModeFor(platform) {
    return platform === 'linux' ? 'default' : 'pinned';
}

/**
 * A hook-less build in default mode does not say which profile it opened: find
 * it. Candidates are the folders under the scratch XDG_CONFIG_HOME; the profile
 * is the ONE holding a store.key. None yet -> null; several -> ambiguous.
 * @param {Array<{ name: string, hasStoreKey: boolean }>} candidates
 * @returns {{ name: string|null, ambiguous: boolean }}
 */
export function pickProfileDir(candidates) {
    const withKey = candidates.filter(c => c.hasStoreKey);
    if (withKey.length === 1) return { name: withKey[0].name, ambiguous: false };
    return { name: null, ambiguous: withKey.length > 1 };
}

/** How the positive control breaks the copied profile so the master key cannot unwrap. */
export function sabotageFor(platform) {
    // Windows: safeStorage's AES key lives (DPAPI-wrapped) in `Local State`; losing it is the
    // realistic failure. Elsewhere the wrapping key is not in the profile, so damage store.key.
    return platform === 'win32' ? 'delete-local-state' : 'corrupt-store-key';
}

// ── Linux: safeStorage's key in the Secret Service keyring ───────────────────

/** The libsecret schema Chromium's os_crypt keeps safeStorage's key under: one item per app name. */
export const OS_CRYPT_SECRET_SCHEMA = 'chrome_libsecret_os_crypt_password_v2';

/** `dbus-send --print-reply` output -> every `object path "…"` in it, in order. */
export function parseDbusObjectPaths(text) {
    return [...String(text).matchAll(/object path "([^"]*)"/g)].map(m => m[1]);
}

/** `dbus-send --print-reply` of an a{ss} (a Secret Service item's Attributes) -> a plain object. */
export function parseDbusStringDict(text) {
    const out = {};
    for (const m of String(text).matchAll(/dict entry\(\s*string "([^"]*)"\s*string "([^"]*)"\s*\)/g)) out[m[1]] = m[2];
    return out;
}

const itemNumber = (p) => { const m = /\/(\d+)$/.exec(p); return m ? Number(m[1]) : Number.MAX_SAFE_INTEGER; };

/**
 * Chromium creates safeStorage's key on the FIRST launch against a keyring that
 * has none, and that launch can race itself into TWO items for the same app
 * (measured 2026-12-02 on an empty scratch GNOME Keyring: plain, hook-less
 * launches of the published 0.1.10-staging.310 did it 6 times in 20; seeds in
 * this harness 5 in 12). Every later launch gets
 * whichever item the keyring returns first, and the wrong one cannot unwrap
 * store.key, so the store comes back "locked" with no update involved. A real
 * install's keyring got its item at that install's first launch, long before
 * any update, so the gate warms the keyring up with the previous build on a
 * throwaway profile and keeps ONE item per app before it seeds.
 * @param {Array<{ path: string, attrs: Record<string, string> }>} items
 * @returns {{ counts: Record<string, number>, remove: string[] }} remove = all but the lowest-numbered item per app
 */
export function planOsCryptDedupe(items) {
    const byApp = new Map();
    for (const it of items) {
        if (it.attrs?.['xdg:schema'] !== OS_CRYPT_SECRET_SCHEMA) continue;
        const app = it.attrs.application ?? '';
        if (!byApp.has(app)) byApp.set(app, []);
        byApp.get(app).push(it.path);
    }
    const counts = {};
    const remove = [];
    for (const [app, paths] of byApp) {
        counts[app] = paths.length;
        paths.sort((a, b) => itemNumber(a) - itemNumber(b) || a.localeCompare(b));
        remove.push(...paths.slice(1));
    }
    return { counts, remove };
}

/** "Cipherline×1, desktop×2" (or "none"). */
export function describeOsCryptCounts(counts) {
    const e = Object.entries(counts ?? {});
    return e.length ? e.map(([a, n]) => `${a || '(no name)'}×${n}`).join(', ') : 'none';
}

/**
 * After the verify run: an app that now holds MORE than one os_crypt key, and
 * held fewer before it, is a lock-out waiting for the next launch, even if this
 * launch happened to get the right one.
 */
export function keyringVerifyReasons(before, after) {
    return Object.entries(after ?? {})
        .filter(([app, n]) => n > 1 && (before?.[app] ?? 0) < n)
        .map(([app, n]) => `the new build added a second safeStorage key to the keyring for "${app}" (${n} items): every later launch gets whichever the keyring returns first, and the wrong one cannot open store.key ("locked")`);
}

// ── Inspecting the profile the previous build left ───────────────────────────

function parseJsonOrNull(text) {
    if (typeof text !== 'string') return null;
    try { return JSON.parse(text); } catch { return null; }
}

/** sha256 prefix of Local State's os_crypt key (never the key itself), or null. */
export function osCryptKeyFingerprint(localStateText) {
    const ls = parseJsonOrNull(localStateText);
    const k = ls?.os_crypt?.encrypted_key;
    if (typeof k !== 'string' || !k) return null;
    return createHash('sha256').update(k).digest('hex').slice(0, 16);
}

/**
 * Is what the previous build left behind a profile worth testing? Problems here
 * are the HARNESS's (or the previous build's), not the new build's.
 * @param {{ storeKey: Buffer|null, envelopeText: string|null, localStateText: string|null, platform: string, expectProbe: boolean }} p
 */
export function inspectSeededProfile({ storeKey, envelopeText, localStateText, platform, expectProbe }) {
    const problems = [];
    if (!storeKey || storeKey.length === 0) problems.push('store.key is missing or empty');
    const env = parseJsonOrNull(envelopeText);
    if (!env || typeof env !== 'object' || Array.isArray(env)) problems.push('secure-store.json is missing or not a JSON object');
    else {
        if (!Object.hasOwn(env, SECURE_STORE_CANARY_KEY)) problems.push('secure-store.json has no __canary__ entry');
        if (expectProbe && !Object.hasOwn(env, UPDATE_SURVIVAL_PROBE_KEY)) problems.push('secure-store.json has no probe entry');
    }
    if (platform === 'win32' && !osCryptKeyFingerprint(localStateText)) {
        problems.push('Local State has no os_crypt.encrypted_key (safeStorage key never persisted)');
    }
    return problems;
}

/** Done waiting on a hook-less build? Its store and (Windows) its safeStorage key are on disk. */
export function legacySeedIsDurable(snapshot) {
    return inspectSeededProfile({ ...snapshot, expectProbe: false }).length === 0;
}

// ── Reports and verdicts ─────────────────────────────────────────────────────

export function parseReport(text) {
    const r = parseJsonOrNull(text);
    return r && typeof r === 'object' && r.protocol === UPDATE_SURVIVAL_PROTOCOL ? r : null;
}

/** The previous build's seed report: did it leave a usable store behind? */
export function judgeSeed(report, { probeRequested }) {
    const reasons = [];
    if (!report) return { ok: false, reasons: ['no seed report'] };
    if (report.phase !== 'seed') reasons.push(`report is for phase "${report.phase}"`);
    if (report.outsideRoot) reasons.push(`previous build's profile resolved outside the scratch root ("${report.userDataDir}"): nothing was written`);
    if (report.status !== 'ok') reasons.push(`previous build's store is "${report.status}"`);
    if (report.canary !== 'match') reasons.push(`previous build's canary is "${report.canary}"`);
    if (probeRequested && report.probe !== 'written') reasons.push(`probe not stored ("${report.probe}")`);
    return { ok: reasons.length === 0, reasons };
}

/**
 * THE verdict: after the update, does the device's encrypted store open with
 * its data intact?
 * @param {object|null} report the new build's verify report
 * @param {{ expectProbe: boolean, expectedUserDataDir?: string|null, expectedVersion?: string|null }} opts
 */
export function judgeVerify(report, { expectProbe, expectedUserDataDir = null, expectedVersion = null }) {
    if (!report) return { pass: false, reasons: ['the new build wrote no report (crashed, hung, or never reached the store)'] };
    const reasons = [];
    if (report.phase !== 'verify') reasons.push(`report is for phase "${report.phase}"`);
    if (expectedUserDataDir && !samePath(report.userDataDir, expectedUserDataDir)) {
        // First: when the profile moved, everything below is a symptom of it.
        reasons.push(report.profileMode === 'default'
            ? `THE UPDATE MOVED THE PROFILE: the previous build used "${expectedUserDataDir}", the new build opened "${report.userDataDir}" (app name "${report.appName ?? '?'}"); to the user their local data is gone`
            : `the app used profile "${report.userDataDir}", not the one it was given ("${expectedUserDataDir}")`);
    }
    if (report.outsideRoot) reasons.push(`the new build's profile resolved outside the scratch root ("${report.userDataDir}")`);
    if (report.storeInit !== 'resolved') reasons.push(`secureStore.initialize() threw: ${report.initError ?? 'unknown error'}`);
    if (report.status !== 'ok') reasons.push(`store status is "${report.status}" (the user would be asked for their recovery key or to start fresh)`);
    if (report.corrupt) reasons.push('secure-store.json was unreadable and moved aside (local data reset)');
    if (report.canary !== 'match') reasons.push(`canary is "${report.canary}"`);
    if (expectProbe && report.probe !== 'match') reasons.push(`seeded test value is "${report.probe}"`);
    if (expectedVersion && report.appVersion !== expectedVersion) reasons.push(`ran version ${report.appVersion}, expected ${expectedVersion}`);
    return { pass: reasons.length === 0, reasons };
}

function samePath(a, b) {
    const norm = (p) => String(p ?? '').replace(/[\\/]+$/, '').replace(/\\/g, '/');
    return process.platform === 'win32' ? norm(a).toLowerCase() === norm(b).toLowerCase() : norm(a) === norm(b);
}

/**
 * The per-run positive control: the same new build, on a copy of the profile
 * whose key was made unwrappable, MUST come back unusable. If it reports a
 * healthy store, the gate cannot see the failure it exists for.
 */
export function judgeControl(report, { expectedUserDataDir = null } = {}) {
    if (!report) return { detected: false, reason: 'the new build wrote no report on the sabotaged profile' };
    // A control that opened some OTHER (fresh) profile proves nothing about the broken key.
    if (expectedUserDataDir && !samePath(report.userDataDir, expectedUserDataDir)) {
        return { detected: false, reason: `the control run opened "${report.userDataDir}", not the sabotaged profile "${expectedUserDataDir}"` };
    }
    if (report.status !== 'ok') return { detected: true, reason: `status "${report.status}"` };
    if (report.canary !== 'match') return { detected: true, reason: `canary "${report.canary}"` };
    if (report.corrupt) return { detected: true, reason: 'envelope reset' };
    return { detected: false, reason: 'the sabotaged profile still opened: the gate is blind to an unwrappable key' };
}

/**
 * Exit code and log level for the whole run.
 * gateMode 'warn' downgrades a failure to a warning (repo variable
 * UPDATE_SURVIVAL_GATE=warn, the documented break-glass); anything else enforces.
 * @returns {{ exitCode: 0|1, level: 'pass'|'skip'|'warn'|'fail', headline: string }}
 */
export function finalOutcome({ plan, setupError, verify, control, gateMode }) {
    if (plan === 'skip') return { exitCode: 0, level: 'skip', headline: 'previous build predates the hook and UPDATE_SURVIVAL_LEGACY=skip: not tested' };
    let headline = null;
    if (setupError) headline = `could not run the gate: ${setupError}`;
    else if (!verify?.pass) headline = `UPDATE BREAKS LOCAL STORAGE: ${verify?.reasons?.join('; ') ?? 'no verdict'}`;
    else if (!control?.detected) headline = `positive control failed: ${control?.reason ?? 'not run'}`;
    if (!headline) return { exitCode: 0, level: 'pass', headline: 'encrypted local storage survives the update' };
    if (gateMode === 'warn') return { exitCode: 0, level: 'warn', headline };
    return { exitCode: 1, level: 'fail', headline };
}

// ── Child process environment ────────────────────────────────────────────────

const SECRETISH = /(TOKEN|SECRET|PASSWORD|PASSWD|CREDENTIAL|PRIVATE|SIGNING_KEY|ACCESS_KEY|_KEY$|^AZURE_|^MINIO_|^CSC_|^APPLE_|^MAC_CSC_)/i;

/**
 * The environment for a launched build: the runner's, minus anything that
 * looks like a credential (the PREVIOUS build is downloaded, so it gets no
 * more than it needs), minus any inherited smoke/survival selectors, plus ours.
 */
export function childEnv(base, extra = {}) {
    const out = {};
    for (const [k, v] of Object.entries(base)) {
        if (v === undefined) continue;
        if (SECRETISH.test(k)) continue;
        if (k === 'CIPHERLINE_SMOKE_TEST' || k.startsWith('CIPHERLINE_UPDATE_SURVIVAL')) continue;
        out[k] = v;
    }
    return { ...out, ...extra };
}

// ── Linux: the keyring's client library ──────────────────────────────────────

/** What safeStorage dlopen()s to reach a Secret Service. Without it a running keyring is invisible to it. */
export const LIBSECRET_SONAME = 'libsecret-1.so.0'; // gitleaks:allow (a library file name, not a secret)

/**
 * Can a child of this process load libsecret? Looks where the loader would:
 * LD_LIBRARY_PATH, then `ldconfig -p`'s cache. null = cannot tell (no cache
 * listing): the caller must not fail on that.
 */
export function libsecretAvailable({ ldLibraryPath, ldconfigOutput, exists }) {
    for (const dir of String(ldLibraryPath ?? '').split(':')) {
        if (dir && exists(`${dir}/${LIBSECRET_SONAME}`)) return true;
    }
    if (!ldconfigOutput) return null;
    return ldconfigOutput.split('\n').some((l) => l.trim().startsWith(`${LIBSECRET_SONAME} `));
}

/** Why a seed run produced nothing: the exit tells "the app quit" from "it hung". */
export function describeSeedExit(exited) {
    if (!exited) return 'the app was still running';
    if (exited.error) return `the app could not be started: ${exited.error}`;
    return `the app had exited, ${exited.signal ? `signal ${exited.signal}` : `code ${exited.code}`}`;
}

// ── Windows registry guard (hook-less previous builds only) ──────────────────

/**
 * `reg query <key>` output -> [{ name, type, data }]. reg.exe indents a value
 * line by four spaces and separates name / type / data by four spaces; names
 * may themselves contain single spaces. "(Default)" is the unnamed value.
 */
export function parseRegQuery(output) {
    const values = [];
    for (const line of String(output).split(/\r?\n/)) {
        const m = /^ {4}(.+?) {4}(REG_[A-Z_]+)(?: {4}(.*))?$/.exec(line);
        if (m) values.push({ name: m[1], type: m[2], data: (m[3] ?? '').trim() });
    }
    return values;
}

/** Names of values whose data points into `dir` (case-insensitive, either slash). */
export function regValuesPointingInto(values, dir) {
    const needle = String(dir).replace(/\//g, '\\').replace(/\\+$/, '').toLowerCase();
    if (!needle) return [];
    return values.filter(v => v.data.replace(/\//g, '\\').toLowerCase().includes(needle)).map(v => v.name);
}
