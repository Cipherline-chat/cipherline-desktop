/**
 * Name the code that blocked the main thread (2026-12-19).
 *
 * The Performance log says "main blocked 28 s" and lists the IPC handlers that happened to run in that window, which
 * is not the same as what blocked. Three Windows reports (0.1.12) froze for 11-29 s with nothing to point at. This adds
 * the missing evidence, cheaply:
 *
 *   - main writes a heartbeat (a timestamp in a SharedArrayBuffer) every 250 ms;
 *   - a tiny worker thread looks at it every 500 ms and does NOTHING until the heartbeat has been stale for
 *     STALL_STACK_AFTER_MS on two looks in a row (a sleeping PC wakes both threads together, so it never trips);
 *   - then it attaches an inspector session to the main thread, asks V8 to pause, reads the call frames, resumes and
 *     detaches. The debugger is enabled for a few milliseconds, only during a stall, never otherwise.
 *
 * V8 delivers the pause at the next stack check after the blocking native call returns, so the frames are the JS that
 * made the call (or its caller), which is the part that names the culprit. Each stall is captured at most once per
 * 30 s, and the result is one event row: `main:stall-stack`, ms = how long main had been blocked when we noticed.
 *
 * Privacy: only function names and the BASENAME of our own bundle files with a line number. No arguments, no values,
 * no paths, no message content; the same character set the rest of the log uses (DETAIL_RE).
 *
 * No `electron` import so it can be unit-tested; main.ts wires it up.
 */
import type { FreezeMonitor } from './freeze-monitor';

export const STALL_STACK_AFTER_MS = 3000;
export const STALL_STACK_MIN_GAP_MS = 30_000;
const HEARTBEAT_MS = 250;
const MAX_FRAMES = 5;

export interface RawFrame { functionName?: unknown; url?: unknown; lineNumber?: unknown }

/** `name(file.js:123)` using only characters the log accepts; '' when nothing usable. Pure. */
export function formatFrame(f: RawFrame): string {
    const name = typeof f.functionName === 'string' && f.functionName ? f.functionName : 'anon';
    let file = typeof f.url === 'string' ? f.url : '';
    // Basename only, so a user name in an install path can never get in. Query strings and hashes go too.
    file = file.split(/[?#]/)[0].split(/[\\/]/).pop() ?? '';
    const line = typeof f.lineNumber === 'number' && Number.isFinite(f.lineNumber) ? Math.max(0, Math.floor(f.lineNumber)) + 1 : 0;
    const clean = (s: string, n: number) => s.replace(/[^a-z0-9_.:=%-]/gi, '_').slice(0, n);
    const out = `${clean(name, 36)}(${clean(file, 30)}:${line})`;
    return out;
}

/** `a(x.js:1)|b(y.js:2)` capped to the log's 240-character detail limit. Pure. */
export function formatStack(frames: readonly RawFrame[], confident: boolean): string {
    const parts: string[] = [confident ? 'stalled' : 'late'];
    for (const f of frames.slice(0, MAX_FRAMES)) parts.push(formatFrame(f));
    let s = parts.join('|');
    if (s.length > 240) s = s.slice(0, 240);
    return s;
}

const WORKER_SOURCE = `
const { parentPort, workerData } = require('worker_threads');
const inspector = require('inspector');
const hb = new Float64Array(workerData.sab);
const AFTER = workerData.after, GAP = workerData.gap;
let prev = 0, lastCapture = 0, busy = false;
function capture(blockedMs, stamp) {
  busy = true;
  let session = null;
  const done = () => { busy = false; try { session && session.disconnect(); } catch (e) {} session = null; };
  const timer = setTimeout(done, 20000);
  try {
    session = new inspector.Session();
    session.connectToMainThread();
    session.on('Debugger.paused', (m) => {
      const frames = (m.params.callFrames || []).slice(0, 6).map((f) => ({
        functionName: f.functionName, url: f.url, lineNumber: f.location && f.location.lineNumber,
      }));
      // Still the same stale heartbeat: we stopped inside the stalled continuation, not after main recovered.
      const confident = hb[0] === stamp;
      try { parentPort.postMessage({ blockedMs, frames, confident }); } catch (e) {}
      try { session.post('Debugger.resume'); session.post('Debugger.disable'); } catch (e) {}
      clearTimeout(timer);
      setTimeout(done, 200);
    });
    session.post('Debugger.enable', () => { try { session.post('Debugger.pause'); } catch (e) { clearTimeout(timer); done(); } });
  } catch (e) { clearTimeout(timer); done(); }
}
setInterval(() => {
  const t = hb[0], now = Date.now();
  if (busy || !t || now - t < AFTER) { prev = 0; return; }
  if (prev !== t) { prev = t; return; }
  if (now - lastCapture < GAP) return;
  lastCapture = now;
  capture(now - t, t);
}, 500);
`;

export interface StallStackWatch { stop(): void }

/** Starts the heartbeat and the worker. Never throws; a platform that refuses just records nothing. */
export function startStallStackWatch(monitor: FreezeMonitor): StallStackWatch {
    let worker: import('worker_threads').Worker | null = null;
    let timer: ReturnType<typeof setInterval> | null = null;
    try {
        const { Worker } = require('worker_threads') as typeof import('worker_threads');
        const sab = new SharedArrayBuffer(8);
        const hb = new Float64Array(sab);
        hb[0] = Date.now();
        timer = setInterval(function clHeartbeat() { hb[0] = Date.now(); }, HEARTBEAT_MS);
        (timer as { unref?: () => void }).unref?.();
        worker = new Worker(WORKER_SOURCE, {
            eval: true,
            workerData: { sab, after: STALL_STACK_AFTER_MS, gap: STALL_STACK_MIN_GAP_MS },
            resourceLimits: { maxOldGenerationSizeMb: 16 },
        });
        worker.unref();
        worker.on('message', (m: { blockedMs?: unknown; frames?: unknown; confident?: unknown }) => {
            if (!m || !Array.isArray(m.frames) || typeof m.blockedMs !== 'number') return;
            monitor.event('main:stall-stack', Math.round(m.blockedMs), formatStack(m.frames as RawFrame[], m.confident === true));
        });
        worker.on('error', () => { /* diagnostics only */ });
    } catch { /* diagnostics only */ }
    return {
        stop(): void {
            if (timer) clearInterval(timer);
            timer = null;
            try { void worker?.terminate(); } catch { /* ignore */ }
            worker = null;
        },
    };
}
