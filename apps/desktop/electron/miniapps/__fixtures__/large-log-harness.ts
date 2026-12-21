/**
 * Main process of the Electron run (started by large-log-run.mjs): the real installMiniapps() with its scheme, guards and IPC, the real crypto,
 * a sandboxed window and a sandboxed app frame in its own process. Network speed is limited with Chromium's own emulation. Its processor emulation
 * is not used: it interrupts the window so often that handing over a large message takes minutes, which no real computer does (measured 2026-12-14;
 * CPU_QUOTA in large-log-run.mjs limits the processor for real).
 */
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { app, BrowserWindow, ipcMain, protocol } from 'electron';
import { stripKeyFragments } from '../../app-crypto';
import { canonicalJson } from '../canonical';
import { CLAPP_PRIVILEGED_SCHEME, installMiniapps } from '../register';
import { computeBundleHash, sha256Hex } from '../release';
import { CHANNEL, channelKey, deps, INSTALL, people } from './large-log';

const dir = process.env.LARGE_LOG_DIR as string;
const port = Number(process.env.LARGE_LOG_PORT);
const cases = JSON.parse(process.env.LARGE_LOG_CASES as string) as Array<{ entries: number; each: number; mark?: string; manager?: boolean; latency?: number; mbit?: number; usual?: boolean }>;
app.setPath('userData', path.join(dir, 'userData'));
protocol.registerSchemesAsPrivileged([CLAPP_PRIVILEGED_SCHEME]);
app.on('window-all-closed', () => { /* the next case opens a new one */ });

void (async () => {
    const server = spawn(process.execPath, [path.join(dir, 'server.cjs')], { env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, stdio: ['ignore', 'pipe', 'inherit'] });
    app.on('quit', () => server.kill());
    await new Promise<void>((ok) => server.stdout.once('data', () => ok()));
    const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
    process.env.MINIAPPS_DEV_PUBKEY = Buffer.from((publicKey.export({ format: 'jwk' }) as { x: string }).x, 'base64url').toString('base64');
    const manifest = { manifest_version: 1, id: 'cl.largelog', name: 'Large', version: '1.0.0', entry: 'index.html', kind: 'on_device', bridge: 1 };
    const files = new Map<string, Uint8Array>([
        ['index.html', Buffer.from('<!doctype html><meta charset=utf-8><script src="app.js" type="module"></script>')],
        ['app.js', fs.readFileSync(path.join(dir, 'app.js'))],
        ['manifest.json', Buffer.from(JSON.stringify(manifest))],
    ]);
    const list = [...files].map(([p, b]) => ({ path: p, sha256: sha256Hex(b), bytes: b.length }));
    const unsigned = { release_id: crypto.randomUUID(), app_id: manifest.id, version: '1.0.0', bundle_hash: computeBundleHash(list), files: list, manifest, signed_at: new Date().toISOString(), key_id: 'dev' };
    const rec = { ...unsigned, sig: crypto.sign(null, Buffer.from(canonicalJson(unsigned)), privateKey).toString('base64') };

    await app.whenReady();
    ipcMain.handle('apps:strip-key-fragments', (_e, v: unknown) => stripKeyFragments(v));
    const me = people[0];
    const origin = `http://127.0.0.1:${port}`;
    const host = installMiniapps({ isPackaged: false, rendererOrigins: () => [origin], allowedApiOrigins: [], crypto: { ...deps(me), getChannelKey: () => Buffer.from(channelKey) } });
    await host.cache.store(rec as never, files);

    for (const c of cases) {
        const win = new BrowserWindow({ width: 900, height: 700, show: true, webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, preload: path.join(dir, 'preload.cjs'), backgroundThrottling: false } });
        win.webContents.on('console-message', (_e, _l, m) => console.log('LARGE_LOG console: ' + m.slice(0, 300)));
        await fetch(`${origin}/set?entries=${c.entries}&each=${c.each}&mark=${encodeURIComponent(c.mark ?? '')}`);
        await win.loadURL(`${origin}/`);
        const dbg = win.webContents.debugger;
        dbg.attach('1.3');
        if (c.mbit || c.latency) {
            await dbg.sendCommand('Network.enable', { maxTotalBufferSize: 1, maxResourceBufferSize: 1 });
            const bytes = c.mbit ? (c.mbit * 1_000_000) / 8 : -1;
            await dbg.sendCommand('Network.emulateNetworkConditions', { offline: false, latency: c.latency ?? 0, downloadThroughput: bytes, uploadThroughput: bytes });
        }
        const f = await host.openFrame(win.webContents.id, rec.bundle_hash);
        const r = await win.webContents.executeJavaScript(`runCase(${JSON.stringify({ frame: c.usual ? `${f.url}#usual` : f.url, installId: INSTALL, channelId: CHANNEL, user: me.user, device: me.device, app: me.app, manager: !!c.manager })})`);
        console.log('LARGE_LOG_RESULT ' + JSON.stringify({ ...c, ...r }));
        host.closeFrame(f.frameId);
        win.destroy();
    }
    server.kill();
    app.exit(0);
})().catch((e) => { console.log('LARGE_LOG_ERROR ' + String(e && (e as Error).stack)); app.exit(1); });
