/**
 * "Memory is very high" capture (report d751e06a: Cipherline grew to ~8 GB and the menus took 3 s to answer; the
 * player restarted it, so the report held a healthy session and nothing of the bad one).
 *
 * When the app's private memory crosses MEM_HIGH_MB, the per-process-type summary row the perf log already builds
 * (static words and numbers only: process TYPES, CPU %, MB) is written to one small file in the user-data folder, at
 * most once per MEM_HIGH_GAP_MS. The next launch reads that file ONCE, deletes it, and puts it in the perf log as
 * `mem:high_prev` + a `prev-high:` metrics row, so a report sent after the restart carries it. No message content, no
 * names, no ids; the row has to pass the same pattern every perf-log row passes. Pure logic, no `electron` import:
 * the Next host has the same rule in apps/desktop-host/src/mem_high.rs (keep the two in step).
 */
import type { ProcessMetricLike } from './lifecycle-diagnostics';

export const MEM_HIGH_MB = 3072;
export const MEM_HIGH_GAP_MS = 30 * 60_000;
export const MEM_HIGH_FILE = 'mem-high.json';
/** The same pattern freeze-monitor.ts DETAIL_RE applies to every perf-log detail. */
const ROW_RE = /^[a-z0-9 _.:=%,/()+|-]{0,240}$/i;

/** Private memory (Windows) in MB, else the working set: the figure Task Manager's Memory column shows. */
export function totalMemoryMb(metrics: readonly ProcessMetricLike[]): number {
    let priv = 0, ws = 0, havePriv = false;
    for (const m of metrics) {
        const p = m.memory?.privateBytes;
        if (typeof p === 'number' && Number.isFinite(p)) { priv += p; havePriv = true; }
        if (Number.isFinite(m.memory?.workingSetSize)) ws += m.memory.workingSetSize;
    }
    return Math.round((havePriv ? priv : ws) / 1024);
}

export function shouldCaptureMemHigh(totalMb: number, now: number, lastAt: number): boolean {
    return Number.isFinite(totalMb) && totalMb >= MEM_HIGH_MB && (lastAt <= 0 || now - lastAt >= MEM_HIGH_GAP_MS || now < lastAt);
}

/** Cut a summary row to what the log accepts: drop the trailing sections first, never mid-number. */
export function fitRow(row: string): string {
    let r = row;
    while (!ROW_RE.test(r) && r.includes(' | ')) r = r.slice(0, r.lastIndexOf(' | '));
    return ROW_RE.test(r) ? r : '';
}

export interface FsLike {
    writeFileSync(p: string, d: string, o?: { mode?: number }): void;
    readFileSync(p: string, enc: 'utf8'): string;
    unlinkSync(p: string): void;
}

export function writeMemHigh(fs: FsLike, file: string, row: string, upMin: number): boolean {
    const r = fitRow(row);
    if (!r) return false;
    try { fs.writeFileSync(file, JSON.stringify({ v: 1, up_min: Math.max(0, Math.round(upMin)), row: r }), { mode: 0o600 }); return true; } catch { return false; }
}

/** Read the previous session's capture once and delete it. Anything malformed is dropped, never coerced. */
export function takeMemHigh(fs: FsLike, file: string): { row: string; upMin: number } | null {
    let raw: string;
    try { raw = fs.readFileSync(file, 'utf8'); } catch { return null; }
    try { fs.unlinkSync(file); } catch { /* already gone */ }
    try {
        const j = JSON.parse(raw) as { v?: unknown; up_min?: unknown; row?: unknown };
        if (j.v !== 1 || typeof j.row !== 'string' || !ROW_RE.test(j.row) || typeof j.up_min !== 'number' || !Number.isFinite(j.up_min)) return null;
        return { row: j.row, upMin: Math.max(0, Math.round(j.up_min)) };
    } catch { return null; }
}
