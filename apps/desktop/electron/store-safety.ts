/**
 * A safe copy of the message store, and what to do when the store is lost.
 *
 * WHY (2026-12-28): the page's IndexedDB is the only copy of a member's history
 * on this device. When one of its small bookkeeping files is damaged, Chromium
 * deletes ALL of it and hands the page an empty store, which used to look
 * exactly like a new install: signed out, no chats, no message. Reproduced with
 * eight wrong bytes in the index, the log, the pointer or a table.
 *
 * WHAT IT DOES
 *  1. Before any window opens the store, `prepare()` reads it the way the
 *     engine will (leveldb-files.ts). What does not read is put right from a
 *     copy first; an unfinished last write (a power cut) is cut off.
 *  2. Then it takes a copy (`start`). Only when the page says the store loaded
 *     does that become `good`; until then the previous `good` stays. While the
 *     app runs a newer copy (`recent`) is taken every 15 minutes if something
 *     was written.
 *  3. The page reports what it got. A store that was there and came back empty
 *     is a LOSS: it is written down in state.json, so it is still known at the
 *     next start, and no copy is taken or replaced until it is settled. The
 *     newest copy that reads is put back, each one tried once. When none is
 *     left the page shows StoreLostScreen instead of the sign-in screen.
 *
 * ON DISK, in <userData>/store-safety/<origin>/
 *   state.json          what is known: see State
 *   g<n>/blob/          the message files, HARD LINKS to the live ones (they
 *                       never change), one pool shared by the copies below
 *   g<n>/good|recent|start|damaged/
 *                       the small files, real copies, plus copy.json with the
 *                       names of the message files that belong to it
 *   put/                a copy on its way back into place
 * Folders ending in .part are unfinished and are removed at the next start.
 *
 * WHY the small files are copied and not linked: a link is the same file, so
 * bytes that go bad in place go bad in the copy too. They are about 1 % of the
 * store (5 MB for 565 MB of messages), and a table that has not changed is
 * linked from the previous COPY, so this costs little.
 *
 * DISK: a link keeps a message file alive after the store dropped it. So a
 * `good` copy older than a day, or one that keeps more than PINNED_MAX alive,
 * is replaced by a checked newer copy while the app runs. That also bounds how
 * long a deleted message can stay on disk (still encrypted) because of this.
 *
 * Nothing here knows a key or reads a message, and nothing logs a file's
 * contents. Everything is best effort except the loss itself: a copy that
 * cannot be made never stops the app from starting.
 */

import * as fsp from 'node:fs/promises';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { healStore, listStore, scanLog, type Healed, type LogMark } from './leveldb-files';

const DAY = 24 * 60 * 60_000;
export const REFRESH_MS = 15 * 60_000;
export const MARK_MS = 60_000;
const GOOD_MAX_AGE = DAY;
const KEEP_DAMAGED = 14 * DAY;
const PINNED_MAX = 300 * 1024 * 1024;
const PINNED_MAX_LOW = 20 * 1024 * 1024;
const LOW_SPACE = 2 * 1024 * 1024 * 1024;
/** A store with less in it than this, and never seen loading, is a first run that did not finish. */
const SUBSTANCE = 16 * 1024;

type Slot = 'good' | 'recent' | 'start' | 'damaged';
export type Verdict = 'ok' | 'restart' | 'lost';
export type LoadStatus = 'ok' | 'partial' | 'locked' | 'unread' | 'account_unread';

export interface StoreNotice {
  /** restored: an earlier copy was put back. cut: the last part could not be read. */
  kind: 'restored' | 'cut';
  /** Everything up to here is in the store that is in place now, if known. */
  at: number | null;
}

/**
 * A backup written between `copyAt` (null: at any time) and `at` may hold what
 * this store lost, so it must not be replaced without asking.
 */
export interface BackupHold { at: number; copyAt: number | null }

export interface StoreSafetyInfo {
  lost: boolean;
  /** Lost, and putting a copy back failed because the disk is full. */
  space: boolean;
  notice: StoreNotice | null;
  hold: BackupHold | null;
}

interface Candidate { name: string; gen: number; h: Healed; info: CopyInfo; upTo: number | null }
interface CopyInfo { at: number; blobs: string[]; lastSeq: number; weak?: boolean }

interface State {
  v: 1;
  gen: number;
  /** Records in the store when it last loaded; null until it ever did. */
  seen: number | null;
  /** How far the newest log got: a shorter one next time lost its end. */
  mark: LogMark | null;
  loss: {
    at: number;
    why: string;
    /** Copies that were put back and did not hold. */
    tried: string[];
    /** The one in place now, until the page has loaded it. */
    trial: string | null;
    upTo?: number | null;
    /** The files in place are still the ones that were found, not a copy or an emptied store. */
    asFound?: boolean;
  } | null;
  notice: StoreNotice | null;
  hold: BackupHold | null;
  /** The generation of a settled loss, kept for a while as evidence. */
  old: { gen: number; until: number } | null;
  /** The member chose to go on without the lost store; done at the next start. */
  accept?: boolean;
}

const freshState = (gen = 1): State => ({ v: 1, gen, seen: null, mark: null, loss: null, notice: null, hold: null, old: null });

export interface StoreSafetyOptions {
  /** <userData> */
  profile: string;
  /** The page's origin, e.g. http://127.0.0.1:42917 */
  origin: string;
  now?: () => number;
  log?: (line: string) => void;
  /** Tests: stop dead at a named point, as a kill or a full disk would. */
  fault?: (point: string) => void;
}

/** Chromium's folder name for an origin: http://127.0.0.1:42917 → http_127.0.0.1_42917 */
export function originFolder(origin: string): string {
  const u = new URL(origin);
  return `${u.protocol.slice(0, -1)}_${u.hostname.replace(/:/g, '_')}_${u.port || 0}`;
}

const code = (e: unknown): string => (e as NodeJS.ErrnoException)?.code ?? '';
const exists = (p: string): Promise<boolean> => fsp.access(p).then(() => true, () => false);
const rm = (p: string): Promise<void> => fsp.rm(p, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });

/** Rename, with a few tries: on Windows a scanner can hold a file for a moment. */
async function mv(from: string, to: string): Promise<void> {
  for (let i = 0; ; i++) {
    try { await fsp.rename(from, to); return; } catch (e) {
      if (i >= 6 || !['EPERM', 'EBUSY', 'EACCES', 'ENOTEMPTY'].includes(code(e))) throw e;
      await new Promise(r => setTimeout(r, 40 * (i + 1)));
    }
  }
}

/** Run `fn` over `items`, a few at a time. */
async function each<T>(items: readonly T[], fn: (item: T) => Promise<void>, width = 32): Promise<void> {
  let i = 0;
  const worker = async (): Promise<void> => { while (i < items.length) await fn(items[i++]); };
  await Promise.all(Array.from({ length: Math.min(width, items.length) }, worker));
}

/** Every file under `dir`, as names relative to it with forward slashes. */
async function tree(dir: string, prefix = ''): Promise<string[]> {
  const out: string[] = [];
  const entries = await fsp.readdir(dir, { withFileTypes: true }).catch(() => [] as fs.Dirent[]);
  await Promise.all(entries.map(async (e) => {
    if (e.isDirectory()) out.push(...await tree(path.join(dir, e.name), `${prefix}${e.name}/`));
    else if (e.isFile()) out.push(prefix + e.name);
  }));
  return out;
}

export class StoreSafety {
  private readonly profile: string;
  private readonly folder: string;
  private readonly root: string;
  private readonly idb: string;
  private readonly db: string;
  private readonly blob: string;
  private readonly now: () => number;
  private readonly log: (line: string) => void;
  private readonly fault: (point: string) => void;
  private state: State = freshState();
  /**
   * off: not for us (a layout this code does not know). new: nothing was there.
   * ready: a store is in place. lost: nothing readable is left to put in place.
   */
  private mode: 'idle' | 'off' | 'new' | 'ready' | 'lost' = 'idle';
  private space = false;
  /** The store was emptied in this run: the answer stays the same until a restart. */
  private gone: Verdict | null = null;
  /** Message files the store had before the engine opened it. */
  private blobsBefore = 0;
  /** The store in place is an older or other one than the copies are of. */
  private otherStore = false;
  /** `start` is what this run opened (and not a leftover of an earlier one). */
  private tookStart = false;
  /** The page has the store loaded: copies may be taken while it runs. */
  private loadedOk = false;
  private links = true;
  private busy: Promise<unknown> = Promise.resolve();
  private lastRefresh = 0;
  private refreshedMark: LogMark | null = null;
  private timer: ReturnType<typeof setInterval> | null = null;
  private prepared: Promise<void> | null = null;

  constructor(opts: StoreSafetyOptions) {
    this.profile = opts.profile;
    this.folder = originFolder(opts.origin);
    this.root = path.join(opts.profile, 'store-safety', this.folder);
    this.idb = path.join(opts.profile, 'IndexedDB');
    this.db = path.join(this.idb, `${this.folder}.indexeddb.leveldb`);
    this.blob = path.join(this.idb, `${this.folder}.indexeddb.blob`);
    this.now = opts.now ?? Date.now;
    this.log = opts.log ?? (() => {});
    this.fault = opts.fault ?? (() => {});
  }

  private gen(n = this.state.gen): string { return path.join(this.root, `g${n}`); }
  private slot(name: string, n?: number): string { return path.join(this.gen(n), name); }

  // ── State ──────────────────────────────────────────────────────────────────

  private async load(): Promise<void> {
    const raw = await fsp.readFile(path.join(this.root, 'state.json'), 'utf8').catch(() => null);
    try {
      const s = raw === null ? null : JSON.parse(raw) as State;
      if (s?.v === 1 && Number.isInteger(s.gen)) { this.state = { ...freshState(), ...s }; return; }
    } catch { /* unreadable: rebuilt below */ }
    // No state, but copies: use the newest generation there is.
    const gens = (await fsp.readdir(this.root).catch(() => [] as string[])).map(n => Number(/^g(\d+)$/.exec(n)?.[1] ?? 0));
    this.state = freshState(Math.max(1, ...gens));
  }

  /** True when it reached the disk. */
  private async save(): Promise<boolean> {
    const file = path.join(this.root, 'state.json');
    try {
      this.fault('state');
      await fsp.mkdir(this.root, { recursive: true });
      const h = await fsp.open(`${file}.part`, 'w', 0o600);
      try { await h.writeFile(JSON.stringify(this.state)); await h.sync(); } finally { await h.close(); }
      await mv(`${file}.part`, file);
      return true;
    } catch (e) {
      this.log(`state not saved (${code(e)})`);
      return false;
    }
  }

  private async copyInfo(dir: string): Promise<CopyInfo | null> {
    try { return JSON.parse(await fsp.readFile(path.join(dir, 'copy.json'), 'utf8')) as CopyInfo; } catch { return null; }
  }

  // ── Making a copy ──────────────────────────────────────────────────────────

  /** One file, as its own bytes. On a full disk a link is better than nothing. */
  private async copyFile(from: string, to: string): Promise<boolean> {
    try {
      this.fault('copy');
      await fsp.copyFile(from, to, fs.constants.COPYFILE_FICLONE);
      return true;
    } catch (e) {
      if (code(e) !== 'ENOSPC') throw e;
      await rm(to);
      await fsp.link(from, to);
      return false;
    }
  }

  private async linkFile(from: string, to: string): Promise<void> {
    if (this.links) {
      try { this.fault('link'); await fsp.link(from, to); return; } catch (e) {
        if (code(e) === 'EEXIST') return;
        if (!['EPERM', 'ENOTSUP', 'EOPNOTSUPP', 'ENOSYS', 'EXDEV', 'EINVAL', 'EMLINK', 'UNKNOWN', 'EISDIR'].includes(code(e))) throw e;
        if (code(e) !== 'EMLINK') this.links = false;
      }
    }
    await fsp.copyFile(from, `${to}.part`, fs.constants.COPYFILE_FICLONE);
    await mv(`${to}.part`, to);
  }

  /** Put the live message files that the pool does not have yet into it. */
  private async fillPool(names: string[], beforeOpening: boolean): Promise<void> {
    const pool = this.slot('blob');
    const have = new Set(await tree(pool));
    // After a loss the engine goes on from an earlier state and uses numbers
    // again, so the live file of that name can be a newer one. No copy that
    // needs the old one is in this generation.
    const infos = await Promise.all((['good', 'recent'] as const).map(s => this.copyInfo(this.slot(s))));
    const last = Math.max(0, ...infos.map(i => i?.at ?? 0));
    if (last > 0) {
      await each(names.filter(n => have.has(n)), async (n) => {
        const s = await fsp.stat(path.join(this.blob, n)).catch(() => null);
        if (!s || s.mtimeMs <= last || (this.links && (await fsp.stat(path.join(pool, n))).ino === s.ino)) return;
        await fsp.rm(path.join(pool, n), { force: true });
        have.delete(n);
      });
    }
    const missing = names.filter(n => !have.has(n));
    if (missing.length === 0) return;
    await each([...new Set(missing.map(n => path.dirname(n)))], async (d) => { await fsp.mkdir(path.join(pool, d), { recursive: true }); });
    // The first one tells whether this disk can link. If it cannot, copying
    // hundreds of megabytes waits until the app is open.
    for (let i = 0; i < missing.length; i++) {
      if (!this.links && beforeOpening) return;
      if (i === 1 && this.links) {
        await each(missing.slice(1), n => this.linkFile(path.join(this.blob, n), path.join(pool, n)).catch(this.ifThere));
        return;
      }
      if (!this.links && await this.freeSpace() < LOW_SPACE) return;
      await this.linkFile(path.join(this.blob, missing[i]), path.join(pool, missing[i])).catch(this.ifThere);
    }
  }
  /** A live file that went away while we looked is not an error: the store dropped it. */
  private ifThere = (e: unknown): void => { if (code(e) !== 'ENOENT') throw e; };

  private async freeSpace(): Promise<number> {
    try { const s = await fsp.statfs(this.root); return s.bavail * s.bsize; } catch { return Infinity; }
  }

  /**
   * Copy the store into `slot`. `same` names tables that are equal to one in an
   * earlier copy: those are linked from there. While the store is in use, the
   * copy is only kept when nothing was moved around during it and it reads.
   */
  private async copyTo(slot: Slot, same: Map<string, string>, lastSeq: number, live: boolean): Promise<boolean> {
    const part = `${this.slot(slot)}.part`;
    try {
      await rm(part);
      await fsp.mkdir(part, { recursive: true, mode: 0o700 });
      const before = await tree(this.blob);
      await this.fillPool(before, !live);
      this.fault('pool');
      const names = await listStore(this.db);
      let weak = false;
      for (const n of names) {
        const twin = same.get(n);
        const linked = twin ? await fsp.link(twin, path.join(part, n)).then(() => true, () => false) : false;
        if (!linked && !await this.copyFile(path.join(this.db, n), path.join(part, n))) weak = true;
        this.fault('file');
      }
      let blobs = before;
      // A link to a file in use must not be written to below.
      if (live && weak) { await rm(part); return false; }
      if (live) {
        // A move of tables or a new log during the copy: the pieces may not fit.
        const index = names.find(n => n.startsWith('MANIFEST-'));
        const size = async (dir: string): Promise<number> => index ? (await fsp.stat(path.join(dir, index))).size : -1;
        if ((await listStore(this.db)).join() !== names.join() || await size(this.db) !== await size(part)) { await rm(part); return false; }
        const h = await healStore(part, [this.slot('good')]);
        const good = await this.copyInfo(this.slot('good'));
        if ('why' in h || h.lost || (good && !this.otherStore && h.lastSeq < good.lastSeq)) { await rm(part); return false; }
        for (const [n, f] of h.files) if (typeof f !== 'string') await fsp.writeFile(path.join(part, n), f);
        lastSeq = h.lastSeq;
        const after = await tree(this.blob);
        await this.fillPool(after, false);
        blobs = [...new Set([...before, ...after])];
      }
      const info: CopyInfo = { at: this.now(), blobs, lastSeq, ...(weak ? { weak } : {}) };
      await fsp.writeFile(path.join(part, 'copy.json'), JSON.stringify(info), { mode: 0o600 });
      this.fault('rename');
      await this.replace(part, this.slot(slot));
      return true;
    } catch (e) {
      this.log(`copy not made (${slot}, ${code(e) || (e as Error)?.message})`);
      await rm(part).catch(() => {});
      return false;
    }
  }

  /** `from` takes the place of `to`; stopping halfway leaves one of them (see tidy). */
  private async replace(from: string, to: string): Promise<void> {
    const old = `${to}.old`;
    await rm(old);
    if (await exists(to)) await mv(to, old);
    await mv(from, to);
    await rm(old);
  }

  /** Leftovers of a start or a copy that was cut short. */
  private async tidy(): Promise<void> {
    const names = await fsp.readdir(this.root).catch(() => [] as string[]);
    for (const n of names) if (n.endsWith('.part')) await rm(path.join(this.root, n));
    for (const g of names.filter(n => /^g\d+$/.test(n))) {
      for (const n of await fsp.readdir(path.join(this.root, g))) {
        const p = path.join(this.root, g, n);
        if (n.endsWith('.part')) await rm(p);
        else if (n.endsWith('.old')) {
          if (await exists(p.slice(0, -4))) await rm(p); else await mv(p, p.slice(0, -4));
        }
      }
    }
  }

  // ── Before the store is opened ─────────────────────────────────────────────

  /** Once per run, before the page can open the store. Never throws. */
  prepare(): Promise<void> {
    return (this.prepared ??= this.prepareNow().catch((e) => {
      this.log(`prepare failed (${code(e) || (e as Error)?.message})`);
      if (this.mode === 'idle') this.mode = this.state.loss ? 'lost' : 'ready';
    }));
  }

  private async prepareNow(): Promise<void> {
    await fsp.mkdir(this.root, { recursive: true, mode: 0o700 });
    await this.load();
    // Another file format for this origin: a newer engine moved the store.
    // These copies are of the old one, so leave everything alone.
    const known = new Set([path.basename(this.db), path.basename(this.blob)]);
    const others = (await fsp.readdir(this.idb).catch(() => [] as string[])).filter(n => n.startsWith(`${this.folder}.`) && !known.has(n));
    if (others.length > 0) { this.mode = 'off'; this.log('unknown store layout, no safe copy'); return; }
    await this.tidy();
    await this.finishPut();
    if (this.state.accept) await this.finishAccept();
    if (this.state.old && this.state.old.until < this.now()) {
      await rm(this.gen(this.state.old.gen));
      this.state.old = null;
      await this.save();
    }

    const names = await listStore(this.db);
    const blobs = await tree(this.blob);
    this.blobsBefore = blobs.length;
    if (this.state.loss?.asFound) {
      // What was missing may be there again: a scanner gave the file back, or
      // there is room now.
      const h = await healStore(this.db, [this.slot('recent'), this.slot('good')], this.state.mark);
      if (!('why' in h) && !h.lost) {
        this.log('the store reads again');
        this.state.loss = null;
        await this.save();
      }
    }
    const { loss } = this.state;
    if (loss) {
      // Put back last time, and the app stopped before the page could say
      // whether it loaded: look at it again before trying the next one.
      if (loss.trial && !('why' in await healStore(this.db, []))) { this.mode = 'ready'; return; }
      return this.tryNext();
    }
    const copies = [this.slot('recent'), this.slot('good')];
    const haveCopy = (await Promise.all(copies.map(exists))).some(Boolean);
    if (names.length === 0 && blobs.length === 0) {
      if (!haveCopy || !this.state.seen) { this.mode = 'new'; return; }
      return this.lose('gone', []);
    }

    const h = await healStore(this.db, copies, this.state.mark);
    const good = await this.copyInfo(this.slot('good'));
    if (!('why' in h) && !h.lost) {
      try {
        if (h.trims) {
          this.log('cut off an unfinished last write');
          for (const [n, size] of h.trims) await fsp.truncate(path.join(this.db, n), size);
        } else if (h.changed) {
          // The same writes, all of them: put right before the engine sees it.
          this.log('store files put right before opening');
          await this.copyTo('damaged', h.same, h.lastSeq, false);
          await this.put(h.files, blobs);
        }
      } catch (e) {
        // Opening it as it is would delete it, so do not.
        this.log(`could not put it right (${code(e)})`);
        this.space = code(e) === 'ENOSPC';
        this.state.loss = { at: this.now(), why: 'not-mended', tried: [], trial: null, asFound: true };
        this.mode = 'lost';
        await this.save();
        return;
      }
      // Fewer writes than the copy has: not the store the copy was made of. If
      // it turns out empty, `start` is still from before that happened.
      this.otherStore = !!good && h.lastSeq < good.lastSeq;
      if (!this.otherStore) {
        await rm(this.slot('start'));
        this.tookStart = await this.copyTo('start', h.same, h.lastSeq, false);
      }
      this.mode = 'ready';
      return;
    }
    if ('why' in h && !this.state.seen && blobs.length === 0) {
      let size = 0;
      for (const n of names) size += (await fsp.stat(path.join(this.db, n)).catch(() => null))?.size ?? 0;
      if (size < SUBSTANCE) { this.mode = 'new'; return; }
    }
    // Keep it exactly as it is before anything touches it.
    await this.copyTo('damaged', new Map(), 0, false);
    await this.lose('why' in h ? h.why : 'cut', []);
  }

  private async lose(why: string, tried: string[]): Promise<void> {
    this.log(`store lost (${why})`);
    this.state.loss = { at: this.now(), why, tried, trial: null, asFound: true };
    await this.save();
    await this.tryNext();
  }

  /** The copies that could still be put back, the one with the newest writes first. */
  private async candidates(): Promise<Candidate[]> {
    const tried = new Set(this.state.loss?.tried);
    const gens = [this.state.gen, ...(this.state.old ? [this.state.old.gen] : [])];
    const out: Candidate[] = [];
    for (const gen of gens) {
      const dated = (await Promise.all((['recent', 'good'] as const).map(s => this.copyInfo(this.slot(s, gen))))).filter((i): i is CopyInfo => i !== null);
      for (const slot of ['damaged', 'recent', 'good'] as const) {
        const name = `g${gen}/${slot}`;
        const dir = this.slot(slot, gen);
        const info = tried.has(name) ? null : await this.copyInfo(dir);
        if (!info) continue;
        const h = await healStore(dir, [this.slot('recent', gen), this.slot('good', gen)].filter(d => d !== dir), this.state.mark);
        if ('why' in h) continue;
        // Writes are counted, so a state with as many as a copy has everything
        // there was when that copy was made.
        const upTo = Math.max(-1, ...dated.filter(d => d.lastSeq <= h.lastSeq).map(d => d.at));
        out.push({ name, gen, h, info, upTo: upTo < 0 ? null : upTo });
      }
      // The generation before is only for when this one has nothing.
      if (out.length > 0) break;
    }
    return out.sort((a, b) => b.h.lastSeq - a.h.lastSeq);
  }

  private async tryNext(): Promise<void> {
    const loss = this.state.loss!;
    for (const c of await this.candidates()) {
      try {
        // A state put together from the damaged files may still need a message
        // file only an older copy kept: every file of this generation is offered.
        const blobs = c.name.endsWith('/damaged') ? await tree(this.slot('blob', c.gen)) : c.info.blobs;
        await this.put(c.h.files, blobs, c.gen);
      } catch (e) {
        this.log(`could not put ${c.name} back (${code(e) || (e as Error)?.message})`);
        await rm(path.join(this.root, 'put.part')).catch(() => {});
        if (code(e) === 'ENOSPC') { this.space = true; break; }
        loss.tried.push(c.name);
        continue;
      }
      loss.trial = c.name;
      loss.upTo = c.upTo;
      loss.tried.push(c.name);
      await this.save();
      this.log(`put ${c.name} in place`);
      this.blobsBefore = 0;
      this.mode = 'ready';
      return;
    }
    loss.trial = null;
    await this.save();
    this.mode = 'lost';
  }

  /** Put these files in place of the live store. Finished at the next start if cut short. */
  private async put(files: Healed['files'], blobs: string[], gen = this.state.gen): Promise<void> {
    const part = path.join(this.root, 'put.part');
    await rm(part);
    await rm(path.join(this.root, 'put'));
    await fsp.mkdir(path.join(part, 'db'), { recursive: true, mode: 0o700 });
    for (const [name, from] of files) {
      const to = path.join(part, 'db', name);
      this.fault('put');
      // Never a link: the engine writes to these, and the copy must not change.
      if (typeof from === 'string') await fsp.copyFile(from, to, fs.constants.COPYFILE_FICLONE);
      else await fsp.writeFile(to, from);
      const h = await fsp.open(to, 'r+');
      try { await h.sync(); } finally { await h.close(); }
    }
    await fsp.writeFile(path.join(part, 'blobs.json'), JSON.stringify({ gen, blobs }));
    if (this.state.loss) this.state.loss.asFound = false;
    await mv(part, path.join(this.root, 'put'));
    await this.finishPut();
  }

  private async finishPut(): Promise<void> {
    const put = path.join(this.root, 'put');
    const raw = await fsp.readFile(path.join(put, 'blobs.json'), 'utf8').catch(() => null);
    if (raw === null) return;
    const { gen, blobs } = JSON.parse(raw) as { gen: number; blobs: string[] };
    await fsp.mkdir(this.idb, { recursive: true });
    if (await exists(path.join(put, 'db'))) {
      await rm(this.db);
      this.fault('swap');
      await mv(path.join(put, 'db'), this.db);
    }
    this.fault('swapped');
    // Message files: add what this state needs, take away what it does not know.
    // (The engine numbers new ones from this state, and writing over a leftover
    // would write into the copy it is linked to.)
    const want = new Set(blobs);
    const have = new Set(await tree(this.blob));
    const pool = this.slot('blob', gen);
    const pooled = new Set(await tree(pool));
    await each([...have].filter(n => !want.has(n)), async (n) => {
      if (pooled.has(n)) { await fsp.rm(path.join(this.blob, n), { force: true }); return; }
      await fsp.mkdir(path.dirname(path.join(pool, n)), { recursive: true });
      await mv(path.join(this.blob, n), path.join(pool, n));
    });
    const add = blobs.filter(n => !have.has(n));
    await each([...new Set(add.map(n => path.dirname(n)))], async (d) => { await fsp.mkdir(path.join(this.blob, d), { recursive: true }); });
    await each(add, n => this.linkFile(path.join(pool, n), path.join(this.blob, n)).catch(this.ifThere));
    await rm(put);
  }

  // ── What the page reports ──────────────────────────────────────────────────

  /** Each time the page opened the database. `created`: it did not exist yet. */
  async opened(created: boolean): Promise<Verdict> {
    await this.prepare();
    if (this.mode === 'off') return 'ok';
    if (this.mode === 'lost') return 'lost';
    if (this.gone) return this.gone;
    if (created && this.mode !== 'new') return this.emptied();
    this.mode = 'ready';
    return 'ok';
  }

  /** Once per start: how loading it went, and how many records there are. */
  async loaded(r: { status: LoadStatus; records: number }): Promise<Verdict> {
    if (this.mode === 'off' || this.mode === 'idle') return 'ok';
    if (this.mode === 'lost') return 'lost';
    if (this.gone) return this.gone;
    const { loss } = this.state;
    if (r.status === 'ok' || r.status === 'partial') {
      if (r.records === 0 && (loss || (this.state.seen ?? 0) > 0)) return this.emptied();
      if (r.status === 'partial' && this.blobsBefore > 0 && (await tree(this.blob)).length === 0) return this.emptied();
    } else {
      // Not read, not emptied either. A copy that was just put back and does
      // not open is no good; anything else is the read-failed screen's business.
      return loss && r.status === 'unread' ? this.emptied() : 'ok';
    }
    if (r.records > 0) this.state.seen = r.records;
    this.loadedOk = true;
    this.startTimer();
    // The page waits for this answer before it shows anything, so the disk work
    // comes after it. Cut short, the next start simply does it again.
    if (loss) {
      const trial = loss.trial;
      const cut = !!trial?.endsWith('/damaged');
      this.log(`loss settled (${trial})`);
      const at = loss.upTo ?? null;
      this.state.notice = { kind: cut ? 'cut' : 'restored', at };
      this.state.hold = { at: this.now(), copyAt: at };
      this.state.loss = null;
      void this.serial(() => this.newGeneration());
    } else if (this.otherStore && r.records > 0) {
      void this.serial(() => this.newGeneration());
    } else {
      void this.serial(async () => { await this.promote(r.status === 'ok'); await this.save(); });
    }
    return 'ok';
  }

  /** The engine deleted the store, or the copy that was put back did not hold. */
  private async emptied(): Promise<Verdict> {
    this.loadedOk = false;
    this.stopTimer();
    if (!this.state.loss) {
      const tried: string[] = [];
      if (await exists(this.slot('start'))) {
        // What was opened, byte for byte. As it is, it does not hold.
        await this.replace(this.slot('start'), this.slot('damaged')).catch(() => {});
        if (this.tookStart) tried.push(`g${this.state.gen}/damaged`);
      }
      this.state.loss = { at: this.now(), why: 'emptied', tried, trial: null };
    }
    this.state.loss.trial = null;
    this.state.loss.asFound = false;
    this.log('the store came up empty');
    // Without this on disk a restart would come right back here, for ever.
    const saved = await this.save();
    if (saved && (await this.candidates()).length > 0) return (this.gone = 'restart');
    this.mode = 'lost';
    return (this.gone = 'lost');
  }

  /**
   * Start a new set of copies. The store now in place went another way than the
   * one the old copies are of, and the engine reuses file numbers, so the two
   * must not share a folder. The old set stays for two weeks.
   */
  private async newGeneration(): Promise<void> {
    if (this.state.old) await rm(this.gen(this.state.old.gen));
    this.state.old = { gen: this.state.gen, until: this.now() + KEEP_DAMAGED };
    this.state.gen++;
    this.state.mark = null;
    this.otherStore = false;
    await this.save();
    await this.refresh();
  }

  /** The store opened and loaded, so the copy taken just before is a good one. */
  private async promote(whole: boolean): Promise<void> {
    const start = this.slot('start');
    const info = await this.copyInfo(start);
    if (!info || info.weak || !this.tookStart) return;
    if (!this.links) await this.fillPool(info.blobs, false);
    for (const n of await listStore(start)) {
      const h = await fsp.open(path.join(start, n), 'r+').catch(() => null);
      try { await h?.sync(); } catch { /* best effort */ } finally { await h?.close(); }
    }
    // Some message files could not be read: worth having, but the last copy
    // that was complete is worth more.
    await this.replace(start, this.slot(whole ? 'good' : 'recent'));
    if (whole) await rm(this.slot('recent'));
    await this.prune();
  }

  // ── While the app runs ─────────────────────────────────────────────────────

  /** One thing at a time: refreshes, promotions and the notes must not overlap. */
  private serial<T>(fn: () => Promise<T>): Promise<T | undefined> {
    const run = this.busy.then(fn).catch((e) => { this.log(`failed (${code(e) || (e as Error)?.message})`); return undefined; });
    this.busy = run;
    return run;
  }

  private startTimer(): void {
    this.stopTimer();
    this.lastRefresh = this.now();
    this.timer = setInterval(() => { void this.serial(() => this.tick()); }, MARK_MS);
    this.timer.unref?.();
  }
  stopTimer(): void { if (this.timer) { clearInterval(this.timer); this.timer = null; } }

  /** The newest log and its size, without opening it. */
  private newestLog(): LogMark | null {
    try {
      const logs = fs.readdirSync(this.db).filter(n => /^\d+\.log$/.test(n)).sort((a, b) => parseInt(a, 10) - parseInt(b, 10));
      const log = logs[logs.length - 1];
      return log ? { log, size: fs.statSync(path.join(this.db, log)).size } : null;
    } catch { return null; }
  }

  async tick(): Promise<void> {
    if (!this.loadedOk || this.state.loss) return;
    const mark = this.newestLog();
    if (mark && (mark.log !== this.state.mark?.log || mark.size !== this.state.mark.size)) {
      this.state.mark = mark;
      await this.save();
    }
    const wrote = mark?.log !== this.refreshedMark?.log || mark?.size !== this.refreshedMark?.size;
    if (wrote && this.now() - this.lastRefresh >= REFRESH_MS) await this.refresh();
  }

  /** On the way out: how far the log got. Synchronous, because quitting does not wait. */
  noteNow(): void {
    this.stopTimer();
    if (!this.loadedOk || this.state.loss) return;
    const mark = this.newestLog();
    if (!mark) return;
    this.state.mark = mark;
    const file = path.join(this.root, 'state.json');
    try { fs.writeFileSync(`${file}.quit.part`, JSON.stringify(this.state), { mode: 0o600 }); fs.renameSync(`${file}.quit.part`, file); } catch { /* best effort */ }
  }

  /** Take a newer copy while the app runs. */
  async refresh(): Promise<void> {
    if (!this.loadedOk || this.state.loss) return;
    const mark = this.newestLog();
    let done = false;
    for (let i = 0; i < 3 && !done; i++) done = await this.copyTo('recent', await this.unchangedTables(), 0, true);
    if (!done) return;
    this.lastRefresh = this.now();
    this.refreshedMark = mark;
    const good = await this.copyInfo(this.slot('good'));
    const free = await this.freeSpace();
    const pinned = await this.pinned();
    if (!good || this.now() - good.at > GOOD_MAX_AGE || pinned > (free < LOW_SPACE ? PINNED_MAX_LOW : PINNED_MAX)) {
      await this.replace(this.slot('recent'), this.slot('good'));
    }
    if (this.state.old && free < LOW_SPACE) {
      await rm(this.gen(this.state.old.gen));
      this.state.old = null;
      await this.save();
    }
    await this.prune();
  }

  /** Tables the live store shares with a copy: same name and size (they never change). */
  private async unchangedTables(): Promise<Map<string, string>> {
    const out = new Map<string, string>();
    const size = async (p: string): Promise<number> => (await fsp.stat(p).catch(() => null))?.size ?? -1;
    for (const dir of [this.slot('good'), this.slot('recent')]) {
      for (const n of await listStore(dir)) {
        const s = /\.(ldb|sst)$/.test(n) ? await size(path.join(dir, n)) : -1;
        if (s >= 0 && s === await size(path.join(this.db, n))) out.set(n, path.join(dir, n));
      }
    }
    return out;
  }

  /** Bytes of message files that only the copies still hold. */
  private async pinned(): Promise<number> {
    const live = new Set(await tree(this.blob));
    let sum = 0;
    await each((await tree(this.slot('blob'))).filter(n => !live.has(n)), async (n) => {
      sum += (await fsp.stat(path.join(this.slot('blob'), n)).catch(() => null))?.size ?? 0;
    });
    return sum;
  }

  /** Let go of message files no copy names any more. */
  private async prune(): Promise<void> {
    const infos = await Promise.all((['good', 'recent', 'start', 'damaged'] as const).map(s => this.copyInfo(this.slot(s))));
    if (infos.every(i => i === null)) return;
    const named = new Set(infos.flatMap(i => i?.blobs ?? []));
    const pool = this.slot('blob');
    await each((await tree(pool)).filter(n => !named.has(n)), n => fsp.rm(path.join(pool, n), { force: true }));
    const damaged = await this.copyInfo(this.slot('damaged'));
    if (damaged && damaged.at + KEEP_DAMAGED < this.now()) await rm(this.slot('damaged'));
  }

  // ── What the member decides ────────────────────────────────────────────────

  info(): StoreSafetyInfo {
    return { lost: this.mode === 'lost', space: this.space, notice: this.state.notice, hold: this.state.hold };
  }

  async seenNotice(): Promise<void> { this.state.notice = null; await this.save(); }
  async releaseHold(): Promise<void> { this.state.hold = null; await this.save(); }

  /** "Try again": every copy may be tried once more. The caller restarts the app. */
  async retry(): Promise<boolean> {
    if (this.mode !== 'lost' || !this.state.loss) return false;
    this.state.loss.tried = [];
    return this.save();
  }

  /** "Continue without": the caller restarts the app, and finishAccept does it. */
  async accept(): Promise<boolean> {
    if (this.mode !== 'lost') return false;
    this.state.accept = true;
    return this.save();
  }

  /** Move everything there is of the lost store out of the way, whole. */
  private async finishAccept(): Promise<void> {
    const at = this.now();
    const stamp = new Date(at).toISOString().slice(0, 16).replace(/[-:]/g, '').replace('T', '-');
    let kept = path.join(this.profile, `store-kept-${stamp}`);
    for (let i = 2; await exists(kept); i++) kept = path.join(this.profile, `store-kept-${stamp}-${i}`);
    await fsp.mkdir(kept, { mode: 0o700 });
    for (const [from, name] of [[this.db, 'as-found.leveldb'], [this.blob, 'as-found.blob']] as const) {
      if (await exists(from)) await mv(from, path.join(kept, name));
    }
    for (const g of [this.state.gen, ...(this.state.old ? [this.state.old.gen] : [])]) {
      if (await exists(this.gen(g))) await mv(this.gen(g), path.join(kept, `g${g}`));
    }
    this.state = { ...freshState(this.state.gen + 1), hold: { at, copyAt: null } };
    await this.save();
    this.log('lost store set aside');
  }

  /** The member deleted their data on purpose: no copy of it may stay. */
  async forget(): Promise<void> {
    this.stopTimer();
    this.loadedOk = false;
    await this.serial(async () => {
      await rm(this.root);
      for (const n of await fsp.readdir(this.profile).catch(() => [] as string[])) {
        if (/^store-kept-\d{8}-\d{4}/.test(n)) await rm(path.join(this.profile, n));
      }
      this.state = freshState();
      this.blobsBefore = 0;
      this.mode = 'new';
    });
  }

  /** Where the lost store's files are, for "Show the files". */
  folderPath(): string { return this.root; }

  /** Tests. */
  _state(): State { return this.state; }
  _idle(): Promise<unknown> { return this.busy; }
}

/** Only for tests and the harness: does this log file end cleanly? */
export const logEndsCleanly = (file: string): boolean => scanLog(fs.readFileSync(file)).state === 'clean';
