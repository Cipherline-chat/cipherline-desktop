/**
 * gifFolders — folders for saved (favorite) GIFs. Plain data, no DOM/IPC, so
 * it is unit-testable and shared by storage, sync and the picker.
 *
 * Model:
 *   • a folder is `{ id, name, createdAt, at }`; `at` is the time of its last
 *     change (create / rename / delete), `deleted: true` makes it a TOMBSTONE;
 *   • a GIF is in a folder when its entry carries `folderId`. No folderId, or a
 *     folderId naming a folder that doesn't exist (deleted, or not synced yet),
 *     means "not in a folder" — the picker shows it under Favorites.
 *
 * Sync: folders travel in the same encrypted GIF-library snapshot as the
 * entries (gifLibraryTransport), merged last-write-wins per folder id with
 * tombstones, exactly like the entries themselves. A snapshot with no
 * `folders` field (an older client) says nothing about folders and changes
 * none. Moving a GIF re-stamps that GIF's ledger entry, so the move wins the
 * per-GIF merge like any other edit.
 *
 * Folder names are the user's own text and never leave the encrypted library
 * (local store, encrypted sync slot, encrypted backup). Nothing here is ever
 * sent to KLIPY or the server in the clear.
 */

export interface GifFolder {
    id: string;
    name: string;
    createdAt: number;
    /** Last change (create, rename, delete). Merge order. */
    at: number;
    /** A tombstone: the folder was deleted at `at`. */
    deleted?: true;
}

export const GIF_FOLDER_NAME_MAX = 32;
export const GIF_FOLDERS_MAX = 50;
/** Tombstones older than this are forgotten (same window as the GIF ledger). */
export const GIF_FOLDER_TOMBSTONE_TTL_MS = 30 * 24 * 60 * 60 * 1000;

const ID_RE = /^[A-Za-z0-9_-]{1,64}$/;

/** Trim, collapse whitespace, drop control characters. '' when nothing is left. */
export function cleanFolderName(raw: string): string {
    // eslint-disable-next-line no-control-regex -- stripping control characters is the point
    return String(raw ?? '').replace(/[\u0000-\u001f\u007f]/g, '').replace(/\s+/g, ' ').trim().slice(0, GIF_FOLDER_NAME_MAX);
}

/** A well-formed folder (or tombstone). Snapshots are untrusted input. */
export function isValidFolder(f: unknown): f is GifFolder {
    if (!f || typeof f !== 'object') return false;
    const c = f as Partial<GifFolder>;
    if (typeof c.id !== 'string' || !ID_RE.test(c.id)) return false;
    if (typeof c.createdAt !== 'number' || !Number.isFinite(c.createdAt)) return false;
    if (typeof c.at !== 'number' || !Number.isFinite(c.at)) return false;
    if (c.deleted !== undefined && c.deleted !== true) return false;
    if (typeof c.name !== 'string') return false;
    if (!c.deleted && (cleanFolderName(c.name) !== c.name || c.name.length === 0)) return false;
    return true;
}

/** Keep only valid folders, one per id (the newest), in display order. */
export function parseFolders(raw: unknown): GifFolder[] {
    if (!Array.isArray(raw)) return [];
    return mergeGifFolders([], raw.filter(isValidFolder));
}

/** Display / storage order: oldest first, id as the tiebreak. */
function sortFolders(list: GifFolder[]): GifFolder[] {
    return [...list].sort((a, b) => a.createdAt - b.createdAt || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

/** Which of two versions of one folder wins. Deterministic on both sides. */
function newer(a: GifFolder, b: GifFolder): GifFolder {
    if (a.at !== b.at) return a.at > b.at ? a : b;
    // Tie: keep the folder rather than the deletion (the data-preserving side),
    // then the lexically smaller name so both devices pick the same one.
    if (!!a.deleted !== !!b.deleted) return a.deleted ? b : a;
    return a.name <= b.name ? a : b;
}

/** Merge two folder lists. Commutative and idempotent. */
export function mergeGifFolders(local: readonly GifFolder[], remote: readonly GifFolder[]): GifFolder[] {
    const byId = new Map<string, GifFolder>();
    for (const f of [...local, ...remote]) {
        if (!isValidFolder(f)) continue;
        const have = byId.get(f.id);
        byId.set(f.id, have ? newer(have, f) : f);
    }
    return sortFolders([...byId.values()]);
}

export function sameFolders(a: readonly GifFolder[] | undefined, b: readonly GifFolder[] | undefined): boolean {
    const x = a ?? [], y = b ?? [];
    if (x.length !== y.length) return false;
    for (let i = 0; i < x.length; i++) {
        const p = x[i], q = y[i];
        if (p.id !== q.id || p.name !== q.name || p.at !== q.at || p.createdAt !== q.createdAt || !!p.deleted !== !!q.deleted) return false;
    }
    return true;
}

/** Live (not deleted) folders, in display order. */
export function liveFolders(list: readonly GifFolder[] | undefined): GifFolder[] {
    return (list ?? []).filter(f => !f.deleted);
}

/** Drop tombstones older than the TTL. Returns the same array when nothing changed. */
export function pruneGifFolders(list: GifFolder[], now: number, maxAgeMs = GIF_FOLDER_TOMBSTONE_TTL_MS): GifFolder[] {
    const kept = list.filter(f => !f.deleted || now - f.at < maxAgeMs);
    return kept.length === list.length ? list : kept;
}

/** A stamp that beats whatever this folder already holds (clock-skew safe). */
function stampAfter(prev: GifFolder | undefined, now: number): number {
    return prev && prev.at >= now ? prev.at + 1 : now;
}

export type FolderNameProblem = 'empty' | 'duplicate' | 'full';

/** Why this name can't be used for a new folder / a rename, or null. */
export function folderNameProblem(list: readonly GifFolder[] | undefined, name: string, exceptId?: string): FolderNameProblem | null {
    const clean = cleanFolderName(name);
    if (!clean) return 'empty';
    const live = liveFolders(list);
    const lower = clean.toLocaleLowerCase();
    if (live.some(f => f.id !== exceptId && f.name.toLocaleLowerCase() === lower)) return 'duplicate';
    if (!exceptId && live.length >= GIF_FOLDERS_MAX) return 'full';
    return null;
}

export function createFolderIn(list: readonly GifFolder[], id: string, name: string, now: number): GifFolder[] {
    const clean = cleanFolderName(name);
    if (!clean || !ID_RE.test(id)) return [...list];
    return mergeGifFolders(list, [{ id, name: clean, createdAt: now, at: stampAfter(list.find(f => f.id === id), now) }]);
}

export function renameFolderIn(list: readonly GifFolder[], id: string, name: string, now: number): GifFolder[] {
    const clean = cleanFolderName(name);
    const prev = list.find(f => f.id === id && !f.deleted);
    if (!prev || !clean || clean === prev.name) return [...list];
    return list.map(f => (f.id === id ? { ...f, name: clean, at: stampAfter(prev, now) } : f));
}

export function deleteFolderIn(list: readonly GifFolder[], id: string, now: number): GifFolder[] {
    const prev = list.find(f => f.id === id && !f.deleted);
    if (!prev) return [...list];
    return list.map(f => (f.id === id ? { id: f.id, name: '', createdAt: f.createdAt, at: stampAfter(prev, now), deleted: true as const } : f));
}

/** The folder a GIF shows under: its folderId if that folder is live, else null. */
export function effectiveFolderId(folderId: string | undefined, live: ReadonlySet<string>): string | null {
    return folderId && live.has(folderId) ? folderId : null;
}

/** Up to two letters for a folder's rail tile ("Reaction GIFs" → "RG"). */
export function folderInitials(name: string): string {
    // Words that carry a letter, digit or emoji ("Cats & dogs" → "CD", not "C&").
    const words = cleanFolderName(name).split(' ').filter(w => /[\p{L}\p{N}\p{Extended_Pictographic}]/u.test(w));
    if (words.length === 0) return '?';
    const first = Array.from(words[0]);
    if (words.length === 1) return first.slice(0, 2).join('').toLocaleUpperCase();
    return (first[0] + (Array.from(words[1])[0] ?? '')).toLocaleUpperCase();
}
