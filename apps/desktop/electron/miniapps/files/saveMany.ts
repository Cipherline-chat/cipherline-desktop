/**
 * Several files an app made itself, into one folder the member chose (contract §32.7). This process decides everything that
 * matters: the names, the sizes, and the folder, which never leaves it. A file is written under a temporary name and only
 * gets its own name when it is whole, without ever replacing what is there.
 */
import { randomBytes } from 'node:crypto';
import { promises as fsp, readFileSync, unlinkSync, writeFileSync, type Stats } from 'node:fs';
import path from 'node:path';
import { Miniapps } from '@cipherline/shared';
import { MiniappHostError } from '../errors';

const LIMITS = Miniapps.FilesLimits;
const { planSaveNames, numberedSaveName, foldSaveName: folded } = Miniapps;
const TRIES = 1000;
const TEMP_RE = /^\.cl-save-[0-9a-f]{32}\.clpart$/;

export type SaveReason = 'disk_full' | 'no_permission' | 'write';
/** `name` is the name the file got: a last part only, never a path. */
export interface SavedFile { state: 'saved' | 'failed' | 'canceled'; name?: string; reason?: SaveReason }

export interface SaveFs {
    open: typeof fsp.open;
    link: typeof fsp.link;
    rename: typeof fsp.rename;
    unlink: typeof fsp.unlink;
    lstat: (p: string) => Promise<Stats>;
    realpath: (p: string) => Promise<string>;
}

interface Entry { name: string; size: number; result?: SavedFile }
interface Job {
    key: string;
    files: Entry[];
    /** Null before the member chose it, and again as soon as nothing more is written. */
    dir: string | null;
    next: number;
    written: number;
    part: { path: string; fd: Awaited<ReturnType<typeof fsp.open>> } | null;
    canceled: boolean;
    choosing: boolean;
    /** Pieces are written one after another, however they arrive. */
    tail: Promise<unknown>;
}

const reasonOf = (e: unknown): SaveReason => {
    const code = (e as NodeJS.ErrnoException | null)?.code;
    if (code === 'ENOSPC' || code === 'EDQUOT' || code === 'EFBIG') return 'disk_full';
    return code === 'EACCES' || code === 'EPERM' || code === 'EROFS' ? 'no_permission' : 'write';
};

const bad = (what: string): never => { throw new MiniappHostError('MINIAPP_BAD_INPUT', what); };

export class SaveMany {
    private readonly jobs = new Map<string, Job>();
    private readonly temps = new Set<string>();
    private readonly fs: SaveFs;

    constructor(
        private readonly d: { mark: (file: string) => Promise<void>; journal?: string; fs?: Partial<SaveFs> },
    ) {
        this.fs = { open: fsp.open, link: fsp.link, rename: fsp.rename, unlink: fsp.unlink, lstat: fsp.lstat, realpath: fsp.realpath, ...d.fs };
    }

    /** Takes away the half files a crash or a power cut left. Only names of our own making. */
    async sweep(): Promise<void> {
        let left: unknown = [];
        try { left = JSON.parse(readFileSync(this.d.journal!, 'utf8')); } catch { return; }
        if (!Array.isArray(left)) return;
        const paths = left.filter((p): p is string => typeof p === 'string' && path.isAbsolute(p) && TEMP_RE.test(path.basename(p)));
        for (const p of paths) this.temps.add(p);
        for (const p of paths) {
            try { await this.fs.unlink(p); } catch (e) {
                if ((e as NodeJS.ErrnoException).code !== 'ENOENT') continue; // a drive that is away: next start
            }
            this.forget(p);
        }
    }

    private note(): void {
        if (!this.d.journal) return;
        try { writeFileSync(this.d.journal, JSON.stringify([...this.temps])); } catch { /* the save still works */ }
    }
    private forget(p: string): void { this.temps.delete(p); this.note(); }

    /** Names and sizes only. One job per frame: a new one replaces what was finished. */
    plan(key: string, files: unknown): { job: string; names: string[] } {
        if (!Array.isArray(files) || !files.length || files.length > LIMITS.FILES_SAVE_MANY_MAX) return bad('files');
        let total = 0;
        const list = files.map((f) => {
            const { name, size } = (f ?? {}) as { name?: unknown; size?: unknown };
            if (typeof name !== 'string' || !name || name.length > LIMITS.FILES_PICK_NAME_MAX) return bad('name');
            if (typeof size !== 'number' || !Number.isSafeInteger(size) || size < 0) return bad('size');
            if (size > LIMITS.FILES_SAVE_BYTES) throw new MiniappHostError('MINIAPP_TOO_LARGE', 'at most 100 MB a file');
            total += size;
            return { name, size };
        });
        if (total > LIMITS.FILES_SAVE_MANY_BYTES) throw new MiniappHostError('MINIAPP_TOO_LARGE', 'at most 500 MB together');
        for (const [id, j] of this.jobs) {
            if (j.key !== key) continue;
            if (j.choosing || (j.dir && j.next < j.files.length)) throw new MiniappHostError('MINIAPP_RATE_LIMITED', 'files are still being saved');
            this.jobs.delete(id);
        }
        const names = planSaveNames(list.map((f) => f.name));
        const job = `m-${randomBytes(16).toString('hex')}`;
        this.jobs.set(job, { key, files: list.map((f, i) => ({ name: names[i], size: f.size })), dir: null, next: 0, written: 0, part: null, canceled: false, choosing: false, tail: Promise.resolve() });
        return { job, names };
    }

    /** A job is used by the frame that made it and nobody else. */
    private job(key: string, id: unknown): Job {
        const j = typeof id === 'string' ? this.jobs.get(id) : undefined;
        if (!j || j.key !== key) throw new MiniappHostError('MINIAPP_BAD_HANDLE', 'there is no such save');
        return j;
    }

    /** `ask` opens the system's folder window. False = closed: the job is gone. */
    async choose(key: string, id: unknown, ask: () => Promise<string | null>): Promise<boolean> {
        const j = this.job(key, id);
        if (j.dir || j.choosing || j.next || j.canceled) return bad('the folder is already chosen');
        j.choosing = true;
        try {
            const picked = await ask();
            const real = picked ? await this.fs.realpath(picked).catch(() => null) : null;
            // The frame may have closed while the window was open.
            if (!real || j.canceled || this.jobs.get(id as string) !== j) { this.jobs.delete(id as string); return false; }
            j.dir = real;
            return true;
        } finally { j.choosing = false; }
    }

    piece(key: string, id: unknown, file: unknown, at: unknown, data: Uint8Array): Promise<SavedFile | { state: 'more' }> {
        const j = this.job(key, id);
        const run = j.tail.then(() => this.write(j, file, at, data));
        j.tail = run.catch(() => undefined);
        return run;
    }

    private async write(j: Job, file: unknown, at: unknown, data: Uint8Array): Promise<SavedFile | { state: 'more' }> {
        if (typeof file !== 'number' || !Number.isSafeInteger(file) || file < 0 || file >= j.files.length) return bad('file');
        const entry = j.files[file];
        if (entry.result) return entry.result;
        if (j.canceled) return { state: 'canceled' };
        if (!j.dir) return bad('no folder was chosen');
        if (file !== j.next || at !== j.written) return bad('pieces come in order');
        if (data.byteLength > LIMITS.FILES_READ_BYTES) throw new MiniappHostError('MINIAPP_TOO_LARGE', 'a piece is at most 4 MB');
        if (j.written + data.byteLength > entry.size) {
            await this.finish(j, { state: 'failed', reason: 'write' });
            throw new MiniappHostError('MINIAPP_TOO_LARGE', 'more bytes than the file was said to have');
        }
        if (!data.byteLength && entry.size) return { state: 'more' };
        try {
            if (!j.part) {
                const temp = path.join(j.dir, `.cl-save-${randomBytes(16).toString('hex')}.clpart`);
                this.temps.add(temp);
                this.note();
                j.part = { path: temp, fd: await this.fs.open(temp, 'wx').catch((e) => { this.forget(temp); throw e; }) };
            }
            for (let off = 0; off < data.byteLength;) {
                const { bytesWritten } = await j.part.fd.write(data, off, data.byteLength - off, j.written + off);
                if (!bytesWritten) throw Object.assign(new Error('nothing written'), { code: 'ENOSPC' });
                off += bytesWritten;
            }
            j.written += data.byteLength;
            if (j.canceled) return { state: 'canceled' };
            if (j.written < entry.size) return { state: 'more' };
            await j.part.fd.sync();
            await j.part.fd.close();
            await this.d.mark(j.part.path);
            const name = await this.commit(j, j.part.path);
            return await this.finish(j, { state: 'saved', name });
        } catch (e) {
            return this.finish(j, { state: 'failed', reason: reasonOf(e) });
        }
    }

    /** Gives the whole file its name. Nothing that is there is replaced, and a link in the way is just a taken name. */
    private async commit(j: Job, temp: string): Promise<string> {
        const planned = j.files[j.next].name;
        const others = new Set(j.files.filter((_, i) => i !== j.next).map((f) => folded(f.name)));
        for (let n = 1; n <= TRIES; n++) {
            const name = numberedSaveName(planned, n);
            if (n > 1 && others.has(folded(name))) continue;
            const dest = path.join(j.dir!, name);
            if (await this.fs.lstat(dest).then(() => true, () => false)) continue;
            try {
                await this.fs.link(temp, dest); // fails when the name is taken, unlike a rename
                return name;
            } catch (e) {
                if ((e as NodeJS.ErrnoException).code === 'EEXIST') continue;
            }
            // A disk without hard links (FAT, some shares): take the name with an empty file first, then move onto it.
            try {
                await (await this.fs.open(dest, 'wx')).close();
            } catch (e) {
                if ((e as NodeJS.ErrnoException).code === 'EEXIST') continue;
                throw e;
            }
            try { await this.fs.rename(temp, dest); } catch (e) { await this.fs.unlink(dest).catch(() => undefined); throw e; }
            return name;
        }
        throw new Error('no free name');
    }

    /** One file is over, however it went: its temporary name goes, and after the last one the folder is forgotten. */
    private async finish(j: Job, result: SavedFile): Promise<SavedFile> {
        await this.clearPart(j);
        j.files[j.next].result = result;
        j.next++;
        j.written = 0;
        if (j.next >= j.files.length) j.dir = null;
        return result;
    }

    private async clearPart(j: Job): Promise<void> {
        const part = j.part;
        if (!part) return;
        j.part = null;
        await part.fd.close().catch(() => undefined);
        try { await this.fs.unlink(part.path); } catch (e) { if ((e as NodeJS.ErrnoException).code !== 'ENOENT') return; }
        this.forget(part.path);
    }

    /** No more is written: the half file goes and the folder is forgotten. The results stay until `end`. */
    cancel(key: string, id: unknown): Promise<SavedFile[]> {
        return this.stop(this.job(key, id));
    }

    private stop(j: Job): Promise<SavedFile[]> {
        j.canceled = true;
        const run = j.tail.then(async () => {
            await this.clearPart(j);
            j.dir = null;
            for (const f of j.files) f.result ??= { state: 'canceled' };
            j.next = j.files.length;
            return j.files.map((f) => f.result!);
        });
        j.tail = run.catch(() => undefined);
        return run;
    }

    async end(key: string, id: unknown): Promise<SavedFile[]> {
        const results = await this.cancel(key, id);
        this.jobs.delete(id as string);
        return results;
    }

    /** The frame or the window is gone. */
    drop(matches: (key: string) => boolean): Promise<unknown> {
        const gone = [...this.jobs].filter(([, j]) => matches(j.key));
        return Promise.all(gone.map(([id, j]) => { this.jobs.delete(id); return this.stop(j).catch(() => undefined); }));
    }

    /** Quitting does not wait: take the half files now. */
    closeNow(): void {
        for (const j of this.jobs.values()) j.canceled = true;
        for (const p of this.temps) {
            try { unlinkSync(p); this.temps.delete(p); } catch { /* the next start takes it */ }
        }
        this.note();
    }
}
