/**
 * The storage-location decision at boot, made by electron/entry.ts BEFORE
 * main.ts loads (main.ts resolves userData at module load, and
 * app.setPath('userData') only works before `ready`). Design:
 * docs/plans/desktop-storage-location.md §2.
 *
 * Runs after electron/app-identity-init.ts, so app.getPath('userData') is the
 * real default folder (<appData>/Cipherline) — the bootstrap folder.
 */
import * as fs from 'fs';
import * as path from 'path';
import { app } from 'electron';
import { decideBoot, readJournal, readPointer, LOCAL_CACHE_DIR, POINTER_FILE, type BootDecision } from './storage-location';
import { checkStoreBlocking } from './storage-probe';
import { decideSmokeTestMode } from './smoke-mode';

/** How long boot waits for a chosen folder to answer before calling it missing. */
export const BOOT_CHECK_TIMEOUT_MS = 8000;

export interface StorageBootState {
    bootstrapDir: string;
    decision: BootDecision;
}

let state: StorageBootState | null = null;

/** Decide where the data is, and point Electron there when it is in a chosen folder. Call once. */
export function decideStorageBoot(): StorageBootState {
    if (state) return state;
    const bootstrapDir = app.getPath('userData');
    let decision: BootDecision;
    try {
        decision = decideBoot({
            readJournal: () => readJournal(fs, bootstrapDir),
            readPointer: () => readPointer(fs, bootstrapDir),
            checkStore: (dir, storeId) => checkStoreBlocking(dir, storeId, BOOT_CHECK_TIMEOUT_MS),
            smokeTest: decideSmokeTestMode(process.env, process.argv, app.isPackaged),
        });
    } catch (e) {
        // A bug in the decision must not fall back to the default folder: if a
        // pointer exists, that would open a fresh empty store over the real one.
        process.stderr.write(`[storage] boot decision failed: ${(e as Error)?.message}\n`);
        decision = fs.existsSync(path.join(bootstrapDir, POINTER_FILE))
            ? { kind: 'missing', dir: null, storeId: null, reason: 'error' }
            : { kind: 'default' };
    }
    if (decision.kind === 'relocated') {
        app.setPath('userData', decision.dir);
        app.setPath('sessionData', decision.dir);
        // Keep Chromium's HTTP cache on the local disk: a slow share should not carry cache traffic.
        app.commandLine.appendSwitch('disk-cache-dir', path.join(bootstrapDir, LOCAL_CACHE_DIR));
    }
    state = { bootstrapDir, decision };
    return state;
}

/** The decision made at boot (main.ts reads it for Settings → Storage and the reachability monitor). */
export function getStorageBootState(): StorageBootState | null {
    return state;
}
