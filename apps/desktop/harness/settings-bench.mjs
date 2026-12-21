// Settings open + wheel-scroll bench (see settings-bench.vite.config.ts). Real mouse wheel via CDP.
//   BASE=http://127.0.0.1:5430/harness/settings-bench.html THROTTLE=4 node harness/settings-bench.mjs [pane,pane]
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PW_CORE ?? '/home/antigravity/.npm/_npx/e41f203b7505f1fb/node_modules/playwright-core');
const exe = process.env.PW_CHROMIUM_EXE ?? '/usr/bin/google-chrome';
const BASE = process.env.BASE ?? 'http://127.0.0.1:5430/harness/settings-bench.html';
const TH = Number(process.env.THROTTLE ?? 4);
const PANES = (process.argv[2] ?? 'profile,appearance,voice,notifications,keybinds,privacy,storage,advanced').split(',');
const W = Number(process.env.W ?? 1280), H = Number(process.env.H ?? 800);
const sleep = ms => new Promise(r => setTimeout(r, ms));
const browser = await chromium.launch({ executablePath: exe, headless: true, args: ['--no-sandbox', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
const out = [];
for (const pane of PANES) {
  const ctx = await browser.newContext({ viewport: { width: W, height: H } });
  const page = await ctx.newPage();
  const cdp = await ctx.newCDPSession(page);
  await cdp.send('Performance.enable');
  if (TH > 1) await cdp.send('Emulation.setCPUThrottlingRate', { rate: TH });
  const t0 = Date.now();
  await page.goto(`${BASE}?tab=${pane}`, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => window.__booted === true, null, { timeout: 120000 });
  await page.waitForSelector('.sd-pane', { timeout: 120000 });
  const openMs = Date.now() - t0;
  await sleep(3500); // let entrance settle
  const nodes = await page.evaluate(() => document.querySelectorAll('*').length);
  const m = async () => Object.fromEntries((await cdp.send('Performance.getMetrics')).metrics.map(x => [x.name, x.value]));
  await page.evaluate(() => {
    window.__f = []; let last = performance.now();
    const tick = t => { window.__f.push(t - last); last = t; requestAnimationFrame(tick); };
    requestAnimationFrame(tick);
  });
  const box = await page.evaluate(() => { const r = document.querySelector('.sd-main').getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2, sh: document.querySelector('.sd-main').scrollHeight, ch: document.querySelector('.sd-main').clientHeight }; });
  await page.mouse.move(box.x, box.y);
  await sleep(300);
  await page.evaluate(() => { window.__f.length = 0; });
  const i0 = await m(); await sleep(2000); const i1 = await m();
  const idle = { layouts: i1.LayoutCount - i0.LayoutCount, styles: i1.RecalcStyleCount - i0.RecalcStyleCount, scriptMs: +((i1.ScriptDuration - i0.ScriptDuration) * 1000).toFixed(0), taskMs: +((i1.TaskDuration - i0.TaskDuration) * 1000).toFixed(0) };
  await page.evaluate(() => { window.__f.length = 0; });
  const m0 = await m();
  // Steps sized so 40 notches cover the pane's own scroll range exactly (a fixed 120 px hits the end after ~17 and the rest is not scrolling at all).
  const step = Math.max(8, Math.floor((box.sh - box.ch) / 40));
  for (let i = 0; i < 40; i++) { await page.mouse.wheel(0, step); await sleep(16); }
  for (let i = 0; i < 40; i++) { await page.mouse.wheel(0, -step); await sleep(16); }
  await sleep(200);
  const m1 = await m();
  const f = await page.evaluate(() => window.__f.slice());
  const long = f.filter(x => x > 33).length, max = Math.max(...f);
  const d = k => +((m1[k] - m0[k]) * 1000).toFixed(0);
  const row = { pane, idle2s: idle, nodes, scrollH: box.sh, openMs, frames: f.length, over33: long, maxFrame: +max.toFixed(0), avgFrame: +(f.reduce((a, b) => a + b, 0) / f.length).toFixed(1),
    layoutMs: d('LayoutDuration'), styleMs: d('RecalcStyleDuration'), scriptMs: d('ScriptDuration'), taskMs: d('TaskDuration'),
    layouts: m1.LayoutCount - m0.LayoutCount, styles: m1.RecalcStyleCount - m0.RecalcStyleCount };
  console.log(JSON.stringify(row)); out.push(row);
  await ctx.close();
}
await browser.close();
