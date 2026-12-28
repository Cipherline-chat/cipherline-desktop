/**
 * Where this device's local data lives: the pointer, the move journal and the
 * store marker. Design: docs/plans/desktop-storage-location.md.
 *
 * The whole Electron `userData` folder is what moves (IndexedDB history, the
 * SecureStore vault, the master key file and, on Windows, Chromium's `Local
 * State` that holds safeStorage's own key — they only work together). The
 * DEFAULT userData folder is the "bootstrap" folder: it never moves and always
 * holds the pointer that says where the data went.
 *
 * No `electron` import: everything here is unit-testable (storage-location.test.ts).
 */
import * as nodeFs from 'fs';
import * as nodePath from 'path';
import * as nodeCrypto from 'crypto';

/** In the bootstrap folder. Absent = the data is in the bootstrap (default) folder. */
export const POINTER_FILE = 'storage-location.json';
/** In the bootstrap folder while a move is in flight. */
export const JOURNAL_FILE = 'storage-move.json';
/** The storage shell's own throw-away Chromium profile (never the user's). */
export const SHELL_PROFILE_DIR = 'storage-shell';
/** Local HTTP disk cache while the data lives elsewhere. */
export const LOCAL_CACHE_DIR = 'storage-cache';
/** Prefix of folders that hold things moved out of the way instead of deleted. */
export const SET_ASIDE_PREFIX = 'storage-set-aside-';
/** In a chosen location's store folder; written only after a verified copy. */
export const MARKER_FILE = 'cipherline-store.json';
/** A chosen folder X holds the store in X/<STORE_SUBDIR>, never loose in X. */
export const STORE_SUBDIR = 'Cipherline';

/** Bootstrap-folder entries that belong to this feature: never copied, never deleted by a cleanup. */
export function isBootstrapEntry(name: string): boolean {
    return name === POINTER_FILE
        || name === `${POINTER_FILE}.tmp`
        || name === JOURNAL_FILE
        || name === `${JOURNAL_FILE}.tmp`
        || name === SHELL_PROFILE_DIR
        || name === LOCAL_CACHE_DIR
        || name.startsWith(SET_ASIDE_PREFIX);
}

/**
 * Top-level profile entries that are not copied: Chromium rebuilds the caches,
 * the singleton files are live locks of a running process (and symlinks on
 * Linux), crash dumps are not history and `backup-staging` is a spool.
 */
const SKIP_TOP_LEVEL = new Set([
    'Cache', 'Code Cache', 'GPUCache', 'DawnCache', 'DawnGraphiteCache', 'DawnWebGPUCache',
    'GrShaderCache', 'GraphiteDawnCache', 'ShaderCache', 'Crashpad', 'blob_storage',
    'SingletonLock', 'SingletonCookie', 'SingletonSocket', 'lockfile', 'DevToolsActivePort',
    'backup-staging',
]);

/**
 * The safe copies of the message store stay behind too: they are hard links, so
 * a move would write every message file twice, and the first start from the new
 * folder makes a new copy. What is known about a loss (store-safety.ts) goes along.
 */
export function isSafetyCopy(rel: string): boolean {
    const parts = rel.split(/[\\/]/);
    return parts[0] === 'store-safety' && parts.length >= 3 && parts[2] !== 'state.json';
}

/** True when a top-level entry of a profile folder is left behind by a move. */
export function isSkippedProfileEntry(name: string): boolean {
    return SKIP_TOP_LEVEL.has(name) || isBootstrapEntry(name) || name === MARKER_FILE;
}

export interface StoragePointer {
    v: 1;
    /** Absolute path of the store folder (X/Cipherline). */
    path: string;
    /** Random id, equal to the marker's in that folder. */
    storeId: string;
}

export type MovePhase = 'pending' | 'copying' | 'verified' | 'switched';

export interface MoveJournal {
    v: 1;
    id: string;
    /** Store folder the data is in now. */
    from: string;
    /** Store folder the data goes to. */
    to: string;
    /** True when `to` is the bootstrap (default) folder. */
    toDefault: boolean;
    /** Marker id the target gets (unused when toDefault). */
    storeId: string;
    /** The app process that asked for the move; the copy waits for it to exit. */
    pid: number;
    phase: MovePhase;
    createdAt: number;
}

export interface StoreMarker { v: 1; storeId: string }

export type FsLike = Pick<typeof nodeFs,
    'readFileSync' | 'writeFileSync' | 'renameSync' | 'rmSync' | 'existsSync' | 'openSync' | 'fsyncSync' | 'closeSync' | 'mkdirSync'>;

export function newStoreId(): string {
    return nodeCrypto.randomUUID();
}

/** `null` = file absent. Throws `StorageFileCorrupt` for anything unreadable or malformed. */
function readJson(fs: FsLike, file: string): unknown | null {
    let raw: string;
    try {
        raw = fs.readFileSync(file, 'utf8') as string;
    } catch (e) {
        if ((e as NodeJS.ErrnoException)?.code === 'ENOENT') return null;
        throw new StorageFileCorrupt(file, (e as NodeJS.ErrnoException)?.code ?? 'read');
    }
    try {
        return JSON.parse(raw);
    } catch {
        throw new StorageFileCorrupt(file, 'json');
    }
}

export class StorageFileCorrupt extends Error {
    constructor(readonly file: string, readonly why: string) {
        super(`${nodePath.basename(file)} is unreadable (${why})`);
        this.name = 'StorageFileCorrupt';
    }
}

function isObj(v: unknown): v is Record<string, unknown> {
    return typeof v === 'object' && v !== null && !Array.isArray(v);
}

export function parsePointer(v: unknown): StoragePointer | null {
    if (!isObj(v) || v.v !== 1) return null;
    if (typeof v.path !== 'string' || (!nodePath.isAbsolute(v.path) && !isWindowsAbsolute(v.path))) return null;
    if (typeof v.storeId !== 'string' || !v.storeId) return null;
    return { v: 1, path: v.path, storeId: v.storeId };
}

const PHASES: readonly MovePhase[] = ['pending', 'copying', 'verified', 'switched'];

export function parseJournal(v: unknown): MoveJournal | null {
    if (!isObj(v) || v.v !== 1) return null;
    const { id, from, to, toDefault, storeId, pid, phase, createdAt } = v;
    if (typeof id !== 'string' || typeof from !== 'string' || typeof to !== 'string') return null;
    if (typeof toDefault !== 'boolean' || typeof storeId !== 'string') return null;
    if (typeof pid !== 'number' || !Number.isInteger(pid)) return null;
    if (typeof phase !== 'string' || !PHASES.includes(phase as MovePhase)) return null;
    if (typeof createdAt !== 'number') return null;
    return { v: 1, id, from, to, toDefault, storeId, pid, phase: phase as MovePhase, createdAt };
}

export function parseMarker(v: unknown): StoreMarker | null {
    if (!isObj(v) || v.v !== 1 || typeof v.storeId !== 'string' || !v.storeId) return null;
    return { v: 1, storeId: v.storeId };
}

function isWindowsAbsolute(p: string): boolean {
    return /^[A-Za-z]:[\\/]/.test(p) || /^\\\\/.test(p);
}

/** `null` = no pointer (default location). Throws StorageFileCorrupt when present but unusable. */
export function readPointer(fs: FsLike, bootstrapDir: string): StoragePointer | null {
    const file = nodePath.join(bootstrapDir, POINTER_FILE);
    const raw = readJson(fs, file);
    if (raw === null) return null;
    const p = parsePointer(raw);
    if (!p) throw new StorageFileCorrupt(file, 'shape');
    return p;
}

export function readJournal(fs: FsLike, bootstrapDir: string): MoveJournal | null {
    const file = nodePath.join(bootstrapDir, JOURNAL_FILE);
    const raw = readJson(fs, file);
    if (raw === null) return null;
    const j = parseJournal(raw);
    if (!j) throw new StorageFileCorrupt(file, 'shape');
    return j;
}

export function readMarker(fs: FsLike, storeDir: string): StoreMarker | null {
    const raw = readJson(fs, nodePath.join(storeDir, MARKER_FILE));
    return raw === null ? null : parseMarker(raw);
}

/** Write `data` to `file` via a fsynced temp file and a rename, so a crash leaves the old or the new file, never half. */
export function writeJsonAtomic(fs: FsLike, file: string, data: unknown): void {
    const tmp = `${file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(data), { mode: 0o600 });
    const fd = fs.openSync(tmp, 'r+');
    try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
    fs.renameSync(tmp, file);
}

export function writePointer(fs: FsLike, bootstrapDir: string, p: { path: string; storeId: string }): void {
    writeJsonAtomic(fs, nodePath.join(bootstrapDir, POINTER_FILE), { v: 1, path: p.path, storeId: p.storeId });
}

export function clearPointer(fs: FsLike, bootstrapDir: string): void {
    fs.rmSync(nodePath.join(bootstrapDir, POINTER_FILE), { force: true });
}

export function writeJournal(fs: FsLike, bootstrapDir: string, j: MoveJournal): void {
    writeJsonAtomic(fs, nodePath.join(bootstrapDir, JOURNAL_FILE), j);
}

export function clearJournal(fs: FsLike, bootstrapDir: string): void {
    fs.rmSync(nodePath.join(bootstrapDir, JOURNAL_FILE), { force: true });
}

export function writeMarker(fs: FsLike, storeDir: string, storeId: string): void {
    writeJsonAtomic(fs, nodePath.join(storeDir, MARKER_FILE), { v: 1, storeId });
}

// ── The boot decision ────────────────────────────────────────────────────────

/** Result of checking a store folder against the pointer. */
export type StoreCheck = 'ok' | 'missing-dir' | 'missing-marker' | 'other-store' | 'error' | 'timeout';

export type MissingReason = StoreCheck | 'pointer-corrupt' | 'journal-corrupt';

export type BootDecision =
    | { kind: 'default' }
    | { kind: 'relocated'; dir: string; storeId: string }
    | { kind: 'missing'; dir: string | null; storeId: string | null; reason: MissingReason }
    | { kind: 'move'; journal: MoveJournal };

export interface BootInputs {
    /** Thunks so a corrupt file is reported as a decision, not a crash. */
    readJournal: () => MoveJournal | null;
    readPointer: () => StoragePointer | null;
    checkStore: (dir: string, storeId: string) => StoreCheck;
    smokeTest: boolean;
}

export function decideBoot(inp: BootInputs): BootDecision {
    if (inp.smokeTest) return { kind: 'default' };
    let journal: MoveJournal | null;
    try {
        journal = inp.readJournal();
    } catch {
        // A move journal we cannot read: we do not know whether the pointer was
        // already switched. The pointer itself is still the truth (it is the commit
        // point), so fall through to it — but never resume or clean anything up.
        journal = null;
    }
    if (journal) return { kind: 'move', journal };

    let pointer: StoragePointer | null;
    try {
        pointer = inp.readPointer();
    } catch {
        return { kind: 'missing', dir: null, storeId: null, reason: 'pointer-corrupt' };
    }
    if (!pointer) return { kind: 'default' };
    const check = inp.checkStore(pointer.path, pointer.storeId);
    if (check === 'ok') return { kind: 'relocated', dir: pointer.path, storeId: pointer.storeId };
    return { kind: 'missing', dir: pointer.path, storeId: pointer.storeId, reason: check };
}

/** Synchronous store check, for tests and for the worker thread that runs it at boot. */
export function checkStoreSync(fs: Pick<typeof nodeFs, 'statSync' | 'readFileSync'>, dir: string, storeId: string): StoreCheck {
    try {
        const st = fs.statSync(dir);
        if (!st.isDirectory()) return 'missing-dir';
    } catch (e) {
        const code = (e as NodeJS.ErrnoException)?.code;
        return code === 'ENOENT' || code === 'ENOTDIR' ? 'missing-dir' : 'error';
    }
    let raw: string;
    try {
        raw = fs.readFileSync(nodePath.join(dir, MARKER_FILE), 'utf8') as string;
    } catch (e) {
        return (e as NodeJS.ErrnoException)?.code === 'ENOENT' ? 'missing-marker' : 'error';
    }
    let m: StoreMarker | null = null;
    try { m = parseMarker(JSON.parse(raw)); } catch { m = null; }
    if (!m) return 'missing-marker';
    return m.storeId === storeId ? 'ok' : 'other-store';
}

// ── Choosing a target ───────────────────────────────────────────────────────

/** Normalise for comparisons: resolved, no trailing separator, case-folded on Windows/macOS. */
export function normForCompare(p: string, platform: NodeJS.Platform): string {
    const lib = platform === 'win32' ? nodePath.win32 : nodePath.posix;
    let r = lib.resolve(p);
    if (r.length > 1 && (r.endsWith('/') || r.endsWith('\\')) && !/^[A-Za-z]:\\$/.test(r)) r = r.slice(0, -1);
    return platform === 'win32' || platform === 'darwin' ? r.toLowerCase() : r;
}

export function isInsideOrEqual(parent: string, child: string, platform: NodeJS.Platform): boolean {
    const a = normForCompare(parent, platform);
    const b = normForCompare(child, platform);
    if (a === b) return true;
    const sep = platform === 'win32' ? '\\' : '/';
    return b.startsWith(a.endsWith(sep) ? a : a + sep);
}

export type TargetProblem =
    | 'not-absolute'
    | 'same-as-current'
    | 'inside-current'
    | 'contains-current'
    | 'inside-bootstrap';

/**
 * Path rules for a chosen folder `picked` (the store goes to picked/Cipherline).
 * `currentStoreDir` is where the data is now (the bootstrap folder when default).
 */
export function targetPathProblem(picked: string, currentStoreDir: string, bootstrapDir: string, platform: NodeJS.Platform): TargetProblem | null {
    const lib = platform === 'win32' ? nodePath.win32 : nodePath.posix;
    if (!lib.isAbsolute(picked)) return 'not-absolute';
    const target = lib.join(picked, STORE_SUBDIR);
    if (normForCompare(target, platform) === normForCompare(currentStoreDir, platform)) return 'same-as-current';
    if (isInsideOrEqual(currentStoreDir, target, platform)) return 'inside-current';
    if (isInsideOrEqual(target, currentStoreDir, platform)) return 'contains-current';
    if (isInsideOrEqual(bootstrapDir, target, platform)) return 'inside-bootstrap';
    return null;
}
