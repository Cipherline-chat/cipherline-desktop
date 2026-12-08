// Uncategorized channels + dividers anywhere among the categories (community
// report, owner 2026-12-05): drag a channel below the LAST category, a divider
// between two categories, a category above an uncategorized channel; the
// old "into a category" drop still works. Real ServerChannelList + kit CSS via
// harness/subcat-list-main.tsx (scene=manager), fake API records every request.
//
//   SCL_PORT=5287 npx vite --config harness/subcat-list.vite.config.ts   (another shell)
//   SCL_PORT=5287 node harness/top-level-drag-shots.mjs --shots=<dir> [--dpr=1.5]
import { chromium, exe, arg } from './reaction-center-measure.mjs';
import fs from 'fs';
import path from 'path';

const port = process.env.SCL_PORT ?? 5231;
const shots = arg('shots', '');
const dpr = Number(arg('dpr', '2'));
if (shots) fs.mkdirSync(shots, { recursive: true });
const browser = await chromium.launch({ executablePath: exe, args: ['--no-sandbox'] });
const results = [];
const check = (name, ok, extra = '') => { results.push({ name, ok }); console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${extra ? '  ' + extra : ''}`); };
const FRAME = '#root > div > div';

async function open(ctx) {
  const page = await ctx.newPage();
  page.on('pageerror', e => console.log('PAGEERROR', e.message));
  await page.goto(`http://127.0.0.1:${port}/harness/subcat-list.html?scene=manager`, { waitUntil: 'commit', timeout: 300000 });
  await page.waitForFunction('window.__ready === true', null, { timeout: 300000 });
  await page.evaluate(() => Promise.race([document.fonts.ready, new Promise(r => setTimeout(r, 4000))]));
  await page.waitForTimeout(600);
  // Collapse Crafting so the whole list fits in the frame.
  await page.locator('[aria-label="Crafting, category"]').click();
  await page.waitForTimeout(300);
  return page;
}
const shot = async (page, name) => { if (shots) await page.locator(FRAME).first().screenshot({ path: path.join(shots, `${name}.png`) }); };
const header = (page, name) => page.locator(`[aria-label="${name}, category"]`).first();
const patches = (page) => page.evaluate(() => window.__requests.filter(r => r.method === 'PATCH'));
/** Visible top-to-bottom order of channel rows, divider rows and category headers. */
const order = (page) => page.evaluate(() => {
  const els = [...document.querySelectorAll('[data-channel-id], [data-divider-id], [aria-label$=", category"]')];
  return els.map(e => {
    const r = e.getBoundingClientRect();
    const id = e.getAttribute('data-channel-id') ? '#' + e.getAttribute('data-channel-id')
      : e.getAttribute('data-divider-id') ? '~' + e.getAttribute('data-divider-id')
      : '[' + e.getAttribute('aria-label').replace(', category', '') + ']';
    return { id, y: r.top, h: r.height };
  }).filter(x => x.h > 0).sort((a, b) => a.y - b.y).map(x => x.id);
});
const lines = (page) => page.evaluate(() => ({
  ok: document.querySelectorAll('[data-drop-indicator="ok"]').length,
  refused: document.querySelectorAll('[data-drop-indicator="refused"]').length,
  zone: document.querySelector('[data-drop-zone]')?.getAttribute('data-drop-zone') ?? null,
}));
/** Out-of-frame / horizontal-overflow check for every row (the brief's window-size rule). */
const overflow = (page) => page.evaluate((sel) => {
  const frame = document.querySelector(sel).getBoundingClientRect();
  const bad = [];
  for (const e of document.querySelectorAll('[data-channel-id], [data-divider-id], [aria-label$=", category"]')) {
    const r = e.getBoundingClientRect();
    if (r.height === 0) continue;
    if (r.left < frame.left - 1 || r.right > frame.right + 1) bad.push(e.getAttribute('data-channel-id') ?? e.getAttribute('aria-label'));
  }
  const sc = document.querySelector('.custom-scrollbar');
  return { bad, hScroll: sc ? sc.scrollWidth > sc.clientWidth + 1 : null };
}, FRAME);

async function drag(page, from, to, { hold } = {}) {
  const b = await from.boundingBox();
  await page.mouse.move(b.x + 40, b.y + b.height / 2);
  await page.mouse.down();
  await page.mouse.move(b.x + 40, b.y + b.height / 2 - 12, { steps: 4 });
  await page.waitForTimeout(250);
  const [x, y] = await to();
  await page.mouse.move(x, y, { steps: 25 });
  await page.waitForTimeout(300);
  if (hold) await hold();
  await page.mouse.up();
  await page.waitForTimeout(600);
}

try {
  const ctx = await browser.newContext({ viewport: { width: 900, height: 1000 }, deviceScaleFactor: dpr });

  // ── 0. Resting list: same as before, nothing clipped ──
  let page = await open(ctx);
  const before = await order(page);
  console.log('resting order:', before.join(' '));
  check('resting: uncategorized items still above the categories', before.indexOf('#general') < before.indexOf('[Crafting]'));
  let o = await overflow(page);
  check('resting: no row outside the frame, no horizontal scroll', o.bad.length === 0 && o.hScroll === false, JSON.stringify(o));
  await shot(page, '00-resting');

  // ── 1. #general below the LAST category (the report) ──
  await drag(page, page.locator('[data-channel-id="general"]'), async () => {
    const z = await page.locator('[data-list-end-zone]').boundingBox();
    return [z.x + z.width / 2, z.y + z.height / 2];
  }, { hold: async () => {
    const l = await lines(page);
    check('mid-drag over the end-of-list zone: zone lit, not refused', l.zone === 'ok', JSON.stringify(l));
    await shot(page, '01a-drag-to-list-end');
  } });
  let after = await order(page);
  console.log('after 1:', after.join(' '));
  check('#general is now the LAST row, below [Staff]', after.at(-1) === '#general' && after.indexOf('[Staff]') < after.indexOf('#general'));
  let p = await patches(page);
  check('one PATCH to /channel-layout listing the categories', p.length === 1 && /channel-layout$/.test(p[0].url)
    && p[0].body.containers[0].items.some(i => i.kind === 'category'), JSON.stringify(p[0]?.body));
  await shot(page, '01b-general-below-last-category');

  // ── 2. The community divider BETWEEN Crafting and Events (top strip of the Events header) ──
  await drag(page, page.locator('[data-divider-id="community"]'), async () => {
    const h = await header(page, 'Events').boundingBox();
    return [h.x + h.width / 2, h.y - 6];
  }, { hold: async () => {
    const l = await lines(page);
    check('mid-drag over the top strip of [Events]: one accent drop line', l.ok === 1 && l.refused === 0, JSON.stringify(l));
    await shot(page, '02a-drag-above-events');
  } });
  after = await order(page);
  console.log('after 2:', after.join(' '));
  check('~community sits between [Crafting] and [Events]',
    after.indexOf('[Crafting]') < after.indexOf('~community') && after.indexOf('~community') < after.indexOf('[Events]'));
  check('#general is still last', after.at(-1) === '#general');
  await shot(page, '02b-divider-between-categories');

  // ── 3. Control: a channel dropped lower on the [Events] header still goes INTO Events ──
  await drag(page, page.locator('[data-channel-id="welcome"]'), async () => {
    const h = await header(page, 'Events').boundingBox();
    return [h.x + h.width / 2, h.y + h.height - 3];
  });
  after = await order(page);
  console.log('after 3:', after.join(' '));
  p = await patches(page);
  const last = p.at(-1).body.containers;
  check('control: #welcome went INTO Events (container "events")',
    last.some(c => c.parent_category_id === 'events' && c.items.some(i => i.id === 'welcome')), JSON.stringify(last));

  // ── 4. A category above an uncategorized channel ──
  await drag(page, header(page, 'Staff'), async () => {
    const r = await page.locator('[data-channel-id="announcements"]').boundingBox();
    return [r.x + r.width / 2, r.y + 2];
  });
  after = await order(page);
  console.log('after 4:', after.join(' '));
  check('[Staff] now sits above #announcements', after.indexOf('[Staff]') < after.indexOf('#announcements'), after.join(' '));
  o = await overflow(page);
  check('after the moves: no row outside the frame, no horizontal scroll', o.bad.length === 0 && o.hScroll === false, JSON.stringify(o));
  await shot(page, '04-category-above-channel');
  await page.close();
} finally {
  await browser.close();
  const failed = results.filter(r => !r.ok).length;
  console.log(`\n${results.length - failed}/${results.length} passed`);
  process.exitCode = failed ? 1 : 0;
}
