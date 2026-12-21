// Discover rail + Home panel, the REAL app (launch.sh, signed in by step-login/step-firstrun). For each theme x size:
//   home       Home open (no right panel there, by design)
//   discover   Discover clicked FROM Home: the Friends activity panel must stand beside it (owner 2026-12-12)
//   friends    the Friends page, for comparison
// and, with HOST=next, the Cipherline Next title bar (the host's own caption buttons, top right, as shim/electron-api.js
// draws them on Windows) in place of the Linux-drawn window controls.
// Checks written to $S/<tag>/findings.json: no horizontal page scroll, every pane inside the window, the content row
// filled edge to edge (no blank strip), Discover directly below the + tile, the rail pill on Discover, pane 4 present
// with the friends activity. BREAK=1 hides pane 4 so the blank-strip check must fire.
//   S=<scratch> TAG=after THEMES=dark,light SIZES=1000x720,1366x768 node pw.mjs 9352 $PWD/discover-rail/step-shots.mjs
import fs from 'node:fs';
const S = process.env.S;
const TAG = process.env.TAG ?? 'after';
const THEMES = (process.env.THEMES ?? 'dark,light').split(',');
const SIZES = (process.env.SIZES ?? '1000x720,1366x768,1920x1080').split(',').map((s) => s.split('x').map(Number));
const SCALE = Number(process.env.SCALE ?? 1);
const HOST = process.env.HOST ?? 'electron';
const BREAK = process.env.BREAK === '1';
export default async (page, { ctx }) => {
  const out = `${S}/${TAG}`;
  fs.mkdirSync(out, { recursive: true });
  const findings = [];
  const cdp = await ctx.newCDPSession(page);
  const rail = (title) => page.locator(`[title="${title}"]:visible`).first();
  const settle = (ms = 1400) => page.waitForTimeout(ms);
  if (HOST === 'next') {
    await page.evaluate(() => {
      if (document.getElementById('cl-next-caption')) return;
      const st = document.createElement('style');
      st.textContent = `#cl-next-caption{position:fixed;top:0;right:0;height:34px;display:flex;z-index:2147483647;background:var(--cl-cap-bg,#0B0F1E)}
        #cl-next-caption span{width:46px;height:34px;display:flex;align-items:center;justify-content:center;color:var(--cl-cap-fg,#F4F7FF);font:12px system-ui}
        .drag-region > .ml-auto.no-drag{display:none!important}`;
      document.head.appendChild(st);
      const bar = document.createElement('div');
      bar.id = 'cl-next-caption';
      for (const g of ['–', '□', '✕']) { const s = document.createElement('span'); s.textContent = g; bar.appendChild(s); }
      document.body.appendChild(bar);
    });
  }
  for (const theme of THEMES) {
    await page.evaluate(async (t) => { const m = await import('/src/theme/engine.ts'); await m.setThemePreference(t); }, theme);
    for (const [w, h] of SIZES) {
      await cdp.send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: SCALE, mobile: false });
      await settle(800);
      const tag = `${theme}-${w}x${h}${SCALE !== 1 ? `@${SCALE}` : ''}${HOST === 'next' ? '-next' : ''}`;
      // Home.
      await page.locator('.app-rail').first().locator('button, [role="button"], div').first().click({ force: true }).catch(() => {});
      await page.keyboard.press('Escape').catch(() => {});
      await page.getByText(/^Good (morning|afternoon|evening)/).first().waitFor({ timeout: 8000 }).catch(() => {});
      await settle();
      await page.screenshot({ path: `${out}/${tag}-1-home.png` });
      // Discover, clicked from Home.
      const d = rail('Discover servers');
      await d.scrollIntoViewIfNeeded().catch(() => {});
      await d.click();
      await settle(2600);
      if (BREAK) await page.evaluate(() => { for (const e of document.querySelectorAll('.app-pane4')) e.style.display = 'none'; });
      await page.screenshot({ path: `${out}/${tag}-2-discover-from-home.png` });
      const m = await page.evaluate(() => {
        const r = (el) => { if (!el) return null; const b = el.getBoundingClientRect(); return { l: b.left, t: b.top, r: b.right, b: b.bottom, w: b.width, h: b.height }; };
        const row = document.querySelector('.app-contentrow');
        const kids = row ? [...row.children].filter((c) => getComputedStyle(c).display !== 'none' && c.getBoundingClientRect().width > 0) : [];
        const pane4 = document.querySelector('.app-pane4');
        const visible4 = pane4 && getComputedStyle(pane4).display !== 'none' && pane4.getBoundingClientRect().width > 0;
        const tiles = [...document.querySelectorAll('[data-testid="rail-scroll"] > *')];
        const plus = tiles.find((t) => (t.getAttribute('title') || t.querySelector('[title]')?.getAttribute('title')) === 'Create or Join Server');
        const disc = tiles.find((t) => (t.getAttribute('title') || t.querySelector('[title]')?.getAttribute('title')) === 'Discover servers');
        const pill = document.querySelector('[data-testid="rail-scroll"] .cl-rail-indicator');
        const bottomDiscover = [...document.querySelectorAll('.app-rail .cl-rail-track:not(.cl-rail-track--scroll) [title="Discover servers"]')].length;
        const offscreen = [...document.querySelectorAll('.app-pane4, .app-pane-solo, .dsc-col, .dsc-card, .app-rail')].filter((e) => {
          const b = e.getBoundingClientRect(); return b.width > 0 && (b.left < -1 || b.right > innerWidth + 1 || b.top < -1);
        }).map((e) => e.className.toString().slice(0, 60));
        return {
          vw: innerWidth, vh: innerHeight, scrollW: document.documentElement.scrollWidth,
          row: r(row), kids: kids.map((k) => ({ cls: k.className.toString().slice(0, 40), ...r(k) })),
          pane4: visible4 ? r(pane4) : null,
          pane4Text: visible4 ? pane4.innerText.slice(0, 200) : '',
          plus: r(plus), disc: r(disc), pill: r(pill), pillOpacity: pill ? getComputedStyle(pill).opacity : null,
          bottomDiscover, offscreen,
        };
      });
      const f = (ok, what) => { if (!ok) findings.push(`${tag}: ${what}`); };
      f(m.scrollW <= m.vw, `horizontal page scroll ${m.scrollW} > ${m.vw}`);
      f(m.offscreen.length === 0, `outside the window: ${m.offscreen.join(', ')}`);
      const lastRight = Math.max(...m.kids.map((k) => k.r));
      f(m.row && m.row.r - lastRight < 24, `blank strip at the right: row ends ${m.row?.r}, panes end ${lastRight}`);
      f(!!m.pane4, 'no right-hand panel beside Discover');
      f(m.pane4 && m.pane4.w >= 200, `right panel too narrow (${m.pane4?.w})`);
      f(m.plus && m.disc && m.disc.t >= m.plus.b - 1 && Math.abs(m.disc.l - m.plus.l) < 2, `Discover not directly below + (${JSON.stringify([m.plus, m.disc])})`);
      f(m.bottomDiscover === 0, 'a Discover tile is still in the bottom track');
      f(m.pill && m.disc && Number(m.pillOpacity) > 0.5 && Math.abs((m.pill.t + m.pill.h / 2) - (m.disc.t + m.disc.h / 2)) < 4, `rail pill not on Discover (${JSON.stringify([m.pill, m.pillOpacity])})`);
      fs.writeFileSync(`${out}/${tag}-metrics.json`, JSON.stringify(m, null, 1));
      // Friends, for comparison.
      await rail('Friends').click().catch(() => {});
      await settle();
      await page.screenshot({ path: `${out}/${tag}-3-friends.png` });
    }
  }
  await cdp.send('Emulation.clearDeviceMetricsOverride').catch(() => {});
  fs.writeFileSync(`${out}/findings.json`, JSON.stringify(findings, null, 1));
  return { tag: TAG, findings: findings.length, first: findings.slice(0, 12) };
};
