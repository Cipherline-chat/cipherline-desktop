/**
 * Reads the files of a LevelDB folder, the format Chromium keeps IndexedDB in,
 * to answer one question BEFORE the browser engine opens it: would it open?
 *
 * WHY: Chromium opens IndexedDB with "paranoid" checks. One checksum that does
 * not match in the index (MANIFEST-*), the log (*.log), the pointer (CURRENT)
 * or a table (*.ldb) makes it delete the whole store, message files included,
 * and hand the page an empty one. So the check has to happen first, and what
 * can be put right from a safe copy has to be put right first (healStore).
 *
 * Everything here only READS. store-safety.ts does the writing.
 *
 * The format (google/leveldb, doc/log_format.md, doc/table_format.md):
 *  - log and MANIFEST: 32 KB blocks of records, each with a 7 byte header:
 *    masked crc32c (4), length (2), type (1): 1 whole, 2 first, 3 middle, 4 last.
 *    Both files are only ever added to at the end.
 *  - a table: blocks, each followed by a type byte and a masked crc32c, an index
 *    block that lists them, and a 48 byte footer. Never changed once written.
 */

import * as fsp from 'node:fs/promises';
import * as path from 'node:path';

const BLOCK = 32768;
const HEADER = 7;

// ── crc32c (Castagnoli), eight bytes at a time ───────────────────────────────

const CRC = (() => {
  const t: Uint32Array[] = Array.from({ length: 8 }, () => new Uint32Array(256));
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) c = c & 1 ? (c >>> 1) ^ 0x82f63b78 : c >>> 1;
    t[0][i] = c >>> 0;
  }
  for (let i = 0; i < 256; i++) for (let n = 1; n < 8; n++) t[n][i] = (t[n - 1][i] >>> 8) ^ t[0][t[n - 1][i] & 0xff];
  return t;
})();
const [T0, T1, T2, T3, T4, T5, T6, T7] = CRC;

/** LevelDB's stored form of the crc32c of `buf[from, to)`. */
export function maskedCrc(buf: Uint8Array, from: number, to: number): number {
  let c = 0xffffffff;
  let i = from;
  for (; i + 8 <= to; i += 8) {
    c ^= buf[i] | (buf[i + 1] << 8) | (buf[i + 2] << 16) | (buf[i + 3] << 24);
    c = T7[c & 0xff] ^ T6[(c >>> 8) & 0xff] ^ T5[(c >>> 16) & 0xff] ^ T4[c >>> 24]
      ^ T3[buf[i + 4]] ^ T2[buf[i + 5]] ^ T1[buf[i + 6]] ^ T0[buf[i + 7]];
  }
  for (; i < to; i++) c = (c >>> 8) ^ T0[(c ^ buf[i]) & 0xff];
  c = (c ^ 0xffffffff) >>> 0;
  return (((c >>> 15) | (c << 17)) + 0xa282ead8) >>> 0;
}

// ── Log files (*.log and MANIFEST-*) ─────────────────────────────────────────

export interface LogScan {
  /** Where the last complete entry before any problem ends. */
  end: number;
  /** How many complete entries there are up to `end`. */
  entries: number;
  /**
   * clean: all of it reads.
   * tail: the end is unfinished (the computer stopped mid-write) and nothing
   *       that reads comes after it, so cutting it off loses nothing complete.
   * corrupt: something in the middle does not read, with good entries after it.
   */
  state: 'clean' | 'tail' | 'corrupt';
}

/** The record at `off`: its end, or -1 when there is no readable one there. */
function recordEnd(buf: Buffer, off: number): number {
  const blockEnd = Math.min(buf.length, off - (off % BLOCK) + BLOCK);
  if (off + HEADER > blockEnd) return -1;
  const type = buf[off + 6];
  if (type < 1 || type > 4) return -1;
  const end = off + HEADER + buf.readUInt16LE(off + 4);
  if (end > blockEnd) return -1;
  return maskedCrc(buf, off + 6, end) === buf.readUInt32LE(off) ? end : -1;
}

/** Is there any readable record after the problem at `off`? */
function anythingAfter(buf: Buffer, off: number): boolean {
  const blockEnd = Math.min(buf.length, off - (off % BLOCK) + BLOCK);
  for (let o = off + 1; o + HEADER <= blockEnd; o++) if (recordEnd(buf, o) > 0) return true;
  for (let o = blockEnd; o + HEADER <= buf.length; o += BLOCK) if (recordEnd(buf, o) > 0) return true;
  return false;
}

/** Walk a log file. `onEntry` gets each complete entry's bytes. */
export function scanLog(buf: Buffer, onEntry?: (entry: Buffer) => void): LogScan {
  let off = 0;
  let end = 0;
  let entries = 0;
  let parts: Buffer[] | null = null;
  const stop = (): LogScan => ({ end, entries, state: anythingAfter(buf, off) ? 'corrupt' : 'tail' });
  while (off < buf.length) {
    const left = BLOCK - (off % BLOCK);
    if (left < HEADER) {
      // The writer fills the last few bytes of a block with zeros.
      const pad = buf.subarray(off, off + left);
      if (pad.some(b => b !== 0)) return stop();
      off += pad.length;
      if (!parts) end = off;
      continue;
    }
    const next = recordEnd(buf, off);
    if (next < 0) return stop();
    const type = buf[off + 6];
    const body = buf.subarray(off + HEADER, next);
    if (type === 1 || type === 2 ? parts !== null : parts === null) return stop(); // out of order
    off = next;
    if (type === 2) { parts = [body]; continue; }
    if (type === 3) { parts!.push(body); continue; }
    onEntry?.(type === 1 ? body : Buffer.concat([...parts!, body]));
    parts = null;
    end = off;
    entries++;
  }
  // It ends inside an entry that was split over several records.
  return parts ? { end, entries, state: 'tail' } : { end, entries, state: 'clean' };
}

// ── The index (MANIFEST-*) ───────────────────────────────────────────────────

export interface StoreIndex {
  /** Table number → size in bytes: every table the store needs to open. */
  tables: Map<number, number>;
  /** Logs from this number on are read back when the store opens. */
  logNumber: number;
  /** The sequence number of the newest write that is in the tables. */
  lastSeq: number;
}

class Reader {
  pos = 0;
  constructor(readonly buf: Buffer) {}
  get done(): boolean { return this.pos >= this.buf.length; }
  varint(): number {
    let v = 0;
    for (let mul = 1, n = 0; n < 10; n++, mul *= 128) {
      const b = this.buf[this.pos++];
      if (b === undefined) throw new RangeError('short varint');
      v += (b & 0x7f) * mul;
      if (b < 0x80) return v;
    }
    throw new RangeError('long varint');
  }
  bytes(): Buffer {
    const n = this.varint();
    if (this.pos + n > this.buf.length) throw new RangeError('short string');
    this.pos += n;
    return this.buf.subarray(this.pos - n, this.pos);
  }
}

/** What an index file says, or null when it is not one the engine would accept. */
export function readIndex(buf: Buffer): StoreIndex | null {
  const tables = new Map<number, number>();
  let logNumber = -1;
  let lastSeq = -1;
  let nextFile = -1;
  try {
    const scan = scanLog(buf, (entry) => {
      const r = new Reader(entry);
      const gone: number[] = [];
      const added: Array<[number, number]> = [];
      while (!r.done) {
        switch (r.varint()) {
          case 1: r.bytes(); break;                       // comparator name
          case 2: logNumber = r.varint(); break;
          case 3: nextFile = r.varint(); break;
          case 4: lastSeq = r.varint(); break;
          case 5: r.varint(); r.bytes(); break;           // compaction pointer
          case 6: r.varint(); gone.push(r.varint()); break;
          case 7: {
            r.varint();
            const num = r.varint();
            added.push([num, r.varint()]);
            r.bytes(); r.bytes();                         // smallest and largest key
            break;
          }
          case 9: r.varint(); break;                      // previous log number
          default: throw new RangeError('unknown index field');
        }
      }
      // Moving a table to another level is "gone" and "added" in one entry.
      for (const n of gone) tables.delete(n);
      for (const [n, size] of added) tables.set(n, size);
    });
    if (scan.state !== 'clean') return null;
  } catch { return null; }
  return logNumber < 0 || lastSeq < 0 || nextFile < 0 ? null : { tables, logNumber, lastSeq };
}

// ── Tables (*.ldb) ───────────────────────────────────────────────────────────

/** Snappy, decompress only (the index block of a table may be compressed). */
export function unsnappy(src: Buffer): Buffer {
  const r = new Reader(src);
  const size = r.varint();
  if (size > 64 * 1024 * 1024) throw new RangeError('block too large');
  const out = Buffer.alloc(size);
  let o = 0;
  let i = r.pos;
  while (i < src.length) {
    const tag = src[i++];
    let len: number;
    if ((tag & 3) === 0) {
      len = (tag >> 2) + 1;
      if (len > 60) { const n = len - 60; len = src.readUIntLE(i, n) + 1; i += n; }
      if (i + len > src.length || o + len > size) throw new RangeError('bad literal');
      src.copy(out, o, i, i + len);
      i += len;
      o += len;
      continue;
    }
    let back: number;
    if ((tag & 3) === 1) { len = ((tag >> 2) & 7) + 4; back = ((tag >> 5) << 8) | src[i++]; }
    else if ((tag & 3) === 2) { len = (tag >> 2) + 1; back = src.readUInt16LE(i); i += 2; }
    else { len = (tag >> 2) + 1; back = src.readUInt32LE(i); i += 4; }
    if (back === 0 || back > o || o + len > size) throw new RangeError('bad copy');
    for (let k = 0; k < len; k++, o++) out[o] = out[o - back];
  }
  if (o !== size) throw new RangeError('short block');
  return out;
}

/** Does every block of this table match its checksum? */
export function tableReads(buf: Buffer): boolean {
  try {
    if (buf.length < 48 || buf.readUInt32LE(buf.length - 8) !== 0x8b80fb57 || buf.readUInt32LE(buf.length - 4) !== 0xdb477524) return false;
    const check = (off: number, size: number): boolean =>
      off + size + 5 <= buf.length && maskedCrc(buf, off, off + size + 1) === buf.readUInt32LE(off + size + 1);
    const block = (off: number, size: number): Buffer => {
      if (!check(off, size)) throw new RangeError('bad block');
      const raw = buf.subarray(off, off + size);
      return buf[off + size] === 1 ? unsnappy(raw) : raw;
    };
    /** The block handles an index-shaped block lists. */
    const handles = (b: Buffer): Array<[number, number]> => {
      const out: Array<[number, number]> = [];
      const end = b.length - 4 - 4 * b.readUInt32LE(b.length - 4);
      const r = new Reader(b);
      while (r.pos < end) {
        r.varint();                                       // shared key bytes
        const keyLen = r.varint();
        const valueLen = r.varint();
        r.pos += keyLen;
        const v = new Reader(b.subarray(r.pos, r.pos + valueLen));
        out.push([v.varint(), v.varint()]);
        r.pos += valueLen;
      }
      return out;
    };
    const footer = new Reader(buf.subarray(buf.length - 48));
    const meta: [number, number] = [footer.varint(), footer.varint()];
    const index: [number, number] = [footer.varint(), footer.varint()];
    for (const h of handles(block(...meta))) if (!check(...h)) return false;
    for (const h of handles(block(...index))) if (!check(...h)) return false;
    return true;
  } catch { return false; }
}

// ── A whole folder ───────────────────────────────────────────────────────────

/** The files that make up the store. Not LOCK and LOG: the engine makes those itself. */
export const isStoreFile = (name: string): boolean => /^(CURRENT|MANIFEST-\d+|\d+\.(log|ldb|sst))$/.test(name);

const numberOf = (name: string): number => Number(/\d+/.exec(name)?.[0] ?? -1);
const isTable = (name: string): boolean => /\.(ldb|sst)$/.test(name);
const isLog = (name: string): boolean => name.endsWith('.log');
const isIndex = (name: string): boolean => name.startsWith('MANIFEST-');

const readOr = (file: string): Promise<Buffer | null> => fsp.readFile(file).catch(() => null);
export const listStore = async (dir: string): Promise<string[]> =>
  (await fsp.readdir(dir).catch(() => [] as string[])).filter(isStoreFile);

/** How far the newest log got, noted while the app ran (store-safety.ts). */
export interface LogMark { log: string; size: number }

export interface Healed {
  /** The complete store: a path means "that file as it is", a Buffer means new bytes. */
  files: Map<string, string | Buffer>;
  /** False when the folder is fine exactly as it is. */
  changed: boolean;
  /** Writes that were on disk are not in here. */
  lost: boolean;
  /** Counts up with every write, so of two states the higher one is the newer. */
  lastSeq: number;
  /** Tables that are byte for byte the same in a copy: name → the copy's file. */
  same: Map<string, string>;
  /**
   * Set when all that is needed is to cut an unfinished end off some files:
   * name → the length to keep. Works on a full disk, which is one way to get
   * such an end.
   */
  trims: Map<string, number> | null;
}

/** The good start of `buf`, up to the last complete entry. */
const trimmed = (buf: Buffer): Buffer => buf.subarray(0, scanLog(buf).end);

/**
 * `mine` with its start taken from `copy`, an earlier state of the same file.
 * Log files only grow, so where the copy ends the rest must fit on exactly;
 * null when it does not (then they were not the same file, or the damage is
 * further on).
 */
function joined(copy: Buffer, mine: Buffer): Buffer | null {
  if (mine.length < copy.length) return null;
  const all = Buffer.concat([copy, mine.subarray(copy.length)]);
  const scan = scanLog(all);
  return scan.state === 'corrupt' ? null : all.subarray(0, scan.end);
}

/**
 * Work out a state of the store in `dir` that the engine will open, taking what
 * does not read from `copies` (folders with an earlier state of the same store,
 * the newest first). Null, with the reason, when there is none.
 *
 * Only combinations that are a real state of the store are used: a table is
 * never changed after it is written, so the copy's is the same file; the log
 * and the index only grow, so a copy's is the start of ours; and an older index
 * is only used with our log when the log it names is still the newest one.
 */
export async function healStore(dir: string, copies: string[], mark: LogMark | null = null): Promise<Healed | { why: string }> {
  const names = await listStore(dir);
  const copyNames = await Promise.all(copies.map(listStore));
  const files: Healed['files'] = new Map();
  const same: Healed['same'] = new Map();
  const trims = new Map<string, number>();
  let changed = false;
  let onlyTrims = true;
  let lost = false;

  const newestLog = (list: string[]): number => Math.max(-1, ...list.filter(isLog).map(numberOf));
  const obtainable = async (idx: StoreIndex): Promise<boolean> => {
    // The engine always has the log its index names. Not there: writes are gone
    // with it, or this index is not the one that belongs to these files.
    const log = (list: string[]): boolean => list.some(n => isLog(n) && numberOf(n) === idx.logNumber);
    if (!log(names) && !copyNames.some(log)) return false;
    for (const [num, size] of idx.tables) if (!(await findTable(num, size))) return false;
    return true;
  };
  const tableCache = new Map<number, { name: string; from: string; ours: boolean } | null>();
  /** Our table if it reads, else a copy's. */
  const findTable = async (num: number, size: number): Promise<{ name: string; from: string; ours: boolean } | null> => {
    const seen = tableCache.get(num);
    if (seen !== undefined) return seen;
    const named = (list: string[]): string | undefined => list.find(n => isTable(n) && numberOf(n) === num);
    let found: { name: string; from: string; ours: boolean } | null = null;
    const our = named(names);
    const ourBytes = our ? await readOr(path.join(dir, our)) : null;
    const others: Array<{ name: string; from: string; bytes: Buffer }> = [];
    for (let i = 0; i < copies.length; i++) {
      const n = named(copyNames[i]);
      const bytes = n ? await readOr(path.join(copies[i], n)) : null;
      if (!n || bytes?.length !== size) continue;
      // Equal to a copy, which was checked when it was made: no need to again.
      if (ourBytes?.equals(bytes)) {
        found = { name: our!, from: path.join(dir, our!), ours: true };
        same.set(our!, path.join(copies[i], n));
        break;
      }
      others.push({ name: n, from: path.join(copies[i], n), bytes });
    }
    if (!found && our && ourBytes?.length === size && tableReads(ourBytes)) found = { name: our, from: path.join(dir, our), ours: true };
    if (!found) {
      const o = others.find(x => tableReads(x.bytes));
      if (o) found = { name: o.name, from: o.from, ours: false };
    }
    tableCache.set(num, found);
    return found;
  };

  // 1. The index, and the pointer that names it.
  const pointer = (await readOr(path.join(dir, 'CURRENT')))?.toString('latin1') ?? '';
  const named = /^(MANIFEST-\d+)\n$/.exec(pointer)?.[1];
  const own = names.filter(isIndex).sort((a, b) => numberOf(b) - numberOf(a));
  const order = [...new Set([...(named ? [named] : []), ...own, ...copyNames.flatMap(l => l.filter(isIndex))])];
  type Pick = { name: string; bytes: Buffer; index: StoreIndex; asIs: boolean; cutOnly?: boolean };
  let pick: Pick | null = null;
  const consider = async (name: string, bytes: Buffer | null, asIs: boolean, cutOnly = false): Promise<void> => {
    const index = !pick && bytes ? readIndex(bytes) : null;
    if (index && bytes && await obtainable(index)) pick = { name, bytes, index, asIs, cutOnly };
  };
  for (const name of order) {
    if (pick) break;
    const mine = await readOr(path.join(dir, name));
    const theirs = await Promise.all(copies.map(c => readOr(path.join(c, name))));
    if (mine) await consider(name, mine, name === named);
    for (const t of theirs) if (mine && t) await consider(name, joined(t, mine), false);
    for (let i = 0; i < copies.length; i++) {
      if (theirs[i] && newestLog(names) === newestLog(copyNames[i])) await consider(name, theirs[i], false);
    }
    if (mine) await consider(name, trimmed(mine), false, name === named);
  }
  // `as`: TypeScript does not see the assignment inside `consider`.
  const index = pick as Pick | null;
  if (!index) return { why: names.some(isIndex) ? 'index' : 'no-index' };
  if (index.asIs) {
    files.set('CURRENT', path.join(dir, 'CURRENT'));
    files.set(index.name, path.join(dir, index.name));
  } else {
    changed = true;
    if (index.cutOnly) trims.set(index.name, index.bytes.length); else onlyTrims = false;
    files.set('CURRENT', Buffer.from(`${index.name}\n`, 'latin1'));
    files.set(index.name, index.bytes);
  }

  // 2. The tables it names.
  for (const [num, size] of index.index.tables) {
    const t = (await findTable(num, size))!;
    files.set(t.name, t.from);
    if (!t.ours) { changed = true; onlyTrims = false; }
  }

  // 3. The logs that are read back on top of the tables, oldest first.
  let lastSeq = index.index.lastSeq;
  const logs = [...new Set([names, ...copyNames].flatMap(l => l.filter(n => isLog(n) && numberOf(n) >= index.index.logNumber)))]
    .sort((a, b) => numberOf(a) - numberOf(b));
  for (const name of logs) {
    const mine = await readOr(path.join(dir, name));
    const theirs = (await Promise.all(copies.map(c => readOr(path.join(c, name))))).filter((b): b is Buffer => b !== null).map(trimmed);
    const scan = mine ? scanLog(mine) : null;
    let best = mine && scan ? mine.subarray(0, scan.end) : Buffer.alloc(0);
    let cut = scan?.state === 'corrupt' || !mine;
    let own = !!mine;
    for (const t of theirs) {
      const j = mine ? joined(t, mine) : null;
      if (j && j.length > best.length) { best = j; cut = false; own = false; }
      if (t.length > best.length) { best = t; cut = !(mark?.log === name && mark.size <= t.length); own = false; }
    }
    // Shorter than it was while the app last ran: what was cut off is gone.
    if (mark?.log === name && best.length < mark.size) cut = true;
    if (mine && best.length === mine.length && scan?.state === 'clean') files.set(name, path.join(dir, name));
    else {
      files.set(name, best);
      changed = true;
      if (own) trims.set(name, best.length); else onlyTrims = false;
    }
    scanLog(best, (e) => {
      if (e.length >= 12) lastSeq = Math.max(lastSeq, e.readUInt32LE(0) + e.readUInt32LE(4) * 2 ** 32 + e.readUInt32LE(8) - 1);
    });
    if (cut) {
      lost = true;
      // Later writes build on the ones that are gone: stop at a state that existed.
      if (name !== logs[logs.length - 1]) { changed = true; onlyTrims = false; }
      break;
    }
  }
  if (mark && isLog(mark.log) && numberOf(mark.log) >= index.index.logNumber && !logs.includes(mark.log)) lost = true;
  return { files, changed, lost, lastSeq, same, trims: changed && onlyTrims ? trims : null };
}
