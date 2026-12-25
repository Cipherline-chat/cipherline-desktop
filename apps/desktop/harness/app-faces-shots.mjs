// Faces on app rows: screenshots + layout checks (app-faces-main.tsx).
//
//   AF_PORT=5297 npx vite --config harness/app-faces.vite.config.ts   (another shell)
//   AF_PORT=5297 node harness/app-faces-shots.mjs --shots=<dir> [--break]
import { chromium, exe, arg } from './reaction-center-measure.mjs';
import fs from 'fs';
import path from 'path';

const port = process.env.AF_PORT ?? 5297;
const shots = arg('shots', '');
const BREAK = process.argv.includes('--break');
if (shots) fs.mkdirSync(shots, { recursive: true });
const browser = await chromium.launch({ executablePath: exe, args: ['--no-sandbox'] });
let passed = 0; const failed = [];
const check = (name, ok, extra = '') => { if (ok) passed++; else { failed.push(name); console.log(`FAIL  ${name}  ${extra}`); } };
// window → the list's width there (Dashboard: 18 % of the window, at least 200 px)
const SIZES = [['1000x720', 1000, 720, 1, 200], ['1366x768', 1366, 768, 1, 246], ['1920x1080', 1920, 1080, 1, 346], ['1920x1080@1.5', 1280, 720, 1.5, 230], ['200%', 960, 540, 2, 200], ['widest', 1920, 1080, 1, 500]];

async function open(ctx, query) {
  const page = await ctx.newPage();
  page.on('pageerror', e => { console.log('PAGEERROR', e.message); failed.push('page error'); });
  await page.goto(`http://127.0.0.1:${port}/harness/app-faces.html?${query}`, { waitUntil: 'commit', timeout: 180000 });
  await page.waitForFunction('window.__ready === true', null, { timeout: 180000 });
  if (!query.includes('old=1')) await page.waitForSelector('[data-testid="app-row-faces"]', { timeout: 20000 });
  await page.evaluate(() => Promise.race([document.fonts.ready, new Promise(r => setTimeout(r, 4000))]));
  await page.waitForTimeout(300);
  return page;
}

/** Every app row: heights, what is visible, what overlaps, whether anything sticks out. */
const measure = (page) => page.evaluate(() => [...document.querySelectorAll('[data-mapp-row]')].map((row) => {
  const R = row.getBoundingClientRect();
  const list = document.getElementById('list').getBoundingClientRect();
  const shown = (e) => e && getComputedStyle(e).display !== 'none';
  const name = row.querySelector('.mapp-chan-name');
  const faces = [...row.querySelectorAll('.mapp-face')].filter(shown);
  const more = [...row.querySelectorAll('.mapp-faces-more')].filter(shown);
  const x = row.querySelector('.mapp-chan-open');
  const box = row.querySelector('.mapp-faces');
  const N = name.getBoundingClientRect();
  const parts = [row.querySelector(':scope > :first-child'), name, x, box].filter(Boolean).map((e) => e.getBoundingClientRect()).sort((a, b) => a.left - b.left);
  return {
    id: row.dataset.mappRow, h: Math.round(R.height * 10) / 10, rowW: R.width, nameW: N.width, nameCut: name.scrollWidth > name.clientWidth + 1,
    faces: faces.length, more: more.map((e) => e.textContent),
    out: parts.some((p) => p.left < R.left - 0.5 || p.right > R.right + 0.5) || R.right > list.right + 0.5,
    overlap: parts.some((p, i) => i && p.left < parts[i - 1].right - 0.5),
    xW: x ? x.getBoundingClientRect().width : null, label: row.getAttribute('aria-label'), title: box?.title ?? null,
    ring: faces[0] ? getComputedStyle(faces[0]).boxShadow : null,
  };
}));
const COUNT = { i0: 0, i1: 1, i2: 2, i3: 3, i4: 4, i60: 60 };

try {
  for (const [label, w, h, dsf, lw] of SIZES) {
    const ctx = await browser.newContext({ viewport: { width: w, height: h }, deviceScaleFactor: dsf });
    for (const theme of ['dark', 'light', 'midnight', 'hc-dark', 'hc-light']) {
      for (const long of [0, 1]) {
        const page = await open(ctx, `theme=${theme}&w=${lw}&long=${long}&open=i4`);
        if (BREAK) await page.addStyleTag({ content: '.mapp-chan-name{min-width:max-content !important} .mapp-face{display:block !important}' });
        const at = `${label} ${theme} long=${long}`;
        for (const r of await measure(page)) {
          const n = COUNT[r.id];
          check(`${at} ${r.id} nothing sticks out or overlaps`, !r.out && !r.overlap, JSON.stringify(r));
          check(`${at} ${r.id} name readable`, r.nameW >= 55, `name ${r.nameW}px`);
          check(`${at} ${r.id} faces and number add up`, n === 0 ? r.faces === 0 : r.faces >= 1 && r.faces <= Math.min(3, n) && (n > r.faces ? r.more.join() === `+${n - r.faces}` : r.more.length === 0), JSON.stringify(r));
          if (r.id === 'i4') check(`${at} the X of the open app is whole`, r.xW >= 17.5, `X ${r.xW}`);
        }
        const hs = (await measure(page)).map((r) => r.h);
        check(`${at} every row the same height`, Math.max(...hs) - Math.min(...hs) < 0.6, hs.join());
        if (!long) await page.screenshot({ path: path.join(shots || '/tmp', `faces-${theme}-${label.replace('%', 'pct')}.png`), clip: { x: 0, y: 0, width: Math.min(w, lw + 24), height: 330 } });
        else if (theme === 'dark') await page.screenshot({ path: path.join(shots || '/tmp', `faces-long-${label.replace('%', 'pct')}.png`), clip: { x: 0, y: 0, width: Math.min(w, lw + 24), height: 330 } });
        await page.close();
      }
    }
    // right to left
    const rtl = await open(ctx, `theme=dark&w=${lw}&dir=rtl&long=1&open=i4`);
    for (const r of await measure(rtl)) {
      check(`${label} rtl ${r.id} nothing sticks out or overlaps`, !r.out && !r.overlap, JSON.stringify(r));
    }
    await rtl.screenshot({ path: path.join(shots || '/tmp', `faces-rtl-${label.replace('%', 'pct')}.png`), clip: { x: Math.max(0, w - lw - 24), y: 0, width: Math.min(w, lw + 24), height: 330 } });
    await rtl.close();
    await ctx.close();
  }

  // Behaviour, once.
  const ctx = await browser.newContext({ viewport: { width: 1366, height: 768 } });
  const page = await open(ctx, 'theme=dark&w=246');
  const row = (id) => page.locator(`[data-mapp-row="${id}"]`);
  check('label says who is there', (await row('i4').getAttribute('aria-label')) === 'Trivia, app, alicia, bobby and 2 others are in it', await row('i4').getAttribute('aria-label'));
  check('hovering shows the names', (await row('i2').locator('.mapp-faces').getAttribute('title')) === 'alicia and bobby are in it');
  const tops = () => page.evaluate(() => [...document.querySelectorAll('[data-mapp-row]')].map((r) => `${r.getBoundingClientRect().top}/${r.getBoundingClientRect().height}`).join());
  const before = await tops();
  await page.evaluate(() => window.__set({ i0: 3, i3: 0, i60: 1 }));
  await page.waitForFunction(() => document.querySelector('[data-mapp-row="i0"] .mapp-face'), null, { timeout: 10000 });
  await page.waitForTimeout(400);
  check('people arriving and leaving move no row', (await tops()) === before);
  check('a room emptied shows nothing', (await row('i3').locator('.mapp-faces').count()) === 0);
  // the ring follows the row: rest, hover, open
  const ring = (id) => row(id).locator('.mapp-face').first().evaluate((e) => getComputedStyle(e).boxShadow);
  const rest = await ring('i4');
  await row('i4').hover();
  await page.waitForTimeout(300);
  const hover = await ring('i4');
  await row('i4').click();
  await page.mouse.move(600, 600);
  await page.waitForTimeout(400);
  const selected = await ring('i4');
  check('ring differs at rest, hovered and open', new Set([rest, hover, selected]).size === 3, [rest, hover, selected].join(' | '));
  await page.screenshot({ path: path.join(shots || '/tmp', 'faces-open-1366.png'), clip: { x: 0, y: 0, width: 270, height: 330 } });
  await row('i4').hover();
  await page.waitForTimeout(300);
  await page.screenshot({ path: path.join(shots || '/tmp', 'faces-open-hover-1366.png'), clip: { x: 0, y: 0, width: 270, height: 330 } });
  // keyboard only: the row is reached with Tab and closes with Enter
  await page.mouse.move(600, 600);
  await row('i4').focus();
  await page.keyboard.press('Enter');
  check('keyboard closes the open app', (await row('i4').getAttribute('aria-pressed')) === 'false');
  await page.keyboard.press('Enter');
  check('and opens it', (await row('i4').getAttribute('aria-pressed')) === 'true');
  await page.emulateMedia({ reducedMotion: 'reduce' });
  check('reduced motion: no fade', (await row('i4').locator('.mapp-face').first().evaluate((e) => getComputedStyle(e).animationName)) === 'none');
  await page.close();
  const old = await open(ctx, 'old=1');
  await old.waitForTimeout(2500);
  await old.evaluate(() => { window.__set({}); document.dispatchEvent(new Event('visibilitychange')); });
  await old.waitForTimeout(1500);
  check('an API without the route: nothing shown', (await old.locator('.mapp-faces').count()) === 0);
  check('and not asked again', (await old.evaluate(() => window.__asks)) === 1, String(await old.evaluate(() => window.__asks)));
} finally {
  await browser.close();
}
console.log(`${passed} passed, ${failed.length} failed`);
process.exit(failed.length ? 1 : 0);
