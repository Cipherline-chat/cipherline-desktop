// Boot bench (invisible-speed-4). Loads a PRODUCTION build of the real renderer (npx vite build --outDir DIR) over http and
// measures start-up: first paint, first React output in #root, main-thread busy time (long tasks) before that, and
// the JS bytes the page pulled. Signed-out path (no API, no Docker stack): the entry chunk is parsed and run exactly as it
// is for a signed-in launch, so entry-size changes show up here.
//
//   python3 -m http.server 5301 --bind 0.0.0.0 --directory DIR
//   node harness/boot-bench.mjs http://127.0.0.1:5301/index.html [runs=9] [cpuThrottle=1]
// Env: PW_CHROMIUM_EXE (default /opt/pw-browsers/chromium). Cold = fresh context each run (no HTTP cache, like a first launch);
// warm-cache runs are not a thing in Electron (files are local), so cold is the honest one.
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PW_CORE ?? 'playwright-core');
const url = process.argv[2];
const runs = Number(process.argv[3] ?? 9);
const throttle = Number(process.argv[4] ?? 1);
const med = a => { const s = [...a].sort((x, y) => x - y); return s[Math.floor(s.length / 2)]; };
const browser = await chromium.launch({ executablePath: process.env.PW_CHROMIUM_EXE, args: ['--no-sandbox'] });
const out = { fcp: [], rootMs: [], busyMs: [], jsKB: [], reqs: [] };
for (let i = 0; i < runs; i++) {
  const ctx = await browser.newContext({ viewport: { width: 1366, height: 768 } });
  const page = await ctx.newPage();
  const cdp = await ctx.newCDPSession(page);
  if (throttle > 1) await cdp.send('Emulation.setCPUThrottlingRate', { rate: throttle });
  let bytes = 0, reqs = 0;
  page.on('response', async r => { if (/\.js(\?|$)/.test(r.url())) { reqs++; try { bytes += (await r.body()).length; } catch {} } });
  await page.addInitScript(() => {
    window.__b = { busy: 0, root: 0 };
    new PerformanceObserver(l => { for (const e of l.getEntries()) if (!window.__b.root) window.__b.busy += e.duration; }).observe({ type: 'longtask', buffered: true });
    const iv = setInterval(() => {
      const r = document.getElementById('root');
      if (r && r.childElementCount > 0 && !window.__b.root) { window.__b.root = performance.now(); clearInterval(iv); }
    }, 5);
  });
  await page.goto(url, { waitUntil: 'load' });
  await page.waitForFunction(() => window.__b.root > 0, null, { timeout: 60000 });
  await page.waitForTimeout(1500);
  const m = await page.evaluate(() => ({ fcp: performance.getEntriesByName('first-contentful-paint')[0]?.startTime ?? 0, root: window.__b.root, busy: window.__b.busy }));
  out.fcp.push(m.fcp); out.rootMs.push(m.root); out.busyMs.push(m.busy); out.jsKB.push(bytes / 1024); out.reqs.push(reqs);
  await ctx.close();
}
await browser.close();
console.log(JSON.stringify({ url, runs, throttle, medianFcpMs: Math.round(med(out.fcp)), medianRootMs: Math.round(med(out.rootMs)), medianBusyMsBeforeRoot: Math.round(med(out.busyMs)), medianJsKB: Math.round(med(out.jsKB)), medianJsRequests: med(out.reqs) }));
