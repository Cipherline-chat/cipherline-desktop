// Insights (activity heatmap) QA: screenshots + layout checks of the REAL Server Settings dock, every size x theme.
//   npx vite --config harness/insights-heatmap.vite.config.ts            (serves :5397)
//   flock /tmp/claude-1001/chrome.lock node harness/insights-heatmap-shots.mjs [scene ...]
//   env: OUT=<dir> SIZES=1000x720,... THEMES=dark,light KEEP=all
// Every scene is checked at every size and theme (findings must be 0); the PNGs written are every size x theme of `ready`,
// plus the other states at 1366x768 in both themes (KEEP=all writes everything).
import { createRequire } from 'node:module';
import { mkdirSync } from 'node:fs';
const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PW_CORE ?? '/home/antigravity/Cipherline/node_modules/playwright-core');
const exe = process.env.PW_CHROMIUM_EXE ?? '/home/antigravity/.cache/ms-playwright/chromium_headless_shell-1243/chrome-headless-shell-linux64/chrome-headless-shell';
const BASE = process.env.BASE ?? 'http://127.0.0.1:5397/harness/insights-heatmap.html';
const OUT = process.env.OUT ?? '/tmp/claude-1001/shots-insights-heatmap';
mkdirSync(OUT, { recursive: true });
const SIZES = (process.env.SIZES ?? '1000x720,1366x768,1920x1080,1280x800@2').split(',').map(x => {
    const [wh, dsf] = x.split('@'); const [w, h] = wh.split('x').map(Number); return { w, h, dsf: Number(dsf ?? 1) };
});
const THEMES = (process.env.THEMES ?? 'dark,light').split(',');
const only = process.argv.slice(2);
const keep = (id, tag) => process.env.KEEP === 'all' || id === 'ready' || /__1366x768$/.test(tag);
const settle = (p, ms = 500) => p.waitForTimeout(ms);
const seg = (p, re) => p.locator('.seg button').filter({ hasText: re }).first();

const SCENES = [
    ['ready', 's=ready', async () => {}],
    ['ready-hover', 's=ready', async p => { await p.locator('[data-testid=ihm-cell-4-21]').hover(); await settle(p, 250); }],
    ['ready-kbd', 's=ready', async p => {
        await p.locator('[data-testid=ihm-cell-0-0]').focus(); await p.keyboard.press('ArrowDown'); await p.keyboard.press('End'); await settle(p, 200);
    }],
    ['joins', 's=ready', async p => { await seg(p, /^New members$/).click(); await settle(p, 400); }],
    ['channel', 's=ready', async p => {
        await p.locator('button[aria-label="Channel"]').click(); await settle(p, 250);
        await p.locator('[role=option]').filter({ hasText: '# general' }).first().click(); await settle(p, 900);
    }],
    ['range-7', 's=ready', async p => { await seg(p, /^7 days$/).click(); await settle(p, 700); }],
    ['small', 's=small', async () => {}],
    ['empty', 's=empty', async () => {}],
    ['error', 's=error', async () => {}],
    ['loading', 's=loading', async () => {}],
    ['tzbad', 's=tzbad', async () => {}],
];

const FIND = () => {
    const out = [];
    const vw = innerWidth, vh = innerHeight;
    if (document.documentElement.scrollWidth > vw + 1) out.push(['page-h-scroll', document.documentElement.scrollWidth, vw]);
    const root = document.querySelector('[data-testid=insights-heatmap]');
    if (!root) return [['no-root']];
    const rb = root.getBoundingClientRect();
    if (root.scrollWidth > root.clientWidth + 1) out.push(['panel-h-overflow', root.scrollWidth, root.clientWidth]);
    for (const el of root.querySelectorAll('*')) {
        const cs = getComputedStyle(el);
        if (cs.display === 'none' || cs.visibility === 'hidden') continue;
        const b = el.getBoundingClientRect();
        if (b.width === 0 || b.height === 0) continue;
        const name = el.tagName.toLowerCase() + (typeof el.className === 'string' && el.className ? '.' + el.className.split(/\s+/).slice(0, 2).join('.') : '') + ' "' + (el.textContent || '').trim().slice(0, 30) + '"';
        if (b.right > rb.right + 1.5 || b.left < rb.left - 1.5) out.push(['outside-panel-x', name, Math.round(b.left), Math.round(b.right), Math.round(rb.left), Math.round(rb.right)]);
        const ell = cs.textOverflow === 'ellipsis';
        if (el.scrollWidth > el.clientWidth + 2 && el.clientWidth > 0 && el.children.length === 0 && (el.textContent || '').trim() && !ell && cs.overflowX !== 'auto'
            && !el.classList.contains('ihm-hour')) out.push(['text-clipped-x', name, el.scrollWidth, el.clientWidth]);
    }
    const cells = [...root.querySelectorAll('.ihm-cell')];
    if (cells.length && cells.length !== 168) out.push(['cell-count', cells.length]);
    if (cells.length) {
        const w = cells[0].getBoundingClientRect().width;
        if (w < 14) out.push(['cells-too-small', Math.round(w)]);
    }
    const tip = document.querySelector('[data-testid=ihm-tip]');
    if (tip) { const t = tip.getBoundingClientRect(); if (t.left < rb.left - 1 || t.right > rb.right + 1 || t.top < 0 || t.bottom > vh) out.push(['tip-outside', Math.round(t.left), Math.round(t.right), Math.round(t.top)]); }
    // Axis labels must not collide with each other.
    const labels = [...root.querySelectorAll('.ihm-axis .ihm-hour')].filter(l => (l.textContent || '').trim()).map(l => { const r = document.createRange(); r.selectNodeContents(l); return r.getBoundingClientRect(); });
    for (let i = 1; i < labels.length; i++) if (labels[i].left < labels[i - 1].right + 2) out.push(['axis-label-collision', i]);
    return out;
};

const browser = await chromium.launch({ executablePath: exe, args: ['--no-sandbox'] });
let findings = 0, shots = 0;
const written = [];
for (const size of SIZES) for (const theme of THEMES) {
    const ctx = await browser.newContext({ viewport: { width: size.w, height: size.h }, deviceScaleFactor: size.dsf, reducedMotion: 'reduce', timezoneId: process.env.TZID ?? 'America/Chicago', locale: 'en-US' });
    for (const [id, query, act] of SCENES) {
        if (only.length && !only.includes(id)) continue;
        const page = await ctx.newPage();
        const errs = [];
        page.on('pageerror', e => errs.push(String(e)));
        await page.goto(`${BASE}?${query}&theme=${theme}`, { waitUntil: 'networkidle' }).catch(() => {});
        await page.waitForSelector('[data-testid=insights-heatmap]', { timeout: 10_000 }).catch(() => errs.push('no panel'));
        await settle(page, id === 'loading' ? 400 : 900);
        await act(page);
        const f = [...errs.map(e => ['pageerror', e]), ...(await page.evaluate(FIND))];
        const tag = `${theme}__${size.w}x${size.h}${size.dsf > 1 ? '@' + size.dsf : ''}`;
        if (f.length) { findings += f.length; console.log('FINDINGS', id, tag, JSON.stringify(f).slice(0, 600)); }
        if (keep(id, tag)) {
            const file = `${OUT}/${id}__${tag}.png`;
            await page.screenshot({ path: file });
            written.push(file); shots++;
        }
        await page.close();
    }
    await ctx.close();
}
await browser.close();
console.log(`shots ${shots}, findings ${findings}`);
console.log(written.join('\n'));
process.exit(findings ? 1 : 0);
