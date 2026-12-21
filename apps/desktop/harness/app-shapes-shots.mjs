// App shapes (owner 2026-12-12): shoots harness/app-shapes-main.tsx (the REAL channel list with app rows, the REAL open
// app in the chat pane / right panel, the REAL chat-beside-the-app slot, the REAL frame layer) at the four window sizes,
// dark + light, for every shape, and fails on:
//   page-hscroll / offscreen / clipped / overflow / overlap  (same checks as collapsible-panel-shots.mjs)
//   corners     the app frame's bottom corners are square, or do not end where the pane's card ends
// plus behaviour, driven with real mouse clicks:
//   a click on an app row opens it where its shape says (text: chat pane; full: chat pane AND the panel's room;
//   panel: right panel); a quick double-click still just opens it (owner 2026-12-13)
//   a click on #general puts its chat beside a text / full app, in the right panel; a double-click there keeps the app
//   a click on the open app's row closes it; the header X closes it
//   opening a second app closes the first
// `--broken` is the positive control (square frame corners + a control pushed out of the chat pane): the run MUST fail.
//
//   AS_PORT=5243 npx vite --config harness/app-shapes.vite.config.ts   (another shell)
//   AS_PORT=5243 node harness/app-shapes-shots.mjs --out=<dir> [--broken] [--only=<scene>]
import { chromium, arg } from './reaction-center-measure.mjs';
import fs from 'fs';
import path from 'path';

const port = process.env.AS_PORT ?? 5243;
const out = arg('out', '/tmp/app-shapes');
const only = arg('only', '');
const broken = process.argv.includes('--broken');
const exe = process.env.CHROME ?? '/usr/bin/google-chrome';
fs.mkdirSync(out, { recursive: true });
const SIZES = [
  { id: '1000x720', width: 1000, height: 720, dsf: 1 },
  { id: '1366x768', width: 1366, height: 768, dsf: 1 },
  { id: '1920x1080', width: 1920, height: 1080, dsf: 1 },
  { id: '2560x1440', width: 2560, height: 1440, dsf: 1 },
  { id: '1280x800@1.5', width: 1280, height: 800, dsf: 1.5 },
];
const THEMES = ['dark', 'light'];
// pane3: what the chat pane shows; pane4: the right panel's data-pane4 ('' = no panel at all)
const SCENES = [
  { id: 'none', q: '', pane3: 'chat', pane4: 'members' },
  { id: 'text', q: 'app=board', pane3: 'app', pane4: 'members' },
  { id: 'text-beside', q: 'app=board', beside: true, pane3: 'app', pane4: 'chat' },
  { id: 'full', q: 'app=cal', pane3: 'app', pane4: '' },
  { id: 'full-beside', q: 'app=cal', beside: true, pane3: 'app', pane4: 'chat' },
  { id: 'panel', q: 'app=sound', pane3: 'chat', pane4: 'app' },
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
      if (r.width === 0 || r.bottom < pr.top || r.top > pr.bottom) continue;
      if (e.scrollWidth > e.clientWidth + 1 && e.clientWidth > 0) {
        const c = getComputedStyle(e);
        if (c.overflowX === 'auto' || c.overflowX === 'scroll') continue;
        if (c.overflowX === 'visible') { const ex = [...e.querySelectorAll('*')].some(k => k.getBoundingClientRect().right > pr.right + 1); if (!ex) continue; }
        if (ellipsized(e)) continue;
        probs.push('overflow ' + pane.id + ' ' + label(e) + ' ' + e.scrollWidth + '>' + e.clientWidth);
      }
    }
    const visible = (e) => { let r = e.getBoundingClientRect(); let L = r.left, T = r.top, R = r.right, B = r.bottom;
      for (let n = e.parentElement; n && n !== document.body; n = n.parentElement) { const c = getComputedStyle(n);
        if (c.overflowY !== 'visible' || c.overflowX !== 'visible') { const q = n.getBoundingClientRect(); L = Math.max(L, q.left); T = Math.max(T, q.top); R = Math.min(R, q.right); B = Math.min(B, q.bottom); } }
      return { left: L, top: T, right: R, bottom: B }; };
    const floating = (e) => { if (e.closest('.cl-unread-pill')) return true; for (let n = e; n && n !== pane; n = n.parentElement) { const p = getComputedStyle(n).position; if (p === 'sticky' || p === 'fixed') return true; } return false; };
    const ctl = [...pane.querySelectorAll('button, a, input, select, textarea, [role=button]')].filter(e => !e.closest('[inert]')).filter(e => { const r = e.getBoundingClientRect(); const v = visible(e); return r.width > 0 && r.bottom > pr.top && r.top < pr.bottom && v.right - v.left > 0 && v.bottom - v.top > 0; });
    for (const e of ctl) {
      const r = e.getBoundingClientRect();
      if (r.left < pr.left - 1 || r.right > pr.right + 1) probs.push('clipped ' + pane.id + ' ' + label(e) + ' ' + Math.round(r.left - pr.left) + '..' + Math.round(r.right - pr.left) + ' of ' + Math.round(pr.width));
      if (r.left < -1 || r.right > innerWidth + 1) probs.push('offscreen ' + pane.id + ' ' + label(e));
    }
    for (let i = 0; i < ctl.length; i++) for (let j = i + 1; j < ctl.length; j++) {
      if (ctl[i].contains(ctl[j]) || ctl[j].contains(ctl[i]) || floating(ctl[i]) || floating(ctl[j])) continue;
      const a = visible(ctl[i]), b = visible(ctl[j]);
      const ox = Math.min(a.right, b.right) - Math.max(a.left, b.left), oy = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
      if (ox > 2 && oy > 2) probs.push('overlap ' + pane.id + ' ' + label(ctl[i]) + ' x ' + label(ctl[j]));
    }
  }
  // The app frame: rounded bottom corners, flush with the bottom of the pane card it sits in.
  const fr = document.querySelector('.mapp-positioned');
  let frame = null;
  if (fr && getComputedStyle(fr).visibility !== 'hidden') {
    const r = fr.getBoundingClientRect();
    const c = getComputedStyle(fr);
    const inPanel = document.querySelector('#panel [data-testid=mapp-right-panel]');
    const card = (inPanel ? document.querySelector('#panel') : document.querySelector('#chat .app-pane3-sheet')).getBoundingClientRect();
    frame = { w: Math.round(r.width), h: Math.round(r.height), bl: parseFloat(c.borderBottomLeftRadius), br: parseFloat(c.borderBottomRightRadius), inPanel: !!inPanel };
    if (frame.bl < 14 || frame.br < 14) probs.push('corners square ' + frame.bl + '/' + frame.br);
    if (Math.abs(r.bottom - card.bottom) > 2.5) probs.push('corners frame bottom ' + Math.round(r.bottom) + ' vs card ' + Math.round(card.bottom));
    if (r.left < card.left - 1 || r.right > card.right + 1) probs.push('corners frame outside its card ' + Math.round(r.left) + '..' + Math.round(r.right) + ' card ' + Math.round(card.left) + '..' + Math.round(card.right));
  }
  const chat = document.querySelector('#chat').getBoundingClientRect();
  const list = document.querySelector('#list').getBoundingClientRect();
  const panel = document.querySelector('#panel');
  return {
    probs, frame, state: window.__state(),
    pane3: document.querySelector('#chat [data-testid=mapp-stage-main]') ? 'app' : 'chat',
    pane4: panel ? panel.getAttribute('data-pane4') : '',
    panelW: panel ? Math.round(panel.getBoundingClientRect().width) : 0,
    chatW: Math.round(chat.width), rightOfList: Math.round(innerWidth - list.right),
    inertUnder: !!document.querySelector('#panel [inert]'),
    besideChat: !!document.querySelector('#panel [data-testid=mapp-companion-slot] [data-testid^=chat-]'),
  };
})()`;

const browser = await chromium.launch({ executablePath: exe, args: ['--no-sandbox'] });
let failed = 0;
const fail = (msg) => { failed++; console.log('FAIL  ' + msg); };
const row = (page, name) => page.locator(`#list [data-channel-id="${name}"]`);
const settle = (page) => page.waitForTimeout(450);
const state = (page) => page.evaluate('window.__state()');
try {
  for (const s of SIZES) {
    for (const theme of THEMES) {
      const ctx = await browser.newContext({ viewport: { width: s.width, height: s.height }, deviceScaleFactor: s.dsf });
      for (const sc of SCENES) {
        const page = await ctx.newPage();
        page.on('pageerror', e => console.log('PAGEERROR', e.message));
        await page.goto(`http://127.0.0.1:${port}/harness/app-shapes.html?${sc.q}&theme=${theme}${broken ? '&broken=1' : ''}`, { waitUntil: 'commit', timeout: 180000 });
        await page.waitForFunction('window.__ready === true', null, { timeout: 180000 });
        await page.evaluate(() => Promise.race([document.fonts.ready, new Promise(r => setTimeout(r, 4000))]));
        await page.waitForTimeout(900);
        if (sc.beside) { await row(page, 'general').click(); await settle(page); }
        const r = await page.evaluate(measure);
        const name = `${sc.id}-${theme}__${s.id}${broken ? '-BROKEN' : ''}`;
        await page.screenshot({ path: path.join(out, `${name}.png`) });
        const wantOk = r.pane3 === sc.pane3 && (r.pane4 ?? '') === sc.pane4
          && (sc.pane3 !== 'app' || !!r.frame)
          && (sc.pane4 !== 'chat' || r.besideChat)
          && (sc.id !== 'full' || Math.abs(r.chatW - (r.rightOfList - 18)) <= 4) // the full app runs to the window edge
          && (sc.pane4 !== 'app' || (r.frame && r.frame.inPanel))
          && ((sc.pane4 === 'app' || sc.pane4 === 'chat') === r.inertUnder); // what the app/chat covers is out of reach
        const ok = r.probs.length === 0 && wantOk;
        const info = `pane3=${r.pane3} pane4=${r.pane4 || 'none'} panelW=${r.panelW} chatW=${r.chatW} frame=${r.frame ? r.frame.w + 'x' + r.frame.h + ' r' + r.frame.bl : '-'}`;
        if (!ok) fail(`${name}  ${info}${r.probs.length ? '\n      ' + r.probs.slice(0, 8).join('\n      ') : ''}`);
        else console.log(`PASS  ${name}  ${info}`);

        // Behaviour, once per size + theme, on the plain scene, with real mouse clicks.
        if (sc.id === 'none' && !broken) {
          const t = async (what, cond) => { if (!cond) fail(`${name} behaviour: ${what} ${JSON.stringify(await state(page))}`); };
          await row(page, 'app-board').click(); await page.waitForTimeout(900);
          let st = await state(page);
          let m = await page.evaluate(measure);
          await t('a click did not open Board Night in the chat pane', m.state.stage && m.pane3 === 'app' && m.pane4 === 'members');
          await t('the open app row shows no "Open" mark', await row(page, 'app-board').locator('.mapp-row-open').count() === 1);
          await row(page, 'general').click(); await settle(page);
          m = await page.evaluate(measure);
          await t('single click on #general did not put its chat beside the app', m.pane3 === 'app' && m.pane4 === 'chat' && m.besideChat);
          await page.getByRole('button', { name: 'Close this chat' }).click(); await settle(page);
          m = await page.evaluate(measure);
          await t('Close this chat did not give the panel back', m.pane3 === 'app' && m.pane4 === 'members');
          await row(page, 'app-board').click(); await settle(page);
          await t('a click on the open app did not close it', (await state(page)).stage === null);
          // a reflexive double-click opens (and leaves it open); then a click closes
          await row(page, 'app-board').dblclick(); await page.waitForTimeout(900);
          await t('a double-click did not leave the app open', (await state(page)).stage !== null);
          await row(page, 'app-board').click(); await settle(page);
          await t('a click after the double-click did not close it', (await state(page)).stage === null);
          // full app; a double-click on a channel keeps the app open and puts that chat beside it
          await row(page, 'app-cal').click(); await page.waitForTimeout(900);
          m = await page.evaluate(measure);
          await t('Calendar (full) did not take the panel room', m.pane3 === 'app' && m.pane4 === '');
          await row(page, 'memes').dblclick(); await settle(page);
          m = await page.evaluate(measure);
          await t('a double-click on #memes closed the app or did not put #memes beside it', m.state.stage !== null && m.state.active === 'memes' && m.pane3 === 'app' && m.pane4 === 'chat');
          await row(page, 'app-cal').click(); await settle(page);
          m = await page.evaluate(measure);
          await t('closing Calendar did not leave #memes on its own', m.state.stage === null && m.state.active === 'memes' && m.pane3 === 'chat');
          // panel app, then opening another closes it; the header X closes
          await row(page, 'app-sound').click(); await page.waitForTimeout(900);
          m = await page.evaluate(measure);
          await t('Soundboard (panel) not in the right panel', m.pane3 === 'chat' && m.pane4 === 'app');
          await row(page, 'general').click(); await settle(page);
          m = await page.evaluate(measure);
          await t('a channel click beside a panel app moved things', m.pane3 === 'chat' && m.pane4 === 'app' && m.state.active === 'general');
          await row(page, 'app-board').click(); await page.waitForTimeout(900);
          st = await state(page);
          await t('opening Board Night did not close Soundboard', st.stage && st.stage.includes('0b'));
          await page.getByRole('button', { name: 'Close Board Night' }).click(); await settle(page);
          await t('the header X did not close the app', (await state(page)).stage === null);
          // keyboard: Enter on the row opens, Enter again closes
          await row(page, 'app-board').focus(); await page.keyboard.press('Enter'); await page.waitForTimeout(700);
          await t('Enter did not open the app', (await state(page)).stage !== null);
          await page.keyboard.press('Enter'); await settle(page);
          await t('Enter did not close the app', (await state(page)).stage === null);
          console.log(`      behaviour ${name} done`);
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
