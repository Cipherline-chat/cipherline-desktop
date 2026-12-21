/**
 * App cache on the member's device (contract §3.4, security-review M7, M12).
 *
 *   <root>/cache/<bundle_hash>/{release.json, meta.json, files/<path>}   verified bundles
 *   <root>/cache/<bundle_hash>/developer.json                           { key }: a "Not reviewed" app's bundle (S5), signed by
 *                                                                         that developer key only; absent = Cipherline-signed
 *   <root>/files/<install_id>/<name>                                     sealed shelf files
 *   <root>/settings.json                                                 { budget_bytes }
 *
 * One budget covers both: 200 MB default, member-adjustable 50 MB - 2 GB.
 * Eviction: anything unused for 30 days, then least-recently-used first while
 * over budget. A bundle in use (a frame has it open) is never evicted.
 * Every file is re-hashed (and the release signature re-checked) the first time
 * a bundle is opened per app start; a mismatch deletes the bundle.
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { MiniappHostError } from './errors';
import { verifyFileBytes, verifyReleaseRecord, type MiniappRelease, type VerifyOptions } from './release';

export const DEFAULT_BUDGET_BYTES = 200 * 1024 * 1024;
export const MIN_BUDGET_BYTES = 50 * 1024 * 1024;
export const MAX_BUDGET_BYTES = 2 * 1024 * 1024 * 1024;
export const UNUSED_DAYS = 30;
const DAY_MS = 86_400_000;
const TOUCH_THROTTLE_MS = 60_000;
const HASH_RE = /^[0-9a-f]{64}$/;

export interface CacheBundleInfo { bundle_hash: string; app_id: string; version: string; bytes: number; last_used: number; in_use: boolean }
export interface CacheStatus { used_bytes: number; budget_bytes: number; bundles: CacheBundleInfo[]; shelf_bytes: number }

export interface AppCacheDeps {
    root: string;
    verify: () => VerifyOptions;
    now?: () => number;
}

interface Meta { last_used: number; bytes: number }

export class AppCache {
    private readonly now: () => number;
    private readonly pins = new Map<string, number>();
    private readonly verifiedThisRun = new Set<string>();
    private readonly lastTouch = new Map<string, number>();

    constructor(private readonly deps: AppCacheDeps) {
        this.now = deps.now ?? Date.now;
    }

    private bundleDir(h: string): string {
        if (!HASH_RE.test(h)) throw new MiniappHostError('MINIAPP_BAD_INPUT', 'bundle hash');
        return path.join(this.deps.root, 'cache', h);
    }
    private shelfRoot(): string { return path.join(this.deps.root, 'files'); }

    // ---- budget ---------------------------------------------------------
    async getBudget(): Promise<number> {
        try {
            const j = JSON.parse(await fs.readFile(path.join(this.deps.root, 'settings.json'), 'utf8')) as { budget_bytes?: unknown };
            if (typeof j.budget_bytes === 'number' && Number.isFinite(j.budget_bytes)) return clampBudget(j.budget_bytes);
        } catch { /* default */ }
        return DEFAULT_BUDGET_BYTES;
    }
    async setBudget(bytes: number): Promise<number> {
        if (typeof bytes !== 'number' || !Number.isFinite(bytes)) throw new MiniappHostError('MINIAPP_BAD_INPUT', 'budget');
        const v = clampBudget(Math.floor(bytes));
        await fs.mkdir(this.deps.root, { recursive: true });
        await fs.writeFile(path.join(this.deps.root, 'settings.json'), JSON.stringify({ budget_bytes: v }));
        await this.sweep();
        return v;
    }

    // ---- pins -----------------------------------------------------------
    pin(h: string): void { this.pins.set(h, (this.pins.get(h) ?? 0) + 1); }
    unpin(h: string): void {
        const n = (this.pins.get(h) ?? 0) - 1;
        if (n <= 0) this.pins.delete(h); else this.pins.set(h, n);
    }
    isPinned(h: string): boolean { return this.pins.has(h); }

    // ---- store / open ---------------------------------------------------
    async has(h: string): Promise<boolean> {
        try { await fs.access(path.join(this.bundleDir(h), 'release.json')); return true; } catch { return false; }
    }

    /**
     * Verify every file against the signed record and install the bundle
     * atomically (write to a temp dir, rename). `files` maps path → bytes and must
     * cover the whole list.
     */
    async store(recordIn: unknown, files: ReadonlyMap<string, Uint8Array>, developerKey?: string): Promise<MiniappRelease> {
        const rec = verifyReleaseRecord(recordIn, this.verifyFor(developerKey));
        for (const f of rec.files) {
            const b = files.get(f.path);
            if (!b) throw new MiniappHostError('MINIAPP_HASH_MISMATCH', `${f.path} was not delivered`);
            verifyFileBytes(rec, f.path, b);
        }
        if (files.size !== rec.files.length) throw new MiniappHostError('MINIAPP_HASH_MISMATCH', 'extra files delivered');
        const dest = this.bundleDir(rec.bundle_hash);
        const tmp = `${dest}.tmp-${process.pid}-${this.now()}`;
        await fs.rm(tmp, { recursive: true, force: true });
        try {
            for (const f of rec.files) {
                const p = path.join(tmp, 'files', ...f.path.split('/'));
                await fs.mkdir(path.dirname(p), { recursive: true });
                await fs.writeFile(p, files.get(f.path)!);
            }
            const bytes = rec.files.reduce((n, f) => n + f.bytes, 0);
            await fs.writeFile(path.join(tmp, 'release.json'), JSON.stringify(rec));
            if (developerKey) await fs.writeFile(path.join(tmp, 'developer.json'), JSON.stringify({ key: developerKey }));
            await fs.writeFile(path.join(tmp, 'meta.json'), JSON.stringify({ last_used: this.now(), bytes } satisfies Meta));
            await fs.rm(dest, { recursive: true, force: true });
            await fs.mkdir(path.dirname(dest), { recursive: true });
            await fs.rename(tmp, dest);
        } catch (e) {
            await fs.rm(tmp, { recursive: true, force: true });
            throw e;
        }
        this.verifiedThisRun.add(rec.bundle_hash);
        await this.sweep();
        return rec;
    }

    /**
     * Load a cached bundle's release record. The first call per app start re-checks the
     * signature and re-hashes every file; a mismatch deletes the bundle and returns null so
     * the caller refetches.
     */
    /**
     * Store keys for a Cipherline-signed bundle; exactly the one developer key for a "Not reviewed" app's bundle (S5).
     * A developer-signed record can never pass as Cipherline-signed, and the other way round.
     */
    private verifyFor(developerKey: string | undefined): VerifyOptions {
        const base = this.deps.verify();
        return developerKey ? { ...base, pubkeys: [developerKey] } : base;
    }

    /** The developer key a cached bundle was stored with (undefined = Cipherline-signed). */
    async developerKeyOf(h: string): Promise<string | undefined> {
        try {
            const j = JSON.parse(await fs.readFile(path.join(this.bundleDir(h), 'developer.json'), 'utf8')) as { key?: unknown };
            return typeof j.key === 'string' ? j.key : undefined;
        } catch { return undefined; }
    }

    async open(h: string, expectDeveloperKey?: string): Promise<MiniappRelease | null> {
        const dir = this.bundleDir(h);
        let rec: MiniappRelease;
        try {
            const devKey = await this.developerKeyOf(h);
            // Asked for a developer-signed bundle: the stored key must be exactly the pinned one.
            if (expectDeveloperKey !== undefined && devKey !== expectDeveloperKey) throw new MiniappHostError('MINIAPP_KEY_CHANGED', 'cached bundle signed by another key');
            rec = verifyReleaseRecord(JSON.parse(await fs.readFile(path.join(dir, 'release.json'), 'utf8')), this.verifyFor(devKey));
            if (rec.bundle_hash !== h) throw new MiniappHostError('MINIAPP_BAD_RELEASE', 'directory/hash differ');
        } catch (e) {
            if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null;
            await this.remove(h);
            return null;
        }
        if (!this.verifiedThisRun.has(h)) {
            try {
                for (const f of rec.files) verifyFileBytes(rec, f.path, await fs.readFile(path.join(dir, 'files', ...f.path.split('/'))));
            } catch {
                await this.remove(h);
                return null;
            }
            this.verifiedThisRun.add(h);
        }
        await this.touch(h);
        return rec;
    }

    /** Read one file of a bundle that `open()` accepted. Only paths in the release exist. */
    async readFile(rec: MiniappRelease, p: string): Promise<Buffer | null> {
        if (!rec.files.some((f) => f.path === p)) return null;
        try { return await fs.readFile(path.join(this.bundleDir(rec.bundle_hash), 'files', ...p.split('/'))); } catch { return null; }
    }

    private async touch(h: string): Promise<void> {
        const t = this.now();
        if (t - (this.lastTouch.get(h) ?? 0) < TOUCH_THROTTLE_MS) return;
        this.lastTouch.set(h, t);
        try {
            const mp = path.join(this.bundleDir(h), 'meta.json');
            const m = JSON.parse(await fs.readFile(mp, 'utf8')) as Meta;
            await fs.writeFile(mp, JSON.stringify({ ...m, last_used: t }));
        } catch { /* a cache miss next time, nothing worse */ }
    }

    async remove(h: string): Promise<void> {
        this.verifiedThisRun.delete(h);
        await fs.rm(this.bundleDir(h), { recursive: true, force: true });
    }

    // ---- shelf files (sealed; opened on use) -----------------------------
    private shelfPath(installId: string, name: string): string {
        if (!/^[A-Za-z0-9-]{1,64}$/.test(installId) || !/^[A-Za-z0-9._-]{1,128}$/.test(name) || name.startsWith('.')) {
            throw new MiniappHostError('MINIAPP_BAD_INPUT', 'shelf file name');
        }
        return path.join(this.shelfRoot(), installId, name);
    }
    async putShelfFile(installId: string, name: string, sealed: Uint8Array): Promise<void> {
        const p = this.shelfPath(installId, name);
        await fs.mkdir(path.dirname(p), { recursive: true });
        await fs.writeFile(p, sealed);
        const t = new Date(this.now());
        await fs.utimes(p, t, t); // recency for LRU uses the cache's clock
        await this.sweep();
    }
    async getShelfFile(installId: string, name: string): Promise<Buffer | null> {
        const p = this.shelfPath(installId, name);
        try {
            const b = await fs.readFile(p);
            const t = new Date(this.now());
            await fs.utimes(p, t, t); // recency for LRU
            return b;
        } catch { return null; }
    }
    async removeInstallShelf(installId: string): Promise<void> {
        this.shelfPath(installId, 'x');
        await fs.rm(path.join(this.shelfRoot(), installId), { recursive: true, force: true });
    }

    // ---- accounting and eviction ------------------------------------------
    private async entries(): Promise<Array<{ kind: 'bundle' | 'shelf'; key: string; dir: string; bytes: number; lastUsed: number; rec?: MiniappRelease }>> {
        const out: Array<{ kind: 'bundle' | 'shelf'; key: string; dir: string; bytes: number; lastUsed: number; rec?: MiniappRelease }> = [];
        const cacheDir = path.join(this.deps.root, 'cache');
        for (const name of await safeReaddir(cacheDir)) {
            const dir = path.join(cacheDir, name);
            if (!HASH_RE.test(name)) { await fs.rm(dir, { recursive: true, force: true }); continue; } // stray temp dirs
            try {
                const m = JSON.parse(await fs.readFile(path.join(dir, 'meta.json'), 'utf8')) as Meta;
                out.push({ kind: 'bundle', key: name, dir, bytes: m.bytes, lastUsed: m.last_used });
            } catch { await fs.rm(dir, { recursive: true, force: true }); }
        }
        for (const inst of await safeReaddir(this.shelfRoot())) {
            for (const name of await safeReaddir(path.join(this.shelfRoot(), inst))) {
                const p = path.join(this.shelfRoot(), inst, name);
                try { const st = await fs.stat(p); out.push({ kind: 'shelf', key: `${inst}/${name}`, dir: p, bytes: st.size, lastUsed: st.mtimeMs }); } catch { /* gone */ }
            }
        }
        return out;
    }

    async sweep(): Promise<{ evicted: number }> {
        const budget = await this.getBudget();
        const now = this.now();
        let list = await this.entries();
        let evicted = 0;
        const drop = async (e: (typeof list)[number]): Promise<void> => {
            await fs.rm(e.dir, { recursive: true, force: true });
            if (e.kind === 'bundle') this.verifiedThisRun.delete(e.key);
            evicted++;
        };
        // 1. Unused for 30 days (never a bundle in use).
        for (const e of list) {
            if (e.kind === 'bundle' && this.isPinned(e.key)) continue;
            if (now - e.lastUsed > UNUSED_DAYS * DAY_MS) await drop(e);
        }
        list = (await this.entries());
        // 2. Over budget: least recently used first.
        let used = list.reduce((n, e) => n + e.bytes, 0);
        for (const e of [...list].sort((a, b) => a.lastUsed - b.lastUsed)) {
            if (used <= budget) break;
            if (e.kind === 'bundle' && this.isPinned(e.key)) continue;
            await drop(e);
            used -= e.bytes;
        }
        return { evicted };
    }

    async status(): Promise<CacheStatus> {
        const list = await this.entries();
        const bundles: CacheBundleInfo[] = [];
        for (const e of list.filter((x) => x.kind === 'bundle')) {
            try {
                const r = JSON.parse(await fs.readFile(path.join(e.dir, 'release.json'), 'utf8')) as MiniappRelease;
                bundles.push({ bundle_hash: e.key, app_id: r.app_id, version: r.version, bytes: e.bytes, last_used: e.lastUsed, in_use: this.isPinned(e.key) });
            } catch { /* skipped */ }
        }
        const shelf = list.filter((x) => x.kind === 'shelf').reduce((n, e) => n + e.bytes, 0);
        return { used_bytes: list.reduce((n, e) => n + e.bytes, 0), budget_bytes: await this.getBudget(), bundles, shelf_bytes: shelf };
    }

    /** "Clear app cache" in Settings → Storage: everything not in use. */
    async clear(): Promise<void> {
        for (const e of await this.entries()) {
            if (e.kind === 'bundle' && this.isPinned(e.key)) continue;
            await fs.rm(e.dir, { recursive: true, force: true });
            if (e.kind === 'bundle') this.verifiedThisRun.delete(e.key);
        }
    }
}

export function clampBudget(n: number): number { return Math.min(MAX_BUDGET_BYTES, Math.max(MIN_BUDGET_BYTES, n)); }

async function safeReaddir(d: string): Promise<string[]> {
    try { return await fs.readdir(d); } catch { return []; }
}
