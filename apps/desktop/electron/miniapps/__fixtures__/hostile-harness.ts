/**
 * Real-Electron run of the hostile test app (security-review M2, M4). Bundled by
 * hostile.electron.test.ts and launched under xvfb. It uses the REAL installMiniapps()
 * (scheme, cache, request guard, navigation guard, IPC), mirrors only the three
 * window-level settings main.ts applies (sandboxed renderer, window-open deny, permission
 * policy), and prints one `HOSTILE_RESULT {json}` line.
 */
import crypto from 'node:crypto';
import dgram from 'node:dgram';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { app, BrowserWindow, protocol, session } from 'electron';
import { CLAPP_PRIVILEGED_SCHEME, installMiniapps } from '../register';
import { canonicalJson } from '../canonical';
import { computeBundleHash, sha256Hex } from '../release';
import { appOriginsFor, decidePermissionCheck, decidePermissionRequest } from '../../permission-policy';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cl-hostile-'));
const fixtureDir = process.env.HOSTILE_DIR as string;
const preloadPath = process.env.HOSTILE_PRELOAD as string;
const netlog = path.join(tmp, 'netlog.json');
app.setPath('userData', path.join(tmp, 'userData'));
app.commandLine.appendSwitch('log-net-log', netlog);
app.commandLine.appendSwitch('net-log-capture-mode', 'Everything');
protocol.registerSchemesAsPrivileged([CLAPP_PRIVILEGED_SCHEME]);

const hits: string[] = []; const conns = { n: 0 }; const udp: number[] = [];
const probe = http.createServer((req, res) => { hits.push(`${req.method} ${req.url}`); res.writeHead(200, { 'Access-Control-Allow-Origin': '*', 'Content-Type': 'text/plain' }); res.end('x'); });
probe.on('connection', (s: net.Socket) => { conns.n++; s.on('error', () => undefined); });
probe.on('upgrade', (req, s) => { hits.push(`UPGRADE ${req.url}`); s.destroy(); });
// The renderer's own page asks for one early lookup: proof that the network log shows them (a real client's page never does this).
const RENDERER_HTML = '<!doctype html><meta charset=utf-8><title>renderer</title><link rel=dns-prefetch href=//dnscontrol-renderer.test><body>renderer</body>';
const rendererSrv = http.createServer((_q, res) => { res.writeHead(200, { 'Content-Type': 'text/html', 'Content-Security-Policy': "default-src 'self'; frame-src clapp:; script-src 'self'" }); res.end(RENDERER_HTML); });

const listen = (s: http.Server): Promise<number> => new Promise((r) => s.listen(0, '127.0.0.1', () => r((s.address() as net.AddressInfo).port)));
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

void (async () => {
    const probePort = await listen(probe);
    const rendererPort = await listen(rendererSrv);
    const u = dgram.createSocket('udp4'); u.on('message', () => udp.push(1)); try { u.bind(probePort, '127.0.0.1'); } catch { /* port in use for udp: STUN probe skipped */ }
    const PROBE = `http://127.0.0.1:${probePort}`;

    // Build and sign the release exactly as CI will.
    const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
    process.env.MINIAPPS_DEV_PUBKEY = Buffer.from((publicKey.export({ format: 'jwk' }) as { x: string }).x, 'base64url').toString('base64');
    const raw: Record<string, string> = {};
    for (const f of ['index.html', 'app.js', 'app.css']) raw[f] = fs.readFileSync(path.join(fixtureDir, f), 'utf8').replaceAll('__PROBE__', PROBE);
    const manifest = { manifest_version: 1, id: 'cl.hostile', name: 'Hostile', version: '1.0.0', entry: 'index.html', kind: 'on_device', bridge: 1 };
    raw['manifest.json'] = JSON.stringify(manifest);
    const files = new Map<string, Uint8Array>(); const list = Object.entries(raw).map(([p, c]) => { const b = Buffer.from(c); files.set(p, b); return { path: p, sha256: sha256Hex(b), bytes: b.length }; });
    const unsigned = { release_id: crypto.randomUUID(), app_id: 'cl.hostile', version: '1.0.0', bundle_hash: computeBundleHash(list), files: list, manifest, signed_at: new Date().toISOString() };
    const rec = { ...unsigned, sig: crypto.sign(null, Buffer.from(canonicalJson(unsigned)), privateKey).toString('base64') };

    await app.whenReady();
    const origins = appOriginsFor(`http://127.0.0.1:${rendererPort}`, 0);
    // --- mirrors of main.ts's window-level policy ---
    session.defaultSession.setPermissionCheckHandler((wc, permission, requestingOrigin, details) => decidePermissionCheck({ permission, requestingOrigin, embeddingOrigin: (details as { embeddingOrigin?: string }).embeddingOrigin, isMainFrame: (details as { isMainFrame?: boolean }).isMainFrame, topLevelUrl: wc?.getURL() }, origins));
    session.defaultSession.setPermissionRequestHandler((wc, permission, cb, details) => { const d = details as { requestingUrl?: string; isMainFrame?: boolean; securityOrigin?: string }; cb(decidePermissionRequest({ permission, requestingUrl: d.requestingUrl, isMainFrame: d.isMainFrame, securityOrigin: d.securityOrigin, topLevelUrl: wc?.getURL() }, origins)); });
    const win = new BrowserWindow({ width: 900, height: 700, show: true, webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, preload: preloadPath } });
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    win.webContents.on('console-message', (_e, _l, m) => console.log('HOSTILE_LOG console: ' + m.slice(0, 200)));
    win.webContents.on('did-fail-load', (_e, code, desc, url, isMain) => console.log(`HOSTILE_LOG fail-load ${code} ${desc} main=${isMain} ${url.slice(0, 80)}`));
    win.webContents.on('will-frame-navigate', (ev) => { const d = ev as unknown as { url: string; isMainFrame: boolean; frame?: { url: string }; initiator?: { url: string } }; console.log('HOSTILE_LOG nav ' + JSON.stringify([d.url.slice(0, 60), d.isMainFrame, d.frame?.url?.slice(0, 40), d.initiator?.url?.slice(0, 40)])); });
    // ------------------------------------------------
    const host = installMiniapps({ isPackaged: false, rendererOrigins: () => origins, allowedApiOrigins: [], crypto: { getChannelKey: () => null, signDigest: () => null }, log: (l) => console.log(l) });
    await host.cache.store(rec, files);

    await win.loadURL(`http://127.0.0.1:${rendererPort}/`);
    const f = await host.openFrame(win.webContents.id, rec.bundle_hash);
    const frameHost = f.host;
    await win.webContents.executeJavaScript(`(() => { window.__reports = []; addEventListener('message', (e) => window.__reports.push(e.data));
        const i = document.createElement('iframe'); i.setAttribute('sandbox', ${JSON.stringify(process.env.HOSTILE_BREAK ? 'allow-scripts allow-same-origin' : 'allow-scripts')}); i.setAttribute('allow', ''); i.setAttribute('referrerpolicy', 'no-referrer'); i.src = ${JSON.stringify(f.url)}; document.body.appendChild(i); })()`);

    const procs: { renderer: number; frame: number | null } = { renderer: win.webContents.mainFrame.osProcessId, frame: null };
    let report: { results: Record<string, { escaped: boolean; detail: string }> } | null = null;
    for (let i = 0; i < 400 && !report; i++) {
        await sleep(250);
        if (procs.frame === null) procs.frame = win.webContents.mainFrame.framesInSubtree.find((fr) => fr.url.startsWith('clapp://'))?.osProcessId ?? null;
        const r = (await win.webContents.executeJavaScript('window.__reports')) as Array<{ cl?: string; results?: never }>;
        report = (r.find((x) => x.cl === 'hostile-report') as unknown as typeof report) ?? null;
    }
    // process isolation
    // wait for the navigation attempt to destroy the frame
    let stopped: unknown[] = [];
    for (let i = 0; i < 40; i++) { await sleep(250); stopped = (await win.webContents.executeJavaScript('electronAPI.stopped()')) as unknown[]; if (stopped.length) break; }
    await sleep(800);
    const out = { report, hits, connections: conns.n, udp: udp.length, procs, stopped, frameCountAfter: host.frameCount(), frameHost, netlog };
    console.log('HOSTILE_RESULT ' + JSON.stringify(out));
    app.exit(0);
})().catch((e) => { console.log('HOSTILE_ERROR ' + String(e && (e as Error).stack)); app.exit(1); });
