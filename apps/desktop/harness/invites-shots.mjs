// Shoots harness/invites-main.tsx at the sizes in the apps tally rules and fails on: horizontal page scroll, anything
// outside the chat column, clipped text that is not meant to be cut, and overlapping parts of a card.
//   INV_PORT=5257 node harness/invites-shots.mjs --out=<dir> [--broken] [--only=<name>]
// `--broken` is the positive control (a button pushed out of its card): the run MUST fail.
import { chromium, exe, arg } from './reaction-center-measure.mjs';
import fs from 'fs';

const port = process.env.INV_PORT ?? 5257;
const out = arg('out', '/tmp/invites-shots');
const only = arg('only', '');
const broken = process.argv.includes('--broken');
fs.mkdirSync(out, { recursive: true });

// The chat column at the narrowest (1000x720 window with both lists), at laptop, large and HiDPI sizes.
const SIZES = [
  { id: '1000x720', width: 1000, height: 720, w: 440 },
  { id: '1366x768', width: 1366, height: 768, w: 720 },
  { id: '1920x1080', width: 1920, height: 1080, w: 1280 },
  { id: '1280x800@1.5', width: 1280, height: 800, w: 700, dsf: 1.5 },
];
const SHOTS = [];
for (const theme of ['dark', 'light']) for (const s of SIZES) SHOTS.push({ ...s, id: `all-${theme}-${s.id}`, q: `theme=${theme}&w=${s.w}` });
const n = SIZES[0];
SHOTS.push({ ...n, id: 'all-hc-440', q: 'theme=hc-dark&w=440' });
SHOTS.push({ ...n, id: 'all-hclight-440', q: 'theme=hc-light&w=440' });
SHOTS.push({ ...n, id: 'all-rtl-440', q: 'w=440&dir=rtl' });
SHOTS.push({ ...n, id: 'all-compact-440', q: 'w=440&density=compact' });
SHOTS.push({ id: 'all-zoom200-440', width: 500, height: 720, q: 'w=440', textZoom: true, dsf: 2 });
SHOTS.push({ id: 'all-320', width: 320, height: 720, q: 'w=320' });
SHOTS.push({ ...n, id: 'all-offline-440', q: 'w=440&offline=1' });
for (const theme of ['dark', 'light']) SHOTS.push({ ...n, id: `five-${theme}-440`, q: `theme=${theme}&w=440&only=five` }, { id: `five-${theme}-320`, width: 320, height: 720, q: `theme=${theme}&w=320&only=five` }, { id: `five-${theme}-1920`, width: 1920, height: 1080, q: `theme=${theme}&only=five` });
for (const theme of ['dark', 'light']) SHOTS.push({ ...n, id: `data-${theme}-440`, q: `theme=${theme}&w=440&only=data` }, { id: `data-${theme}-320`, width: 320, height: 720, q: `theme=${theme}&w=320&only=data` }, { id: `data-${theme}-1920`, width: 1920, height: 1080, q: `theme=${theme}&only=data` }, { ...n, id: `arts-${theme}-440`, q: `theme=${theme}&w=440&only=arts` });
SHOTS.push({ ...n, id: 'party-playing', q: 'w=440&only=room' });
SHOTS.push({ ...n, id: 'party-changed', q: 'w=440&only=room', change: true });
SHOTS.push({ ...n, id: 'party-previews-off', q: 'w=440&only=room&previews=off' });
SHOTS.push({ ...n, id: 'party-youtube-off', q: 'w=440&only=room&youtube=off' });
for (const theme of ['dark', 'light']) for (const d of ['invite', 'join']) SHOTS.push({ ...n, id: `dialog-${d}-${theme}`, q: `theme=${theme}&dialog=${d}`, dialog: true });
SHOTS.push({ ...SIZES[2], id: 'dialog-invite-dark-1920x1080', q: 'theme=dark&dialog=invite', dialog: true });
SHOTS.push({ ...SIZES[2], id: 'dialog-invite-light-1920x1080', q: 'theme=light&dialog=invite', dialog: true });
SHOTS.push({ ...SIZES[3], id: 'dialog-invite-dark@1.5', q: 'theme=dark&dialog=invite', dialog: true });
for (const theme of ['hc-dark', 'hc-light']) SHOTS.push({ ...n, id: `dialog-invite-${theme}`, q: `theme=${theme}&dialog=invite`, dialog: true });

// The chat beside an app and every width in between: the whole set, both themes. Here words that are cut with an
// ellipsis or a line limit count too (a card's title, its place, its button), except a long description.
for (const theme of ['dark', 'light']) for (const w of [280, 320, 380, 440, 560]) SHOTS.push({ id: `narrow-${theme}-${w}`, width: 1000, height: 720, q: `theme=${theme}&w=${w}`, cuts: true });
const cutMeasure = `(() => [...document.querySelectorAll('[data-scene] :is(.inv-title, .inv-sub, .inv-cut, .inv-via span, .inv-line span, .inv-fact span, .inv-people span, .inv-status, .inv-action button, .inv-page-site, .inv-player)')]
  .filter(e => !e.closest('.sr-only') && e.getBoundingClientRect().width && !/extended editions|Extraordinarily|very long display|course of|Which route/.test(e.textContent) && (e.scrollWidth > e.clientWidth + 1 && getComputedStyle(e).overflowX !== 'visible' || getComputedStyle(e).webkitLineClamp !== 'none' && e.scrollHeight > e.clientHeight + 1))
  .map(e => 'cut ' + e.closest('[data-scene]').dataset.scene + ': "' + e.textContent.trim().slice(0, 40) + '"'))()`;

const measure = `(() => {
  const probs = [];
  const de = document.documentElement;
  if (de.scrollWidth > de.clientWidth + 1) probs.push('page-hscroll ' + de.scrollWidth + '>' + de.clientWidth);
  const label = (e) => (e.tagName + '.' + String(e.className).split(' ')[0] + ' "' + (e.textContent || '').trim().slice(0, 30) + '"');
  for (const row of document.querySelectorAll('[data-scene]')) {
    const box = row.getBoundingClientRect();
    for (const e of row.querySelectorAll('*')) {
      const r = e.getBoundingClientRect();
      if (!r.width || !r.height || e.closest('.sr-only')) continue;
      if (e.ownerSVGElement) continue; // an svg cuts its own shapes; the svg itself is measured
      if (r.right > box.right + 1 || r.left < box.left - 1) probs.push('offscreen ' + row.dataset.scene + ': ' + label(e));
      const cs = getComputedStyle(e);
      if (e.scrollWidth > e.clientWidth + 1 && cs.overflowX !== 'visible' && cs.textOverflow !== 'ellipsis' && !cs.webkitLineClamp.match(/\\d/)) probs.push('clipped ' + row.dataset.scene + ': ' + label(e));
    }
    const parts = [...row.querySelectorAll('.inv-icon, .inv-text, .inv-action')].filter(e => e.getBoundingClientRect().width);
    for (let i = 0; i < parts.length; i++) for (let j = i + 1; j < parts.length; j++) {
      if (parts[i].closest('.inv') !== parts[j].closest('.inv')) continue;
      const a = parts[i].getBoundingClientRect(), b = parts[j].getBoundingClientRect();
      if (a.left < b.right - 1 && b.left < a.right - 1 && a.top < b.bottom - 1 && b.top < a.bottom - 1) probs.push('overlap ' + row.dataset.scene + ': ' + label(parts[i]) + ' / ' + label(parts[j]));
    }
  }
  return probs;
})()`;

const browser = await chromium.launch({ executablePath: exe });
let bad = 0;
for (const s of SHOTS.filter(x => !only || x.id.includes(only))) {
  const ctx = await browser.newContext({ viewport: { width: s.width, height: s.height }, deviceScaleFactor: s.dsf ?? 1 });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', e => errors.push(String(e)));
  await page.goto(`http://127.0.0.1:${port}/harness/invites.html?${s.q}`, { timeout: 120000 });
  await page.waitForSelector(s.dialog ? ".dlg-card" : "[data-scene]", { timeout: 60000 }).catch(e => { console.log(s.id, errors.slice(0, 3)); throw e; });
  await page.waitForTimeout(1500);
  if (s.textZoom) await page.evaluate(() => { document.getElementById('chat').style.zoom = '2'; document.getElementById('chat').style.width = '100%'; document.getElementById('chat').style.maxWidth = '250px'; });
  if (broken) await page.addStyleTag({ content: '.inv-action,.cl-invite-foot,.mapp-room-actions{transform:translateX(900px)}' });
  if (!s.dialog) {
    // Tall viewport: every card is on screen, so every card has asked for what it shows.
    const h = await page.evaluate(() => document.getElementById('chat').scrollHeight * (+document.getElementById('chat').style.zoom || 1));
    await page.setViewportSize({ width: s.width, height: Math.min(Math.ceil(h) + 10, 8000) });
    await page.waitForTimeout(900);
  }
  if (s.change) {
    // The video changes while the card is on screen: the same height, another picture.
    const heights = () => page.evaluate(() => [...document.querySelectorAll('.inv--video')].map(e => Math.round(e.getBoundingClientRect().height)).join());
    const before = await heights();
    const src = () => page.evaluate(() => document.querySelector('[data-scene="live"] .inv-picture-new')?.getAttribute('src'));
    const was = await src();
    await page.evaluate(() => { window.__changeVideo(); });
    await page.waitForFunction(w => document.querySelector('[data-scene="live"] .inv-picture-new')?.getAttribute('src') !== w, was, { timeout: 45000 });
    await page.waitForTimeout(500);
    if (await heights() !== before) errors.push(`height changed ${before} -> ${await heights()}`);
  }
  const probs = await page.evaluate(measure);
  if (s.cuts) probs.push(...await page.evaluate(cutMeasure));
  await page.screenshot({ path: `${out}/${s.id}.png` });
  const all = [...probs, ...errors];
  if (all.length) { bad++; console.log(s.id, 'FAIL', all.slice(0, s.cuts ? 40 : 6)); } else console.log(s.id, 'ok');
  await ctx.close();
}
await browser.close();
console.log(bad ? `${bad} shot(s) failed` : 'all shots clean');
process.exit(bad ? 1 : 0);
