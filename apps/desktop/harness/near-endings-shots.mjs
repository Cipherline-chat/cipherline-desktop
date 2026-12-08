// node harness/near-endings-shots.mjs <outDir>   (vite --config harness/near-endings.vite.config.ts running on NEAR_PORT)
import { chromium, exe } from './reaction-center-measure.mjs';
import fs from 'fs';
const BASE = `http://127.0.0.1:${process.env.NEAR_PORT ?? 5471}/harness/near-endings.html`;
const OUT = process.argv[2]; fs.mkdirSync(OUT, { recursive: true });
const SIZES = [{ id: '1000x720', w: 1000, h: 720, dsf: 1 }, { id: '1366x768', w: 1366, h: 768, dsf: 1 }, { id: '1920x1080', w: 1920, h: 1080, dsf: 1 }, { id: '1280x800@1.5', w: 1280, h: 800, dsf: 1.5 }];
const CASES = ['wired', 'capped', 'isolated', 'generic'];
// every element of the dialog inside the viewport, no text clipped/scrolling, no horizontal page scroll
const CHECK = `(() => {
  const vw = innerWidth, vh = innerHeight, bad = [];
  const dlg = document.querySelector('[data-testid^="own-"]');
  if (!dlg) return ['no dialog rendered'];
  for (const el of [...document.querySelectorAll('body *')].filter(e => e.getClientRects().length)) {
    const r = el.getBoundingClientRect();
    if (r.width === 0 || r.height === 0) continue;
    if (r.left < -0.5 || r.top < -0.5 || r.right > vw + 0.5 || r.bottom > vh + 0.5) bad.push('off-screen: ' + (el.dataset.testid || el.className || el.tagName) + ' ' + Math.round(r.left) + ',' + Math.round(r.top) + ',' + Math.round(r.right) + ',' + Math.round(r.bottom));
  }
  for (const el of dlg.querySelectorAll('*')) if (el.scrollWidth > el.clientWidth + 1 && getComputedStyle(el).overflowX !== 'visible') bad.push('clipped: ' + el.tagName + '.' + el.className);
  const mr = dlg.closest('[role=dialog]') ?? dlg; const rr = dlg.getBoundingClientRect();
  if (rr.height > vh) bad.push('dialog taller than viewport');
  if (document.documentElement.scrollWidth > vw) bad.push('horizontal page scroll');
  return bad;
})()`;
const browser = await chromium.launch({ executablePath: exe, args: ['--no-sandbox'] });
let fails = 0; const errs = [];
for (const c of CASES) for (const s of SIZES) for (const broken of [false]) {
  const ctx = await browser.newContext({ viewport: { width: s.w, height: s.h }, deviceScaleFactor: s.dsf });
  const page = await ctx.newPage(); page.setDefaultTimeout(120000);
  page.on('pageerror', e => errs.push(`${c}: ${e.message}`));
  await page.goto(`${BASE}?case=${c}`, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => window.__booted === true); await page.waitForTimeout(1200);
  const bad = await page.evaluate(CHECK);
  await page.screenshot({ path: `${OUT}/${c}-${s.id}.png` });
  console.log(c.padEnd(9), s.id.padEnd(13), bad.length ? 'FAIL ' + bad.join(' | ') : 'ok'); fails += bad.length ? 1 : 0;
  await ctx.close();
}
// prove the check catches a deliberately broken case
{
  const ctx = await browser.newContext({ viewport: { width: 1000, height: 720 } }); const page = await ctx.newPage();
  await page.goto(`${BASE}?case=wired&broken=1`, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => window.__booted === true); await page.waitForTimeout(1200);
  const bad = await page.evaluate(CHECK);
  await page.screenshot({ path: `${OUT}/BROKEN-control-1000x720.png` });
  console.log('broken control:', bad.length ? 'CAUGHT ' + bad.join(' | ') : 'NOT CAUGHT (check is useless)');
  if (!bad.length) fails++;
}
if (errs.length) console.log('page errors:', errs.slice(0, 5));
await browser.close(); process.exit(fails ? 1 : 0);
