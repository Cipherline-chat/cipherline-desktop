/**
 * The app's half of the CI "update survival" gate (scripts/update-survival-test.mjs).
 *
 * WHY: the release gate used to be smoke-test.mjs alone, which asks "does the
 * renderer paint?" on a throwaway profile, in smoke mode, where SecureStore
 * never touches the keystore at all. Nothing checked that a device which ran
 * the PREVIOUS build can still open its encrypted local storage after updating
 * to this one, and that is exactly what failed on 2026-12-02 (staging build
 * 848d0be0b: the owner was asked for their recovery key or to start fresh).
 *
 * HOW: the gate runs the previous published build, then this build, against
 * the same scratch profile (`--user-data-dir`). In this mode the app runs its
 * REAL startup path (real safeStorage, real key file, the crash reporter, the
 * session marker: everything smoke mode switches off), waits for startup to
 * finish, writes `update-survival-report.json` into the profile and quits
 * through the normal `app.quit()` path. The report holds enums, counts and
 * versions only, never a key or a stored value.
 *
 *   seed    (previous build): also stores the gate's probe value under
 *           UPDATE_SURVIVAL_PROBE_KEY and waits until it is on disk.
 *   verify  (new build): reads the canary every store writes on first launch
 *           and, if one was seeded, the probe value back.
 *
 * Selection mirrors smoke-mode.ts: the env var alone never does anything in
 * any build. It takes the env var (with a valid phase) AND the launch argument
 * AND a scratch location, so an inherited environment variable cannot touch a
 * real install's profile. Smoke mode wins if both are set: its store is inert.
 * The scratch location is one of:
 *   pinned   `--user-data-dir=<dir>` (Windows). The report goes into <dir>.
 *   default  CIPHERLINE_UPDATE_SURVIVAL_ROOT=<dir> (Linux): NO --user-data-dir,
 *            so the app resolves its profile exactly like a real install, under
 *            the HOME / XDG_CONFIG_HOME the gate pointed into <dir>. This is the
 *            only way to see an update that MOVES the profile (2026-12-02:
 *            crashReporter.start() ran before app.setName('Cipherline'), so the
 *            profile resolved under the package name "desktop" instead; a
 *            pinned --user-data-dir hides that completely). The report goes into
 *            <dir>, and nothing is written when the profile is not inside it.
 *
 * main.ts keeps the startup path real but switches off what would leak OUT of
 * the scratch profile on a shared runner: the updater, the cipherline://
 * protocol registration, the login item, the Linux desktop entry, and the
 * fixed loopback port (UPDATE_SURVIVAL_PORT, so a real client running on the
 * same machine neither collides with the gate nor gets its window raised).
 *
 * The gate detects whether a published build carries this hook by looking
 * for `dist-electron/update-survival.js` in its app.asar, so do not rename
 * this file without updating HOOK_ASAR_PATH in scripts/update-survival-lib.mjs.
 *
 * No `electron` value import: the decisions and the report are unit-testable.
 * This file must stay inside electron/ and must not import from ../src.
 */

import * as nodeFs from 'fs';
import * as nodePath from 'path';
import type { App, WebContents } from 'electron';
import { decideSmokeTestMode } from './smoke-mode';

/** Wire protocol between this file and scripts/update-survival-lib.mjs. Bump both together. */
export const UPDATE_SURVIVAL_PROTOCOL = 'cipherline-update-survival/1';
export const UPDATE_SURVIVAL_ENV = 'CIPHERLINE_UPDATE_SURVIVAL';
export const UPDATE_SURVIVAL_PROBE_ENV = 'CIPHERLINE_UPDATE_SURVIVAL_PROBE';
/** Default-path mode: the scratch root the profile must resolve inside (absolute). */
export const UPDATE_SURVIVAL_ROOT_ENV = 'CIPHERLINE_UPDATE_SURVIVAL_ROOT';
/** Passed by scripts/update-survival-test.mjs. Keep the two in sync. */
export const UPDATE_SURVIVAL_ARG = '--cipherline-update-survival';
export const UPDATE_SURVIVAL_REPORT_FILENAME = 'update-survival-report.json';
/** Only ever present in a gate's scratch profile. */
export const UPDATE_SURVIVAL_PROBE_KEY = '__update_survival_probe__';
/** Written by SecureStore on the first launch of every build (storage.ts). */
export const SECURE_STORE_CANARY_KEY = '__canary__';
export const SECURE_STORE_CANARY_VALUE = 'cipherline-keycheck-v1';
/** Loopback port in this mode: 42917 is a real client's, 42918 the smoke test's. */
export const UPDATE_SURVIVAL_PORT = 42919;
/** How long to wait for the app page to load before reporting anyway (the verdict is about the store). */
export const UPDATE_SURVIVAL_WINDOW_WAIT_MS = 30_000;
/** After the page loaded: let first-run startup work (version marker, crash records, …) land first. */
export const UPDATE_SURVIVAL_SETTLE_MS = 2_000;

export type UpdateSurvivalPhase = 'seed' | 'verify';

const PROBE_RE = /^[A-Za-z0-9._:-]{8,128}$/;

export function decideUpdateSurvivalMode(
    env: Record<string, string | undefined>,
    argv: readonly string[],
    isPackaged: boolean,
): UpdateSurvivalPhase | null {
    const phase = env[UPDATE_SURVIVAL_ENV];
    if (phase !== 'seed' && phase !== 'verify') return null;
    if (decideSmokeTestMode(env, argv, isPackaged)) return null;
    const hasArg = argv.includes(UPDATE_SURVIVAL_ARG);
    return hasArg && (hasUserDataDirArg(argv) || readUpdateSurvivalRoot(env) !== null) ? phase : null;
}

/** Pinned mode: the launch names its profile with `--user-data-dir=`. */
export function hasUserDataDirArg(argv: readonly string[]): boolean {
    return argv.some(a => typeof a === 'string' && a.startsWith('--user-data-dir='));
}

/** The default-path mode's scratch root: an absolute path, or null. */
export function readUpdateSurvivalRoot(env: Record<string, string | undefined>): string | null {
    const v = env[UPDATE_SURVIVAL_ROOT_ENV];
    if (typeof v !== 'string' || v.length < 2 || v.length > 1024 || v.includes('\0')) return null;
    return nodePath.isAbsolute(v) ? nodePath.resolve(v) : null;
}

/** Is `p` the root itself or below it (no `..` escapes, either separator)? */
export function isInsideRoot(p: string, root: string): boolean {
    const rel = nodePath.relative(nodePath.resolve(root), nodePath.resolve(p));
    return rel === '' || (!rel.startsWith('..') && !nodePath.isAbsolute(rel));
}

/** The gate's probe value, or null when absent or not a plain token. */
export function readUpdateSurvivalProbe(env: Record<string, string | undefined>): string | null {
    const v = env[UPDATE_SURVIVAL_PROBE_ENV];
    return typeof v === 'string' && PROBE_RE.test(v) ? v : null;
}

/** The slice of SecureStore the report reads (and, when seeding, writes). */
export interface SurvivalStoreView {
    status(): 'uninitialized' | 'ok' | 'locked';
    corruptionInfo(): { backupFileName: string } | null;
    keyProtection(): { level: string };
    entryCount(): number;
    keys(): string[];
    get(key: string): string | null;
    set(key: string, value: string): void;
    whenDurable(): Promise<void>;
}

/**
 * match       the entry exists and decrypts to the expected value
 * missing     no entry under that name
 * mismatch    decrypts, but to something else
 * unreadable  the entry exists but does not decrypt (or the store threw)
 * not-checked the store is not open, so nothing can be read
 */
export type ValueCheck = 'match' | 'missing' | 'mismatch' | 'unreadable' | 'not-checked';
export type ProbeOutcome = ValueCheck | 'written' | 'write-failed' | 'not-requested';

export interface UpdateSurvivalReport {
    protocol: typeof UPDATE_SURVIVAL_PROTOCOL;
    phase: UpdateSurvivalPhase;
    appVersion: string;
    electronVersion: string;
    platform: string;
    userDataDir: string;
    /** app.getName() at report time (the name the default profile path derives from). */
    appName: string;
    /** 'pinned' (--user-data-dir) or 'default' (resolved like a real install, under the gate's root). */
    profileMode: 'pinned' | 'default';
    /** Default-path mode: the resolved profile was outside the gate's root, so nothing was written. */
    outsideRoot: boolean;
    /** Did secureStore.initialize() resolve, or throw (then status stays 'uninitialized')? */
    storeInit: 'resolved' | 'rejected';
    initError: string | null;
    status: 'uninitialized' | 'ok' | 'locked';
    /** secure-store.json was unparseable and moved aside this launch (corruptionInfo()). */
    corrupt: boolean;
    keyProtection: string;
    entryCount: number;
    canary: ValueCheck;
    probe: ProbeOutcome;
    /** The app page finished loading before the report (false = reported on the timeout). */
    windowLoaded: boolean;
    elapsedMs: number;
}

export function checkStoredValue(store: SurvivalStoreView, key: string, expected: string): ValueCheck {
    if (store.status() !== 'ok') return 'not-checked';
    let present: boolean;
    try { present = store.keys().includes(key); } catch { return 'unreadable'; }
    if (!present) return 'missing';
    let value: string | null;
    try { value = store.get(key); } catch { return 'unreadable'; }
    // get() returns null for an entry that is there but does not decrypt.
    if (value === null) return 'unreadable';
    return value === expected ? 'match' : 'mismatch';
}

function oneLine(e: unknown): string {
    const msg = e instanceof Error ? `${e.name}: ${e.message}` : String(e);
    return msg.replace(/\s+/g, ' ').slice(0, 300);
}

/** Never throws: every failure becomes a field of the report. */
export async function buildUpdateSurvivalReport(input: {
    phase: UpdateSurvivalPhase;
    probe: string | null;
    store: SurvivalStoreView;
    storeInit: { ok: true } | { ok: false; error: unknown };
    windowLoaded: boolean;
    meta: { appVersion: string; electronVersion: string; platform: string; userDataDir: string; appName: string };
    profileMode: 'pinned' | 'default';
    /** True = the profile is outside the gate's root: report, but never write to it. */
    outsideRoot: boolean;
    elapsedMs: () => number;
}): Promise<UpdateSurvivalReport> {
    const { store, phase, probe } = input;
    const safe = <T>(fn: () => T, fallback: T): T => { try { return fn(); } catch { return fallback; } };

    let probeOutcome: ProbeOutcome = 'not-requested';
    if (probe !== null && phase === 'seed' && input.outsideRoot) {
        probeOutcome = 'write-failed';
    } else if (probe !== null && phase === 'seed') {
        if (safe(() => store.status(), 'uninitialized') !== 'ok') {
            probeOutcome = 'write-failed';
        } else {
            try {
                store.set(UPDATE_SURVIVAL_PROBE_KEY, probe);
                await store.whenDurable();
                probeOutcome = checkStoredValue(store, UPDATE_SURVIVAL_PROBE_KEY, probe) === 'match' ? 'written' : 'write-failed';
            } catch {
                probeOutcome = 'write-failed';
            }
        }
    } else if (probe !== null) {
        probeOutcome = safe(() => checkStoredValue(store, UPDATE_SURVIVAL_PROBE_KEY, probe), 'unreadable' as ValueCheck);
    }

    return {
        protocol: UPDATE_SURVIVAL_PROTOCOL,
        phase,
        ...input.meta,
        profileMode: input.profileMode,
        outsideRoot: input.outsideRoot,
        storeInit: input.storeInit.ok ? 'resolved' : 'rejected',
        initError: input.storeInit.ok ? null : oneLine(input.storeInit.error),
        status: safe(() => store.status(), 'uninitialized'),
        corrupt: safe(() => store.corruptionInfo() !== null, false),
        keyProtection: safe(() => String(store.keyProtection().level), 'unknown'),
        entryCount: safe(() => store.entryCount(), -1),
        canary: safe(() => checkStoredValue(store, SECURE_STORE_CANARY_KEY, SECURE_STORE_CANARY_VALUE), 'unreadable' as ValueCheck),
        probe: probeOutcome,
        windowLoaded: input.windowLoaded,
        elapsedMs: input.elapsedMs(),
    };
}

/** Atomic write: the harness may poll the directory at any moment. */
function writeAtomic(file: string, data: string): void {
    const tmp = `${file}.tmp`;
    nodeFs.mkdirSync(nodePath.dirname(file), { recursive: true });
    nodeFs.writeFileSync(tmp, data);
    nodeFs.renameSync(tmp, file);
}

const sleep = (ms: number) => new Promise<void>(r => setTimeout(r, ms));

export interface UpdateSurvivalHook {
    /** Call once, right where main.ts starts secureStore.initialize(). */
    attach(store: SurvivalStoreView, storeReady: Promise<unknown>): void;
}

/**
 * Survival mode only (the caller checks decideUpdateSurvivalMode). Install at
 * module load, before any window exists, so the page load is seen.
 */
export function installUpdateSurvivalHook(
    app: App,
    phase: UpdateSurvivalPhase,
    probe: string | null,
    root: string | null,
    pinned: boolean,
): UpdateSurvivalHook {
    // NOTHING here may resolve a path (app.getPath): this runs at module load,
    // before app.setName(), and resolving the profile that early is exactly the
    // bug class the default-path mode exists to catch.
    const t0 = Date.now();
    let markLoaded: () => void = () => {};
    const pageLoaded = new Promise<void>(r => { markLoaded = r; });
    app.on('web-contents-created', (_event, wc: WebContents) => {
        if (wc.getType() !== 'window') return;
        // The app page is served over http(s) from loopback; the installer splash is file:/data:.
        wc.on('did-finish-load', () => { if (/^https?:/i.test(wc.getURL())) markLoaded(); });
    });
    let attached = false;
    return {
        attach(store, storeReady) {
            if (attached) return;
            attached = true;
            void (async () => {
                const storeInit = await storeReady.then(
                    () => ({ ok: true as const }),
                    (error: unknown) => ({ ok: false as const, error }),
                );
                const windowLoaded = await Promise.race([
                    pageLoaded.then(() => true),
                    sleep(UPDATE_SURVIVAL_WINDOW_WAIT_MS).then(() => false),
                ]);
                await sleep(UPDATE_SURVIVAL_SETTLE_MS);
                let userDataDir = '';
                try { userDataDir = app.getPath('userData'); } catch { /* reported empty */ }
                const profileMode = pinned ? 'pinned' as const : 'default' as const;
                const outsideRoot = !pinned && (root === null || !userDataDir || !isInsideRoot(userDataDir, root));
                const report = await buildUpdateSurvivalReport({
                    phase, probe, store, storeInit, windowLoaded, profileMode, outsideRoot,
                    meta: {
                        appVersion: app.getVersion(),
                        electronVersion: process.versions.electron ?? 'unknown',
                        platform: process.platform,
                        userDataDir,
                        appName: (() => { try { return app.getName(); } catch { return ''; } })(),
                    },
                    elapsedMs: () => Date.now() - t0,
                });
                // Pinned: into the profile the gate made. Default-path: into the gate's root (the
                // profile's location is the thing under test, so the gate cannot know it up front).
                const reportDir = pinned ? userDataDir : root;
                try {
                    if (!reportDir) throw new Error('no report directory');
                    writeAtomic(nodePath.join(reportDir, UPDATE_SURVIVAL_REPORT_FILENAME), JSON.stringify(report));
                    console.log(`[update-survival] ${phase}: status=${report.status} canary=${report.canary} probe=${report.probe}`);
                } catch (e) {
                    console.error('[update-survival] could not write the report:', e);
                }
                // The normal quit path: before-quit flushes the store, Chromium writes Local State.
                app.quit();
            })().catch((e) => {
                console.error('[update-survival] hook failed:', e);
                app.quit();
            });
        },
    };
}
