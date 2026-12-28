// Collapsible right panel (owner 2026-12-12): shoots harness/collapsible-panel-main.tsx (the REAL channel list with
// Happening now + the Calls block, the REAL right panel / strip) at the four window sizes, dark + light, busy + quiet,
// in every panel state and mid-drag, and fails on:
//   page-hscroll  the page scrolls sideways
//   offscreen     a control lies (partly) outside the window
//   clipped       a control sticks out of its pane (channel list / chat / panel) sideways
//   overflow      an element's content is wider than its box and is not an ellipsized line
//   overlap       two controls overlap
//   text-under    text drawn underneath a control it is not part of
// plus behaviour: the chat header's toggle hides the panel completely and shows it again; the header Search (collapsed only)
// opens a drop-down, finds a message and jumps to it; drag past the minimum -> strip (and held at the minimum before
// the threshold), drag the strip back out -> full at its last width.
// Strip (owner 2026-12-13): 64px, scrolls like the rail without its look: faces centred (+-1px), the rail's overlay
// scrollbar shown and no native one taking width, no rail box, no count/button, order = separately shown roles (Admins, Moderators) then everyone
// A-Z, and the order does not move when someone's status changes.
// `--broken` is the positive control: a header button pushed out of the chat column; the run MUST fail on it.
//
//   CP_PORT=5241 npx vite --config harness/collapsible-panel.vite.config.ts   (another shell)
//   CP_PORT=5241 node harness/collapsible-panel-shots.mjs --out=<dir> [--broken] [--only=<scene>] [--size=<1000x720|...>]
import { chromium, arg } from './reaction-center-measure.mjs';
import fs from 'fs';
import path from 'path';

const port = process.env.CP_PORT ?? 5241;
const out = arg('out', '/tmp/collapsible-panel');
const only = arg('only', '');
const broken = process.argv.includes('--broken');
const exe = process.env.CHROME ?? '/usr/bin/google-chrome';
fs.mkdirSync(out, { recursive: true });
const SIZES = [
  { id: '1000x720', width: 1000, height: 720, dsf: 1 },
  { id: '1366x768', width: 1366, height: 768, dsf: 1 },
  { id: '1920x1080', width: 1920, height: 1080, dsf: 1 },
  { id: '1280x800@1.5', width: 1280, height: 800, dsf: 1.5 },
].filter(s => !arg('size', '') || s.id === arg('size', ''));
const THEMES = ['dark', 'light'];
const SCENES = [
  { id: 'full', q: 'mode=full' },
  { id: 'full-quiet', q: 'mode=full&quiet=1' },
  { id: 'bottom', q: 'mode=full', scrollList: true },
  { id: 'strip', q: 'mode=strip' },
  { id: 'strip-quiet', q: 'mode=strip&quiet=1' },
  { id: 'hidden', q: 'mode=hidden' },
  { id: 'hidden-quiet', q: 'mode=hidden&quiet=1' },
  { id: 'drag-min', q: 'mode=full', drag: 'min' },
  { id: 'drag-snap', q: 'mode=full', drag: 'snap' },
].filter(s => !only || s.id === only);

const measure = `(() => {
  const probs = [];
  const de = document.documentElement;
  if (de.scrollWidth > de.clientWidth + 1) probs.push('page-hscroll ' + de.scrollWidth + '>' + de.clientWidth);
  const label = (e) => (e.tagName + '.' + String(e.className).split(' ')[0] + ' "' + (e.getAttribute('aria-label') || e.textContent || '').trim().slice(0, 30) + '"');
  const panes = ['#list', '#chat', '#panel'].map(s => document.querySelector(s)).filter(Boolean);
  for (const pane of panes) {
    const pr = pane.getBoundingClientRect();
    const ellipsized = (e) => { for (let n = e; n && n !== pane; n = n.parentElement) { if (getComputedStyle(n).textOverflow === 'ellipsis') return true; } return false; };
    for (const e of pane.querySelectorAll('*')) {
      const r = e.getBoundingClientRect();
      if (r.width === 0 || r.bottom < pr.top || r.top > pr.bottom) continue; // not drawn / scrolled away vertically
      if (e.scrollWidth > e.clientWidth + 1 && e.clientWidth > 0) {
        const c = getComputedStyle(e);
        if (c.overflowX === 'auto' || c.overflowX === 'scroll') continue;
        if (c.overflowX === 'visible') { const ex = [...e.querySelectorAll('*')].some(k => k.getBoundingClientRect().right > pr.right + 1); if (!ex) continue; }
        if (ellipsized(e)) continue;
        probs.push('overflow ' + pane.id + ' ' + label(e) + ' ' + e.scrollWidth + '>' + e.clientWidth);
      }
    }
    // the part of a control its scrollers / clipping ancestors actually let through
    const visible = (e) => { let r = e.getBoundingClientRect(); let L = r.left, T = r.top, R = r.right, B = r.bottom;
      for (let n = e.parentElement; n && n !== document.body; n = n.parentElement) { const c = getComputedStyle(n);
        if (c.overflowY !== 'visible' || c.overflowX !== 'visible') { const q = n.getBoundingClientRect(); L = Math.max(L, q.left); T = Math.max(T, q.top); R = Math.min(R, q.right); B = Math.min(B, q.bottom); } }
      return { left: L, top: T, right: R, bottom: B }; };
    const scrolls = (e, stop) => { for (let n = e.parentElement; n && n !== stop.parentElement; n = n.parentElement) { const c = getComputedStyle(n); if ((c.overflowY === 'auto' || c.overflowY === 'scroll') && n.scrollHeight > n.clientHeight + 1) return true; } return false; };
    // floating overlays (the jump-to-unread pill) sit over the rows by design
    // and the list's sticky server header has rows scroll under it by design
    const floating = (e) => { if (e.closest('.cl-unread-pill')) return true; for (let n = e; n && n !== pane; n = n.parentElement) { const p = getComputedStyle(n).position; if (p === 'sticky' || p === 'fixed') return true; } return false; };
    const ctl = [...pane.querySelectorAll('button, a, input, select, textarea, [role=button]')].filter(e => { const r = e.getBoundingClientRect(); return r.width > 0 && r.bottom > pr.top && r.top < pr.bottom; });
    for (const e of ctl) {
      const r = e.getBoundingClientRect();
      if (r.left < pr.left - 1 || r.right > pr.right + 1) probs.push('clipped ' + pane.id + ' ' + label(e) + ' ' + Math.round(r.left - pr.left) + '..' + Math.round(r.right - pr.left) + ' of ' + Math.round(pr.width));
      if (r.left < -1 || r.right > innerWidth + 1) probs.push('offscreen ' + pane.id + ' ' + label(e));
      // vertically: a control the window cuts off that no scroller can bring back (its pane does not scroll)
      if ((r.top < -1 || r.bottom > innerHeight + 1) && !scrolls(e, pane)) probs.push('offscreen-v ' + pane.id + ' ' + label(e));
    }
    for (let i = 0; i < ctl.length; i++) for (let j = i + 1; j < ctl.length; j++) {
      if (ctl[i].contains(ctl[j]) || ctl[j].contains(ctl[i]) || floating(ctl[i]) || floating(ctl[j])) continue;
      const a = visible(ctl[i]), b = visible(ctl[j]);
      const ox = Math.min(a.right, b.right) - Math.max(a.left, b.left), oy = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
      if (ox > 2 && oy > 2) probs.push('overlap ' + pane.id + ' ' + label(ctl[i]) + ' x ' + label(ctl[j]));
    }
    // text drawn under a control it does not belong to (a meta line spilling beneath a Join button)
    const tw = document.createTreeWalker(pane, NodeFilter.SHOW_TEXT, { acceptNode: n => n.textContent.trim() ? 1 : 2 });
    for (let tn = tw.nextNode(); tn; tn = tw.nextNode()) {
      const host = tn.parentElement; if (!host || floating(host)) continue;
      // a deliberate corner badge on a button (pointer-events:none, aria-hidden) is decoration, not spilled text
      if (host.closest('[aria-hidden=true]') && getComputedStyle(host).pointerEvents === 'none') continue;
      const rg = document.createRange(); rg.selectNodeContents(tn);
      const clip = visible(host);
      for (const tr of rg.getClientRects()) {
        const L = Math.max(tr.left, clip.left), R = Math.min(tr.right, clip.right), T = Math.max(tr.top, clip.top), B = Math.min(tr.bottom, clip.bottom);
        if (R - L < 2 || B - T < 2) continue;
        for (const c of ctl) { if (c.contains(host) || floating(c)) continue; const b = visible(c);
          if (Math.min(R, b.right) - Math.max(L, b.left) > 2 && Math.min(B, b.bottom) - Math.max(T, b.top) > 2) { probs.push('text-under ' + pane.id + ' "' + tn.textContent.trim().slice(0, 20) + '" x ' + label(c)); break; } }
      }
    }
  }
  const panel = document.querySelector('#panel');
  return {
    probs,
    mode: window.__mode(), width: Math.round(window.__width()),
    panelW: panel ? Math.round(panel.getBoundingClientRect().width) : 0,
    happening: document.querySelectorAll('[data-testid=happening-now-row]').length,
    // Another server's call (Game Night's "Raid night") must never show in this server's list (owner 2026-12-13).
    foreign: [...document.querySelectorAll('[data-testid=happening-now-row]')].some(el => /Raid night/.test(el.textContent || '')),
    callsBlock: !!document.querySelector('[data-testid=server-calls-block]'),
    huddleRows: document.querySelectorAll('[data-testid=server-calls-block] [data-channel-id]').length,
    listCallRows: document.querySelectorAll('#list [data-channel-id]').length - document.querySelectorAll('#list [data-testid=happening-now] [data-channel-id]').length,
    panelCallRows: document.querySelectorAll('#panel [data-channel-id]').length,
    faces: document.querySelectorAll('[data-testid=member-strip-face]').length,
    toggle: document.querySelector('[data-testid=right-panel-toggle]')?.getAttribute('data-open') ?? null,
    search: !!document.querySelector('[data-testid=chat-header-search]'),
    strip: (() => {
      const sc = document.querySelector('[data-testid=member-strip-scroll]'); if (!sc) return null;
      const pr = document.querySelector('#panel').getBoundingClientRect(); const mid = pr.left + pr.width / 2;
      const off = [...document.querySelectorAll('[data-testid=member-strip-face]')].map(f => { const r = f.getBoundingClientRect(); return Math.abs(r.left + r.width / 2 - mid); });
      const sb = document.querySelector('#panel .cl-rail-sb');
      const railLook = !!document.querySelector('#panel .cl-rail-box, #panel .cl-rail-track');
      return {
        maxOff: Math.max(0, ...off),
        nativeSb: sc.offsetWidth - sc.clientWidth,
        overlaySb: sb ? sb.getAttribute('data-visible') : null,
        railLook,
        order: [...document.querySelectorAll('[data-testid=member-strip-face]')].map(f => f.title),
        seps: document.querySelectorAll('[data-testid=member-strip-sep]').length,
        text: document.querySelector('[data-testid=member-strip]').innerText.trim(),
      };
    })(),
  };
})()`;

// Admins (Harper offline, Kenji), Moderators (Dawson, Devon offline, Elena), then everyone else A-Z.
const NAMES = ['Dawson', 'Elena', 'Kenji', 'Mira', 'Priya', 'Tomas', 'Hana', 'Jun', 'Rio', 'Okoye', 'Ada', 'Sam', 'Wren', 'Noor', 'Theo',
  'Bartholomew-Alexander Longname-Smythe', 'Avery', 'Blake', 'Casey', 'Devon', 'Emery', 'Finley', 'Gale', 'Harper', 'Indy', 'Jordan', 'Kai', 'Lane'];
const HEAD = ['Harper', 'Kenji', 'Dawson', 'Devon', 'Elena'];
const WANT_ORDER = [...HEAD, ...NAMES.filter(n => !HEAD.includes(n)).sort((a, b) => a.localeCompare(b))];
const stripOk = (r) => {
  const st = r.strip; if (!st) return false;
  const bad = [];
  if (st.maxOff > 1) bad.push('faces off-centre by ' + st.maxOff.toFixed(1) + 'px');
  if (st.nativeSb > 0) bad.push('native scrollbar takes ' + st.nativeSb + 'px');
  if (st.overlaySb !== 'true') bad.push('rail overlay scrollbar not shown (' + st.overlaySb + ')');
  if (st.railLook) bad.push('strip has the rail box look');
  if (st.text !== '') bad.push('text in the strip: "' + st.text.slice(0, 20) + '"');
  if (st.seps !== 2) bad.push(st.seps + ' section dividers (want 2)');
  const got = st.order.join('|'), want = WANT_ORDER.slice(0, st.order.length).join('|');
  if (got !== want) bad.push('order ' + st.order.slice(0, 8).join(', '));
  if (bad.length) console.log('      strip: ' + bad.join('; '));
  return bad.length === 0;
};

const browser = await chromium.launch({ executablePath: exe, args: ['--no-sandbox'] });
let failed = 0;
const fail = (msg) => { failed++; console.log('FAIL  ' + msg); };
const divider = async (page) => { const b = await page.locator('#divider').boundingBox(); return { x: b.x + b.width / 2, y: b.y + b.height / 2 }; };
try {
  for (const s of SIZES) {
    for (const theme of THEMES) {
      const ctx = await browser.newContext({ viewport: { width: s.width, height: s.height }, deviceScaleFactor: s.dsf });
      for (const sc of SCENES) {
        const page = await ctx.newPage();
        page.on('pageerror', e => console.log('PAGEERROR', e.message));
        await page.goto(`http://127.0.0.1:${port}/harness/collapsible-panel.html?${sc.q}&theme=${theme}${broken ? '&broken=1' : ''}`, { waitUntil: 'commit', timeout: 180000 });
        await page.waitForFunction('window.__ready === true', null, { timeout: 180000 });
        await page.evaluate(() => Promise.race([document.fonts.ready, new Promise(r => setTimeout(r, 4000))]));
        await page.waitForTimeout(700);
        if (sc.scrollList) await page.evaluate(() => { const l = document.querySelector('#list [tabindex="-1"]'); if (l) l.scrollTop = l.scrollHeight; });
        let held = false;
        if (sc.drag) {
          const d = await divider(page);
          const w0 = await page.evaluate('window.__width()');
          await page.mouse.move(d.x, d.y);
          await page.mouse.down();
          // drag-min: 20px past the minimum width (240) -> held at the minimum; drag-snap: 60px past -> the strip.
          const past = sc.drag === 'min' ? 20 : 60;
          await page.mouse.move(d.x + (w0 - 240) + past, d.y, { steps: 8 });
          held = true;
          await page.waitForTimeout(250);
        }
        const r = await page.evaluate(measure);
        const name = `${sc.id}-${theme}__${s.id}${broken ? '-BROKEN' : ''}`;
        await page.screenshot({ path: path.join(out, `${name}.png`) });
        const want = {
          // Expanded (owner 2026-12-13): this server's calls are in the panel, not in the channel list.
          full: () => r.mode === 'full' && r.panelW >= 240 && !r.callsBlock && r.panelCallRows > 0 && r.toggle === 'true' && !r.search,
          'full-quiet': () => r.mode === 'full' && r.happening === 0 && !r.callsBlock && r.panelCallRows > 0,
          bottom: () => r.mode === 'full' && !r.callsBlock && r.panelCallRows > 0,
          strip: () => r.mode === 'strip' && r.callsBlock && r.panelCallRows === 0 && r.panelW === 64 && r.faces > 0 && stripOk(r) && r.toggle === 'false' && r.search,
          'strip-quiet': () => r.mode === 'strip' && r.panelW === 64 && stripOk(r),
          hidden: () => r.mode === 'hidden' && r.callsBlock && r.panelW === 0 && r.toggle === 'false' && r.search,
          'hidden-quiet': () => r.mode === 'hidden' && r.panelW === 0 && r.toggle === 'false' && r.happening === 0,
          'drag-min': () => r.mode === 'full' && r.panelW === 240,
          'drag-snap': () => r.mode === 'strip' && r.panelW === 64,
        }[sc.id];
        // Every mode: this server's four live calls, Late night (Return), Movie (Join), Ranked (Full), Lounge (voice);
        // never Raid, the other server's call (owner 2026-12-13).
        const busyOk = !r.foreign && (sc.id.includes('quiet') || r.happening === (r.mode === 'full' ? 0 : 4));
        const ok = r.probs.length === 0 && want() && busyOk;
        if (!ok) fail(`${name}  mode=${r.mode} panelW=${r.panelW} happening=${r.happening} faces=${r.faces}${r.probs.length ? '\n      ' + r.probs.slice(0, 8).join('\n      ') : ''}`);
        else console.log(`PASS  ${name}  mode=${r.mode} panelW=${r.panelW} happening=${r.happening} listCalls=${r.callsBlock ? r.huddleRows : 0} panelCalls=${r.panelCallRows}`);
        if (held) await page.mouse.up();

        // Strip: a status change must not move anyone.
        if (sc.id === 'strip' && !broken) {
          const before = (await page.evaluate(measure)).strip.order.join('|');
          await page.evaluate(() => { window.__setStatus('u3', 'offline'); window.__setStatus('u20', 'online'); window.__setStatus('u2', 'offline'); });
          await page.waitForTimeout(150);
          const after = await page.evaluate(measure);
          if (after.strip.order.join('|') !== before) fail(`${name} strip order moved on a status change`);
          if (!(await page.locator('[data-testid=member-strip-face][title="Kenji"]').getAttribute('data-offline'))) fail(`${name} Kenji offline not dimmed`);
        }
        // Behaviour, once per size+theme on the 'full' scene.
        if (sc.id === 'full' && !broken) {
          const w0 = await page.evaluate('window.__width()');
          await page.getByRole('button', { name: 'Hide panel' }).click();
          if (await page.evaluate('window.__mode()') !== 'hidden') fail(`${name} header toggle did not hide the panel`);
          // header search while collapsed: drop-down, find, jump, close
          await page.locator('[data-testid=chat-header-search] button').first().click();
          const input = page.locator('[data-testid=chat-header-search-popover] input');
          await input.fill('movie');
          await page.waitForTimeout(100);
          const pop = await page.evaluate(() => { const p = document.querySelector('[data-testid=chat-header-search-popover]').getBoundingClientRect(); return { l: p.left, r: p.right, t: p.top, b: p.bottom, focus: document.activeElement?.tagName }; });
          if (pop.l < 0 || pop.r > s.width || pop.b > s.height) fail(`${name} search drop-down leaves the window ${JSON.stringify(pop)}`);
          if (pop.focus !== 'INPUT') fail(`${name} search field not focused on open`);
          await page.screenshot({ path: path.join(out, `search-${theme}__${s.id}.png`) });
          await page.locator('[data-testid=chat-header-search-popover] li button').first().click();
          const jumped = await page.evaluate('[window.__jumped, !!document.querySelector("[data-testid=chat-header-search-popover]")]');
          if (jumped[0] !== 'm2' || jumped[1]) fail(`${name} search result gave ${jumped}`);
          await page.getByRole('button', { name: 'Show panel' }).click();
          if (await page.evaluate('window.__mode()') !== 'full') fail(`${name} header toggle did not show the panel`);
          // snap to the strip, then drag the strip's edge back out: full again at the last width
          let d = await divider(page);
          await page.mouse.move(d.x, d.y); await page.mouse.down();
          await page.mouse.move(d.x + (w0 - 240) + 60, d.y, { steps: 8 }); await page.mouse.up();
          if (await page.evaluate('window.__mode()') !== 'strip') fail(`${name} drag past the minimum did not snap`);
          d = await divider(page);
          await page.mouse.move(d.x, d.y); await page.mouse.down();
          await page.mouse.move(d.x - 80, d.y, { steps: 8 }); await page.mouse.up();
          const back = await page.evaluate('[window.__mode(), Math.round(window.__width())]');
          if (back[0] !== 'full' || Math.abs(back[1] - Math.round(w0)) > 1) fail(`${name} strip drag-out gave ${back} (want full at ${Math.round(w0)})`);
        }
        await page.close();
      }
      await ctx.close();
    }
  }
} finally {
  await browser.close();
}
console.log(failed ? `\n${failed} FAILED` : '\nALL PASS');
process.exit(failed ? 1 : 0);
