// The server's calls where they belong (utils/callPlacement): in the right panel, or in the channel list's own Calls block while the
// panel is hidden. Pictures of harness/calls-as-channels-main.tsx (the real components), failing on
//   twice (a call channel drawn in both places), lost (a call channel drawn in neither), order (not the server's order),
//   page-hscroll, offscreen (a pane, menu or dialog leaves the window), clipped (a control sticks out of its pane),
//   overflow (content wider than its box and not an ellipsized line) and behind-controls (the last row under the call controls).
// --broken is the positive control (a name that may not shrink, the calls hidden): the run MUST fail on it.
//   CC_PORT=5288 npx vite --config harness/calls-as-channels.vite.config.ts      (another shell)
//   node harness/calls-as-channels-shots.mjs --out=<dir> [--only=<substring,...>] [--broken] [--jobs=2]
import { createRequire } from 'module';
import fs from 'fs'; import path from 'path';
const { chromium } = createRequire(process.env.PLAYWRIGHT_FROM ?? '/home/antigravity/cl-call-test/')('playwright-core');
const arg = (n, d) => (process.argv.find(a => a.startsWith(`--${n}=`)) ?? `--${n}=${d}`).split('=').slice(1).join('=');
const port = process.env.CC_PORT ?? 5288, out = arg('out', '/tmp/calls-as-channels'), only = arg('only', ''), broken = process.argv.includes('--broken'), jobs = Number(arg('jobs', '2'));
fs.mkdirSync(out, { recursive: true });
const SZ = { min: [1000, 720, 1], laptop: [1366, 768, 1], full: [1920, 1080, 1], hidpi: [1707, 960, 1.5] };
const TALL = [1366, 1500, 2];
const wait = (p, ms = 300) => p.waitForTimeout(ms);
const call = (id) => `[data-channel-id="${id}"]`;
const S = [];
const add = (name, query, size, opt = {}) => S.push({ name, query, size, ...opt });
for (const th of ['dark', 'light']) {
  const q = (x = '') => `theme=${th}${x}`;
  for (const k of Object.keys(SZ)) add(`panel-${k}-${th}`, q(), SZ[k]);
  for (const k of ['min', 'full']) add(`list-${k}-${th}`, q('&panel=hidden&me=none'), SZ[k]);
  add(`panel-nocall-${th}`, q('&me=none'), SZ.laptop);
  add(`panel-long-${th}`, q('&scene=long'), SZ.min);
  add(`list-long-${th}`, q('&scene=long&panel=hidden&me=none&listw=200'), SZ.min);
  add(`panel-all-${th}`, q('&panelw=300'), TALL, { el: '#panel' });
  add(`panel-end-${th}`, q(), SZ.min, { act: async (p) => { await p.evaluate(() => { const z = document.querySelector('#panel [data-call-scroll-zone]'); z.scrollTop = z.scrollHeight; }); await wait(p); }, end: true });
  add(`menu-call-${th}`, q(), SZ.min, { act: async (p) => { await p.locator(`#panel ${call('raid')}`).scrollIntoViewIfNeeded(); await p.locator(`#panel ${call('raid')}`).click({ button: 'right', position: { x: 80, y: 16 } }); await wait(p, 400); }, menu: true });
  add(`menu-person-${th}`, q(), SZ.min, { act: async (p) => { await p.locator('#panel [role=button][aria-label="Elena"]').first().click({ button: 'right' }); await wait(p, 400); }, menu: true });
  add(`menu-plus-${th}`, q(), SZ.laptop, { act: async (p) => { const c = p.locator('#list [aria-label="Games, category"]'); await c.scrollIntoViewIfNeeded(); await c.hover(); await c.locator('button[aria-label="Add to this category"]').click(); await wait(p, 400); }, menu: true });
}
// The call controls (glass over the end of the panel): every state at the narrowest panel and a usual one, and the other themes.
for (const th of ['dark', 'light']) for (const bar of ['muted', 'live', 'joining']) for (const w of [240, 300]) add(`bar-${bar}-${w}-${th}`, `theme=${th}&bar=${bar}&panelw=${w}`, SZ.min, { el: '#panel' });
for (const th of ['midnight', 'hc-dark', 'hc-light']) add(`panel-laptop-${th}`, `theme=${th}`, SZ.laptop);
const measure = () => {
  const probs = [], de = document.documentElement;
  if (de.scrollWidth > de.clientWidth + 1) probs.push(`page-hscroll ${de.scrollWidth}>${de.clientWidth}`);
  const lab = e => `${e.tagName}.${String(e.className?.baseVal ?? e.className).split(' ').slice(0, 2).join('.')} "${(e.getAttribute('aria-label') || e.textContent || '').trim().slice(0, 28)}"`;
  for (const pane of ['#list', '#chat', '#panel', '[data-call-bar]', '[role=dialog]', '[role=menu]'].map(s => document.querySelector(s)).filter(Boolean)) {
    const pr = pane.getBoundingClientRect(), id = pane.id || pane.getAttribute('role') || 'bar';
    if (pr.left < -1 || pr.right > innerWidth + 1 || pr.top < -1 || pr.bottom > innerHeight + 1) probs.push(`offscreen ${id}`);
    const ell = e => { for (let n = e; n && n !== pane; n = n.parentElement) if (getComputedStyle(n).textOverflow === 'ellipsis') return true; return false; };
    for (const e of pane.querySelectorAll('*')) {
      const r = e.getBoundingClientRect(); if (!r.width || r.bottom < pr.top || r.top > pr.bottom) continue;
      if (e.matches('button, [role=button], input') && getComputedStyle(e).opacity !== '0' && (r.left < pr.left - 1 || r.right > pr.right + 1)) probs.push(`clipped ${id} ${lab(e)}`);
      if (e.matches('[data-channel-id] *, [data-call-bar] *') && !e.matches('.cl-ico, svg, svg *') && !e.closest('[aria-hidden=true]') && e.scrollWidth > e.clientWidth + 1 && e.clientWidth > 0 && getComputedStyle(e).display !== 'inline' && !ell(e)) probs.push(`overflow ${id} ${lab(e)} ${e.scrollWidth}>${e.clientWidth}`);
    }
  }
  // Every call channel once, in the panel or in the list, in the server's order.
  const CALLS = ['porch', 'hangout', 'study', 'watch', 'ranked', 'raid', 'officers', 'tabletop'];
  const drawn = (pane) => [...document.querySelectorAll(`${pane} [data-channel-id]`)].map(e => e.dataset.channelId).filter(id => CALLS.includes(id));
  for (const id of ['welcome', 'general', 'clips']) if (!document.querySelector(`#list [data-channel-id="${id}"]`)) probs.push(`lost text channel ${id}`);
  const inPanel = drawn('#panel'), inList = drawn('#list'), all = [...inPanel, ...inList];
  if (inPanel.length && inList.length) probs.push(`twice panel ${inPanel} list ${inList}`);
  for (const id of CALLS) if (!all.includes(id)) probs.push(`lost ${id}`);
  if (all.join() !== CALLS.filter(id => all.includes(id)).join()) probs.push(`order ${all}`);
  return { probs };
};
const b = await chromium.launch({ executablePath: process.env.CHROME ?? '/usr/bin/google-chrome', args: ['--no-sandbox', ...(process.env.CC_SOFTWARE ? [] : ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--enable-gpu-rasterization'])] }); // the path a graphics card takes: the software one draws glass wrong at its edges
const todo = S.filter(s => !only || only.split(',').some(o => s.name.includes(o))); let failed = 0; const t0 = Date.now();
const one = async (s) => {
  const [width, height, dsf] = s.size, ctx = await b.newContext({ viewport: { width, height }, deviceScaleFactor: dsf, reducedMotion: 'reduce' }), p = await ctx.newPage(); p.setDefaultTimeout(8000);
  const errs = []; p.on('pageerror', e => errs.push('pageerror ' + e.message.slice(0, 160)));
  try {
    await p.goto(`http://127.0.0.1:${port}/harness/calls-as-channels.html?${s.query}`, { waitUntil: 'commit' });
    await p.waitForFunction('window.__ready === true', null, { timeout: 60000 });
    await p.evaluate(() => Promise.race([document.fonts.ready, new Promise(r => setTimeout(r, 2500))])); await wait(p, 350);
    if (broken) await p.addStyleTag({ content: '[data-channel-id] .truncate { flex-shrink: 0 !important; overflow: visible !important; text-overflow: clip !important; min-width: 460px }' });
    if (s.act) await s.act(p);
    const r = await p.evaluate(measure), file = path.join(out, `${s.name}.png`);
    if (s.el) await p.screenshot({ path: file, clip: await p.locator(s.el).boundingBox() });
    else await p.screenshot({ path: file });
    if (s.menu && !await p.locator('[role=menu], [role=dialog]').count()) r.probs.push('no menu opened');
    if (s.end) r.probs.push(...await p.evaluate(() => { const z = document.querySelector('#panel [data-call-scroll-zone]'), top = document.querySelector('[data-call-bar]').getBoundingClientRect().top, last = Math.max(...[...z.querySelectorAll('[role=button], button')].map(e => e.getBoundingClientRect().bottom)); return last > top - 2 ? [`behind-controls ${Math.round(last)} > ${Math.round(top)}`] : []; }));
    const probs = [...errs, ...r.probs];
    if (probs.length) { failed++; console.log(`FAIL ${s.name}\n     ` + [...new Set(probs)].slice(0, 8).join('\n     ')); } else console.log(`PASS ${s.name}`);
  } catch (e) { failed++; console.log(`FAIL ${s.name} ${e.message.split('\n').slice(0, 2).join(' ')}`); await p.screenshot({ path: path.join(out, `${s.name}-error.png`) }).catch(() => {}); } finally { await ctx.close(); }
};
const queue = [...todo]; await Promise.all(Array.from({ length: jobs }, async () => { for (let s; (s = queue.shift());) await one(s); }));
await b.close();
console.log(`${todo.length - failed}/${todo.length} pass in ${Math.round((Date.now() - t0) / 1000)} s`); process.exit(failed ? 1 : 0);
