/**
 * Electron → Cipherline Next hand-over, Electron's half (Windows only).
 *
 * The move is delivered as an ordinary update: the feed offers the signed Next
 * installer (`cipherline-next-<ver>-setup.exe`), and electron-updater downloads
 * it and checks its sha512 and Authenticode publisher like any other update.
 * When `update-downloaded` names a Next installer, main does NOT let it install
 * on quit (that would start Next on an empty profile). Instead, once the user
 * is not in a call or share:
 *
 *   1. the page flushes and hands over its sealed `kv_enc` rows (src/utils/kvHandover.ts);
 *   2. the windows are destroyed, so the page cannot write after that point;
 *   3. the vault gets its last flush, and is then hashed;
 *   4. `next-handover.json` is written atomically next to it;
 *   5. the verified installer runs with `/S /R` (silent, then launches Next);
 *   6. the app exits with app.exit(), which skips the quit handlers, so nothing
 *      writes the vault after it was hashed.
 *
 * Steps 3–6 run synchronously, so no other main-process task can interleave.
 * Next adopts the export (apps/desktop-host/src/handover.rs). It refuses a
 * vault whose hash differs from the export, and uninstalls Electron only after
 * the page restore succeeds. Electron's profile is never modified, so it stays
 * a full rollback.
 *
 * Nothing here decrypts anything: rows and vault entries are moved as ciphertext.
 */
import { createHash } from 'node:crypto';

export const EXPORT_FILE = 'next-handover.json';
export const ATTEMPTS_FILE = 'next-handover-attempts.json';
/** After this many hand-overs that Next never adopted, stop trying (the next feed decides). */
export const MAX_ATTEMPTS = 3;
/** `cipherline-next-<MAJOR.MINOR.PATCH>[-<build>]-setup.exe` (apps/desktop-host/tools/next-version.mjs). */
const NEXT_INSTALLER_RE = /^cipherline-next-\d+\.\d+\.\d+(?:-\d+)?-setup\.exe$/;

export interface HandoverRow { k: string; o: string | null; b: string }

/** Does this electron-updater `UpdateInfo` deliver Next (rather than an Electron build)? */
export function isNextHandoverUpdate(info: unknown, platform: string): boolean {
    if (platform !== 'win32' || !info || typeof info !== 'object') return false;
    const i = info as { path?: unknown; files?: unknown };
    const files = Array.isArray(i.files) ? i.files : [];
    const urls = [i.path, ...files.map((f) => (f && typeof f === 'object' ? (f as { url?: unknown }).url : undefined))]
        .filter((u): u is string => typeof u === 'string');
    // EVERY url must be a Next installer: a mixed feed is malformed, so not a hand-over.
    return urls.length > 0 && urls.every((u) => NEXT_INSTALLER_RE.test(u));
}

const isRow = (r: unknown): r is HandoverRow => {
    const x = r as HandoverRow;
    return !!x && typeof x.k === 'string' && x.k.length > 0 && x.k.length <= 512
        && (x.o === null || (typeof x.o === 'string' && x.o.length > 0 && x.o.length <= 128))
        && typeof x.b === 'string' && x.b.length > 0 && /^[A-Za-z0-9+/]+={0,2}$/.test(x.b);
};

/** Validates the page's rows. Anything malformed rejects the whole set, never a partial export. */
export function validateRows(v: unknown): HandoverRow[] | null {
    if (!Array.isArray(v) || v.length > 20_000) return null;
    const seen = new Set<string>();
    for (const r of v) {
        if (!isRow(r) || seen.has(r.k)) return null;
        seen.add(r.k);
    }
    return v as HandoverRow[];
}

/** The export file body. Exactly what Next's `handover::parse_export` accepts. */
export function buildExport(rows: HandoverRow[], vault: Buffer | null, now: number): string {
    return JSON.stringify({
        v: 1,
        createdAt: now,
        vaultSha256: vault ? createHash('sha256').update(vault).digest('hex') : null,
        rows: rows.map((r) => ({ k: r.k, o: r.o, b: r.b })),
    });
}

/**
 * Electron only writes the export as the last thing before it exits, so one that is
 * still there when Electron starts is left over (the installer never ran, or the user
 * reopened Electron before Next took over). Its rows are then older than what this run
 * will write, and adopting them later would roll the user's history and settings back.
 * So it goes at startup; the next attempt writes a fresh one.
 */
export function clearLeftoverExport(deps: { exists(): boolean; remove(): void; log(msg: string): void }): boolean {
    let present = false;
    try { present = deps.exists(); } catch { return false; }
    if (!present) return false;
    try {
        deps.remove();
        deps.log('next-handover: removed a leftover export from an earlier attempt');
        return true;
    } catch (e) {
        deps.log(`next-handover: could not remove a leftover export (${e instanceof Error ? e.message : String(e)})`);
        return false;
    }
}

/**
 * The update feed file this build reads. On Windows a build that can move to Next reads
 * `<channel>-next.yml` (always a signed copy of the Electron build, never Next), or
 * `<channel>-move.yml` when THIS install is in the move cohort (nextMoveCohort.ts: an
 * allowlist of ids and/or a staged percentage, decided from the server's client-status).
 * Only `-move.yml` ever names the Next installer, so rolling the cohort back to nobody
 * (server config) stops every further move at once, with no feed surgery. Older Electron
 * builds, which would install Next with NO export (an empty profile), keep reading
 * `<channel>.yml`, so they first update to a build that can hand over. macOS and Linux
 * are not moved (Windows only).
 */
export function feedChannelFor(channel: 'latest' | 'staging', platform: string, inMoveCohort = false): string {
    if (platform !== 'win32') return channel;
    return inMoveCohort ? `${channel}-move` : `${channel}-next`;
}

/** The release channel behind a feed channel (`latest-next` / `latest-move` → `latest`). */
export function releaseChannelOf(feedChannel: string | null | undefined): 'latest' | 'staging' {
    return typeof feedChannel === 'string' && feedChannel.startsWith('staging') ? 'staging' : 'latest';
}

export function readAttempts(raw: string | null): number {
    try {
        const n = (JSON.parse(raw ?? '') as { n?: unknown }).n;
        return typeof n === 'number' && Number.isInteger(n) && n >= 0 ? n : 0;
    } catch { return 0; }
}

export interface HandoverDeps {
    /** True while a call / share / camera is live: never cut those. */
    isBusy(): boolean;
    /** Ask the page to flush and return its sealed rows (IPC with a timeout). */
    collectRows(): Promise<unknown>;
    destroyWindows(): void;
    flushVaultSync(): void;
    readVaultSync(): Buffer | null;
    readAttemptsSync(): string | null;
    writeAttemptsSync(body: string): void;
    writeExportSync(body: string): void;
    removeExportSync(): void;
    spawnInstaller(file: string, args: string[]): void;
    exit(): void;
    now(): number;
    log(msg: string): void;
}

export type HandoverResult = 'busy' | 'gave_up' | 'no_rows' | 'started' | 'failed';

/**
 * One attempt. 'busy' / 'no_rows' / 'failed' leave Electron running normally
 * (the caller retries later). 'started' never returns in practice: the app exits.
 */
export async function runHandover(installer: string, deps: HandoverDeps): Promise<HandoverResult> {
    if (deps.isBusy()) return 'busy';
    const attempts = readAttempts(deps.readAttemptsSync());
    if (attempts >= MAX_ATTEMPTS) {
        deps.log(`next-handover: ${attempts} earlier attempts were never adopted; not trying again`);
        return 'gave_up';
    }
    let rows: HandoverRow[] | null;
    try {
        rows = validateRows(await deps.collectRows());
    } catch (e) {
        deps.log(`next-handover: page did not hand over its rows (${e instanceof Error ? e.message : String(e)})`);
        return 'no_rows';
    }
    if (!rows) { deps.log('next-handover: page rows malformed'); return 'no_rows'; }
    // The page may have become busy while we waited on it.
    if (deps.isBusy()) return 'busy';
    // ── point of no return: synchronous from here ──
    try {
        deps.destroyWindows();
        deps.flushVaultSync();
        const body = buildExport(rows, deps.readVaultSync(), deps.now());
        deps.writeAttemptsSync(JSON.stringify({ n: attempts + 1, at: deps.now() }));
        deps.writeExportSync(body);
        deps.spawnInstaller(installer, ['/S', '/R']);
    } catch (e) {
        // Never leave an export behind for an installer that did not start.
        try { deps.removeExportSync(); } catch { /* best effort */ }
        deps.log(`next-handover: failed (${e instanceof Error ? e.message : String(e)}); restarting normally`);
        return 'failed';
    }
    deps.log(`next-handover: export written (${rows.length} rows), Next installer started`);
    deps.exit();
    return 'started';
}
