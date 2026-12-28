/** The app's storage without the app: a hidden window on the app's own address, the real record encryption, and (unless
 *  NO_SAFETY is set) the real electron/store-safety.ts, wired as main.ts wires it. electron h.cjs <what> <profile> [a] [b] */
import { app, BrowserWindow, ipcMain, protocol } from 'electron';
import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { KvCrypto } from '../kv-crypto';
import { StoreSafety } from '../store-safety';
import { registerStoreSafetyIpc } from '../store-safety-ipc';
import { RIG, RustStoreSafety } from './store-safety-rust';

const [what, profile, a, b] = process.argv.slice(process.argv.findIndex((x) => /^(fill|more|start)$/.test(x)));
app.setPath('userData', profile);
fs.mkdirSync(profile, { recursive: true });
const keyFile = path.join(profile, 'test-key');
if (!fs.existsSync(keyFile)) fs.writeFileSync(keyFile, crypto.randomBytes(32));
const master = fs.readFileSync(keyFile);
const kv = new KvCrypto({ status: () => 'ok', keyBytes: () => master });
const done = (o: unknown) => { fs.writeSync(1, `RESULT ${JSON.stringify(o)}\n`); app.exit(0); };
ipcMain.handle('open', (_e, r) => kv.open(r));
ipcMain.handle('seal', (_e, r) => kv.seal(r));
ipcMain.handle('status', () => ({ status: 'ok' }));
ipcMain.handle('blobkey', () => ({ status: 'ok', keyB64: Buffer.from(crypto.hkdfSync('sha256', master, Buffer.alloc(0), 'cl-blob-cache', 32)).toString('base64') }));

/** FAULT=point[:n[:kind]]: at the n-th time that point is reached, die (kill), or fail as a full disk does (nospace, from then on). */
const [point, nth, kind] = (process.env.FAULT ?? '').split(':');
let seen = 0;
const fault = (p: string) => {
    if (p !== point || ++seen < Number(nth || 1)) return;
    if (kind === 'nolink') throw Object.assign(new Error('no links here'), { code: 'EPERM' });
    if (kind === 'nospace') throw Object.assign(new Error('no space'), { code: 'ENOSPC' });
    fs.writeSync(1, 'RESULT {"killed":true}\n');
    process.kill(process.pid, 'SIGKILL');
};
// STORE_SAFETY_RIG: the Windows app's version of it, in Rust.
const Safety = (RIG ? RustStoreSafety : StoreSafety) as typeof StoreSafety;
const safety = process.env.NO_SAFETY ? null : new Safety({ profile, origin: 'http://127.0.0.1:42917', fault, log: (l) => fs.writeSync(2, `SAFETY ${l}\n`) });
if (safety) registerStoreSafetyIpc({ handle: (c, fn) => ipcMain.handle(c, fn), safety: () => safety, showFolder: () => {} });

void app.whenReady().then(async () => {
    const t0 = performance.now();
    await safety?.prepare();
    const prepareMs = Math.round(performance.now() - t0);
    const page = fs.readFileSync(path.join(__dirname, 'page.js'));
    // The app's own address, answered in here: the data belongs to that address, and nothing goes over a network.
    protocol.handle('http', (q) => (q.url.endsWith('/page.js')
        ? new Response(page, { headers: { 'content-type': 'text/javascript; charset=utf-8' } })
        : new Response('<!doctype html><meta charset=utf-8><script src=/page.js></script>', { headers: { 'content-type': 'text/html' } })));
    const w = new BrowserWindow({ show: false, webPreferences: { preload: path.join(__dirname, 'p.cjs'), contextIsolation: true, sandbox: true, backgroundThrottling: false, additionalArguments: safety ? [] : ['--no-safety'] } });
    w.webContents.on('render-process-gone', (_e, d) => done({ error: `window gone: ${d.reason}` }));
    await w.loadURL('http://127.0.0.1:42917/');
    const r = await w.webContents.executeJavaScript(`run(${JSON.stringify(what)}, ${Number(a ?? 0)}, ${Number(b ?? 0)})`) as Record<string, unknown>;
    w.webContents.session.flushStorageData();
    await new Promise((ok) => setTimeout(ok, what === 'start' ? 50 : 800));
    await safety?._idle();
    safety?.noteNow();
    done({ ...r, prepareMs });
});
