/**
 * The Windows app's store safety (apps/desktop-host/src/store_safety.rs) behind the same face as electron/store-safety.ts, so
 * the same tests can be run against it. STORE_SAFETY_RIG names the program; examples/store_safety_rig.rs says how to build it.
 * Every call waits for its answer, because the tests and the app expect some of them (noteNow) to be done on return.
 */
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import type { Healed, LogMark, LogScan, StoreIndex } from '../leveldb-files';
import type { LoadStatus, StoreSafetyInfo, StoreSafetyOptions, Verdict } from '../store-safety';

export const RIG = process.env.STORE_SAFETY_RIG;

interface Answer { ready?: boolean; panic?: string; fault?: string; log?: string; result?: unknown; info?: StoreSafetyInfo | null }

/** One running rig. */
class Rig {
  private readonly dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cl-rig-'));
  private readonly child: ChildProcess;
  private readonly to: number;
  private readonly from: number;
  private rest = '';
  info: StoreSafetyInfo | null = null;
  constructor(private readonly hooks: Pick<StoreSafetyOptions, 'now' | 'log' | 'fault'> = {}) {
    // Pipes with names, because Node can only wait for an answer on a file.
    const [a, b] = ['in', 'out'].map(n => path.join(this.dir, n));
    execFileSync('mkfifo', [a, b]);
    // Opened for both directions, so that opening does not wait for the other side.
    this.to = fs.openSync(a, 'r+');
    this.from = fs.openSync(b, 'r+');
    this.child = spawn(RIG!, [], { stdio: [fs.openSync(a, 'r'), fs.openSync(b, 'w'), 'inherit'] });
    this.child.unref();
    this.read();
  }
  private read(): Answer {
    const buf = Buffer.alloc(65536);
    while (!this.rest.includes('\n')) this.rest += buf.toString('utf8', 0, fs.readSync(this.from, buf));
    const [line] = this.rest.split('\n', 1);
    this.rest = this.rest.slice(line.length + 1);
    const a = JSON.parse(line) as Answer;
    if (a.panic) throw new Error(a.panic);
    return a;
  }
  private send(o: object): Answer { fs.writeSync(this.to, `${JSON.stringify(o)}\n`); return this.read(); }
  call<T>(call: string, args: object = {}): T {
    let a = this.send({ call, now: (this.hooks.now ?? Date.now)(), ...args });
    while (a.result === undefined) {
      let error: string | null = null;
      if (a.log !== undefined) this.hooks.log?.(a.log);
      else try { this.hooks.fault?.(a.fault!); } catch (e) { error = (e as NodeJS.ErrnoException).code ?? 'EPERM'; }
      a = this.send({ error });
    }
    this.info = a.info ?? null;
    return a.result as T;
  }
  end(): void { this.child.kill('SIGKILL'); fs.closeSync(this.to); fs.closeSync(this.from); fs.rmSync(this.dir, { recursive: true, force: true }); }
}

let last: Rig | null = null;
export const endRig = (): void => { last?.end(); last = null; };

export class RustStoreSafety {
  private readonly rig: Rig;
  constructor(o: StoreSafetyOptions) {
    endRig();
    this.rig = last = new Rig(o);
    this.rig.call('new', { profile: o.profile, origin: o.origin });
  }
  private async later<T>(call: string, args: object = {}): Promise<T> { return this.rig.call<T>(call, args); }
  prepare(): Promise<void> { return this.later('prepare'); }
  opened(created: boolean): Promise<Verdict> { return this.later('opened', { created }); }
  loaded(report: { status: LoadStatus; records: number }): Promise<Verdict> { return this.later('loaded', { report }); }
  tick(): Promise<void> { return this.later('tick'); }
  refresh(): Promise<void> { return this.later('refresh'); }
  seenNotice(): Promise<void> { return this.later('seenNotice'); }
  releaseHold(): Promise<void> { return this.later('releaseHold'); }
  retry(): Promise<boolean> { return this.later('retry'); }
  accept(): Promise<boolean> { return this.later('accept'); }
  forget(): Promise<void> { return this.later('forget'); }
  _idle(): Promise<unknown> { return this.later('_idle'); }
  noteNow(): void { this.rig.call('noteNow'); }
  info(): StoreSafetyInfo { return this.rig.info!; }
  stopTimer(): void { /* the host has the clock */ }
  folderPath(): string { return ''; }
}

let reader: Rig | null = null;
export const endReader = (): void => { reader?.end(); reader = null; };
const onFile = <T>(call: string, buf: Uint8Array): T => {
  const file = path.join(os.tmpdir(), `cl-rig-${process.pid}.bin`);
  fs.writeFileSync(file, buf);
  try { return (reader ??= new Rig()).call<T>(call, { file }); } finally { fs.rmSync(file); }
};
export const rustReader = {
  maskedCrc: (b: Uint8Array, from: number, to: number): number => onFile('crc', b.subarray(from, to)),
  scanLog: (b: Buffer): LogScan => onFile('scanLog', b),
  tableReads: (b: Buffer): boolean => onFile('tableReads', b),
  readIndex: (b: Buffer): StoreIndex | null => {
    const r = onFile<{ tables: Array<[number, number]>; logNumber: number; lastSeq: number } | null>('readIndex', b);
    return r && { ...r, tables: new Map(r.tables) };
  },
  healStore: async (dir: string, copies: string[], mark: LogMark | null = null): Promise<Healed | { why: string }> => {
    type Raw = Omit<Healed, 'files' | 'same' | 'trims'> & { files: Array<[string, string | { hex: string }]>; same: Array<[string, string]>; trims: Array<[string, number]> | null };
    const r = (reader ??= new Rig()).call<Raw | { why: string }>('healStore', { dir, copies, mark });
    if ('why' in r) return r;
    return { ...r, files: new Map(r.files.map(([n, f]) => [n, typeof f === 'string' ? f : Buffer.from(f.hex, 'hex')])), same: new Map(r.same), trims: r.trims && new Map(r.trims) };
  },
};
