// Explicit-image classifier benchmark: builds the bench page for production, serves it with the app's CSP shape, and drives it in
// headless Chromium (Playwright-managed: closed in `finally`, nothing is pkill'd).
//   node harness/explicit-bench.mjs            env: N=50 OUT=<json path> BACKENDS=<comma list of scenario names below> WORK=<dir>
// Scenarios: webgl (SwiftShader), cpu, wasm (auto SIMD/threads), wasm-simd, wasm-simd-threads (cross-origin isolated),
//            wasm-nosimd, auto-nogpu (WebGL unavailable, default backend order: proves the fallback chain), auto (default order, SwiftShader present)
// Reports model load time, per-image wall time (decode + transfer + inference) and inference time (median / p95),
// resident memory added (browser process tree RSS), and the size of every emitted chunk + the bundled model.
import { createRequire } from 'node:module';
import { spawnSync } from 'node:child_process';
import { createServer } from 'node:http';
import { readFileSync, readdirSync, statSync, mkdirSync, cpSync, writeFileSync, existsSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PW_CORE ?? '/home/antigravity/Cipherline/node_modules/playwright-core');
const exe = process.env.PW_CHROMIUM_EXE ?? '/home/antigravity/.cache/ms-playwright/chromium_headless_shell-1243/chrome-headless-shell-linux64/chrome-headless-shell';
const here = path.dirname(fileURLToPath(import.meta.url));
const app = path.resolve(here, '..');
const WORK = process.env.WORK ?? '/tmp/explicit-bench';
const DIST = path.join(WORK, 'dist'); const PUB = path.join(WORK, 'public');
const N = process.env.N ?? '50';
mkdirSync(PUB, { recursive: true });
cpSync(path.join(app, 'public', 'nsfw'), path.join(PUB, 'nsfw'), { recursive: true });
// the WebAssembly binaries, from the installed package as the app build takes them (vite-plugin-tfjs-wasm.ts); same-origin, never a CDN
{ const tfjs = path.join(path.dirname(createRequire(path.join(app, 'package.json')).resolve('@tensorflow/tfjs-backend-wasm/package.json')), 'dist');
  mkdirSync(path.join(PUB, 'tfjs-wasm'), { recursive: true });
  for (const f of ['tfjs-backend-wasm.wasm', 'tfjs-backend-wasm-simd.wasm', 'tfjs-backend-wasm-threaded-simd.wasm']) cpSync(path.join(tfjs, f), path.join(PUB, 'tfjs-wasm', f)); }

if (!process.env.SKIP_BUILD) {
  const b = spawnSync('npx', ['vite', 'build', '--config', 'harness/explicit-bench.vite.config.ts'], { cwd: app, env: { ...process.env, OUT_DIR: DIST, PUBLIC_DIR: PUB }, encoding: 'utf8' });
  if (b.status !== 0) { console.error(b.stdout, b.stderr); process.exit(1); }
}

if (process.env.SKIP_BUILD) cpSync(path.join(PUB, 'tfjs-wasm'), path.join(DIST, 'tfjs-wasm'), { recursive: true });
const walk = d => readdirSync(d, { withFileTypes: true }).flatMap(e => e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)]);
const sizes = walk(DIST).map(f => ({ file: path.relative(DIST, f), bytes: statSync(f).size, gzip: /\.(js|json|html|css)$/.test(f) ? gzipSync(readFileSync(f)).length : null }));

// Same-shape CSP as electron/main.ts (script-src 'self' blob: 'wasm-unsafe-eval', connect-src 'self' blob:, worker-src 'self' blob:).
const CSP = "default-src 'self'; script-src 'self' blob: 'wasm-unsafe-eval'; connect-src 'self' blob:; img-src 'self' data: blob:; media-src 'self' blob:; worker-src 'self' blob:; style-src 'self' 'unsafe-inline'";
// Prod parity: electron/main.ts's static server has no .wasm entry, so it answers application/octet-stream (WASM_MIME=1 serves the proper type).
const MIME = { ...(process.env.WASM_MIME ? { '.wasm': 'application/wasm' } : {}), '.html': 'text/html', '.js': 'text/javascript', '.json': 'application/json', '.bin': 'application/octet-stream', '.css': 'text/css' };
let COI = false; // flipped per scenario: threads need SharedArrayBuffer, which a browser only offers when cross-origin isolated
const srv = createServer((req, res) => {
  const p = path.join(DIST, decodeURIComponent(new URL(req.url, 'http://x').pathname));
  if (!p.startsWith(DIST) || !existsSync(p) || statSync(p).isDirectory()) { res.writeHead(404); res.end(); return; }
  res.writeHead(200, { 'Content-Type': MIME[path.extname(p)] ?? 'application/octet-stream', 'Content-Security-Policy': CSP, ...(COI ? { 'Cross-Origin-Opener-Policy': 'same-origin', 'Cross-Origin-Embedder-Policy': 'require-corp', 'Cross-Origin-Resource-Policy': 'same-origin' } : {}) });
  res.end(readFileSync(p));
}).listen(0, '127.0.0.1');
await new Promise(r => srv.once('listening', r));
const port = srv.address().port;

const rssKB = pid => { try { return Number(readFileSync(`/proc/${pid}/statm`, 'utf8').split(' ')[1]) * 4; } catch { return 0; } };
const tree = root => { const out = [root]; const kids = spawnSync('pgrep', ['-P', String(root)], { encoding: 'utf8' }).stdout.split('\n').filter(Boolean).map(Number); for (const k of kids) out.push(...tree(k)); return out; };
const treeRss = root => Math.round(tree(root).filter(p => p !== root).reduce((a, p) => a + rssKB(p), 0) / 1024);

const results = {};
const SW = ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'];
const NOGPU = ['--disable-gpu', '--disable-software-rasterizer', '--disable-3d-apis']; // a machine with no usable WebGL at all
const SCENARIOS = {
  webgl: { q: 'backend=webgl', args: SW },
  cpu: { q: 'backend=cpu', args: SW },
  wasm: { q: 'backend=wasm', args: NOGPU },
  'wasm-simd': { q: 'backend=wasm&threads=0', args: NOGPU },
  'wasm-simd-threads': { q: 'backend=wasm', args: NOGPU, coi: true },
  'wasm-nosimd': { q: 'backend=wasm&simd=0&threads=0', args: NOGPU },
  'auto-nogpu': { q: 'backend=', args: NOGPU },
  auto: { q: 'backend=', args: SW },
};
const BACKENDS = (process.env.BACKENDS ?? 'wasm-simd,wasm-simd-threads,wasm-nosimd,auto-nogpu,cpu,webgl').split(',');
for (const name of BACKENDS) {
  const sc = SCENARIOS[name]; if (!sc) throw new Error('unknown scenario ' + name);
  COI = !!sc.coi;
  const browser = await chromium.launch({ executablePath: exe, args: ['--no-sandbox', ...sc.args] });
  try {
    const pid = process.pid; // the browser is our child: its tree is everything below this node process
    const ctx = await browser.newContext({ viewport: { width: 800, height: 600 } });
    const page = await ctx.newPage();
    const errs = []; const csp = []; const external = [];
    page.on('pageerror', e => errs.push(String(e)));
    page.on('request', r => { if (!r.url().startsWith(`http://127.0.0.1:${port}/`) && !r.url().startsWith('blob:') && !r.url().startsWith('data:')) external.push(r.url().slice(0, 120)); });
    page.on('console', m => { const t = m.text(); if (/Content Security Policy|Refused/i.test(t)) csp.push(t.slice(0, 160)); if (m.type() === 'error') errs.push(t.slice(0, 200)); });
    await page.goto(`http://127.0.0.1:${port}/harness/explicit-bench.html?${sc.q}&n=${N}`);
    const rss0 = pid ? treeRss(pid) : null;
    await page.waitForFunction(() => window.__bench, null, { timeout: 600000 });
    const r = await page.evaluate(() => window.__bench);
    const rss1 = pid ? treeRss(pid) : null;
    results[name] = { ...r, browserRssBeforeMB: rss0, browserRssAfterMB: rss1, browserRssAddedMB: rss0 != null ? rss1 - rss0 : null, cspViolations: csp, externalRequests: external, pageErrors: errs.slice(0, 3) };
  } catch (e) { results[name] = { error: String(e).slice(0, 300) }; } finally { await browser.close(); }
}
srv.close();
const model = sizes.filter(s => s.file.startsWith('nsfw/') || s.file.startsWith('tfjs-wasm/'));
const js = sizes.filter(s => s.file.endsWith('.js')).sort((a, b) => b.bytes - a.bytes);
const out = { n: N, results, chunks: js, model, totalJsBytes: js.reduce((a, s) => a + s.bytes, 0), totalJsGzip: js.reduce((a, s) => a + (s.gzip ?? 0), 0) };
const target = process.env.OUT ?? path.join(WORK, 'bench.json');
writeFileSync(target, JSON.stringify(out, null, 2));
console.log(JSON.stringify(out, null, 2));
