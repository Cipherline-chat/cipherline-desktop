import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { MARK_MS, originFolder, REFRESH_MS, StoreSafety as ElectronStoreSafety, type Verdict } from './store-safety';
import { endRig, RIG, RustStoreSafety } from './__fixtures__/store-safety-rust';
import { spoil, TestStore } from './__fixtures__/leveldb-writer';

// The Windows app has the same rules in Rust: with STORE_SAFETY_RIG set, this list is run against that.
const StoreSafety = (RIG ? RustStoreSafety : ElectronStoreSafety) as typeof ElectronStoreSafety;
type StoreSafety = ElectronStoreSafety;

const HOUR = 60 * 60_000;
let profile: string;
let store: TestStore;
let clock: number;
let safety: StoreSafety;
let fault: (point: string) => void;
let lines: string[];

beforeEach(() => {
  profile = fs.mkdtempSync(path.join(os.tmpdir(), 'cl-safety-'));
  store = new TestStore(profile);
  clock = Date.parse('2026-12-28T10:00:00Z');
  fault = () => {};
  lines = [];
});
afterEach(() => { safety?.stopTimer(); endRig(); fs.rmSync(profile, { recursive: true, force: true }); });

const root = (...p: string[]): string => path.join(profile, 'store-safety', 'http_127.0.0.1_42917', ...p);
const has = (...p: string[]): boolean => fs.existsSync(root(...p));
const ino = (f: string): number => fs.statSync(f).ino;

interface Start { verdict: Verdict; records: number }
/** One start of the app: main looks first, then the page opens the store and reports. */
async function start(report?: { status?: 'ok' | 'partial' | 'unread'; records?: number }): Promise<Start> {
  safety?.stopTimer();
  clock += 1000;
  safety = new StoreSafety({ profile, origin: 'http://127.0.0.1:42917', now: () => clock, fault: p => fault(p), log: l => lines.push(l) });
  await safety.prepare();
  if (safety.info().lost) return { verdict: 'lost', records: 0 };
  const page = fs.existsSync(store.db) ? store.open() : { created: true, records: (store.create(), 0) };
  let verdict = await safety.opened(page.created);
  const records = report?.records ?? page.records;
  if (verdict === 'ok') verdict = await safety.loaded({ status: report?.status ?? 'ok', records });
  await safety._idle();
  return { verdict, records: verdict === 'ok' ? records : 0 };
}
/** Close the app the normal way. */
const quit = (): void => { safety.noteNow(); };
/** A device that has been in use: 10 writes, a good copy of 8 of them. */
async function used(): Promise<void> {
  store.create().write(4).rotate().write(4);
  expect(await start()).toEqual({ verdict: 'ok', records: 8 });
  store.write(2);
  quit();
}
const nospace = (point: string) => (p: string): void => { if (p === point) throw Object.assign(new Error('full'), { code: 'ENOSPC' }); };

describe('taking the copy', () => {
  it('names the folder as Chromium does', () => {
    expect(originFolder('http://127.0.0.1:42917')).toBe('http_127.0.0.1_42917');
    expect(originFolder('http://localhost:5174/')).toBe('http_localhost_5174');
  });

  it('links the message files and copies the rest', async () => {
    store.create().write(3).rotate().write(1);
    await start();
    for (const n of store.names()) {
      expect(fs.readFileSync(root('g1', 'good', n)).equals(fs.readFileSync(store.file(n))), n).toBe(true);
      expect(ino(root('g1', 'good', n)), n).not.toBe(ino(store.file(n)));
    }
    for (const m of store.messages()) expect(ino(root('g1', 'blob', '1', '00', m))).toBe(ino(path.join(store.blob, '1', '00', m)));
    expect(store.messages()).toHaveLength(4);
  });

  it('copies the message files too where the disk cannot link', async () => {
    fault = (p) => { if (p === 'link') throw Object.assign(new Error('no links'), { code: 'EPERM' }); };
    await used();
    const m = store.messages()[0];
    expect(ino(root('g1', 'blob', '1', '00', m))).not.toBe(ino(path.join(store.blob, '1', '00', m)));
    spoil(store.file(store.tables()[0]), 'gone');
    expect(await start()).toEqual({ verdict: 'ok', records: 10 });
  });

  it('is only the good one once the page has the store loaded', async () => {
    store.create().write(3);
    safety = new StoreSafety({ profile, origin: 'http://127.0.0.1:42917', now: () => clock });
    await safety.prepare();
    expect([has('g1', 'start'), has('g1', 'good')]).toEqual([true, false]);
    await safety.opened(false);
    expect(has('g1', 'good')).toBe(false);
    await safety.loaded({ status: 'ok', records: 3 });
    await safety._idle();
    expect([has('g1', 'start'), has('g1', 'good')]).toEqual([false, true]);
  });

  it('keeps the last good copy when a load fails or some of it cannot be read', async () => {
    await used();
    const good = (): string => fs.readFileSync(root('g1', 'good', 'copy.json'), 'utf8');
    const before = good();
    store.write(1);
    await start({ status: 'unread', records: 0 });
    expect(good()).toBe(before);
    await start({ status: 'partial', records: 9 });
    expect(good()).toBe(before);
    expect(has('g1', 'recent')).toBe(true);
    await start();
    expect(good()).not.toBe(before);
  });

  it('says a new install is new, and an unfinished first run too', async () => {
    expect(await start()).toEqual({ verdict: 'ok', records: 0 });
    expect(await start()).toEqual({ verdict: 'ok', records: 0 });
    spoil(store.file('CURRENT'), 'empty');
    spoil(store.file(store.index()), 'empty');
    expect(await start()).toEqual({ verdict: 'ok', records: 0 });
    expect(safety.info()).toEqual({ lost: false, space: false, notice: null, hold: null });
  });

  it('stays out of the way of a store layout it does not know', async () => {
    store.create().write(1);
    fs.mkdirSync(path.join(profile, 'IndexedDB', 'http_127.0.0.1_42917.indexeddb.sqlite'));
    expect(await start({ records: 0 })).toEqual({ verdict: 'ok', records: 0 });
    expect(has('g1')).toBe(false);
  });
});

describe('while the app runs', () => {
  const tick = async (ms: number): Promise<void> => { clock += ms; await safety.tick(); };

  it('takes a newer copy every 15 minutes, if something was written', async () => {
    await used();
    await start();
    await tick(REFRESH_MS);
    expect(has('g1', 'recent')).toBe(true);
    const at = fs.readFileSync(root('g1', 'recent', 'copy.json'), 'utf8');
    await tick(REFRESH_MS);
    expect(fs.readFileSync(root('g1', 'recent', 'copy.json'), 'utf8')).toBe(at);
    store.write(1);
    await tick(MARK_MS);
    const next = fs.readFileSync(root('g1', 'recent', 'copy.json'), 'utf8');
    expect(next).not.toBe(at);
    store.write(1);
    await tick(MARK_MS);
    expect(fs.readFileSync(root('g1', 'recent', 'copy.json'), 'utf8')).toBe(next);
  });

  it('replaces the good copy after a day, and lets go of files only it still had', async () => {
    await used();
    await start();
    const dropped = store.messages()[0];
    fs.rmSync(path.join(store.blob, '1', '00', dropped));
    store.write(1);
    await tick(HOUR);
    expect([has('g1', 'recent'), has('g1', 'blob', '1', '00', dropped)]).toEqual([true, true]);
    store.write(1);
    await tick(24 * HOUR);
    expect([has('g1', 'recent'), has('g1', 'blob', '1', '00', dropped)]).toEqual([false, false]);
  });

  it('does not keep a copy of a store that went bad under it', async () => {
    await used();
    await start();
    store.write(8);
    spoil(store.file(store.log()), 'bytes', 0.8);
    await tick(REFRESH_MS);
    expect(has('g1', 'recent')).toBe(false);
  });
});

describe('damage', () => {
  // The four that lost everything before, plus the files going away.
  const cases = (['bytes', 'cut', 'empty', 'gone'] as const).flatMap(how => (['CURRENT', 'index', 'table'] as const).map(what => [what, how] as const));
  it.each(cases)('%s %s: nothing is lost, and the next start is normal', async (what, how) => {
    await used();
    spoil(store.file(what === 'CURRENT' ? what : what === 'index' ? store.index() : store.tables()[0]), how);
    expect(await start()).toEqual({ verdict: 'ok', records: 10 });
    expect(safety.info()).toEqual({ lost: false, space: false, notice: null, hold: null });
    quit();
    expect(await start()).toEqual({ verdict: 'ok', records: 10 });
    expect(store.messages()).toHaveLength(10);
  });

  it.each(['bytes', 'cut', 'empty'] as const)('log %s: opens with what is left, and says so', async (how) => {
    await used();
    spoil(store.file(store.log()), how, 0.9);
    const r = await start();
    expect(r.verdict).toBe('ok');
    // Never less than the copy has.
    expect(r.records).toBeGreaterThanOrEqual(8);
    expect(r.records).toBeLessThan(10);
    expect(safety.info().notice?.kind).toBe('cut');
    const { hold } = safety.info();
    expect(hold).toMatchObject({ at: clock });
    expect(hold!.copyAt).toBeLessThan(clock);
    // Both stay until they are dealt with, over restarts, and new writes are kept.
    store.write(1);
    quit();
    expect(await start()).toEqual({ verdict: 'ok', records: r.records + 1 });
    expect(safety.info()).toMatchObject({ notice: { kind: 'cut' }, hold });
    await safety.seenNotice();
    await safety.releaseHold();
    await start();
    expect(safety.info()).toEqual({ lost: false, space: false, notice: null, hold: null });
  });

  it('goes back to the copy when the index is gone and newer logs were started since', async () => {
    await used();
    const copyAt = JSON.parse(fs.readFileSync(root('g1', 'good', 'copy.json'), 'utf8')).at as number;
    store.rotate().write(2);
    spoil(store.file(store.index()), 'empty');
    expect(await start()).toEqual({ verdict: 'ok', records: 8 });
    expect(safety.info()).toMatchObject({ notice: { kind: 'restored', at: copyAt }, hold: { at: clock, copyAt } });
    expect(store.messages()).toHaveLength(8);
    // The numbers of the writes that are gone are used again; the old set must not be touched by that.
    const old = fs.readFileSync(root('g1', 'blob', '1', '00', '9'), 'utf8');
    store.write(1);
    fs.appendFileSync(path.join(store.blob, '1', '00', '9'), 'new');
    expect(fs.readFileSync(root('g1', 'blob', '1', '00', '9'), 'utf8')).toBe(old);
    quit();
    expect(await start()).toEqual({ verdict: 'ok', records: 9 });
    expect(has('g2', 'good')).toBe(true);
    // The damaged files are kept for two weeks, then let go.
    expect(has('g1', 'damaged')).toBe(true);
    clock += 15 * 24 * HOUR;
    await start();
    expect(has('g1')).toBe(false);
  });

  it('copies the new message file when the engine used a lost number again', async () => {
    await used();
    spoil(store.file(store.log()), 'empty');
    expect((await start()).records).toBe(8);
    store.write(2);
    quit();
    await start();
    const read = (): string[] => store.messages().map(m => fs.readFileSync(path.join(store.blob, '1', '00', m), 'utf8'));
    const now = read();
    fs.rmSync(path.join(profile, 'IndexedDB'), { recursive: true });
    expect(await start()).toEqual({ verdict: 'ok', records: 10 });
    expect(read()).toEqual(now);
  });

  it('puts the copy back when the whole store is gone', async () => {
    await used();
    fs.rmSync(path.join(profile, 'IndexedDB'), { recursive: true });
    expect(await start()).toEqual({ verdict: 'ok', records: 8 });
    expect(safety.info().notice?.kind).toBe('restored');
    expect(store.messages()).toHaveLength(8);
  });

  it('does not use a copy whose own files went bad', async () => {
    await used();
    spoil(root('g1', 'good', store.tables()[0]), 'bytes');
    spoil(store.file(store.tables()[0]), 'bytes');
    expect(await start()).toEqual({ verdict: 'lost', records: 0 });
  });
});

describe('the engine emptied the store after all', () => {
  /** What the page sees when Chromium found something main did not. */
  const emptied = async (): Promise<Verdict> => {
    safety?.stopTimer();
    safety = new StoreSafety({ profile, origin: 'http://127.0.0.1:42917', now: () => clock, log: l => lines.push(l) });
    await safety.prepare();
    fs.rmSync(store.db, { recursive: true });
    fs.rmSync(store.blob, { recursive: true });
    store.create();
    return safety.opened(true);
  };

  it('asks for a restart, stays with that answer, and has the copy back after it', async () => {
    await used();
    expect(await emptied()).toBe('restart');
    expect(await safety.opened(false)).toBe('restart');
    expect(await safety.loaded({ status: 'ok', records: 0 })).toBe('restart');
    // Nothing is copied from the empty store meanwhile.
    await safety.tick(); await safety.refresh(); safety.noteNow();
    expect(await start()).toEqual({ verdict: 'ok', records: 8 });
    expect(safety.info().notice?.kind).toBe('restored');
  });

  it('notices an empty store also when the page did not see it being made', async () => {
    await used();
    expect(await start({ records: 0 })).toEqual({ verdict: 'restart', records: 0 });
  });

  it('tries each copy once and then says it is lost: no restart loop', async () => {
    await used();
    const seen: Verdict[] = [];
    for (let i = 0; i < 6; i++) seen.push((await start({ records: 0 })).verdict);
    expect(seen.indexOf('lost')).toBeGreaterThan(0);
    expect(seen.slice(seen.indexOf('lost'))).toEqual(seen.slice(seen.indexOf('lost')).map(() => 'lost'));
    // Everything is still there.
    expect(has('g1', 'good')).toBe(true);
    expect(safety.info().lost).toBe(true);
  });
});

describe('nothing to put back', () => {
  /** Damage before the first copy was ever made. */
  const lost = async (): Promise<void> => {
    store.create().write(4).rotate().write(40);
    spoil(store.file(store.index()), 'empty');
    expect(await start()).toEqual({ verdict: 'lost', records: 0 });
  };

  it('never opens an empty store: it says lost at every start, and leaves the files alone', async () => {
    await lost();
    const before = [store.names(), store.messages()];
    expect(await start()).toEqual({ verdict: 'lost', records: 0 });
    expect([store.names(), store.messages()]).toEqual(before);
    expect(fs.statSync(store.file(store.index())).size).toBe(0);
  });

  it('opens it after all when the file comes back (an antivirus gave it back)', async () => {
    store.create().write(4).rotate().write(40);
    const index = fs.readFileSync(store.file(store.index()));
    spoil(store.file(store.index()), 'gone');
    expect((await start()).verdict).toBe('lost');
    fs.writeFileSync(store.file('MANIFEST-000001'), index);
    await safety.retry();
    expect(await start()).toEqual({ verdict: 'ok', records: 44 });
    expect(safety.info().lost).toBe(false);
  });

  it('goes on without it when asked, keeps every file, and still guards the backups', async () => {
    await lost();
    const messages = store.messages();
    expect(await safety.accept()).toBe(true);
    expect(await start()).toEqual({ verdict: 'ok', records: 0 });
    const kept = fs.readdirSync(profile).filter(n => n.startsWith('store-kept-'));
    expect(kept).toHaveLength(1);
    expect(fs.readdirSync(path.join(profile, kept[0], 'as-found.blob', '1', '00')).sort()).toEqual(messages);
    expect(fs.existsSync(path.join(profile, kept[0], 'g1', 'damaged'))).toBe(true);
    expect(safety.info()).toMatchObject({ lost: false, notice: null, hold: { copyAt: null } });
    // From here on it is a store like any other.
    store.write(3);
    quit();
    expect(await start()).toEqual({ verdict: 'ok', records: 3 });
    expect(has('g2', 'good')).toBe(true);
  });

  it('only takes that answer when the store is lost', async () => {
    await used();
    await start();
    expect([await safety.accept(), await safety.retry()]).toEqual([false, false]);
    expect(await start()).toEqual({ verdict: 'ok', records: 10 });
  });
});

describe('a full disk', () => {
  it.each(['state', 'copy', 'pool', 'file', 'rename'])('does not stop a good store from opening (%s)', async (point) => {
    await used();
    fault = nospace(point);
    expect(await start()).toEqual({ verdict: 'ok', records: 10 });
    fault = () => {};
    spoil(store.file(store.tables()[0]), 'empty');
    expect(await start()).toEqual({ verdict: 'ok', records: 10 });
  });

  it.each(['put', 'swap', 'swapped'])('says there is no space instead of opening an empty store (%s)', async (point) => {
    await used();
    spoil(store.file(store.tables()[0]), 'empty');
    fault = nospace(point);
    expect(await start()).toEqual({ verdict: 'lost', records: 0 });
    expect(safety.info()).toMatchObject({ lost: true, space: true });
    expect((await start()).verdict).toBe('lost');
    fault = () => {};
    const r = await start();
    expect(r.verdict).toBe('ok');
    expect(r.records).toBeGreaterThanOrEqual(8);
    expect(store.messages().length).toBeGreaterThanOrEqual(8);
  });

  it('can still cut off the half-written end that a full disk leaves', async () => {
    await used();
    fs.appendFileSync(store.file(store.log()), Buffer.from([1, 2, 3, 4, 200, 0, 1, 9, 9]));
    fault = (p) => { nospace('put')(p); nospace('copy')(p); };
    expect(await start()).toEqual({ verdict: 'ok', records: 10 });
    expect(safety.info().notice).toBeNull();
  });
});

describe('what is on disk when nothing should be', () => {
  it('forget removes every copy, also the ones set aside', async () => {
    await used();
    fs.mkdirSync(path.join(profile, 'store-kept-20261228-1000'));
    fs.mkdirSync(path.join(profile, 'store-kept-by-me'));
    await safety.forget();
    expect(fs.existsSync(root())).toBe(false);
    expect(fs.readdirSync(profile).filter(n => n.startsWith('store-kept'))).toEqual(['store-kept-by-me']);
    // The store that was wiped is not "lost" at the next start.
    fs.rmSync(path.join(profile, 'IndexedDB'), { recursive: true });
    expect(await start()).toEqual({ verdict: 'ok', records: 0 });
  });

  it('cleans up after a start that was cut short, and finishes a swap', async () => {
    await used();
    fs.mkdirSync(root('g1', 'start.part'), { recursive: true });
    fs.renameSync(root('g1', 'good'), root('g1', 'good.old'));
    expect(await start()).toEqual({ verdict: 'ok', records: 10 });
    expect(fs.readdirSync(root('g1')).filter(n => /part|old/.test(n))).toEqual([]);
    expect(has('g1', 'good')).toBe(true);
  });

  it('survives a state file it cannot read', async () => {
    await used();
    fs.writeFileSync(root('state.json'), '{"v":1,"ge');
    spoil(store.file(store.tables()[0]), 'gone');
    expect(await start()).toEqual({ verdict: 'ok', records: 10 });
  });

  it('logs no file contents and no names of message files', async () => {
    await used();
    spoil(store.file(store.log()), 'bytes', 0.9);
    await start();
    expect(lines.length).toBeGreaterThan(0);
    for (const l of lines) expect(l).not.toMatch(/message|1\/00|0000/);
  });
});
