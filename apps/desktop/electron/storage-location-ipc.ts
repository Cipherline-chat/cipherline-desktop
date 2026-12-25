/**
 * Settings → Storage → "Where your data is kept": the main-process side.
 * Design: docs/plans/desktop-storage-location.md.
 *
 * The renderer never sends a path. A folder comes from a main-process dialog;
 * the preflight result carries a one-time token, and `start-move` accepts only
 * that token. Starting a move writes the journal and relaunches: the copy runs
 * in the storage shell (electron/storage-shell.ts), with the app closed.
 *
 * Also runs the reachability monitor while the data is in a chosen folder.
 *
 * Electron objects are injected (main.ts wires them), so this file has no
 * `electron` import and the decisions are unit-tested (storage-location-ipc.test.ts).
 */
import * as nodeFs from 'fs';
import * as nodePath from 'path';
import * as nodeCrypto from 'crypto';
import {
    STORE_SUBDIR, newStoreId, targetPathProblem, writeJournal, readJournal, clearJournal, type TargetProblem, type MoveJournal, type FsLike,
    writePointer, clearPointer, writeMarker, normForCompare, isInsideOrEqual,
} from './storage-location';
import { measureStore, freeBytesAt, locateExistingStore } from './storage-move';
import { classifyLocation, measureWriteSpeed, SLOW_WRITE_MBPS, type LocationKind } from './storage-network';
import { checkStoreAsync } from './storage-probe';
import type { StoreCheck } from './storage-location';

export type KeyProtectionLevel = 'os_keystore' | 'obfuscated' | 'plaintext' | 'unknown';

export type PreflightProblem = TargetProblem | 'not-empty' | 'not-writable' | 'no-space' | 'weak-key-network' | 'already-default';

export interface StoragePreflight {
    /** Present only when the move may start. Single use. */
    token: string | null;
    /** The folder the user picked (null for "back to default"). */
    picked: string | null;
    /** The folder the data would live in. */
    target: string;
    toDefault: boolean;
    problem: PreflightProblem | null;
    kind: LocationKind;
    fsType: string | null;
    writeMBps: number | null;
    slow: boolean;
    neededBytes: number;
    freeBytes: number | null;
    keyProtection: KeyProtectionLevel;
}

export interface StorageLocationInfo {
    current: string;
    defaultDir: string;
    isDefault: boolean;
    kind: LocationKind;
    fsType: string | null;
    reachable: boolean;
    keyProtection: KeyProtectionLevel;
    /** Bytes a move would carry right now (null until measured). */
    sizeBytes: number | null;
}

export interface StorageStatusEvent { reachable: boolean; check: StoreCheck }

export interface StorageIpcDeps {
    handle: (channel: string, fn: (...args: unknown[]) => unknown) => void;
    bootstrapDir: string;
    /** Where the data is now (app.getPath('userData') after storage-boot). */
    currentDir: string;
    /** Set when the data is in a chosen folder (the marker id to monitor). */
    relocatedStoreId: string | null;
    platform: NodeJS.Platform;
    pickFolder: () => Promise<string | null>;
    /** Picker for a folder that already holds Cipherline data (no "new folder" button). */
    pickExistingFolder: () => Promise<string | null>;
    keyProtection: () => KeyProtectionLevel;
    /** Flush main-process stores, then relaunch the app (the shell takes over). */
    relaunch: () => void;
    send: (channel: string, payload: unknown) => void;
    fs?: FsLike;
    classify?: typeof classifyLocation;
    writeSpeed?: typeof measureWriteSpeed;
    freeBytes?: (dir: string) => Promise<number | null>;
    measure?: (dir: string) => Promise<{ bytes: number }>;
    check?: (dir: string, storeId: string, timeoutMs: number) => Promise<StoreCheck>;
    pid?: number;
    now?: () => number;
}

export interface StorageAttachPreflight {
    token: string | null;
    dir: string;
    /** `newer-app`: a folder written by the Rust app, which this app can't read. */
    problem: 'no-data' | 'already-open' | 'inside-bootstrap' | 'newer-app' | null;
}

/** The Rust app's store folder name inside a chosen folder (storage_location.rs `STORE_SUBDIR`). */
const NEXT_STORE_SUBDIR = 'Cipherline-Next';

export const STORAGE_STATUS_CHANNEL = 'storage-location:status';
export const STORAGE_MOVE_ABORTED_CHANNEL = 'storage-location:move-aborted';
/** How long the app may take to quit after "Restart and move" before the move is withdrawn. */
export const QUIT_GRACE_MS = 20_000;
export const MONITOR_INTERVAL_MS = 15_000;
export const MONITOR_TIMEOUT_MS = 5_000;
const SPACE_MARGIN = 64 * 1024 * 1024;

export function hasRoomFor(free: number | null, needed: number): boolean {
    return free === null || free >= needed * 1.05 + SPACE_MARGIN;
}

/** Folder → why it can't be used (null = fine). Pure, for the tests. */
export function decidePreflight(inp: {
    pathProblem: TargetProblem | null;
    targetNonEmpty: boolean;
    writeMBps: number | null;
    free: number | null;
    needed: number;
    kind: LocationKind;
    keyProtection: KeyProtectionLevel;
}): PreflightProblem | null {
    if (inp.pathProblem) return inp.pathProblem;
    if (inp.targetNonEmpty) return 'not-empty';
    if (inp.writeMBps === null) return 'not-writable';
    if (!hasRoomFor(inp.free, inp.needed)) return 'no-space';
    // An obfuscated / plaintext master key next to the data means the folder alone
    // unlocks everything: never put that on a share other people can read.
    if (inp.kind === 'network' && (inp.keyProtection === 'obfuscated' || inp.keyProtection === 'plaintext')) return 'weak-key-network';
    return null;
}

export function registerStorageLocationIpc(deps: StorageIpcDeps): { stop: () => void } {
    const fs = deps.fs ?? nodeFs;
    const classify = deps.classify ?? classifyLocation;
    const writeSpeed = deps.writeSpeed ?? measureWriteSpeed;
    const freeBytes = deps.freeBytes ?? freeBytesAt;
    const measure = deps.measure ?? measureStore;
    const check = deps.check ?? checkStoreAsync;
    const now = deps.now ?? Date.now;
    const isDefault = deps.relocatedStoreId === null;

    let pending: { token: string; to: string; toDefault: boolean } | null = null;
    let reachable = true;
    let lastCheck: StoreCheck = 'ok';

    const preflightFolder = async (picked: string): Promise<StoragePreflight> => {
        const lib = deps.platform === 'win32' ? nodePath.win32 : nodePath.posix;
        const target = lib.join(picked, STORE_SUBDIR);
        const keyProtection = deps.keyProtection();
        const pathProblem = targetPathProblem(picked, deps.currentDir, deps.bootstrapDir, deps.platform);
        let targetNonEmpty = false;
        try { targetNonEmpty = (await nodeFs.promises.readdir(target)).length > 0; } catch { targetNonEmpty = false; }
        const [cls, mbps, free, size] = await Promise.all([
            classify(picked, deps.platform),
            pathProblem ? Promise.resolve(null) : writeSpeed(picked),
            freeBytes(picked),
            measure(deps.currentDir).catch(() => ({ bytes: 0 })),
        ]);
        const problem = decidePreflight({
            pathProblem, targetNonEmpty, writeMBps: pathProblem ? 1 : mbps, free, needed: size.bytes, kind: cls.kind, keyProtection,
        });
        const token = problem ? null : nodeCrypto.randomUUID();
        pending = token ? { token, to: target, toDefault: false } : null;
        return {
            token, picked, target, toDefault: false, problem,
            kind: cls.kind, fsType: cls.fsType, writeMBps: mbps,
            slow: mbps !== null && mbps < SLOW_WRITE_MBPS,
            neededBytes: size.bytes, freeBytes: free, keyProtection,
        };
    };

    const preflightDefault = async (): Promise<StoragePreflight> => {
        const keyProtection = deps.keyProtection();
        const [free, size] = await Promise.all([freeBytes(deps.bootstrapDir), measure(deps.currentDir).catch(() => ({ bytes: 0 }))]);
        let problem: PreflightProblem | null = null;
        if (isDefault) problem = 'already-default';
        else if (!hasRoomFor(free, size.bytes)) problem = 'no-space';
        const token = problem ? null : nodeCrypto.randomUUID();
        pending = token ? { token, to: deps.bootstrapDir, toDefault: true } : null;
        return {
            token, picked: null, target: deps.bootstrapDir, toDefault: true, problem,
            kind: 'local', fsType: null, writeMBps: null, slow: false,
            neededBytes: size.bytes, freeBytes: free, keyProtection,
        };
    };

    deps.handle('storage-location:get', async (): Promise<StorageLocationInfo> => {
        const [cls, size] = await Promise.all([
            isDefault ? Promise.resolve({ kind: 'local' as LocationKind, fsType: null }) : classify(deps.currentDir, deps.platform),
            measure(deps.currentDir).then(s => s.bytes).catch(() => null),
        ]);
        return {
            current: deps.currentDir, defaultDir: deps.bootstrapDir, isDefault,
            kind: cls.kind, fsType: cls.fsType, reachable, keyProtection: deps.keyProtection(), sizeBytes: size,
        };
    });

    deps.handle('storage-location:choose', async (): Promise<StoragePreflight | null> => {
        pending = null;
        const picked = await deps.pickFolder();
        if (!picked) return null;
        return preflightFolder(picked);
    });

    deps.handle('storage-location:preflight-default', async (): Promise<StoragePreflight> => {
        pending = null;
        return preflightDefault();
    });

    // ── Restore from an existing data folder (after a reinstall) ──────────
    // Nothing is copied or deleted: the pointer is rewritten and the app opens
    // the folder. Whatever is in the current folder stays where it is. A folder
    // whose master key this computer can't unwrap opens on the recovery-key
    // screen (StorageLockedScreen).
    let attachPending: { token: string; dir: string; storeId: string | null } | null = null;

    deps.handle('storage-location:attach-choose', async (): Promise<StorageAttachPreflight | null> => {
        attachPending = null;
        const picked = await deps.pickExistingFolder();
        if (!picked) return null;
        const found = locateExistingStore(fs, picked);
        if ((found ? [found.dir] : [picked, nodePath.join(picked, NEXT_STORE_SUBDIR)]).some(d => fs.existsSync(nodePath.join(d, 'WebView2')))) {
            return { token: null, dir: picked, problem: 'newer-app' };
        }
        if (!found) return { token: null, dir: picked, problem: 'no-data' };
        const lib = deps.platform === 'win32' ? nodePath.win32 : nodePath.posix;
        const norm = (p: string) => normForCompare(lib.resolve(p), deps.platform);
        if (norm(found.dir) === norm(deps.currentDir)) return { token: null, dir: found.dir, problem: 'already-open' };
        if (isInsideOrEqual(deps.bootstrapDir, found.dir, deps.platform)) return { token: null, dir: found.dir, problem: 'inside-bootstrap' };
        const token = nodeCrypto.randomUUID();
        attachPending = { token, dir: found.dir, storeId: found.storeId };
        return { token, dir: found.dir, problem: null };
    });

    deps.handle('storage-location:attach-confirm', async (_e: unknown, token: unknown): Promise<{ ok: boolean }> => {
        if (typeof token !== 'string' || !attachPending || attachPending.token !== token) return { ok: false };
        const p = attachPending;
        attachPending = null;
        let storeId = p.storeId;
        if (!storeId) {
            storeId = newStoreId();
            writeMarker(fs, p.dir, storeId);
        }
        writePointer(fs, deps.bootstrapDir, { path: p.dir, storeId });
        deps.relaunch();
        return { ok: true };
    });

    /** "Stop using this folder" on the locked screen: back to the default folder, the chosen one untouched. */
    deps.handle('storage-location:detach', async (): Promise<{ ok: boolean }> => {
        if (isDefault) return { ok: false };
        clearPointer(fs, deps.bootstrapDir);
        deps.relaunch();
        return { ok: true };
    });

    deps.handle('storage-location:start-move', async (_e: unknown, token: unknown): Promise<{ ok: boolean }> => {
        if (typeof token !== 'string' || !pending || pending.token !== token) return { ok: false };
        const p = pending;
        pending = null;
        const journal: MoveJournal = {
            v: 1, id: p.token, from: deps.currentDir, to: p.to, toDefault: p.toDefault,
            storeId: newStoreId(), pid: deps.pid ?? process.pid, phase: 'pending', createdAt: now(),
        };
        writeJournal(fs, deps.bootstrapDir, journal);
        deps.relaunch();
        // A quit guard (a call in progress, an import running) can cancel the quit. Then this
        // process is still here: withdraw the journal so the move does not start by surprise on
        // some later launch, and tell the renderer nothing was moved.
        const t = setTimeout(() => {
            try {
                const cur = readJournal(fs, deps.bootstrapDir);
                if (cur && cur.id === journal.id && cur.phase === 'pending') clearJournal(fs, deps.bootstrapDir);
            } catch { /* unreadable: leave it, boot ignores a corrupt journal */ }
            deps.send(STORAGE_MOVE_ABORTED_CHANNEL, { reason: 'quit-cancelled' });
        }, QUIT_GRACE_MS);
        (t as { unref?: () => void }).unref?.();
        return { ok: true };
    });

    // ── Reachability monitor (chosen folder only) ─────────────────────────
    let inFlight = false;
    const probe = async (): Promise<StorageStatusEvent> => {
        if (isDefault || !deps.relocatedStoreId) return { reachable: true, check: 'ok' };
        if (inFlight) return { reachable, check: lastCheck };
        inFlight = true;
        try {
            const r = await check(deps.currentDir, deps.relocatedStoreId, MONITOR_TIMEOUT_MS);
            const ok = r === 'ok';
            const changed = ok !== reachable;
            reachable = ok;
            lastCheck = r;
            if (changed) deps.send(STORAGE_STATUS_CHANNEL, { reachable, check: r } satisfies StorageStatusEvent);
            return { reachable, check: r };
        } finally {
            inFlight = false;
        }
    };

    deps.handle('storage-location:recheck', async (): Promise<StorageStatusEvent> => probe());
    deps.handle('storage-location:restart', async (): Promise<void> => { deps.relaunch(); });

    const timer = isDefault ? null : setInterval(() => { void probe(); }, MONITOR_INTERVAL_MS);
    (timer as { unref?: () => void } | null)?.unref?.();
    return { stop: () => { if (timer) clearInterval(timer); } };
}
