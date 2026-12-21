// Idle cost bench: the REAL SettingsScreen (settings-bench build) left alone, at 4x CPU throttle.
// Counts layouts / style recalcs / main-thread task time over IDLE_MS while nothing happens, plus how often
// the mote canvas actually drew. Build + serve exactly like settings-bench.mjs, then:
//   BASE=http://127.0.0.1:5430/harness/settings-bench.html THROTTLE=4 node harness/idle-bench.mjs [pane] [runs]
// MODE=nosway injects `animation:none` on the mascot limbs to attribute the cost (sway vs motes).
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PW_CORE ?? '/home/antigravity/.npm/_npx/e41f203b7505f1fb/node_modules/playwright-core');
const exe = process.env.PW_CHROMIUM_EXE ?? '/usr/bin/google-chrome';
const BASE = process.env.BASE ?? 'http://127.0.0.1:5430/harness/settings-bench.html';
const TH = Number(process.env.THROTTLE ?? 4);
const IDLE_MS = Number(process.env.IDLE_MS ?? 5000);
const pane = process.argv[2] ?? 'appearance';
const runs = Number(process.argv[3] ?? 3);
const sleep = ms => new Promise(r => setTimeout(r, ms));
const browser = await chromium.launch({ executablePath: exe, headless: true, args: ['--no-sandbox', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
const rows = [];
// Whole-browser CPU seconds (renderer + GPU/raster + browser), not just the main thread's task time.
const bcdp = await browser.newBrowserCDPSession();
const cpuBy = async () => Object.fromEntries(Object.entries((await bcdp.send('SystemInfo.getProcessInfo')).processInfo.reduce((o, p) => { o[p.type] = (o[p.type] ?? 0) + p.cpuTime; return o; }, {})));
const cpu = async () => cpuBy();
for (let run = 0; run < runs; run++) {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const page = await ctx.newPage();
  // Count canvas redraws (clearRect is the first call of every mote frame).
  await page.addInitScript(() => {
    window.__draws = 0;
    const orig = CanvasRenderingContext2D.prototype.clearRect;
    CanvasRenderingContext2D.prototype.clearRect = function (...a) { if (this.canvas?.classList?.contains('sd-motes')) window.__draws++; return orig.apply(this, a); };
  });
  const cdp = await ctx.newCDPSession(page);
  await cdp.send('Performance.enable');
  if (TH > 1) await cdp.send('Emulation.setCPUThrottlingRate', { rate: TH });
  await page.goto(`${BASE}?tab=${pane}${process.env.QS ?? ""}`, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => window.__booted === true, null, { timeout: 120000 });
  await page.waitForSelector('.sd-pane', { timeout: 120000 });
  if (process.env.MODE === 'nosway') await page.addStyleTag({ content: '.k2-leg,.k2-fore,.k2-foot{animation:none!important}' });
  if (process.env.CSS) await page.addStyleTag({ content: process.env.CSS });
  if (process.env.JS) await page.evaluate(process.env.JS);
  await sleep(Number(process.env.SETTLE_MS ?? 3500));
  const m = async () => Object.fromEntries((await cdp.send('Performance.getMetrics')).metrics.map(x => [x.name, x.value]));
  const d0 = await page.evaluate(() => window.__draws);
  // Main-thread CPU from a trace: thread time (tdur) of top-level tasks on CrRendererMain. Thread
  // time does not count time the OS ran something else, so a busy dev box does not inflate it.
  // Off by default (TRACE=1): tracing itself changes the frame rate it measures.
  if (process.env.TRACE) await browser.startTracing(page, { categories: ['disabled-by-default-devtools.timeline', 'devtools.timeline', 'toplevel', '__metadata'] });
  const c0 = await cpu(); const a = await m(); await sleep(IDLE_MS); const b = await m(); const c1 = await cpu();
  const trace = process.env.TRACE ? JSON.parse((await browser.stopTracing()).toString()).traceEvents : [];
  const mainTid = trace.find(e => e.name === 'thread_name' && e.args?.name === 'CrRendererMain' && trace.some(x => x.pid === e.pid && x.name === 'Layout'))
    ?? trace.find(e => e.name === 'thread_name' && e.args?.name === 'CrRendererMain');
  const top = trace.filter(e => e.pid === mainTid?.pid && e.tid === mainTid?.tid && e.ph === 'X' && (e.name === 'RunTask' || e.name === 'ThreadControllerImpl::RunTask'));
  const mainCpuMsPerS = +(top.reduce((x, e) => x + (e.tdur ?? 0), 0) / 1000 / (IDLE_MS / 1000)).toFixed(1);
  const framesPerS = +(trace.filter(e => e.pid === mainTid?.pid && e.name === 'BeginMainThreadFrame').length / (IDLE_MS / 1000)).toFixed(1);
  const d1 = await page.evaluate(() => window.__draws);
  const s = IDLE_MS / 1000;
  const per = k => +((b[k] - a[k]) / s).toFixed(1);
  const ms = k => +(((b[k] - a[k]) * 1000) / s).toFixed(0);
  const row = { run, ...(process.env.TRACE ? { mainCpuMsPerS, framesPerS } : {}), cpuPct: +((Object.keys(c1).reduce((x, k) => x + c1[k] - (c0[k] ?? 0), 0) / s) * 100).toFixed(1), cpuByType: Object.fromEntries(Object.keys(c1).map(k => [k, +(((c1[k] - (c0[k] ?? 0)) / s) * 100).toFixed(1)])), layoutsPerS: per('LayoutCount'), stylesPerS: per('RecalcStyleCount'), drawsPerS: +((d1 - d0) / s).toFixed(1),
    taskMsPerS: ms('TaskDuration'), layoutMsPerS: ms('LayoutDuration'), styleMsPerS: ms('RecalcStyleDuration'), scriptMsPerS: ms('ScriptDuration'),
    mascots: await page.evaluate(() => document.querySelectorAll('.k2-svg').length), motion: await page.evaluate(() => document.documentElement.dataset.clMotion ?? '') };
  console.log(JSON.stringify(row)); rows.push(row);
  await ctx.close();
}
// Run 0 is a cold-cache warm-up (consistently 2-3x the task time of later runs): averaged only when it is the only run.
const use = rows.length > 1 ? rows.slice(1) : rows;
const avg = k => +(use.reduce((x, r) => x + r[k], 0) / use.length).toFixed(1);
console.log('AVG', JSON.stringify({ pane, mode: process.env.MODE ?? 'all', rendererPct: +(use.reduce((x, r) => x + r.cpuByType.renderer, 0) / use.length).toFixed(1), gpuPct: +(use.reduce((x, r) => x + r.cpuByType.GPU, 0) / use.length).toFixed(1), cpuPct: avg('cpuPct'), layoutsPerS: avg('layoutsPerS'), stylesPerS: avg('stylesPerS'), drawsPerS: avg('drawsPerS'), taskMsPerS: avg('taskMsPerS'), layoutMsPerS: avg('layoutMsPerS'), styleMsPerS: avg('styleMsPerS'), scriptMsPerS: avg('scriptMsPerS') }));
await browser.close();
