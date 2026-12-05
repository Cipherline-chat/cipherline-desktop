// Live raid view: screenshots + layout checks of the REAL RaidView with a simulated raid, one browser, every size x theme.
//   npx vite --config harness/raid-view.vite.config.ts            (serves :5379)
//   OUT=<dir> SIZES=1000x720,... THEMES=dark,light node harness/raid-view-shots.mjs [scene ...]
// Every scene is checked at every size and theme (layout findings must be 0); only PNGs matching KEEP are written.
// BROKEN=1 injects a deliberately overflowing element to prove the checker finds it (positive control).
import { createRequire } from 'node:module';
import { mkdirSync } from 'node:fs';
const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PW_CORE ?? '/home/antigravity/Cipherline/node_modules/playwright-core');
const exe = process.env.PW_CHROMIUM_EXE ?? '/home/antigravity/.cache/ms-playwright/chromium_headless_shell-1243/chrome-headless-shell-linux64/chrome-headless-shell';
const BASE = process.env.BASE ?? 'http://127.0.0.1:5379/harness/raid-view.html';
const OUT = process.env.OUT ?? '/tmp/raid-view';
mkdirSync(OUT, { recursive: true });
const SIZES = (process.env.SIZES ?? '1000x720,1366x768,1920x1080,1280x800@2').split(',').map(x => {
    const [wh, dsf] = x.split('@'); const [w, h] = wh.split('x').map(Number); return { w, h, dsf: Number(dsf ?? 1) };
});
const THEMES = (process.env.THEMES ?? 'dark,light').split(',');
const only = process.argv.slice(2);

const KEEP_DEFAULT = {
    raid: /./,
    'raid-card': /^(dark|light)__(1366x768|1920x1080)$/,
    'raid-ban': /^dark__(1366x768|1000x720)$/,
    'raid-wave': /^dark__1920x1080$/,
    'raid-cleanup-tab': /^(dark|light)__1000x720$/,
    'raid-posting-tab': /^dark__1000x720$/,
    'raid-voice-tab': /^dark__1000x720$/,
    calm: /^dark__1366x768$/,
    limited: /^dark__1366x768$/,
};
const keep = (id, tag) => process.env.KEEP === 'all' || (KEEP_DEFAULT[id] && KEEP_DEFAULT[id].test(tag));
const tabsMode = (p) => p.evaluate(() => document.querySelector('.rv')?.getAttribute('data-layout') === 'tabs');
const tab = async (p, re) => { if (await tabsMode(p)) { await p.locator('.rv-tab').filter({ hasText: re }).first().click(); await p.waitForTimeout(300); } };

const SCENES = [
    ['raid', 's=raid', async () => {}],
    ['raid-card', 's=raid', async p => { await p.locator('[data-testid="rv-join-row"] .rv-name').first().click(); await p.waitForTimeout(500); }],
    ['raid-ban', 's=raid', async (p, report) => {
        await p.keyboard.press('s'); await p.waitForTimeout(200);
        await p.keyboard.press('b'); await p.waitForTimeout(500);
        if (!(await p.locator('[data-testid="rv-dlg-ban"]').count())) report(['ban-dialog-missing']);
    }],
    ['raid-wave', 's=raid', async (p, report) => {
        const box = await p.locator('[data-testid="rv-joins-chart"] svg').boundingBox();
        await p.mouse.move(box.x + box.width * 0.6, box.y + box.height / 2);
        await p.mouse.down(); await p.mouse.move(box.x + box.width * 0.98, box.y + box.height / 2, { steps: 6 }); await p.mouse.up();
        await p.waitForTimeout(500);
        if (!(await p.locator('[data-testid="rv-dlg-wave"]').count())) report(['wave-dialog-missing']);
    }],
    ['raid-cleanup-tab', 's=raid', async p => {
        await tab(p, /Clean-up/);
        await p.locator('[data-testid="rv-phrase-input"]').fill('discord-gift.example');
        await p.waitForTimeout(300);
    }],
    ['raid-posting-tab', 's=raid', async p => { await tab(p, /posting/); }],
    ['raid-voice-tab', 's=raid', async p => { await tab(p, /voice/); }],
    ['calm', 's=calm', async () => {}],
    ['limited', 's=limited', async () => {}],
    // Functional: the real keyboard map, against the real DOM.
    ['keys', 's=raid', async (p, report) => {
        await p.keyboard.press('s'); await p.waitForTimeout(200);
        const n = await p.locator('[data-testid="rv-selection-bar"]').textContent().catch(() => '');
        if (!/accounts selected/.test(n ?? '')) report(['s-did-not-select', n]);
        await p.keyboard.press('Escape'); await p.waitForTimeout(150);
        if (await p.locator('[data-testid="rv-selection-bar"]').count()) report(['esc-did-not-clear']);
        await p.keyboard.press('f'); await p.waitForTimeout(150);
        if (!/Frozen/.test(await p.locator('.rv-bub-head button').textContent() ?? '')) report(['f-did-not-freeze']);
        await p.keyboard.press('Escape'); await p.waitForTimeout(150);
        if (!(await p.evaluate(() => window.__closed))) report(['esc-did-not-close']);
    }],
];

const FIND = (broken) => {
    const out = [];
    const root = document.querySelector('.rv');
    if (!root) return [['no-raid-view']];
    if (broken) { const d = document.createElement('div'); d.textContent = 'x'.repeat(400); d.style.cssText = 'white-space:nowrap;width:120px;overflow:hidden'; root.querySelector('.rv-panel')?.appendChild(d); }
    const vw = innerWidth, vh = innerHeight;
    const rb = root.getBoundingClientRect();
    if (rb.right > vw + 1 || rb.bottom > vh + 1) out.push(['view-exceeds-viewport', Math.round(rb.right), Math.round(rb.bottom)]);
    if (document.documentElement.scrollWidth > vw + 1) out.push(['page-h-scroll', document.documentElement.scrollWidth, vw]);
    const portals = [...document.querySelectorAll('[role=menu],[role=dialog]')];
    for (const r of [root, ...portals]) for (const el of r.querySelectorAll('*')) {
        const cs = getComputedStyle(el);
        if (cs.display === 'none' || cs.visibility === 'hidden') continue;
        const b = el.getBoundingClientRect();
        if (b.width === 0 || b.height === 0) continue;
        const inScroller = el.closest('.rv-col,.rv-feed-list,.rv-dlg-list,.rv-tabs');
        const name = el.tagName.toLowerCase() + (typeof el.className === 'string' && el.className ? '.' + el.className.split(/\s+/).slice(0, 2).join('.') : '') + ' "' + (el.textContent || '').trim().slice(0, 36) + '"';
        if (!inScroller && (b.right > vw + 1 || b.left < -1)) out.push(['offscreen-x', name, Math.round(b.left), Math.round(b.right)]);
        const ell = cs.textOverflow === 'ellipsis';
        if (el.scrollWidth > el.clientWidth + 2 && el.clientWidth > 0 && el.children.length === 0 && (el.textContent || '').trim() && !ell && cs.overflowX !== 'auto' && cs.overflowX !== 'scroll' && el.tagName !== 'CANVAS') out.push(['text-clipped-x', name, el.scrollWidth, el.clientWidth]);
        if ((cs.overflowX === 'auto' || cs.overflowX === 'scroll') && el.scrollWidth > el.clientWidth + 2 && el.clientWidth > 100 && !el.classList.contains('rv-tabs')) out.push(['h-scroll', name, el.scrollWidth, el.clientWidth]);
        if ((el.tagName === 'BUTTON' || /rv-badge/.test(String(el.className))) && el.scrollWidth > el.clientWidth + 2 && !ell) out.push(['control-text-spill', name, el.scrollWidth, el.clientWidth]);
    }
    // overlapping siblings in the header and the selection bar
    for (const sel of ['.rv-head > *', '.rv-head-actions > *', '.rv-bar > *', '.rv-nums > *']) {
        const items = [...document.querySelectorAll(sel)].filter(e => e.getBoundingClientRect().width);
        for (let i = 1; i < items.length; i++) { const a = items[i - 1].getBoundingClientRect(), c = items[i].getBoundingClientRect(); if (c.left < a.right - 1 && Math.abs(a.top - c.top) < 4) out.push(['overlap', sel, items[i - 1].textContent?.slice(0, 20), items[i].textContent?.slice(0, 20)]); }
    }
    return out;
};

const browser = await chromium.launch({ executablePath: exe, args: ['--no-sandbox'] });
let total = 0, findings = 0;
for (const size of SIZES) for (const theme of THEMES) {
    const ctx = await browser.newContext({ viewport: { width: size.w, height: size.h }, deviceScaleFactor: size.dsf, reducedMotion: 'reduce' });
    for (const [id, query, act] of SCENES) {
        if (only.length && !only.some(o => id === o || (o.endsWith('*') && id.startsWith(o.slice(0, -1))))) continue;
        const page = await ctx.newPage();
        page.setDefaultTimeout(12000);
        const errs = [];
        page.on('pageerror', e => errs.push(e.message));
        const extra = [];
        try {
            await page.goto(`${BASE}?${query}&theme=${theme}`, { timeout: 90000 });
            await page.waitForSelector('.rv', { timeout: 20000 });
            await page.waitForFunction(() => window.__ready === true, null, { timeout: 20000 });
            await page.evaluate(() => document.fonts.ready);
            await page.waitForTimeout(1400);
            await act(page, f => extra.push(f));
            await page.mouse.move(2, 2);
            await page.waitForTimeout(300);
            const f = [...(await page.evaluate(FIND, process.env.BROKEN === '1')), ...extra];
            const tag = `${theme}__${size.w}x${size.h}${size.dsf > 1 ? '@' + size.dsf + 'x' : ''}`;
            if (keep(id, tag)) await page.screenshot({ path: `${OUT}/${id}__${tag}.png`, timeout: 40000 });
            total++;
            const uniq = [...new Map(f.map(x => [x.join('|'), x])).values()].slice(0, 8);
            findings += uniq.length + errs.length;
            console.log(`${uniq.length || errs.length ? 'FIND' : 'ok  '} ${id} ${theme} ${size.w}x${size.h}${size.dsf > 1 ? '@' + size.dsf : ''}`, uniq.length ? JSON.stringify(uniq) : '', errs.length ? 'PAGEERR ' + errs[0] : '');
        } catch (e) {
            findings++;
            console.log(`FAIL ${id} ${theme} ${size.w}x${size.h}: ${String(e.message).split('\n')[0]}`, errs.length ? 'PAGEERR ' + errs[0] : '');
        }
        await page.close();
    }
    await ctx.close();
}
await browser.close();
console.log(`scenes checked ${total}, layout/functional findings ${findings} -> ${OUT}`);
