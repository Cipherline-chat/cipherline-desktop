// (Build 3b ported two scenes: the recipe role picker is labelled "<need> for <recipe>", and Delete moved into the row's More menu.)
// Welcome & roles / Automations QA: screenshots + layout checks of the REAL components, one browser, every size x theme.
//   npx vite --config harness/mod-ux-community.vite.config.ts            (serves :5376)
//   OUT=<dir> LABEL=<sub dir> SIZES=1000x720,... THEMES=dark,light node harness/mod-ux-community-shots.mjs [scene ...]
// Every scene is checked at every size and theme (layout findings must be 0); only the PNGs matching KEEP are written. KEEP=all writes everything.
import { createRequire } from 'node:module';
import { mkdirSync } from 'node:fs';
const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PW_CORE ?? '/home/antigravity/Cipherline/node_modules/playwright-core');
const exe = process.env.PW_CHROMIUM_EXE ?? '/home/antigravity/.cache/ms-playwright/chromium_headless_shell-1243/chrome-headless-shell-linux64/chrome-headless-shell';
const BASE = process.env.BASE ?? 'http://127.0.0.1:5376/harness/mod-ux-community.html';
const OUT = (process.env.OUT ?? '/tmp/mod-ux-community') + '/' + (process.env.LABEL ?? 'mod-ux-build2');
mkdirSync(OUT, { recursive: true });
const SIZES = (process.env.SIZES ?? '1000x720,1366x768,1920x1080,1280x800@2').split(',').map(x => {
    const [wh, dsf] = x.split('@'); const [w, h] = wh.split('x').map(Number); return { w, h, dsf: Number(dsf ?? 1) };
});
const THEMES = (process.env.THEMES ?? 'dark,light').split(',');
const only = process.argv.slice(2);

const KEEP_DEFAULT = {
    'automations': /^(dark__1366x768|light__1000x720)$/,
    'automations-yours': /^(dark__1366x768|light__1920x1080)$/,
    'automations-activity': /^dark__1000x720$/,
    'welcome': /^(dark__1366x768|light__1920x1080)$/,
    'welcome-limited': /^dark__1000x720$/,
};
const keep = (id, tag) => process.env.KEEP === 'all' || (KEEP_DEFAULT[id] && KEEP_DEFAULT[id].test(tag));

const btn = (p, re, scope = 'body') => p.locator(`${scope} button`).filter({ hasText: re }).first();
const tab = (p, re) => p.locator('.seg button').filter({ hasText: re }).first();
const http = p => p.evaluate(() => window.__http);

const SCENES = [
    ['automations', 'd=automations&s=recipes', async () => {}, '.mcm'],
    ['automations-check', 'd=automations&s=recipes', async p => { await btn(p, /Check first/, '[data-testid=mcm-recipe-warn_timeout]').click(); await p.waitForTimeout(500); }, '.mcm'],
    ['automations-rolepick', 'd=automations&s=recipes', async p => { await p.locator('[data-testid=mcm-recipe-timed_role] button[aria-label^="Role to give for"]').click(); await p.waitForTimeout(400); }, '.mcm'],
    ['automations-yours', 'd=automations&s=yours', async p => { await tab(p, /^Yours$/).click(); await p.waitForTimeout(400); }, '.mcm'],
    ['automations-yours-long', 'd=automations&s=long', async p => { await tab(p, /^Yours$/).click(); await p.waitForTimeout(400); }, '.mcm'],
    ['automations-activity', 'd=automations&s=yours', async p => { await tab(p, /^Activity$/).click(); await p.waitForTimeout(600); }, '.mcm'],
    ['automations-activity-more', 'd=automations&s=more', async p => { await tab(p, /^Activity$/).click(); await p.waitForTimeout(600); await btn(p, /Show older activity/).click(); await p.waitForTimeout(500); }, '.mcm'],
    ['automations-empty', 'd=automations&s=empty', async p => { await tab(p, /^Yours$/).click(); await p.waitForTimeout(400); }, '.mcm'],
    ['automations-empty-activity', 'd=automations&s=empty', async p => { await tab(p, /^Activity$/).click(); await p.waitForTimeout(500); }, '.mcm'],
    ['automations-error', 'd=automations&s=error', async () => {}, '.mcm'],
    ['automations-delete', 'd=automations&s=yours', async p => { await tab(p, /^Yours$/).click(); await p.waitForTimeout(300); await p.locator('button[aria-label^="More for "]').first().click(); await p.waitForTimeout(250); await p.locator('[role=menuitem]').filter({ hasText: /^Delete/ }).first().click(); await p.waitForTimeout(500); }, '[role=dialog], .mcm'],
    ['welcome', 'd=welcome&s=default', async () => {}, '.mcm'],
    ['welcome-editor', 'd=welcome&s=default', async p => { await btn(p, /^Change$/).click(); await p.waitForTimeout(400); }, '.mcm'],
    ['welcome-rolepick', 'd=welcome&s=default', async p => { await btn(p, /^Change$/).click(); await p.waitForTimeout(300); await p.locator('button[aria-label^="Starting roles:"]').click(); await p.waitForTimeout(400); }, '.mcm'],
    ['welcome-limited', 'd=welcome&s=limited', async () => {}, '.mcm'],
    ['welcome-pending', 'd=welcome&s=pending', async () => {}, '.mcm'],
    // Functional checks
    ['func-add-recipe', 'd=automations&s=recipes', async (p, report) => {
        await btn(p, /Add as Test only/, '[data-testid=mcm-recipe-report_nudge]').click(); await p.waitForTimeout(600);
        const h = await http(p);
        const c = h.find(([m, u]) => m === 'post' && /\/automations$/.test(u));
        if (!c || !/"mode":"test"/.test(c[2]) || !/"report_filed"/.test(c[2])) report(['add-body', c && c[2]]);
    }, '.mcm'],
    ['func-turn-on', 'd=automations&s=yours', async (p, report) => {
        await tab(p, /^Yours$/).click(); await p.waitForTimeout(400);
        await btn(p, /^Turn on$/).click(); await p.waitForTimeout(600);
        const h = await http(p);
        const c = h.find(([m, u]) => m === 'put' && /\/automations\/[^/]+$/.test(u));
        if (!c || !/"mode":"on"/.test(c[2]) || !/"expected_version":2/.test(c[2])) report(['turn-on-body', c && c[2]]);
    }, '.mcm'],
    ['func-welcome-save', 'd=welcome&s=default', async (p, report) => {
        await p.locator('[data-testid=mcm-welcome-card] button[aria-label^="Welcome and starting roles:"]').click(); await p.waitForTimeout(600);
        const h = await http(p);
        const c = h.find(([m, u]) => m === 'put' && /automation-settings\/welcome$/.test(u));
        if (!c || !/"enabled":false/.test(c[2]) || !/"template_id":"tpl1"/.test(c[2])) report(['welcome-body', c && c[2]]);
    }, '.mcm'],
];

const FIND = rootSel => {
    const out = [];
    const root = document.querySelector(rootSel.split(',')[0].trim()) ?? document.querySelector(rootSel);
    if (!root) return [['no-root', rootSel]];
    const vw = innerWidth, vh = innerHeight;
    if (document.documentElement.scrollWidth > vw + 1) out.push(['page-h-scroll', document.documentElement.scrollWidth, vw]);
    const portals = [...document.querySelectorAll('[role=menu],[role=dialog],[role=listbox]')];
    for (const r of new Set([root, ...portals])) for (const el of r.querySelectorAll('*')) {
        const cs = getComputedStyle(el);
        if (cs.display === 'none' || cs.visibility === 'hidden') continue;
        const b = el.getBoundingClientRect();
        if (b.width === 0 || b.height === 0) continue;
        if (el.closest('.sr-only') || /sr-only/.test(String(el.className))) continue;
        const name = el.tagName.toLowerCase() + (typeof el.className === 'string' && el.className ? '.' + el.className.split(/\s+/).slice(0, 2).join('.') : '') + ' "' + (el.textContent || '').trim().slice(0, 36) + '"';
        if (b.right > vw + 1 || b.left < -1) out.push(['offscreen-x', name, Math.round(b.left), Math.round(b.right)]);
        const ell = cs.textOverflow === 'ellipsis';
        if (el.scrollWidth > el.clientWidth + 2 && el.clientWidth > 0 && el.children.length === 0 && (el.textContent || '').trim() && !ell && cs.overflowX !== 'auto' && cs.overflowX !== 'scroll') out.push(['text-clipped-x', name, el.scrollWidth, el.clientWidth]);
        if ((el.tagName === 'BUTTON') && el.scrollWidth > el.clientWidth + 2 && !ell) out.push(['control-text-spill', name, el.scrollWidth, el.clientWidth]);
    }
    for (const dlg of document.querySelectorAll('.mcard, [role=dialog]')) {
        const b = dlg.getBoundingClientRect();
        if (b.width && (b.bottom > vh + 1 || b.top < -1)) out.push(['dialog-off-viewport', Math.round(b.top), Math.round(b.bottom), vh]);
    }
    return out;
};

const browser = await chromium.launch({ executablePath: exe, args: ['--no-sandbox'] });
let total = 0, findings = 0;
for (const size of SIZES) for (const theme of THEMES) {
    const ctx = await browser.newContext({ viewport: { width: size.w, height: size.h }, deviceScaleFactor: size.dsf, reducedMotion: 'reduce' });
    for (const [id, query, act, rootSel] of SCENES) {
        if (only.length && !only.some(o => id === o || (o.endsWith('*') && id.startsWith(o.slice(0, -1))))) continue;
        const page = await ctx.newPage();
        page.setDefaultTimeout(12000);
        const errs = [];
        page.on('pageerror', e => errs.push(e.message));
        const extra = [];
        try {
            await page.goto(`${BASE}?${query}&theme=${theme}`, { timeout: 90000 });
            await page.waitForSelector(rootSel.split(',')[0].trim(), { timeout: 20000 }).catch(() => {});
            await page.evaluate(() => document.fonts.ready);
            await page.waitForTimeout(1200);
            await act(page, f => extra.push(f));
            await page.mouse.move(2, 2);
            await page.waitForTimeout(300);
            const f = [...(await page.evaluate(FIND, rootSel)), ...extra];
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
