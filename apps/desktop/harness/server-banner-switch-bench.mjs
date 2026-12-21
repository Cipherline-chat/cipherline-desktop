// Drives harness/server-banner-switch.html in real Chrome. Env: BASE, RTT, LABEL, FIX
//  scenes: cold (first ever) · restart (page reload, IndexedDB warm, memory cold) · revisit (memory warm, A→B→A)
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PW_CORE ?? '/home/antigravity/.local/share/playwright-mcp/node_modules/playwright-core');
const exe = process.env.PW_CHROMIUM_EXE ?? '/opt/google/chrome/chrome';
const BASE = process.env.BASE ?? 'http://127.0.0.1:5871/harness/server-banner-switch.html';
const RTT = process.env.RTT ?? '60';
const med = a => { const s = [...a].sort((x, y) => x - y); return s[Math.floor(s.length / 2)]; };
const browser = await chromium.launch({ executablePath: exe, args: ['--no-sandbox', '--disable-gpu'], headless: true });
const ctx = await browser.newContext({ viewport: { width: 1000, height: 720 } });
const page = await ctx.newPage();
page.on('pageerror', e => console.log('pageerror', e.message));
const open = async () => { await page.goto(`${BASE}?rtt=${RTT}${process.env.QS ?? ''}`, { waitUntil: 'commit', timeout: 120000 }); await page.waitForFunction(() => window.__bench?.ready, null, { timeout: 90000 }); await page.waitForTimeout(500); };
const show = i => page.evaluate(i => window.__bench.show(i), i);
const hide = () => page.evaluate(() => window.__bench.hide());
const out = {};
await open();
const sizes = await page.evaluate(() => window.__bench.sizes); out.bannerKB = sizes.map(s => Math.round(s / 1024));
// COLD: first ever show of each server (network + decrypt)
const cold = []; for (let i = 0; i < 6; i++) { await hide(); cold.push(await show(i)); }
out.cold = med(cold.map(c => c.ms)); out.coldEmptyFrames = med(cold.map(c => c.emptyFrames));
await page.waitForTimeout(800); // let putAvatarBlob land
// REVISIT: memory warm
const rev = []; for (let k = 0; k < 4; k++) for (let i = 0; i < 6; i++) { await hide(); rev.push(await show(i)); }
out.revisit = med(rev.map(c => c.ms)); out.revisitEmptyFrames = med(rev.map(c => c.emptyFrames)); out.revisitMax = Math.max(...rev.map(c => c.ms));
// RESTART: reload, IDB warm, memory cold
await open();
const FIX = process.env.FIX === '1';
const warm = FIX ? await page.evaluate(() => window.__bench.warm()) : null; out.warmCall = warm;
const rs = []; for (let i = 0; i < 6; i++) { await hide(); rs.push(await show(i)); }
out.restartFirst = rs[0].ms; out.restartMedian = med(rs.map(c => c.ms)); out.restartEmptyFrames = med(rs.map(c => c.emptyFrames));
out.restartRequests = await page.evaluate(() => window.__bench.requests);
// FIRST RUN ON A NEW DEVICE / pruned cache: nothing on disk. Fresh context; memory cold, IDB empty.
{
  const ctx2 = await browser.newContext({ viewport: { width: 1000, height: 720 } });
  const p2 = await ctx2.newPage();
  await p2.goto(`${BASE}?rtt=${RTT}`, { waitUntil: 'commit', timeout: 120000 }); await p2.waitForFunction(() => window.__bench?.ready, null, { timeout: 90000 });
  if (FIX) { const w = await p2.evaluate(() => window.__bench.warmNet()); out.netWarm = w; await p2.waitForTimeout(500); }
  const f = []; for (let i = 0; i < 6; i++) { await p2.evaluate(() => window.__bench.hide()); f.push(await p2.evaluate(i => window.__bench.show(i), i)); }
  out.firstRunMedian = med(f.map(c => c.ms)); out.firstRunEmptyFrames = med(f.map(c => c.emptyFrames));
  await ctx2.close();
}
console.log(process.env.LABEL ?? 'run', JSON.stringify(out));
await browser.close();
