// Times the client-local steps of a sticker send (sender-side explicit label cold + warm, personal-sticker serialization, AES-GCM) with the
// SHIPPED classifier worker + bundled model, production-built and served with the app's CSP shape, in headless Chromium (closed in `finally`).
//
//   node harness/sticker-send-bench.mjs            env: BACKEND=wasm|cpu|webgl (default: the app's own order)  RUNS=3  WORK=<scratch>  SKIP_BUILD=1
//
// Synthetic pictures only (generated in the page); prints one JSON line per run.
import { createRequire } from 'node:module';
import { spawnSync } from 'node:child_process';
import { createServer } from 'node:http';
import { readFileSync, statSync, mkdirSync, cpSync, existsSync } from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PW_CORE ?? '/home/antigravity/Cipherline/node_modules/playwright-core');
const exe = process.env.PW_CHROMIUM_EXE ?? '/home/antigravity/.cache/ms-playwright/chromium_headless_shell-1243/chrome-headless-shell-linux64/chrome-headless-shell';
const here = path.dirname(fileURLToPath(import.meta.url));
const app = path.resolve(here, '..');
const WORK = process.env.WORK ?? '/tmp/sticker-send-bench';
const DIST = path.join(WORK, 'dist'); const PUB = path.join(WORK, 'public');
const RUNS = Number(process.env.RUNS ?? 3);

mkdirSync(PUB, { recursive: true });
cpSync(path.join(app, 'public', 'nsfw'), path.join(PUB, 'nsfw'), { recursive: true });
cpSync(path.join(app, 'public', 'tfjs-wasm'), path.join(PUB, 'tfjs-wasm'), { recursive: true });
if (!process.env.SKIP_BUILD) {
  const b = spawnSync('npx', ['vite', 'build', '--config', 'harness/sticker-send-bench.vite.config.ts'], { cwd: app, env: { ...process.env, OUT_DIR: DIST, PUBLIC_DIR: PUB }, encoding: 'utf8' });
  if (b.status !== 0) { console.error(b.stdout, b.stderr); process.exit(1); }
}

const CSP = "default-src 'self'; script-src 'self' blob: 'wasm-unsafe-eval'; connect-src 'self' blob:; img-src 'self' data: blob:; media-src 'self' blob:; worker-src 'self' blob:; style-src 'self' 'unsafe-inline'";
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.json': 'application/json', '.bin': 'application/octet-stream', '.css': 'text/css' };
const srv = createServer((req, res) => {
  const p = path.join(DIST, decodeURIComponent(new URL(req.url, 'http://x').pathname));
  if (!p.startsWith(DIST) || !existsSync(p) || statSync(p).isDirectory()) { res.writeHead(404); res.end(); return; }
  res.writeHead(200, { 'Content-Type': MIME[path.extname(p)] ?? 'application/octet-stream', 'Content-Security-Policy': CSP });
  res.end(readFileSync(p));
}).listen(0, '127.0.0.1');
await new Promise(r => srv.once('listening', r));
const port = srv.address().port;

const browser = await chromium.launch({ executablePath: exe, args: ['--no-sandbox', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', ...(process.env.BACKEND === 'wasm' ? ['--disable-gpu', '--disable-3d-apis'] : [])] });
try {
  for (let i = 0; i < RUNS; i++) {
    // A fresh context per run, so every run's first label is a true cold start (new worker, model loaded from scratch).
    const ctx = await browser.newContext({ viewport: { width: 800, height: 600 } });
    const page = await ctx.newPage();
    await page.goto(`http://127.0.0.1:${port}/harness/sticker-send-bench.html?backend=${process.env.BACKEND ?? ''}`);
    await page.waitForFunction(() => window.__bench, null, { timeout: 180_000 });
    console.log(JSON.stringify(await page.evaluate(() => window.__bench)));
    await ctx.close();
  }
} finally { await browser.close(); srv.close(); }
