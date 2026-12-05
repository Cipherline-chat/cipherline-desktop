// Mod inbox QA: screenshots + layout checks of the REAL ModInbox, one browser, every size x theme.
//   npx vite --config harness/mod-ux-inbox.vite.config.ts            (serves :5373)
//   OUT=<dir> LABEL=<sub dir> SIZES=1000x720,... THEMES=dark,light node harness/mod-ux-inbox-shots.mjs [scene ...]
// Every scene is checked at every size and theme (layout findings must be 0); only the PNGs matching KEEP are written,
// so the committed set stays small. Set KEEP=all to write everything.
import { createRequire } from 'node:module';
import { mkdirSync } from 'node:fs';
const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PW_CORE ?? '/home/antigravity/Cipherline/node_modules/playwright-core');
const exe = process.env.PW_CHROMIUM_EXE ?? '/home/antigravity/.cache/ms-playwright/chromium_headless_shell-1243/chrome-headless-shell-linux64/chrome-headless-shell';
const BASE = process.env.BASE ?? 'http://127.0.0.1:5373/harness/mod-ux-inbox.html';
const OUT = (process.env.OUT ?? '/tmp/mod-ux-inbox') + '/' + (process.env.LABEL ?? 'mod-ux-build2');
mkdirSync(OUT, { recursive: true });
const SIZES = (process.env.SIZES ?? '1000x720,1366x768,1920x1080,1280x800@2').split(',').map(x => {
    const [wh, dsf] = x.split('@'); const [w, h] = wh.split('x').map(Number); return { w, h, dsf: Number(dsf ?? 1) };
});
const THEMES = (process.env.THEMES ?? 'dark,light').split(',');
const only = process.argv.slice(2);

// name -> which (theme, size) combos get a PNG
const KEEP_DEFAULT = {
    inbox: /^(dark__(1000x720|1366x768|1920x1080|1280x800@2x)|light__(1000x720|1366x768))$/,
    'inbox-report': /^(dark__1366x768|light__1366x768)$/,
    'inbox-join': /^dark__1366x768$/,
    'inbox-empty': /^dark__1366x768$/,
    'inbox-error': /^dark__1366x768$/,
    'inbox-loading': /^dark__1366x768$/,
    'inbox-more': /^dark__1000x720$/,
};
const keep = (id, tag) => process.env.KEEP === 'all' || (KEEP_DEFAULT[id] && KEEP_DEFAULT[id].test(tag));

const row = (p, re) => p.locator('.mi-row').filter({ hasText: new RegExp(re) }).first();
const filterBtn = (p, re) => p.locator('.mi-f').filter({ hasText: new RegExp(re) }).first();

const SCENES = [
    ['inbox', 's=default', async () => {}],
    ['inbox-report', 's=default', async p => { await row(p, 'Spam or unsolicited').click(); await p.waitForTimeout(700); }],
    ['inbox-join', 's=default', async p => { await row(p, 'waiting to join').click(); await p.waitForTimeout(500); }],
    ['inbox-empty', 's=empty&session=0', async () => {}],
    ['inbox-error', 's=error', async () => {}],
    ['inbox-loading', 's=loading', async () => {}],
    ['inbox-limited', 's=limited', async () => {}],
    ['inbox-long', 's=long', async p => { await row(p, 'Spam or unsolicited').click(); await p.waitForTimeout(700); }],
    ['inbox-more', 's=default', async p => { await row(p, 'Spam or unsolicited').click(); await p.waitForTimeout(600); await p.locator('.mi-bar button[aria-haspopup=menu]').click(); await p.waitForTimeout(400); }],
    ['inbox-done', 's=default', async p => { await filterBtn(p, 'Done').click(); await p.waitForTimeout(700); }],
    ['inbox-filter-safety', 's=default', async p => { await filterBtn(p, 'Safety alerts').click(); await p.waitForTimeout(400); }],
    ['inbox-delete-confirm', 's=default', async p => { await row(p, 'Spam or unsolicited').click(); await p.waitForTimeout(500); await p.locator('.mi-bar button').filter({ hasText: /Delete message/ }).click(); await p.waitForTimeout(500); }],
    // Functional checks: the keyboard map drives the real list.
    ['keys', 's=default', async (p, report) => {
        const selected = () => p.locator('.mi-row.is-selected .mi-row-title').first().textContent();
        const first = await selected();
        await p.keyboard.press('j'); await p.waitForTimeout(150);
        const second = await selected();
        await p.keyboard.press('k'); await p.waitForTimeout(150);
        const back = await selected();
        if (!first || first === second || back !== first) report(['keys-j-k', first, second, back]);
        await row(p, 'Spam or unsolicited').click(); await p.waitForTimeout(400);
        await p.keyboard.press('e'); await p.waitForTimeout(500);
        const http = await p.evaluate(() => window.__http);
        if (!http.some(([m, u, b]) => m === 'patch' && /reports\/r1/.test(u) && /dismissed/.test(String(b)))) report(['keys-e-did-not-dismiss']);
        await p.keyboard.press('Escape'); await p.waitForTimeout(200);
        if (!(await p.evaluate(() => window.__closed))) report(['esc-did-not-close']);
    }],
];

const FIND = () => {
    const out = [];
    const root = document.querySelector('.mi');
    if (!root) return [['no-inbox']];
    const vw = innerWidth, vh = innerHeight;
    const rb = root.getBoundingClientRect();
    if (rb.right > vw + 1 || rb.bottom > vh + 1) out.push(['inbox-exceeds-viewport', Math.round(rb.right), Math.round(rb.bottom)]);
    if (document.documentElement.scrollWidth > vw + 1) out.push(['page-h-scroll', document.documentElement.scrollWidth, vw]);
    const portals = [...document.querySelectorAll('[role=menu],[role=dialog]')];
    for (const r of [root, ...portals]) for (const el of r.querySelectorAll('*')) {
        const cs = getComputedStyle(el);
        if (cs.display === 'none' || cs.visibility === 'hidden') continue;
        const b = el.getBoundingClientRect();
        if (b.width === 0 || b.height === 0) continue;
        const name = el.tagName.toLowerCase() + (typeof el.className === 'string' && el.className ? '.' + el.className.split(/\s+/).slice(0, 2).join('.') : '') + ' "' + (el.textContent || '').trim().slice(0, 36) + '"';
        if (b.right > vw + 1 || b.left < -1) out.push(['offscreen-x', name, Math.round(b.left), Math.round(b.right)]);
        const clips = cs.overflowX !== 'visible';
        const ell = cs.textOverflow === 'ellipsis';
        if (el.scrollWidth > el.clientWidth + 2 && el.clientWidth > 0 && el.children.length === 0 && (el.textContent || '').trim() && !ell && cs.overflowX !== 'auto' && cs.overflowX !== 'scroll') out.push(['text-clipped-x', name, el.scrollWidth, el.clientWidth]);
        if ((cs.overflowX === 'auto' || cs.overflowX === 'scroll') && el.scrollWidth > el.clientWidth + 2 && el.clientWidth > 100) out.push(['h-scroll', name, el.scrollWidth, el.clientWidth]);
        // a button/tag whose text spills out of its own box
        if ((el.tagName === 'BUTTON' || /mi-tag|mi-chip/.test(String(el.className))) && el.scrollWidth > el.clientWidth + 2 && !ell) out.push(['control-text-spill', name, el.scrollWidth, el.clientWidth]);
        void clips;
    }
    // overlapping siblings in the action bar
    const bar = [...document.querySelectorAll('.mi-bar > *')].filter(e => e.getBoundingClientRect().width);
    for (let i = 1; i < bar.length; i++) { const a = bar[i - 1].getBoundingClientRect(), b = bar[i].getBoundingClientRect(); if (b.left < a.right - 1 && Math.abs(a.top - b.top) < 4) out.push(['bar-overlap', bar[i - 1].textContent, bar[i].textContent]); }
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
            await page.waitForSelector('.mi', { timeout: 20000 }).catch(() => {});
            await page.evaluate(() => document.fonts.ready);
            await page.waitForTimeout(1300);
            await act(page, f => extra.push(f));
            await page.mouse.move(2, 2);
            await page.waitForTimeout(300);
            const f = [...(await page.evaluate(FIND)), ...extra];
            const tag = `${theme}__${size.w}x${size.h}${size.dsf > 1 ? '@' + size.dsf + 'x' : ''}`;
            if (keep(id, tag)) await page.screenshot({ path: `${OUT}/${id}__${tag}.png`, timeout: 40000 });
            total++;
            const uniq = [...new Map(f.map(x => [x.join('|'), x])).values()].slice(0, 8);
            findings += uniq.length;
            console.log(`${uniq.length ? 'FIND' : 'ok  '} ${id} ${theme} ${size.w}x${size.h}${size.dsf > 1 ? '@' + size.dsf : ''}`, uniq.length ? JSON.stringify(uniq) : '', errs.length ? 'PAGEERR ' + errs[0] : '');
        } catch (e) {
            findings++;
            console.log(`FAIL ${id} ${theme} ${size.w}x${size.h}: ${String(e.message).split('\n')[0]}`);
        }
        await page.close();
    }
    await ctx.close();
}
await browser.close();
console.log(`scenes checked ${total}, layout/functional findings ${findings} -> ${OUT}`);
