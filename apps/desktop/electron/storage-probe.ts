/**
 * Check a chosen store folder (exists + marker + matching store id) WITHOUT
 * letting a dead network mount hang the app. A `stat` on an unreachable SMB or
 * NFS path can block for minutes; at boot there is no window yet to explain
 * the wait, and mid-session it would tie up the main process.
 *
 * The check runs in a worker thread:
 *   - `checkStoreBlocking` (boot, before `ready`): the main thread waits on
 *     Atomics.wait with a timeout, so the decision is still synchronous —
 *     `app.setPath('userData')` must happen before `ready`.
 *   - `checkStoreAsync` (shell retry, mid-session monitor): same worker, a promise.
 * A worker stuck in a hung syscall is unref'd and abandoned; it cannot keep
 * the process alive or block anything else.
 *
 * The worker source must stay equivalent to storage-location.ts's
 * checkStoreSync — storage-probe.test.ts runs both over the same cases.
 *
 * No `electron` import.
 */
import { Worker } from 'worker_threads';
import { MARKER_FILE, type StoreCheck } from './storage-location';

const CODES: StoreCheck[] = ['ok', 'missing-dir', 'missing-marker', 'other-store', 'error'];

/** Plain CommonJS, `eval: true`: no file of its own inside the asar. */
const PROBE_WORKER_SOURCE = `
const { parentPort, workerData } = require('worker_threads');
const fs = require('fs');
const path = require('path');
const { dir, storeId, marker, sab } = workerData;
function check() {
  try {
    const st = fs.statSync(dir);
    if (!st.isDirectory()) return 1;
  } catch (e) {
    return (e && (e.code === 'ENOENT' || e.code === 'ENOTDIR')) ? 1 : 4;
  }
  let raw;
  try { raw = fs.readFileSync(path.join(dir, marker), 'utf8'); }
  catch (e) { return (e && e.code === 'ENOENT') ? 2 : 4; }
  let m = null;
  try { m = JSON.parse(raw); } catch (e) { m = null; }
  if (!m || typeof m !== 'object' || Array.isArray(m) || m.v !== 1 || typeof m.storeId !== 'string' || !m.storeId) return 2;
  return m.storeId === storeId ? 0 : 3;
}
const code = check();
const a = new Int32Array(sab);
Atomics.store(a, 1, code);
Atomics.store(a, 0, 1);
Atomics.notify(a, 0);
parentPort.postMessage(code);
`;

function start(dir: string, storeId: string): { worker: Worker; state: Int32Array } {
    const sab = new SharedArrayBuffer(8);
    const state = new Int32Array(sab);
    const worker = new Worker(PROBE_WORKER_SOURCE, { eval: true, workerData: { dir, storeId, marker: MARKER_FILE, sab } });
    worker.unref();
    return { worker, state };
}

function abandon(worker: Worker): void {
    worker.terminate().catch(() => { /* stuck in a syscall: it is unref'd, let it be */ });
}

/** Synchronous, bounded. 'timeout' when the folder did not answer in time. */
export function checkStoreBlocking(dir: string, storeId: string, timeoutMs: number): StoreCheck {
    let probe: { worker: Worker; state: Int32Array };
    try {
        probe = start(dir, storeId);
    } catch {
        return 'error';
    }
    const r = Atomics.wait(probe.state, 0, 0, timeoutMs);
    if (r === 'timed-out' && Atomics.load(probe.state, 0) === 0) {
        abandon(probe.worker);
        return 'timeout';
    }
    const code = Atomics.load(probe.state, 1);
    abandon(probe.worker);
    return CODES[code] ?? 'error';
}

/** Asynchronous, bounded. */
export function checkStoreAsync(dir: string, storeId: string, timeoutMs: number): Promise<StoreCheck> {
    return new Promise(resolve => {
        let probe: { worker: Worker; state: Int32Array };
        try {
            probe = start(dir, storeId);
        } catch {
            resolve('error');
            return;
        }
        let settled = false;
        const finish = (v: StoreCheck) => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            abandon(probe.worker);
            resolve(v);
        };
        const timer = setTimeout(() => finish('timeout'), timeoutMs);
        probe.worker.once('message', (code: number) => finish(CODES[code] ?? 'error'));
        probe.worker.once('error', () => finish('error'));
        probe.worker.once('exit', () => finish(Atomics.load(probe.state, 0) === 1 ? (CODES[Atomics.load(probe.state, 1)] ?? 'error') : 'error'));
    });
}
