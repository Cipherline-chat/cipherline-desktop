// Shots + measurements for harness/banner-fade-main.tsx. env: BASE (default http://127.0.0.1:5461), OUT (dir)
import { chromium, exe } from './reaction-center-measure.mjs';
import { mkdirSync, writeFileSync } from 'node:fs';
const BASE = process.env.BASE ?? 'http://127.0.0.1:5461';
const OUT = process.env.OUT ?? './banner-fade-shots';
mkdirSync(OUT, { recursive: true });
const SIZES = [['min', 1000, 720, 1], ['laptop', 1366, 768, 1], ['large', 1920, 1080, 1], ['hidpi', 1708, 960, 1.5]];
const FADES = (process.env.FADES ?? 'new,old,none').split(',');
const browser = await chromium.launch({ executablePath: exe, args: ['--no-sandbox'] });
const report = [];
for (const [label, w, h, dpr] of SIZES) {
    const ctx = await browser.newContext({ viewport: { width: w, height: h }, deviceScaleFactor: dpr });
    const page = await ctx.newPage();
    for (const theme of ['dark', 'light']) for (const img of ['bright', 'dark']) for (const fade of FADES) {
        await page.goto(`${BASE}/harness/banner-fade.html?theme=${theme}&img=${img}&fade=${fade}`, { waitUntil: 'domcontentloaded', timeout: 120000 });
        await page.waitForFunction(() => window.__ready === true, null, { timeout: 120000 });
        await page.waitForFunction(() => { const i = document.querySelector('[data-testid="server-banner"] img'); return i && i.complete && i.naturalWidth > 0; }, null, { timeout: 15000 });
        const m = await page.evaluate(() => {
            const r = (s) => { const e = document.querySelector(s); if (!e) return null; const b = e.getBoundingClientRect(); return { x: b.x, y: b.y, w: b.width, h: b.height, bottom: b.bottom, right: b.right }; };
            const pane = r('#pane-left'), banner = r('[data-testid="server-banner"]'), fadeEl = r('[data-testid="server-banner"]'), row = r('[data-testid="server-title-row"]');
            const fe = document.querySelector('[data-testid="server-banner"]');
            const off = [...document.querySelectorAll('#pane-left *')].filter(e => { const b = e.getBoundingClientRect(); return b.width > 0 && (b.right > pane.right + 0.5 || b.x < pane.x - 0.5); }).map(e => e.tagName + '.' + (e.className?.toString().slice(0, 40) ?? '') + ' ' + (e.getAttribute('data-testid') ?? ''));
            return { pane, banner, fade: fadeEl, row, fadeVisible: fe ? getComputedStyle(fe).maskImage !== 'none' : false, mask: fe ? getComputedStyle(fe).maskImage.slice(0, 60) : '', hScroll: document.documentElement.scrollWidth > innerWidth, offPane: off.slice(0, 5) };
        });
        report.push({ label, w, h, dpr, theme, img, fade, bannerH: Math.round(m.banner.h), fadeH: m.fadeVisible ? Math.round(m.fade.h * 0.3) : 0, mask: m.mask, fadeInsideBanner: !m.fadeVisible || (m.fade.y >= m.banner.y - 0.5 && m.fade.bottom <= m.banner.bottom + 0.5), rowGap: Math.round(m.row.y - m.banner.bottom), hScroll: m.hScroll, offPane: m.offPane });
        const clipH = Math.min(h - 6, m.row.bottom + 140);
        await page.screenshot({ path: `${OUT}/${label}-${theme}-${img}-${fade}.png`, clip: { x: m.pane.x, y: m.pane.y, width: m.pane.w, height: clipH - m.pane.y } });
    }
    await ctx.close();
}
await browser.close();
writeFileSync(`${OUT}/report.json`, JSON.stringify(report, null, 1));
for (const r of report) console.log(`${r.label.padEnd(6)} ${r.theme.padEnd(5)} ${r.img.padEnd(6)} ${r.fade.padEnd(4)} banner ${r.bannerH}px fade ${r.fadeH}px (${r.bannerH ? Math.round(100 * r.fadeH / r.bannerH) : 0}%) inside=${r.fadeInsideBanner} gap=${r.rowGap} hScroll=${r.hScroll} off=${r.offPane.length}`);
