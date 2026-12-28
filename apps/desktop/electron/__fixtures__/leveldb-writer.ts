/**
 * Writes small LevelDB folders for tests, and stands in for the browser engine:
 * it opens a folder with the same strictness and empties it when anything does
 * not read. (The real engine is used in store-safety.electron.test.ts.)
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { maskedCrc, readIndex, scanLog, tableReads } from '../leveldb-files';

const BLOCK = 32768;
const varint = (n: number): Buffer => { const b: number[] = []; for (; n > 127; n = Math.floor(n / 128)) b.push((n % 128) | 128); b.push(n); return Buffer.from(b); };
const str = (b: Buffer | string): Buffer => { const s = Buffer.from(b as string); return Buffer.concat([varint(s.length), s]); };

/** Entries as LevelDB writes them to a log, going on from a file that is `at` bytes long. */
export function logBytes(entries: Buffer[], at = 0): Buffer {
  const out: Buffer[] = [];
  let pos = at;
  const push = (b: Buffer): void => { out.push(b); pos += b.length; };
  for (const e of entries) {
    let left = e;
    for (let first = true; first || left.length > 0; first = false) {
      let room = BLOCK - (pos % BLOCK);
      if (room < 7) { push(Buffer.alloc(room)); room = BLOCK; }
      const body = left.subarray(0, room - 7);
      left = left.subarray(body.length);
      const rec = Buffer.alloc(7 + body.length);
      rec[6] = first ? (left.length ? 2 : 1) : left.length ? 3 : 4;
      rec.writeUInt16LE(body.length, 4);
      body.copy(rec, 7);
      rec.writeUInt32LE(maskedCrc(rec, 6, rec.length), 0);
      push(rec);
    }
  }
  return Buffer.concat(out);
}

/** One write: `count` puts starting at sequence number `seq`. */
export function batch(seq: number, count: number, filler = 200): Buffer {
  const head = Buffer.alloc(12);
  head.writeUInt32LE(seq, 0);
  head.writeUInt32LE(count, 8);
  return Buffer.concat([head, Buffer.alloc(filler, seq % 251)]);
}

export function indexEntry(e: { log?: number; next?: number; seq?: number; add?: Array<[number, number]>; gone?: number[] }): Buffer {
  const p: Buffer[] = [];
  if (e.log !== undefined) p.push(varint(2), varint(e.log));
  if (e.next !== undefined) p.push(varint(3), varint(e.next));
  if (e.seq !== undefined) p.push(varint(4), varint(e.seq));
  for (const n of e.gone ?? []) p.push(varint(6), varint(0), varint(n));
  for (const [n, size] of e.add ?? []) p.push(varint(7), varint(0), varint(n), varint(size), str('a'), str('z'));
  return Buffer.concat(p);
}

export function tableBytes(blocks: number, seed: number): Buffer {
  const out: Buffer[] = [];
  let pos = 0;
  const block = (b: Buffer): [number, number] => {
    const all = Buffer.concat([b, Buffer.alloc(5)]);
    all.writeUInt32LE(maskedCrc(all, 0, b.length + 1), b.length + 1);
    out.push(all);
    pos += all.length;
    return [pos - all.length, b.length];
  };
  const list = (hs: Array<[number, number]>): Buffer => Buffer.concat([
    ...hs.map(([o, s], i) => { const v = Buffer.concat([varint(o), varint(s)]); return Buffer.concat([varint(0), varint(1), varint(v.length), Buffer.from([97 + i]), v]); }),
    Buffer.from([0, 0, 0, 0, 1, 0, 0, 0]),
  ]);
  const data = Array.from({ length: blocks }, (_, i) => block(Buffer.alloc(900, (seed * 7 + i) % 251)));
  const meta = block(list([]));
  const index = block(list(data));
  const foot = Buffer.alloc(48);
  Buffer.concat([varint(meta[0]), varint(meta[1]), varint(index[0]), varint(index[1])]).copy(foot);
  foot.writeUInt32LE(0x8b80fb57, 40);
  foot.writeUInt32LE(0xdb477524, 44);
  return Buffer.concat([...out, foot]);
}

/** A store on disk that is written to the way the engine does. */
export class TestStore {
  readonly db: string;
  readonly blob: string;
  constructor(readonly profile: string, folder = 'http_127.0.0.1_42917') {
    this.db = path.join(profile, 'IndexedDB', `${folder}.indexeddb.leveldb`);
    this.blob = path.join(profile, 'IndexedDB', `${folder}.indexeddb.blob`);
  }
  file(n: string): string { return path.join(this.db, n); }
  names(): string[] { return fs.existsSync(this.db) ? fs.readdirSync(this.db).filter(n => n !== 'LOCK').sort() : []; }
  log(): string { return this.names().filter(n => n.endsWith('.log')).pop()!; }
  index(): string { return this.names().find(n => n.startsWith('MANIFEST-'))!; }
  tables(): string[] { return this.names().filter(n => n.endsWith('.ldb')); }
  messages(): string[] { return fs.existsSync(this.blob) ? fs.readdirSync(path.join(this.blob, '1', '00')).sort() : []; }

  create(): this {
    fs.mkdirSync(this.db, { recursive: true });
    fs.writeFileSync(this.file('LOCK'), '');
    fs.writeFileSync(this.file('MANIFEST-000001'), logBytes([Buffer.concat([varint(1), str('idb_cmp1'), indexEntry({ log: 0, next: 2, seq: 0 })]), indexEntry({ log: 3, next: 4, seq: 0 })]));
    fs.writeFileSync(this.file('CURRENT'), 'MANIFEST-000001\n');
    fs.writeFileSync(this.file('000003.log'), '');
    return this;
  }
  seq(): number {
    let max = readIndex(fs.readFileSync(this.file(this.index())))!.lastSeq;
    for (const n of this.names().filter(x => x.endsWith('.log'))) scanLog(fs.readFileSync(this.file(n)), (e) => { max = Math.max(max, e.readUInt32LE(0) + e.readUInt32LE(8) - 1); });
    return max;
  }
  /** `n` messages: one write and one message file each. */
  write(n: number): this {
    fs.mkdirSync(path.join(this.blob, '1', '00'), { recursive: true });
    for (let i = 0; i < n; i++) {
      const seq = this.seq() + 1;
      const at = fs.statSync(this.file(this.log())).size;
      fs.appendFileSync(this.file(this.log()), logBytes([batch(seq, 1)], at));
      // A number that is used again (after a loss) gets a new file, not the old one written over.
      const m = path.join(this.blob, '1', '00', seq.toString(16));
      fs.rmSync(m, { force: true });
      fs.writeFileSync(m, `message ${seq} ${fs.statSync(this.db).mtimeMs}`.padEnd(2000, '.'));
    }
    return this;
  }
  /** The log is full: its writes go into a table, and a new log starts. */
  rotate(): this {
    const idx = this.file(this.index());
    const seq = this.seq();
    const old = this.log();
    const num = parseInt(old, 10);
    const table = tableBytes(4, num);
    const name = (n: number, ext: string): string => `${String(n).padStart(6, '0')}.${ext}`;
    fs.writeFileSync(this.file(name(num + 2, 'ldb')), table);
    fs.writeFileSync(this.file(name(num + 1, 'log')), '');
    fs.appendFileSync(idx, logBytes([indexEntry({ log: num + 1, next: num + 3, seq, add: [[num + 2, table.length]] })], fs.statSync(idx).size));
    fs.rmSync(this.file(old));
    return this;
  }
  /** What the page gets: the number of writes that are there, or `created` when the engine emptied it first. */
  open(): { created: boolean; records: number } {
    const read = (n: string): Buffer | null => { try { return fs.readFileSync(this.file(n)); } catch { return null; } };
    const good = (): boolean => {
      const named = read('CURRENT')?.toString();
      const index = named?.endsWith('\n') ? readIndex(read(named.trim()) ?? Buffer.alloc(0)) : null;
      if (!index) return false;
      for (const [num, size] of index.tables) {
        const t = read(`${String(num).padStart(6, '0')}.ldb`);
        if (t?.length !== size || !tableReads(t)) return false;
      }
      return this.names().filter(n => n.endsWith('.log') && parseInt(n, 10) >= index.logNumber).every(n => scanLog(read(n)!).state !== 'corrupt');
    };
    if (good()) return { created: false, records: this.seq() };
    fs.rmSync(this.db, { recursive: true, force: true });
    fs.rmSync(this.blob, { recursive: true, force: true });
    this.create();
    return { created: true, records: 0 };
  }
}

/** Damage in place: the same file, as a bad disk would leave it. */
export function spoil(file: string, how: 'bytes' | 'cut' | 'empty' | 'gone', at = 0.5): void {
  if (how === 'gone') { fs.rmSync(file); return; }
  const h = fs.openSync(file, 'r+');
  const size = fs.fstatSync(h).size;
  if (how === 'bytes') {
    const b = Buffer.alloc(Math.min(8, size));
    const pos = Math.min(Math.floor(size * at), size - b.length);
    fs.readSync(h, b, 0, b.length, pos);
    fs.writeSync(h, b.map(x => x ^ 0xff), 0, b.length, pos);
  } else fs.ftruncateSync(h, how === 'cut' ? Math.floor(size * 0.4) : 0);
  fs.closeSync(h);
}
