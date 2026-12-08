// Runs the REAL (shipped) explicit-image classifier over a labelled folder and prints one line per file plus caught / missed / false-positive
// counts per mode. Production-built page, served with the app's CSP shape and the packaged server's MIME table (no .wasm entry), driven in
// headless Chromium (Playwright-managed; closed in `finally`).
//
//   node harness/explicit-eval.mjs [DIR]       DIR defaults to /home/antigravity/explicit-test-images and holds explicit/ and clean/
//   env: BACKEND=wasm|cpu|webgl (default: the app's own order)  WORK=<scratch dir>  SKIP_BUILD=1
//
// PRIVACY: the images are only READ by this script and streamed to the page that scores them. They are never copied into the repo or the
// build output, never drawn to a screenshot, and never logged: stdout carries folder, file name and scores only. Run it from a scratch
// WORK dir (default /tmp); it writes nothing under the repo.
import { createRequire } from 'node:module';
import { spawnSync } from 'node:child_process';
import { createServer } from 'node:http';
import { readFileSync, readdirSync, statSync, mkdirSync, cpSync, existsSync } from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PW_CORE ?? '/home/antigravity/Cipherline/node_modules/playwright-core');
const exe = process.env.PW_CHROMIUM_EXE ?? '/home/antigravity/.cache/ms-playwright/chromium_headless_shell-1243/chrome-headless-shell-linux64/chrome-headless-shell';
const here = path.dirname(fileURLToPath(import.meta.url));
const app = path.resolve(here, '..');
const DIR = process.argv[2] ?? '/home/antigravity/explicit-test-images';
const WORK = process.env.WORK ?? '/tmp/explicit-eval';
const DIST = path.join(WORK, 'dist'); const PUB = path.join(WORK, 'public');
if (path.resolve(DIR).startsWith(path.resolve(app, '..', '..'))) { console.error('refusing: the image folder must be OUTSIDE the repo'); process.exit(2); }
if (!existsSync(DIR)) { console.error(`no such folder: ${DIR}`); process.exit(3); }

const IMG = /\.(png|jpe?g|webp|gif|avif|bmp|apng)$/i;
const files = [];
for (const folder of ['explicit', 'clean']) {
  const d = path.join(DIR, folder);
  if (!existsSync(d)) continue;
  const walk = x => readdirSync(x, { withFileTypes: true }).flatMap(e => e.isDirectory() ? walk(path.join(x, e.name)) : [path.join(x, e.name)]);
  for (const f of walk(d).filter(f => IMG.test(f)).sort()) files.push({ folder, file: path.relative(d, f), abs: f });
}
if (!files.length) { console.error(`no images under ${DIR}/{explicit,clean}`); process.exit(4); }

mkdirSync(PUB, { recursive: true });
cpSync(path.join(app, 'public', 'nsfw'), path.join(PUB, 'nsfw'), { recursive: true });
// the WebAssembly binaries, from the installed package as the app build takes them (vite-plugin-tfjs-wasm.ts); same-origin, never a CDN
{ const tfjs = path.join(path.dirname(createRequire(path.join(app, 'package.json')).resolve('@tensorflow/tfjs-backend-wasm/package.json')), 'dist');
  mkdirSync(path.join(PUB, 'tfjs-wasm'), { recursive: true });
  for (const f of ['tfjs-backend-wasm.wasm', 'tfjs-backend-wasm-simd.wasm', 'tfjs-backend-wasm-threaded-simd.wasm']) cpSync(path.join(tfjs, f), path.join(PUB, 'tfjs-wasm', f)); }
if (!process.env.SKIP_BUILD) {
  const b = spawnSync('npx', ['vite', 'build', '--config', 'harness/explicit-eval.vite.config.ts'], { cwd: app, env: { ...process.env, OUT_DIR: DIST, PUBLIC_DIR: PUB }, encoding: 'utf8' });
  if (b.status !== 0) { console.error(b.stdout, b.stderr); process.exit(1); }
}

const CSP = "default-src 'self'; script-src 'self' blob: 'wasm-unsafe-eval'; connect-src 'self' blob:; img-src 'self' data: blob:; media-src 'self' blob:; worker-src 'self' blob:; style-src 'self' 'unsafe-inline'";
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.json': 'application/json', '.bin': 'application/octet-stream', '.css': 'text/css' };
const srv = createServer((req, res) => {
  const u = new URL(req.url, 'http://x');
  const m = /^\/__eval\/(\d+)$/.exec(u.pathname);
  if (m) {
    const f = files[Number(m[1])];
    if (!f) { res.writeHead(404); res.end(); return; }
    res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Cache-Control': 'no-store' });
    res.end(readFileSync(f.abs)); return;
  }
  const p = path.join(DIST, decodeURIComponent(u.pathname));
  if (!p.startsWith(DIST) || !existsSync(p) || statSync(p).isDirectory()) { res.writeHead(404); res.end(); return; }
  res.writeHead(200, { 'Content-Type': MIME[path.extname(p)] ?? 'application/octet-stream', 'Content-Security-Policy': CSP });
  res.end(readFileSync(p));
}).listen(0, '127.0.0.1');
await new Promise(r => srv.once('listening', r));
const port = srv.address().port;

const browser = await chromium.launch({ executablePath: exe, args: ['--no-sandbox', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', ...(process.env.BACKEND === 'wasm' ? ['--disable-gpu', '--disable-3d-apis'] : [])] });
const rows = [];
try {
  const page = await (await browser.newContext({ viewport: { width: 800, height: 600 } })).newPage();
  const problems = [];
  page.on('console', m => { const t = m.text(); if (/Content Security Policy|Refused/i.test(t)) problems.push(t.slice(0, 160)); });
  page.on('pageerror', e => problems.push(String(e).slice(0, 160)));
  await page.goto(`http://127.0.0.1:${port}/harness/explicit-eval.html?backend=${process.env.BACKEND ?? ''}`);
  const ready = await page.evaluate(() => window.__ready);
  console.log(`# model ready: backend=${ready.backend ?? 'NONE'} loadMs=${ready.loadMs} simd=${ready.simd} lastError=${ready.lastError ?? '-'} files=${files.length}`);
  if (!ready.backend) { console.error('MODEL DID NOT LOAD', ready, problems); process.exit(5); }
  for (let i = 0; i < files.length; i++) {
    const r = await page.evaluate(idx => window.__eval(idx), i);
    rows.push({ ...files[i], r });
    const top = r.scores ? Object.entries(r.scores).sort((a, b) => b[1] - a[1]).slice(0, 3).map(([k, v]) => `${k}=${v.toFixed(2)}`).join(' ') : r.error;
    const yn = b => (b ? 'Y' : 'n');
    console.log(`${files[i].folder}\t${files[i].file}\t${top}\tlabel=${r.scores ? (r.label ?? 'none') : '?'} viewer-standard=${r.scores ? yn(r.standard) : '?'} viewer-strict=${r.scores ? yn(r.strict) : '?'} upload-refuse=${r.scores ? yn(r.block) : '?'}`);
  }
  if (problems.length) console.log('# page problems:', problems.slice(0, 3));
} finally { await browser.close(); srv.close(); }

const sum = folder => rows.filter(r => r.folder === folder);
const ex = sum('explicit'), cl = sum('clean');
const cnt = (rs, k) => rs.filter(r => r.r?.[k]).length;
const nov = rs => rs.filter(r => !r.r?.scores).length;
for (const [name, k] of [['viewer Standard (label explicit >= 0.45)', 'standard'], ['viewer Strict (explicit or suggestive)', 'strict'], ['shared-picture refuse (P+H >= 0.6)', 'block']]) {
  console.log(`# ${name.padEnd(42)} explicit: caught ${cnt(ex, k)}/${ex.length} missed ${ex.length - cnt(ex, k)} | clean: false positives ${cnt(cl, k)}/${cl.length}`);
}
console.log(`# no verdict: explicit ${nov(ex)}, clean ${nov(cl)}`);
