// Server calls as rows of the channel list: pictures of harness/calls-as-channels-main.tsx (the real components), failing on
//   page-hscroll, offscreen (a pane, menu or dialog leaves the window), clipped (a control sticks out of its pane), overflow (content
//   wider than its box and not an ellipsized line), overlap (two things on one line), row-height (a call's own line is not exactly
//   as high as a text channel), name-squeezed (a channel or person name with no room to read it) and dim-text (contrast < 4.5).
// --broken is the positive control (a name that may not shrink): the run MUST fail on it.
//   CC_PORT=5288 npx vite --config harness/calls-as-channels.vite.config.ts      (another shell)
//   node harness/calls-as-channels-shots.mjs --out=<dir> [--only=<substring,...>] [--broken] [--jobs=4]
import { createRequire } from 'module';
import fs from 'fs'; import path from 'path';
const { chromium } = createRequire(process.env.PLAYWRIGHT_FROM ?? '/home/antigravity/cl-call-test/')('playwright-core');
const arg = (n, d) => (process.argv.find(a => a.startsWith(`--${n}=`)) ?? `--${n}=${d}`).split('=').slice(1).join('=');
const port = process.env.CC_PORT ?? 5288, out = arg('out', '/tmp/calls-as-channels'), only = arg('only', ''), broken = process.argv.includes('--broken'), jobs = Number(arg('jobs', '4'));
fs.mkdirSync(out, { recursive: true });
const SZ = { min: [1000, 720, 1], laptop: [1366, 768, 1], full: [1920, 1080, 1], hidpi: [1707, 960, 1.5] };
const TALL = [1366, 1500, 2];
const row = (id) => `[data-call-row="${id}"]`, person = (id) => `[data-call-person="${id}"]`;
const wait = (p, ms = 300) => p.waitForTimeout(ms);
const hover = (sel) => async (p) => { await p.locator(sel).first().hover(); await wait(p, 200); };
const plus = async (p) => { const c = p.locator('[aria-label="Games, category"]'); await c.scrollIntoViewIfNeeded(); await c.hover(); await c.locator('button[aria-label="Add to this category"]').click(); await wait(p); };
/** Pointer drag of `a` onto the lower half of `b`; the button stays down. */
const drag = async (p, a, b, dy = 24) => {
  const el = p.locator(a); await el.scrollIntoViewIfNeeded(); const f = await el.boundingBox(); await p.mouse.move(f.x + 60, f.y + 16); await p.mouse.down(); await p.mouse.move(f.x + 66, f.y + 40, { steps: 5 });
  const t = await p.locator(b).first().boundingBox(); await p.mouse.move(t.x + 90, t.y + dy, { steps: 12 }); await wait(p, 350);
};
const S = [];
const add = (name, query, size, opt = {}) => S.push({ name, query, size, ...opt });
for (const th of ['dark', 'light']) {
  const q = (x = '') => `theme=${th}${x}`;
  for (const k of Object.keys(SZ)) add(`window-${k}-${th}`, q(), SZ[k]);
  add(`window-hiddenpanel-${th}`, q('&panel=hidden'), SZ.min);
  add(`window-long-${th}`, q('&scene=long'), SZ.min);
  add(`list-264-${th}`, q('&listw=264'), TALL, { el: '#list' });
  add(`list-narrowest-${th}`, q('&listw=200'), [1000, 1500, 2], { el: '#list' });
  add(`list-long-264-${th}`, q('&listw=264&scene=long'), TALL, { el: '#list' });
  add(`list-long-narrowest-${th}`, q('&listw=200&scene=long'), [1000, 1500, 2], { el: '#list' });
  add(`list-notincall-${th}`, q('&listw=264&me=none'), TALL, { el: '#list' });
  add(`hover-start-${th}`, q(), [1366, 768, 2], { act: hover(row('study')), clip: row('study') });
  add(`hover-join-${th}`, q(), [1366, 768, 2], { act: hover(row('porch')), clip: row('porch') });
  add(`hover-join-narrowest-${th}`, q('&listw=200'), [1000, 768, 2], { act: hover(row('porch')), clip: row('porch') });
  add(`more-people-${th}`, q('&listw=264'), [1366, 1900, 2], { el: '#list', act: async (p) => { await p.getByTestId('call-people-more').first().click(); await wait(p); } });
  add(`menu-plus-${th}`, q(), SZ.laptop, { act: async (p) => { await plus(p); await p.getByText('Create Call', { exact: true }).hover(); await wait(p); } });
  for (const k of ['laptop', 'min']) add(`create-${k}-${th}`, q(), SZ[k], { act: async (p) => { await plus(p); await p.getByText('Create Call', { exact: true }).click(); await p.locator('input[aria-label$="name"]').first().fill('Strategy Table'); await wait(p, 500); } });
  add(`menu-call-${th}`, q(), SZ.min, { act: async (p) => { await p.locator(row('raid')).scrollIntoViewIfNeeded(); await p.locator(row('raid')).click({ button: 'right' }); await wait(p, 400); } });
  add(`menu-person-${th}`, q(), SZ.min, { act: async (p) => { await p.locator(person('elena')).click({ button: 'right' }); await wait(p, 400); } });
  add(`folded-names-${th}`, q(), SZ.laptop, { act: async (p) => { await p.locator(row('hangout')).click(); await p.mouse.move(700, 300); await wait(p); } });
  add(`folded-categories-${th}`, q(), SZ.laptop, { act: async (p) => { await p.locator('[aria-label="Community, category"]').click(); await p.locator('[aria-label="Games, category"]').click(); await p.mouse.move(700, 300); await wait(p); } });
  add(`drag-${th}`, q(), SZ.full, { held: true, act: (p) => drag(p, row('study'), '[data-channel-id="lfg"]') });
  add(`move-question-${th}`, q('&private=1'), SZ.min, { act: async (p) => { await p.locator(row('hangout')).click(); await p.locator(row('watch')).click(); await wait(p); await drag(p, row('study'), '[data-channel-id="lfg"]'); await p.mouse.up(); await p.getByTestId('call-move-note').or(p.getByRole('dialog')).first().waitFor({ timeout: 5000 }); await wait(p, 500); } });
}
// The call controls (glass over the end of the list): every state at the narrowest and the usual list, and the other themes.
for (const th of ['dark', 'light']) for (const bar of ['muted', 'live', 'joining']) for (const w of [200, 264]) add(`bar-${bar}-${w}-${th}`, `theme=${th}&bar=${bar}&listw=${w}`, SZ.min, { el: '#list' });
for (const th of ['midnight', 'hc-dark', 'hc-light']) add(`window-laptop-${th}`, `theme=${th}`, SZ.laptop);
/** Scrolled to its end, the last row of the list comes clear of the controls; part way, the unread arrow stays above them. */
const behindGlass = async (p) => {
  const probs = [], at = (y) => p.evaluate(v => { const e = document.querySelector('#list .cl-behind-calldock'); e.scrollTop = v < 0 ? e.scrollHeight : v; }, y);
  const read = () => p.evaluate(() => { const top = document.querySelector('[data-call-bar]')?.getBoundingClientRect().top; const rows = [...document.querySelectorAll('#list [data-channel-id]')].map(e => e.getBoundingClientRect().bottom), pill = document.querySelector('[data-unread-pill="below"]')?.getBoundingClientRect().bottom; return { top, last: Math.max(...rows), pill, behind: rows.filter(x => x > top + 4).length }; });
  await at(-1); await wait(p, 200); let m = await read(); if (m.top === undefined) return probs;
  if (m.last > m.top - 4) probs.push(`last row behind the controls ${Math.round(m.last)} > ${Math.round(m.top)}`);
  await at(0); await wait(p, 200); m = await read(); if (m.pill && m.pill > m.top) probs.push(`unread arrow behind the controls ${Math.round(m.pill)} > ${Math.round(m.top)}`);
  return probs;
};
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
      if (e.matches('button, [role=button], input, .cl-callrow-num, .cl-callrow-face, .cl-callrow-pill') && getComputedStyle(e).opacity !== '0' && (r.left < pr.left - 1 || r.right > pr.right + 1)) probs.push(`clipped ${id} ${lab(e)}`);
      if (e.matches('.cl-callrow *, .cl-callrow, [data-call-bar] *') && !e.matches('.cl-callrow-face, .cl-callrow-face *, .cl-ico, .cl-callrow-ico, svg *') && e.scrollWidth > e.clientWidth + 1 && e.clientWidth > 0 && !ell(e) && getComputedStyle(e).display !== 'inline') probs.push(`overflow ${id} ${lab(e)} ${e.scrollWidth}>${e.clientWidth}`);
    }
    const ctl = [...pane.querySelectorAll('.cl-callrow-line > *, .cl-callrow-person > *, .cl-callrow-subline > *')].filter(e => e.getBoundingClientRect().width > 0);
    for (let i = 1; i < ctl.length; i++) if (ctl[i].parentElement === ctl[i - 1].parentElement) { const a = ctl[i - 1].getBoundingClientRect(), b = ctl[i].getBoundingClientRect(); if (a.right - b.left > 1) probs.push(`overlap ${id} ${lab(ctl[i - 1])} x ${lab(ctl[i])}`); }
  }
  const h = [...document.querySelectorAll('#list [data-channel-id]')].filter(e => !e.querySelector('[data-call-row]')).map(e => e.getBoundingClientRect().height).find(x => x > 0) ?? 32;
  for (const l of document.querySelectorAll('.cl-callrow-line')) { const k = l.getBoundingClientRect().height; if (Math.abs(k - h) > 0.6) probs.push(`row-height ${l.dataset.callRow} ${k} vs channel ${h}`); }
  for (const l of document.querySelectorAll('.cl-callrow-line > .truncate, .cl-callrow-subline > .truncate, .cl-callrow-pname')) if (l.clientWidth && l.clientWidth < 40) probs.push(`name-squeezed "${l.textContent}" ${l.clientWidth}px`);
  // Contrast of the text in the rows, over the colours really behind it.
  const rgba = (c) => { const m = c.match(/[\d.]+/g)?.map(Number) ?? [0, 0, 0, 0]; return [m[0], m[1], m[2], m[3] ?? 1]; }, lum = (c) => { const f = c.slice(0, 3).map(v => { v /= 255; return v <= .03928 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4; }); return .2126 * f[0] + .7152 * f[1] + .0722 * f[2]; };
  const over = (a, b) => a.slice(0, 3).map((v, i) => v * a[3] + b[i] * (1 - a[3]));
  for (const e of document.querySelectorAll('.cl-callrow-line:not(.is-locked) > .truncate, .cl-callrow-num, .cl-callrow-pname, .cl-callrow-title, .cl-callrow-pill, .cl-callrow-more .truncate, .cl-callrow-foldmark')) {
    if (!e.getBoundingClientRect().width) continue;
    const layers = []; for (let n = e; n; n = n.parentElement) { const c = rgba(getComputedStyle(n).backgroundColor); if (c[3] > 0) layers.push(c); if (c[3] === 1) break; }
    let bg = [255, 255, 255]; for (const c of layers.reverse()) bg = over(c, bg);
    const fg = over(rgba(getComputedStyle(e).color), bg), [x, y] = [lum(fg), lum(bg)].sort((a, b) => b - a), k = (x + .05) / (y + .05);
    if (k < 4.5) probs.push(`dim-text ${k.toFixed(2)} ${lab(e)}`);
  }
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
    if (broken) await p.addStyleTag({ content: '.cl-callrow-line > .truncate { flex-shrink: 0 !important; overflow: visible !important; text-overflow: clip !important; min-width: 260px } .cl-has-calldock { --cl-calldock-h: 0px !important }' });
    if (s.act) await s.act(p);
    const r = await p.evaluate(measure), file = path.join(out, `${s.name}.png`);
    if (s.el) { const box = await p.locator(s.el).boundingBox(), end = await p.evaluate(() => Math.max(...[...document.querySelectorAll('#list [data-channel-id]')].map(e => e.getBoundingClientRect().bottom))); const dock = await p.locator('[data-call-bar]').boundingBox().catch(() => null); await p.screenshot({ path: file, clip: { ...box, height: dock ? box.height : Math.min(box.height, end - box.y + 14) } }); }
    else if (s.clip) { const l = await p.locator('#list').boundingBox(), k = await p.locator(s.clip).boundingBox(); await p.screenshot({ path: file, clip: { x: l.x, y: Math.max(0, k.y - 50), width: l.width, height: 132 } }); }
    else await p.screenshot({ path: file });
    if (s.held) await p.mouse.up();
    if (!s.act) r.probs.unshift(...await behindGlass(p));
    const probs = [...errs, ...r.probs.filter(x => !(s.held && /^clipped list .*Quiet Study/.test(x)))]; // the row in the pointer's hand may hang over the edge
    if (probs.length) { failed++; console.log(`FAIL ${s.name}\n     ` + [...new Set(probs)].slice(0, 8).join('\n     ')); } else console.log(`PASS ${s.name}`);
  } catch (e) { failed++; console.log(`FAIL ${s.name} ${e.message.split('\n').slice(0, 2).join(' ')}`); await p.screenshot({ path: path.join(out, `${s.name}-error.png`) }).catch(() => {}); } finally { await ctx.close(); }
};
const queue = [...todo]; await Promise.all(Array.from({ length: jobs }, async () => { for (let s; (s = queue.shift());) await one(s); }));
await b.close();
console.log(`${todo.length - failed}/${todo.length} pass in ${Math.round((Date.now() - t0) / 1000)} s`); process.exit(failed ? 1 : 0);
