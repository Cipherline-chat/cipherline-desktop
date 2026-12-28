import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import * as electron from './leveldb-files';
import type { Healed } from './leveldb-files';
import { batch, logBytes, spoil, tableBytes, TestStore } from './__fixtures__/leveldb-writer';
import { endReader, RIG, rustReader } from './__fixtures__/store-safety-rust';

// The Windows app reads these files in Rust: with STORE_SAFETY_RIG set, this list is run against that.
const { healStore, maskedCrc, readIndex, scanLog, tableReads } = RIG ? { ...electron, ...rustReader, scanLog: (b: Buffer, e?: (x: Buffer) => void) => (e ? electron.scanLog(b, e) : rustReader.scanLog(b)) } : electron;
const { unsnappy } = electron;
afterAll(endReader);

let dir: string;
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cl-ldb-')); });
afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }); });

describe('checksum', () => {
  it('is LevelDB\'s masked crc32c', () => {
    // Known answers: crc32c("123456789") = e3069283, crc32c(32 zero bytes) = 8a9136aa (RFC 3720).
    const mask = (c: number): number => (((c >>> 15) | (c << 17)) + 0xa282ead8) >>> 0;
    expect(maskedCrc(Buffer.from('123456789'), 0, 9)).toBe(mask(0xe3069283));
    expect(maskedCrc(Buffer.alloc(32), 0, 32)).toBe(mask(0x8a9136aa));
    expect(maskedCrc(Buffer.from('xx123456789yy'), 2, 11)).toBe(mask(0xe3069283));
  });
});

describe('scanLog', () => {
  const entries = [batch(1, 1), batch(2, 1, 80_000), batch(3, 1, 32_700), batch(4, 1)];
  const log = logBytes(entries);

  it('reads entries back, also ones that are split over blocks', () => {
    const got: Buffer[] = [];
    expect(scanLog(log, e => got.push(e))).toEqual({ end: log.length, entries: 4, state: 'clean' });
    expect(got.map(e => e.length)).toEqual(entries.map(e => e.length));
    expect(Buffer.concat(got).equals(Buffer.concat(entries))).toBe(true);
    expect(scanLog(Buffer.alloc(0)).state).toBe('clean');
  });

  it('calls an unfinished end a tail, wherever it was cut', () => {
    const whole = [0, logBytes(entries.slice(0, 1)).length, logBytes(entries.slice(0, 2)).length, logBytes(entries.slice(0, 3)).length];
    for (let n = 1; n < log.length; n += 997) {
      const r = scanLog(log.subarray(0, n));
      const last = whole.filter(w => w <= n).pop()!;
      expect(r.state, `cut at ${n}`).toBe(r.end === n ? 'clean' : 'tail');
      // Zeros that fill up a block belong to neither side.
      expect(r.end - last, `cut at ${n}`).toBeLessThan(7);
    }
  });

  it('calls it a tail when zeros or rubbish follow the last write (a power cut can leave that)', () => {
    expect(scanLog(Buffer.concat([log, Buffer.alloc(5000)]))).toMatchObject({ end: log.length, state: 'tail' });
    expect(scanLog(Buffer.concat([log, Buffer.alloc(3000, 0xab)]))).toMatchObject({ end: log.length, state: 'tail' });
  });

  it('calls it corrupt when good writes follow the damage', () => {
    const bad = Buffer.from(log);
    bad[40] ^= 0xff;
    expect(scanLog(bad)).toMatchObject({ end: 0, entries: 0, state: 'corrupt' });
  });
});

describe('tables', () => {
  it('sees one wrong byte anywhere', () => {
    const t = tableBytes(5, 3);
    expect(tableReads(t)).toBe(true);
    // The unused part of the footer is the only place that does not matter.
    for (let i = 0; i < t.length - 48; i += 61) { const b = Buffer.from(t); b[i] ^= 1; expect(tableReads(b), `byte ${i}`).toBe(false); }
    expect(tableReads(t.subarray(0, 100))).toBe(false);
    expect(tableReads(Buffer.alloc(0))).toBe(false);
  });
  it('unpacks snappy: literals, near and overlapping copies', () => {
    expect(unsnappy(Buffer.from([11, 0x08, 97, 98, 99, 0x11, 3])).toString()).toBe('abcabcabcab'.slice(0, 11));
    expect(() => unsnappy(Buffer.from([4, 0x00, 97, 0x01, 9]))).toThrow();
    expect(() => unsnappy(Buffer.from([255, 255, 255, 255, 15, 0]))).toThrow();
  });
});

describe('healStore', () => {
  let live: TestStore;
  const copy = (name: string): string => { const to = path.join(dir, name); fs.cpSync(live.db, to, { recursive: true }); return to; };
  const ok = (h: Healed | { why: string }): Healed => { if ('why' in h) throw new Error(`no state: ${h.why}`); return h; };
  /** Write the healed files over the store, as store-safety does, and open it. */
  const use = (h: Healed): number => {
    const bytes = new Map([...h.files].map(([n, f]) => [n, typeof f === 'string' ? fs.readFileSync(f) : f]));
    fs.rmSync(live.db, { recursive: true });
    fs.mkdirSync(live.db);
    for (const [n, b] of bytes) fs.writeFileSync(live.file(n), b);
    const r = live.open();
    expect(r.created).toBe(false);
    return r.records;
  };
  beforeEach(() => { live = new TestStore(path.join(dir, 'p')).create().write(5).rotate().write(5); });

  it('leaves a good store alone, and notes which tables a copy has too', async () => {
    const c = copy('c');
    live.write(1);
    const h = ok(await healStore(live.db, [c]));
    expect(h).toMatchObject({ changed: false, lost: false, lastSeq: 11, trims: null });
    expect([...h.same.keys()]).toEqual(live.tables());
  });

  it.each(['bytes', 'empty', 'gone'] as const)('writes the pointer again (%s)', async (how) => {
    spoil(live.file('CURRENT'), how);
    const h = ok(await healStore(live.db, []));
    expect(h).toMatchObject({ changed: true, lost: false });
    expect(use(h)).toBe(10);
  });

  it.each(['bytes', 'cut', 'empty', 'gone'] as const)('takes a table from a copy (%s), and says so when there is none', async (how) => {
    const c = copy('c');
    live.write(3);
    spoil(live.file(live.tables()[0]), how);
    expect(await healStore(live.db, [])).toEqual({ why: 'index' });
    const h = ok(await healStore(live.db, [c]));
    expect(h).toMatchObject({ changed: true, lost: false });
    expect(use(h)).toBe(13);
  });

  it.each(['bytes', 'empty', 'gone'] as const)('takes the index from a copy when no new log was started since (%s)', async (how) => {
    const c = copy('c');
    live.write(3);
    spoil(live.file(live.index()), how);
    const h = ok(await healStore(live.db, [c]));
    expect(h.lost).toBe(false);
    expect(use(h)).toBe(13);
  });

  it('does not put an older index on a newer log', async () => {
    const c = copy('c');
    live.rotate().write(3);
    spoil(live.file(live.index()), 'empty');
    expect(await healStore(live.db, [c])).toEqual({ why: 'index' });
  });

  it('puts the start of the index back when it is damaged in a part the copy has', async () => {
    const c = copy('c');
    live.rotate().write(3);
    spoil(live.file(live.index()), 'bytes', 0.1);
    const h = ok(await healStore(live.db, [c]));
    expect(h.lost).toBe(false);
    expect(use(h)).toBe(13);
  });

  it('cuts an unfinished last write off, in place, and loses nothing', async () => {
    fs.appendFileSync(live.file(live.log()), logBytes([batch(11, 1)]).subarray(0, 60));
    const h = ok(await healStore(live.db, []));
    expect(h).toMatchObject({ changed: true, lost: false });
    expect([...h.trims!.keys()]).toEqual([live.log()]);
    expect(use(h)).toBe(10);
  });

  it('gives what is before the damage when a log is damaged, and calls that lost', async () => {
    spoil(live.file(live.log()), 'bytes', 0.5);
    const h = ok(await healStore(live.db, []));
    expect(h.lost).toBe(true);
    expect(use(h)).toBe(7);
  });

  it('uses the copy\'s start of a damaged log, and then nothing is lost', async () => {
    const c = copy('c');
    live.write(4);
    spoil(live.file(live.log()), 'bytes', 0.1);
    const h = ok(await healStore(live.db, [c]));
    expect(h.lost).toBe(false);
    expect(use(h)).toBe(14);
  });

  it('knows from the mark that a log was longer', async () => {
    const mark = { log: live.log(), size: fs.statSync(live.file(live.log())).size };
    expect(ok(await healStore(live.db, [], mark)).lost).toBe(false);
    // Cut exactly between two writes, so the file itself reads perfectly.
    fs.truncateSync(live.file(live.log()), scanLog(fs.readFileSync(live.file(live.log())).subarray(0, mark.size - 1)).end);
    expect(ok(await healStore(live.db, [])).lost).toBe(false);
    expect(ok(await healStore(live.db, [], mark)).lost).toBe(true);
    spoil(live.file(live.log()), 'gone');
    expect(await healStore(live.db, [], mark)).toEqual({ why: 'index' });
  });

  it('counts writes past 32 bits', async () => {
    const e = batch(1, 1);
    e.writeUInt32LE(2, 4);
    fs.appendFileSync(live.file(live.log()), logBytes([e], fs.statSync(live.file(live.log())).size));
    expect(ok(await healStore(live.db, [])).lastSeq).toBe(2 ** 33 + 1);
    expect(readIndex(Buffer.from('not an index'))).toBeNull();
  });
});
