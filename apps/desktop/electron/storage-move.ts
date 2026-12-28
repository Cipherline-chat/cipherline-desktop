/**
 * The storage move engine: copy → verify → marker → switch the pointer → clean
 * up the old copy. Runs only inside the storage shell (electron/storage-shell.ts),
 * so the app — and Chromium's handles on the profile — are NOT running while
 * the files are copied. Design and failure table: docs/plans/desktop-storage-location.md §4.
 *
 * Crash safety comes from ordering, not from cleverness:
 *   - the old copy is never modified before the switch;
 *   - the switch is one atomic pointer write (or delete, when moving back to the default folder);
 *   - the old copy is deleted only after the pointer names a verified copy.
 *
 * No `electron` import (storage-move.test.ts drives it against real temp folders).
 */
import * as nodeFs from 'fs';
import * as nodePath from 'path';
import * as nodeCrypto from 'crypto';
import {
    type MoveJournal, type FsLike, type StoragePointer,
    isBootstrapEntry, isSafetyCopy, isSkippedProfileEntry, readMarker, readPointer, writeJournal, clearJournal,
    writeMarker, writePointer, clearPointer, STORE_SUBDIR, SET_ASIDE_PREFIX,
} from './storage-location';

const fsp = nodeFs.promises;
const CHUNK = 1024 * 1024;

export type MoveStage = 'waiting' | 'preparing' | 'copying' | 'verifying' | 'switching' | 'cleaning';

export interface MoveProgress {
    stage: MoveStage;
    /** Bytes done in the copy + verify passes together. */
    done: number;
    /** 2 × the bytes to move (copy pass + verify pass); 0 before the scan. */
    total: number;
    files: number;
}

export type MoveErrorCode =
    | 'app-still-running'
    | 'source-missing'
    | 'target-not-empty'
    | 'no-space'
    | 'copy-failed'
    | 'verify-failed'
    | 'switch-failed'
    | 'cancelled';

export class MoveError extends Error {
    constructor(readonly code: MoveErrorCode, readonly detail = '') {
        super(detail ? `${code}: ${detail}` : code);
        this.name = 'MoveError';
    }
}

export interface MoveEnv {
    bootstrapDir: string;
    fs?: FsLike;
    isPidAlive?: (pid: number) => boolean;
    sleep?: (ms: number) => Promise<void>;
    now?: () => number;
    /** Free bytes at a path, or null when it cannot be told. */
    freeBytes?: (dir: string) => Promise<number | null>;
    /** How long to wait for the old app process to exit. */
    pidWaitMs?: number;
    /** Test hook: called before each file is copied (throw to simulate a failure). */
    beforeCopyFile?: (rel: string) => void | Promise<void>;
    /** Test hook: called after the copy pass, before the verify pass. */
    afterCopy?: () => void | Promise<void>;
}

export interface MoveResult {
    /** Old copy we could not fully delete (the user is told; it is never used again). */
    leftover: string | null;
}

interface Entry { rel: string; dir: boolean; size: number }

export function isPidAliveDefault(pid: number): boolean {
    if (!Number.isInteger(pid) || pid <= 0 || pid === process.pid) return false;
    try {
        process.kill(pid, 0);
        return true;
    } catch (e) {
        return (e as NodeJS.ErrnoException)?.code === 'EPERM';
    }
}

async function freeBytesDefault(dir: string): Promise<number | null> {
    try {
        const s = await fsp.statfs(dir);
        return Number(s.bavail) * Number(s.bsize);
    } catch {
        return null;
    }
}

/** Has the pointer already been switched to the journal's target? (The pointer is the commit point.) */
export function isSwitched(journal: MoveJournal, pointer: StoragePointer | null): boolean {
    if (journal.toDefault) return pointer === null;
    return pointer !== null && pointer.path === journal.to && pointer.storeId === journal.storeId;
}

function sameDir(a: string, b: string): boolean {
    return nodePath.resolve(a) === nodePath.resolve(b);
}

/** Top-level names of a profile folder that a move carries over. */
async function movableTopLevel(dir: string): Promise<string[]> {
    const names = await fsp.readdir(dir);
    return names.filter(n => !isSkippedProfileEntry(n));
}

async function scan(root: string): Promise<Entry[]> {
    const out: Entry[] = [];
    const walk = async (rel: string, names: string[]) => {
        for (const name of names) {
            const r = rel ? nodePath.join(rel, name) : name;
            if (isSafetyCopy(r)) continue;
            const st = await fsp.lstat(nodePath.join(root, r));
            // Symlinks and sockets are Chromium's live singletons: never carried over.
            if (st.isSymbolicLink()) continue;
            if (st.isDirectory()) {
                out.push({ rel: r, dir: true, size: 0 });
                await walk(r, await fsp.readdir(nodePath.join(root, r)));
            } else if (st.isFile()) {
                out.push({ rel: r, dir: false, size: st.size });
            }
        }
    };
    await walk('', await movableTopLevel(root));
    return out;
}

async function hashFile(file: string, onBytes: (n: number) => void, signal?: AbortSignal): Promise<{ hash: string; size: number }> {
    const h = nodeCrypto.createHash('sha256');
    const fh = await fsp.open(file, 'r');
    let size = 0;
    try {
        const buf = Buffer.allocUnsafe(CHUNK);
        for (;;) {
            if (signal?.aborted) throw new MoveError('cancelled');
            const { bytesRead } = await fh.read(buf, 0, CHUNK, null);
            if (bytesRead === 0) break;
            h.update(buf.subarray(0, bytesRead));
            size += bytesRead;
            onBytes(bytesRead);
        }
    } finally {
        await fh.close();
    }
    return { hash: h.digest('hex'), size };
}

async function copyFileHashed(src: string, dst: string, onBytes: (n: number) => void, signal?: AbortSignal): Promise<{ hash: string; size: number }> {
    const h = nodeCrypto.createHash('sha256');
    const input = await fsp.open(src, 'r');
    let size = 0;
    try {
        const output = await fsp.open(dst, 'w', 0o600);
        try {
            const buf = Buffer.allocUnsafe(CHUNK);
            for (;;) {
                if (signal?.aborted) throw new MoveError('cancelled');
                const { bytesRead } = await input.read(buf, 0, CHUNK, null);
                if (bytesRead === 0) break;
                const chunk = buf.subarray(0, bytesRead);
                h.update(chunk);
                let off = 0;
                while (off < bytesRead) {
                    const { bytesWritten } = await output.write(chunk, off, bytesRead - off);
                    off += bytesWritten;
                }
                size += bytesRead;
                onBytes(bytesRead);
            }
            await output.sync();
        } finally {
            await output.close();
        }
    } finally {
        await input.close();
    }
    return { hash: h.digest('hex'), size };
}

/** Remove the movable (non-bootstrap) entries of the bootstrap folder. Returns names that could not be removed. */
async function clearBootstrapProfile(bootstrapDir: string): Promise<string[]> {
    const failed: string[] = [];
    for (const name of await fsp.readdir(bootstrapDir)) {
        if (isBootstrapEntry(name)) continue;
        try {
            await fsp.rm(nodePath.join(bootstrapDir, name), { recursive: true, force: true, maxRetries: 3 });
        } catch {
            failed.push(name);
        }
    }
    return failed;
}

/** Move every non-bootstrap entry of the bootstrap folder into a fresh set-aside folder. Never deletes. */
export async function setAsideBootstrapProfile(bootstrapDir: string, now: () => number = Date.now): Promise<string | null> {
    const names = (await fsp.readdir(bootstrapDir)).filter(n => !isBootstrapEntry(n));
    if (names.length === 0) return null;
    const aside = nodePath.join(bootstrapDir, `${SET_ASIDE_PREFIX}${new Date(now()).toISOString().replace(/[:.]/g, '-')}`);
    await fsp.mkdir(aside, { recursive: true, mode: 0o700 });
    for (const n of names) await fsp.rename(nodePath.join(bootstrapDir, n), nodePath.join(aside, n));
    return aside;
}

/**
 * Delete a chosen-location store folder, but only if it is unmistakably ours:
 * named `Cipherline` and holding a store marker. Anything else is reported as
 * a leftover rather than deleted.
 */
async function removeOwnStoreDir(fs: FsLike, dir: string): Promise<boolean> {
    if (nodePath.basename(dir) !== STORE_SUBDIR) return false;
    let marker = null;
    try { marker = readMarker(fs, dir); } catch { marker = null; }
    if (!marker) return false;
    try {
        await fsp.rm(dir, { recursive: true, force: true, maxRetries: 3 });
        return true;
    } catch {
        return false;
    }
}

/** Remove a partial copy in a chosen-location target (no marker yet, so it is identified by its journal). */
async function removePartialTarget(journal: MoveJournal, bootstrapDir: string): Promise<void> {
    if (journal.toDefault) {
        await clearBootstrapProfile(bootstrapDir);
        return;
    }
    if (nodePath.basename(journal.to) !== STORE_SUBDIR) return;
    await fsp.rm(journal.to, { recursive: true, force: true, maxRetries: 3 });
}

async function cleanupOld(journal: MoveJournal, env: Required<Pick<MoveEnv, 'bootstrapDir' | 'fs'>>): Promise<string | null> {
    if (sameDir(journal.from, env.bootstrapDir)) {
        const failed = await clearBootstrapProfile(env.bootstrapDir);
        return failed.length ? env.bootstrapDir : null;
    }
    try { await fsp.access(journal.from); } catch { return null; } // already gone
    return (await removeOwnStoreDir(env.fs, journal.from)) ? null : journal.from;
}

/**
 * Run (or resume) the move a journal describes. Throws MoveError; the caller
 * then offers "try again" or `rollbackMove`. On success the journal is gone
 * and the pointer names the new location.
 */
export async function runMove(
    journal: MoveJournal,
    env: MoveEnv,
    onProgress: (p: MoveProgress) => void = () => {},
    signal?: AbortSignal,
): Promise<MoveResult> {
    const fs = env.fs ?? nodeFs;
    const boot = env.bootstrapDir;
    const sleep = env.sleep ?? ((ms: number) => new Promise<void>(r => setTimeout(r, ms)));
    const alive = env.isPidAlive ?? isPidAliveDefault;
    const now = env.now ?? Date.now;
    const freeBytes = env.freeBytes ?? freeBytesDefault;
    let j: MoveJournal = { ...journal };
    const progress = { stage: 'waiting' as MoveStage, done: 0, total: 0, files: 0 };
    const emit = (patch: Partial<MoveProgress>) => { Object.assign(progress, patch); onProgress({ ...progress }); };

    // Already committed (a crash after the switch): only the cleanup is left.
    if (isSwitched(j, readPointer(fs, boot))) {
        emit({ stage: 'cleaning' });
        const leftover = await cleanupOld(j, { bootstrapDir: boot, fs });
        clearJournal(fs, boot);
        return { leftover };
    }

    // 1. The old app process must be gone: its Chromium still has the profile open.
    emit({ stage: 'waiting' });
    const deadline = now() + (env.pidWaitMs ?? 60_000);
    while (alive(j.pid)) {
        if (signal?.aborted) throw new MoveError('cancelled');
        if (now() > deadline) throw new MoveError('app-still-running');
        await sleep(250);
    }

    // 2. The source must be there. (A relocated source must still hold its marker.)
    emit({ stage: 'preparing' });
    try {
        const st = await fsp.stat(j.from);
        if (!st.isDirectory()) throw new Error('not a directory');
        if (!sameDir(j.from, boot) && !readMarker(fs, j.from)) throw new Error('no marker');
    } catch (e) {
        throw new MoveError('source-missing', (e as Error).message);
    }

    // 3. Prepare the target. A first run requires it empty (or sets stale default-folder
    //    leftovers aside); a resumed run removes its own partial copy.
    const resumed = j.phase !== 'pending';
    try {
        if (j.toDefault) {
            if (resumed) await clearBootstrapProfile(boot);
            else await setAsideBootstrapProfile(boot, now);
        } else if (resumed) {
            await removePartialTarget(j, boot);
        } else {
            let names: string[] = [];
            try { names = await fsp.readdir(j.to); } catch { names = []; }
            if (names.length > 0) throw new MoveError('target-not-empty', j.to);
        }
        await fsp.mkdir(j.to, { recursive: true, mode: 0o700 });
    } catch (e) {
        if (e instanceof MoveError) throw e;
        throw new MoveError('copy-failed', (e as Error).message);
    }

    // 4. Scan and space check.
    let entries: Entry[];
    try {
        entries = await scan(j.from);
    } catch (e) {
        throw new MoveError('source-missing', (e as Error).message);
    }
    const bytes = entries.reduce((s, e) => s + e.size, 0);
    const free = await freeBytes(j.to);
    if (free !== null && free < bytes * 1.05 + 64 * 1024 * 1024) {
        throw new MoveError('no-space', `${bytes} needed, ${free} free`);
    }
    emit({ stage: 'copying', total: bytes * 2, files: entries.filter(e => !e.dir).length });

    j = { ...j, phase: 'copying' };
    writeJournal(fs, boot, j);

    // 5. Copy (hashing as we go, fsync per file).
    const hashes = new Map<string, string>();
    const tick = (n: number) => { progress.done += n; onProgress({ ...progress }); };
    try {
        for (const e of entries) {
            const dst = nodePath.join(j.to, e.rel);
            if (e.dir) { await fsp.mkdir(dst, { recursive: true, mode: 0o700 }); continue; }
            await env.beforeCopyFile?.(e.rel);
            await fsp.mkdir(nodePath.dirname(dst), { recursive: true, mode: 0o700 });
            const r = await copyFileHashed(nodePath.join(j.from, e.rel), dst, tick, signal);
            hashes.set(e.rel, r.hash);
        }
        await env.afterCopy?.();
    } catch (e) {
        if (e instanceof MoveError) throw e;
        throw new MoveError('copy-failed', (e as Error).message);
    }

    // 6. Verify: re-read every file from the target.
    emit({ stage: 'verifying' });
    try {
        for (const e of entries) {
            if (e.dir) continue;
            const r = await hashFile(nodePath.join(j.to, e.rel), tick, signal);
            if (r.hash !== hashes.get(e.rel)) throw new MoveError('verify-failed', e.rel);
        }
    } catch (e) {
        if (e instanceof MoveError) throw e;
        throw new MoveError('verify-failed', (e as Error).message);
    }
    j = { ...j, phase: 'verified' };
    writeJournal(fs, boot, j);

    // 7. Marker, then the switch (the commit point).
    emit({ stage: 'switching' });
    if (signal?.aborted) throw new MoveError('cancelled');
    try {
        if (j.toDefault) {
            clearPointer(fs, boot);
        } else {
            writeMarker(fs, j.to, j.storeId);
            writePointer(fs, boot, { path: j.to, storeId: j.storeId });
        }
    } catch (e) {
        throw new MoveError('switch-failed', (e as Error).message);
    }
    j = { ...j, phase: 'switched' };
    try { writeJournal(fs, boot, j); } catch { /* the pointer already says switched (isSwitched) */ }

    // 8. Delete the old copy. A failure leaves a harmless leftover; it is never used again.
    emit({ stage: 'cleaning' });
    let leftover: string | null = null;
    try { leftover = await cleanupOld(j, { bootstrapDir: boot, fs }); } catch { leftover = j.from; }
    clearJournal(fs, boot);
    return { leftover };
}

/**
 * Abandon a move that has not been switched: remove the partial target and the
 * journal. The old copy was never modified, so the app boots from it as before.
 * Refuses (returns false) once the pointer has been switched.
 */
export async function rollbackMove(journal: MoveJournal, env: Pick<MoveEnv, 'bootstrapDir' | 'fs'>): Promise<boolean> {
    const fs = env.fs ?? nodeFs;
    if (isSwitched(journal, readPointer(fs, env.bootstrapDir))) return false;
    try { await removePartialTarget(journal, env.bootstrapDir); } catch { /* a leftover partial is harmless: no marker */ }
    clearJournal(fs, env.bootstrapDir);
    return true;
}

/** Find the store folder a user picked: the folder itself, or its `Cipherline` subfolder, if it holds a marker. */
export function locateStoreDir(fs: FsLike, picked: string): { dir: string; storeId: string } | null {
    for (const dir of [picked, nodePath.join(picked, STORE_SUBDIR)]) {
        let m = null;
        try { m = readMarker(fs, dir); } catch { m = null; }
        if (m) return { dir, storeId: m.storeId };
    }
    return null;
}


/**
 * Find data to restore from: a marked store folder, or (a copy of the default
 * folder someone made by hand) a folder that holds the master key file and the
 * vault. `storeId: null` = no marker yet. Checks the folder and its
 * `Cipherline` subfolder.
 */
export function locateExistingStore(fs: FsLike, picked: string): { dir: string; storeId: string | null } | null {
    const marked = locateStoreDir(fs, picked);
    if (marked) return marked;
    for (const dir of [picked, nodePath.join(picked, STORE_SUBDIR)]) {
        if (fs.existsSync(nodePath.join(dir, 'store.key')) && fs.existsSync(nodePath.join(dir, 'secure-store.json'))) {
            return { dir, storeId: null };
        }
    }
    return null;
}

/** Bytes and files a move of `dir` would carry (same filter as the move itself). */
export async function measureStore(dir: string): Promise<{ bytes: number; files: number }> {
    const entries = await scan(dir);
    let bytes = 0;
    let files = 0;
    for (const e of entries) if (!e.dir) { bytes += e.size; files++; }
    return { bytes, files };
}

export { freeBytesDefault as freeBytesAt };
