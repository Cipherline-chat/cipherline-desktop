/**
 * Local-only Crashpad minidumps → a one-line signature in the perf log.
 *
 * `crashReporter.start({ uploadToServer: false })` makes Crashpad write
 * minidumps under app.getPath('crashDumps') and NOTHING ever uploads them.
 * A dump holds process memory, so it is treated as content: it stays on the
 * machine, only electron/minidump-signature.ts's three fields (exception code,
 * module basename, offset) are read from it, and old dumps are pruned.
 * The user can still hand a dump over by choice (docs/worklog entry).
 */
import { parseMinidumpSignature, formatMinidumpSignature } from './minidump-signature';

export const DUMP_KEEP = 3;
export const DUMP_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;
const MAX_DUMP_BYTES = 64 * 1024 * 1024;

export interface DumpFs {
    readdirSync(dir: string): string[];
    statSync(p: string): { mtimeMs: number; size: number };
    readFileSync(p: string): Uint8Array;
    unlinkSync(p: string): void;
}

/** Signature of the newest dump written at/after `sinceMs`, or null. Never throws. */
export function newestDumpSignature(fs: DumpFs, dir: string, sinceMs: number, join: (a: string, b: string) => string): string | null {
    try {
        const dumps = fs.readdirSync(dir)
            .filter(n => n.endsWith('.dmp'))
            .map(n => { const p = join(dir, n); const s = fs.statSync(p); return { p, m: s.mtimeMs, size: s.size }; })
            .filter(d => d.m >= sinceMs && d.size > 0 && d.size <= MAX_DUMP_BYTES)
            .sort((a, b) => b.m - a.m);
        if (dumps.length === 0) return null;
        const sig = parseMinidumpSignature(fs.readFileSync(dumps[0].p));
        return sig ? formatMinidumpSignature(sig) : null;
    } catch {
        return null;
    }
}

/** Keep the DUMP_KEEP newest dumps younger than DUMP_MAX_AGE_MS; delete the rest. Never throws. */
export function pruneDumps(fs: DumpFs, dir: string, now: number, join: (a: string, b: string) => string): number {
    let removed = 0;
    try {
        const dumps = fs.readdirSync(dir)
            .filter(n => n.endsWith('.dmp'))
            .map(n => { const p = join(dir, n); return { p, m: fs.statSync(p).mtimeMs }; })
            .sort((a, b) => b.m - a.m);
        dumps.forEach((d, i) => {
            if (i >= DUMP_KEEP || now - d.m > DUMP_MAX_AGE_MS) {
                try { fs.unlinkSync(d.p); removed++; } catch { /* in use */ }
            }
        });
    } catch { /* no dump dir yet */ }
    return removed;
}
