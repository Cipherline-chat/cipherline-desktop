/**
 * On-disk layout of the channel replay ledger: append-only SEGMENT files beside the vault, so a new message rewrites
 * one small file instead of the whole ledger inside the whole vault. Shared with the Next host
 * (`apps/desktop-host/src/replay_segments.rs`); spec: `docs/specs/channel-replay-segments.md`. Change both together.
 *
 *  - `<profile>/<dir>/seg-<s, 10 digits>.json`; `dir` is per host (`channel-replay-electron` here), because the two
 *    hosts key their ledgers differently.
 *  - The AAD name is `<dir>/<ledger id>/<s>`: the ledger id is a random 16-byte id kept in the vault (the anchor,
 *    `__chan_replay_seg__`), so files made under an earlier master key / earlier ledger never open and are recognised
 *    (anchor missing or different) and moved aside instead of blocking the ledger (security review R2).
 *  - Entry number g lives in segment floor(g / SEG_SIZE); every segment but the newest holds exactly SEG_SIZE entries.
 *  - A file is one vault-format sealed entry (AES-256-GCM, master key, AAD bound to `<dir>/<id>/<s>`) whose plaintext is
 *    the JSON array `[[key, value], ...]` in arrival order.
 *  - Whole segments older than the newest `cap` entries are deleted, so the disk keeps cap..cap+SEG_SIZE-1 entries.
 *
 * No `electron` import: the sealing is injected, so the unit tests use a real key and a temp folder.
 */
import * as fs from 'fs';
import * as path from 'path';

export const SEG_SIZE = 1000;

export interface Sealer {
    seal(name: string, plaintext: string): string;
    open(name: string, text: string): string | null;
}

export const segFile = (s: number): string => `seg-${String(s).padStart(10, '0')}.json`;
export const segName = (dirName: string, s: number): string => `${dirName}/${s}`;
function parseSegFile(n: string): number | null {
    const m = /^seg-(\d{10})\.json$/.exec(n);
    return m ? Number(m[1]) : null;
}

export interface Loaded {
    entries: [string, string][];
    /** Entry number of entries[0] (a multiple of SEG_SIZE). */
    baseG: number;
    /** Not a clean contiguous run of full segments (gap, short middle file, duplicate key): renumber on the next write. */
    messy: boolean;
    /** A file could not be READ (I/O error, may be transient): write nothing over the directory. */
    failed: boolean;
    anyFile: boolean;
    /** Files that were read but do not open under this key / id, or are malformed. They are quarantined by the caller
     *  (`quarantineFiles`) and the ledger is rewritten from what did load (messy = true). */
    bad: string[];
}

export function loadDir(dir: string, dirName: string, sealer: Sealer): Loaded {
    const out: Loaded = { entries: [], baseG: 0, messy: false, failed: false, anyFile: false, bad: [] };
    let names: string[];
    try { names = fs.readdirSync(dir); } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== 'ENOENT') out.failed = true;
        return out;
    }
    // Leftover temp files of an interrupted write (never read, only waste space).
    for (const n of names) {
        if (/^seg-\d{10}\.json\.\d+\.tmp$/.test(n)) { try { fs.unlinkSync(path.join(dir, n)); } catch { /* gone */ } }
    }
    const files = names.map(parseSegFile).filter((s): s is number => s !== null).sort((a, b) => a - b);
    out.anyFile = files.length > 0;
    const seen = new Set<string>();
    let prev: { s: number; count: number } | null = null;
    for (let i = 0; i < files.length; i++) {
        const s = files[i];
        let text: string;
        try { text = fs.readFileSync(path.join(dir, segFile(s)), 'utf8'); } catch {
            // Could not read it (not the same as "it does not open"): hold every write, the cause may pass.
            out.failed = true;
            return out;
        }
        let list: unknown;
        try {
            const plain = sealer.open(segName(dirName, s), text);
            list = plain === null ? undefined : JSON.parse(plain);
        } catch { list = undefined; }
        if (!Array.isArray(list) || list.some(e => !Array.isArray(e) || e.length !== 2 || typeof e[0] !== 'string' || typeof e[1] !== 'string')) {
            out.bad.push(segFile(s));
            out.messy = true;
            continue;
        }
        if (out.entries.length === 0 && prev === null) out.baseG = s * SEG_SIZE;
        if (prev && (s !== prev.s + 1 || prev.count !== SEG_SIZE)) out.messy = true;
        if (list.length > SEG_SIZE) out.messy = true;
        prev = { s, count: list.length };
        for (const [k, v] of list as [string, string][]) {
            if (seen.has(k)) out.messy = true; else { seen.add(k); out.entries.push([k, v]); }
        }
    }
    return out;
}

/** Rename unreadable segment files out of the way (`<file>.unreadable-<ts>`); they are kept for inspection, never read. */
export function quarantineFiles(dir: string, names: string[], ts: number): boolean {
    let ok = true;
    for (const n of names) {
        try { fs.renameSync(path.join(dir, n), path.join(dir, `${n}.unreadable-${ts}`)); } catch { ok = false; }
    }
    return ok;
}

/** Move a whole ledger folder written under an earlier key / ledger id aside (`<dir>.stale-<ts>`). */
export function moveAsideDir(dir: string, ts: number): boolean {
    try { fs.renameSync(dir, `${dir}.stale-${ts}`); return true; } catch { return false; }
}

/** fsync a folder so renames inside it survive power loss (POSIX; Windows cannot open a folder, so it is a no-op there). */
export function fsyncDirSync(dir: string): void {
    let fd: number | null = null;
    try { fd = fs.openSync(dir, 'r'); fs.fsyncSync(fd); } catch { /* not supported here */ } finally {
        if (fd !== null) { try { fs.closeSync(fd); } catch { /* ignore */ } }
    }
}

export interface SegJob {
    dir: string;
    writes: { s: number; text: string }[];
    /** Delete every segment file outside keep[0]..keep[1]. */
    keep: [number, number];
    gen: number;
    endG: number;
}

/** Write one file atomically: temp file (unique per job), fsync, rename. */
function writeAtomicSync(file: string, text: string, tag: string): void {
    const tmp = `${file}.${tag}.tmp`;
    const fd = fs.openSync(tmp, 'w', 0o600);
    try { fs.writeSync(fd, text); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
    fs.renameSync(tmp, file);
}
async function writeAtomic(file: string, text: string, tag: string, stillWanted: () => boolean): Promise<boolean> {
    const tmp = `${file}.${tag}.tmp`;
    const fh = await fs.promises.open(tmp, 'w', 0o600);
    try { await fh.writeFile(text, 'utf8'); await fh.sync(); } finally { await fh.close(); }
    // Checked again AFTER the awaits and renamed synchronously, so a quit flush that landed meanwhile can never be
    // overwritten by this older copy (security review S2: the check before the file is not enough).
    if (!stillWanted()) { try { fs.unlinkSync(tmp); } catch { /* gone */ } return false; }
    fs.renameSync(tmp, file);
    return true;
}

function cleanupSync(job: SegJob): void {
    let names: string[] = [];
    try { names = fs.readdirSync(job.dir); } catch { return; }
    for (const n of names) {
        const s = parseSegFile(n);
        if (s !== null && (s < job.keep[0] || s > job.keep[1])) { try { fs.unlinkSync(path.join(job.dir, n)); } catch { /* gone */ } }
    }
}

/**
 * Runs jobs one at a time and never lets an older job land over a newer one (a late timer job after a quit flush
 * would otherwise rename a shorter newest segment over the longer one).
 */
export class SegWriter {
    private landedGen = 0;
    private chain: Promise<void> = Promise.resolve();
    /** Highest entry number known to be on disk. */
    confirmedG: number;
    failed = false;
    constructor(initialConfirmedG: number) { this.confirmedG = initialConfirmedG; }

    /** Background write (the 2 s beat). Resolves after the job has landed or been skipped; never rejects. */
    runAsync(job: SegJob): Promise<void> {
        this.chain = this.chain.then(async () => {
            if (job.gen <= this.landedGen) return;
            try {
                fs.mkdirSync(job.dir, { recursive: true });
                for (const w of job.writes) {
                    if (job.gen <= this.landedGen) return; // a quit flush overtook us
                    if (!await writeAtomic(path.join(job.dir, segFile(w.s)), w.text, String(job.gen), () => job.gen > this.landedGen)) return;
                }
                if (job.gen <= this.landedGen) return;
                cleanupSync(job);
                this.landedGen = job.gen;
                this.confirmedG = Math.max(this.confirmedG, job.endG);
            } catch (err) {
                this.failed = true;
                console.error('[E2EE:CHANNEL_REPLAY] Failed to write the ledger segments:', err);
            }
        });
        return this.chain;
    }

    /** The ledger's key changed (factory reset): nothing queued or in flight may land any more. */
    cancel(): void { this.landedGen = Number.MAX_SAFE_INTEGER; }

    /** Quit / restart: write now, on the calling thread. */
    runSync(job: SegJob): void {
        if (job.gen <= this.landedGen) return;
        fs.mkdirSync(job.dir, { recursive: true });
        for (const w of job.writes) writeAtomicSync(path.join(job.dir, segFile(w.s)), w.text, String(job.gen));
        cleanupSync(job);
        this.landedGen = job.gen;
        this.confirmedG = Math.max(this.confirmedG, job.endG);
    }
}

/**
 * Builds the job for everything past `confirmedG`. `entries` is the ledger oldest-first, `baseG` the number of
 * entries[0]. Returns null when everything is already on disk.
 */
export function buildJob(opts: {
    dir: string; dirName: string; sealer: Sealer; entries: [string, string][]; baseG: number; confirmedG: number; gen: number; cap: number;
}): SegJob | null {
    const { entries, baseG, confirmedG } = opts;
    const endG = baseG + entries.length;
    if (confirmedG >= endG) return null;
    const first = Math.floor(Math.max(confirmedG, baseG) / SEG_SIZE);
    const last = Math.floor((endG - 1) / SEG_SIZE);
    const writes: SegJob['writes'] = [];
    for (let s = first; s <= last; s++) {
        const from = Math.max(s * SEG_SIZE, baseG);
        const to = Math.min((s + 1) * SEG_SIZE, endG);
        writes.push({ s, text: opts.sealer.seal(segName(opts.dirName, s), JSON.stringify(entries.slice(from - baseG, to - baseG))) });
    }
    const keepFrom = Math.floor(Math.max(0, endG - opts.cap) / SEG_SIZE);
    return { dir: opts.dir, writes, keep: [keepFrom, last], gen: opts.gen, endG };
}
