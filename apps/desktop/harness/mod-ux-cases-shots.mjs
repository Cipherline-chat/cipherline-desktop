// Moderate dialog / Ban by ID / Cases tab QA: screenshots + layout checks of the REAL components, one browser, every size x theme.
//   npx vite --config harness/mod-ux-cases.vite.config.ts            (serves :5375)
//   OUT=<dir> LABEL=<sub dir> SIZES=1000x720,... THEMES=dark,light node harness/mod-ux-cases-shots.mjs [scene ...]
// Every scene is checked at every size and theme (layout findings must be 0); only the PNGs matching KEEP are written. KEEP=all writes everything.
import { createRequire } from 'node:module';
import { mkdirSync } from 'node:fs';
const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PW_CORE ?? '/home/antigravity/Cipherline/node_modules/playwright-core');
const exe = process.env.PW_CHROMIUM_EXE ?? '/home/antigravity/.cache/ms-playwright/chromium_headless_shell-1243/chrome-headless-shell-linux64/chrome-headless-shell';
const BASE = process.env.BASE ?? 'http://127.0.0.1:5375/harness/mod-ux-cases.html';
const OUT = (process.env.OUT ?? '/tmp/mod-ux-cases') + '/' + (process.env.LABEL ?? 'mod-ux-build2');
mkdirSync(OUT, { recursive: true });
const SIZES = (process.env.SIZES ?? '1000x720,1366x768,1920x1080,1280x800@2').split(',').map(x => {
    const [wh, dsf] = x.split('@'); const [w, h] = wh.split('x').map(Number); return { w, h, dsf: Number(dsf ?? 1) };
});
const THEMES = (process.env.THEMES ?? 'dark,light').split(',');
const only = process.argv.slice(2);

const KEEP_DEFAULT = {
    'mod-warn-ladder': /^(dark__1366x768|light__1366x768)$/,
    'mod-timeout-recent': /^dark__1366x768$/,
    'mod-ban-already': /^light__1000x720$/,
    'mod-kick-softban': /^dark__1366x768$/,
    'mod-require': /^dark__1000x720$/,
    'mod-history-pending': /^dark__1366x768$/,
    'banbyid-form': /^dark__1366x768$/,
    'banbyid-results': /^light__1366x768$/,
    'banbyid-confirm': /^dark__1366x768$/,
    cases: /^(dark__(1000x720|1920x1080|1280x800@2x)|light__1366x768)$/,
    'cases-filtered': /^dark__1366x768$/,
    'cases-detail': /^(dark__1366x768|light__1000x720)$/,
    'cases-empty': /^dark__1366x768$/,
    'cases-pending': /^dark__1366x768$/,
};
const keep = (id, tag) => process.env.KEEP === 'all' || (KEEP_DEFAULT[id] && KEEP_DEFAULT[id].test(tag));

const btn = (p, re, scope = 'body') => p.locator(`${scope} button`).filter({ hasText: re }).first();
const chip = (p, re) => p.locator('.modd-chip').filter({ hasText: re }).first();
const row = (p, n) => p.locator('[data-testid=mc-row]').filter({ hasText: new RegExp('#' + n + '(?!\\d)') }).first().locator('.mc-rowbtn');
const primary = p => p.locator('.dlg-foot-actions button').last();
const paste = async (p, text) => { await p.locator('.mbi-ids').fill(text); await p.waitForTimeout(250); };
const id = n => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

const SCENES = [
    ['mod-warn-ladder', 'd=moderate&action=warn&s=ladder', async p => { await chip(p, /^Invite/).click().catch(() => {}); await p.waitForTimeout(200); }, '.modd-card'],
    ['mod-warn-reasons', 'd=moderate&action=warn&s=reasons', async () => {}, '.modd-card'],
    ['mod-warn-long', 'd=moderate&action=warn&s=long', async () => {}, '.modd-card'],
    ['mod-timeout-defaults', 'd=moderate&action=timeout&s=defaults', async () => {}, '.modd-card'],
    ['mod-timeout-recent', 'd=moderate&action=timeout&s=recent', async p => { await primary(p).click(); await p.waitForTimeout(500); }, '.modd-card'],
    ['mod-timeout-timedout', 'd=moderate&action=timeout&s=timedout', async p => { await primary(p).click(); await p.waitForTimeout(500); }, '.modd-card'],
    ['mod-ban-already', 'd=moderate&action=ban&s=already', async p => { await primary(p).click(); await p.waitForTimeout(500); }, '.modd-card'],
    ['mod-kick-softban', 'd=moderate&action=kick&s=default', async p => { await p.locator('[aria-label=Clean-up] button').filter({ hasText: /^Last day$/ }).click(); await p.waitForTimeout(300); }, '.modd-card'],
    ['mod-protected', 'd=moderate&action=ban&s=protected', async p => { await primary(p).click(); await p.waitForTimeout(500); }, '.modd-card'],
    ['mod-require', 'd=moderate&action=kick&s=require', async () => {}, '.modd-card'],
    ['mod-history-pending', 'd=moderate&action=ban&s=pending', async () => {}, '.modd-card'],
    ['mod-history-forbidden', 'd=moderate&action=ban&s=forbidden', async () => {}, '.modd-card'],
    ['banbyid-form', 'd=banbyid', async p => { await paste(p, `${id(1)}\n${id(2)}, ${id(3)}\n${id(4)}`); await chip(p, /^30 days$/).click(); await p.waitForTimeout(200); }, '.modd-card'],
    ['banbyid-invalid', 'd=banbyid', async p => { await paste(p, `${id(1)}\nnot-a-user-id`); }, '.modd-card'],
    ['banbyid-results', 'd=banbyid', async p => { await paste(p, [1, 2, 3, 4, 5].map(id).join('\n')); await primary(p).click(); await p.waitForSelector('[data-testid=mbi-summary]', { timeout: 4000 }); await p.waitForFunction(() => document.querySelectorAll('.mbi-row[data-status=banned], .mbi-row[data-status=already], .mbi-row[data-status=not_found], .mbi-row[data-status=protected]').length >= 5, null, { timeout: 15000 }); await p.waitForTimeout(300); }, '.modd-card'],
    ['banbyid-confirm', 'd=banbyid', async p => { await paste(p, Array.from({ length: 12 }, (_, i) => id(i + 20)).join('\n')); await primary(p).click(); await p.waitForTimeout(500); await p.locator('.mk-tc-input').fill('12'); await p.waitForTimeout(250); }, '[role=dialog]'],
    ['cases', 'd=cases&s=default', async () => {}, '.mc'],
    ['cases-long', 'd=cases&s=long', async () => {}, '.mc'],
    ['cases-filtered', 'd=cases&s=default', async p => { await p.locator('.mc-search').fill('invite'); await p.waitForTimeout(700); await p.locator('.mk-pill').filter({ hasText: /^Action/ }).click(); await p.waitForTimeout(300); await p.locator('[role=option]').filter({ hasText: /^Warn$/ }).first().click(); await p.waitForTimeout(600); }, '.mc'],
    ['cases-filter-menu', 'd=cases&s=default', async p => { await p.locator('.mk-pill').filter({ hasText: /^Status/ }).click(); await p.waitForTimeout(400); }, '.mc'],
    ['cases-detail', 'd=cases&s=default', async p => { await row(p, 12).click(); await p.waitForTimeout(700); }, '.mc-detail-card'],
    ['cases-detail-warn', 'd=cases&s=default', async p => { await row(p, 13).click(); await p.waitForTimeout(700); }, '.mc-detail-card'],
    ['cases-deeplink', 'd=cases&s=default&case=14', async () => {}, '.mc-detail-card'],
    ['cases-bulk', 'd=cases&s=default', async p => { await p.locator('[data-testid=mc-row] [role=checkbox]').nth(0).click(); await p.locator('[data-testid=mc-row] [role=checkbox]').nth(1).click(); await p.waitForTimeout(300); }, '.mc'],
    ['cases-more', 'd=cases&s=more', async () => {}, '.mc'],
    ['cases-empty', 'd=cases&s=empty', async () => {}, '.mc'],
    ['cases-error', 'd=cases&s=error', async () => {}, '.mc'],
    ['cases-pending', 'd=cases&s=pending', async () => {}, '.mc'],
    ['cases-forbidden', 'd=cases&s=forbidden', async () => {}, '.mc'],
    ['cases-loading', 'd=cases&s=loading', async () => {}, '.mc'],
    ['cases-tools-tab', 'd=cases&s=default', async p => { await p.locator('button').filter({ hasText: /^Reports & tools$/ }).click(); await p.waitForTimeout(600); }, '.mc, [data-testid=panel]'],
    // Functional checks
    ['func-warn-request', 'd=moderate&action=warn&s=ladder', async (p, report) => {
        await chip(p, /^7 days$/).click(); await p.locator('.modd-card textarea').fill('Invite links');
        await primary(p).click(); await p.waitForTimeout(600);
        const http = await p.evaluate(() => window.__http);
        const w = http.find(([m, u]) => m === 'post' && /\/warn$/.test(u));
        if (!w || !/expires_in_days":7/.test(w[2]) || !/Invite links/.test(w[2])) report(['warn-body', w && w[2]]);
        const done = await p.evaluate(() => window.__done);
        if (!done || done.caseNumber !== 15) report(['onDone-case', JSON.stringify(done)]);
    }, 'body'],
    ['func-recent-confirm', 'd=moderate&action=timeout&s=recent', async (p, report) => {
        await primary(p).click(); await p.waitForTimeout(500);
        if (!(await p.locator('[data-testid=modd-confirm]').textContent())?.includes('Case #15 (warn) 2 minutes ago. Do it anyway?')) report(['recent-text']);
        await primary(p).click(); await p.waitForTimeout(600);
        const http = await p.evaluate(() => window.__http);
        const posts = http.filter(([m, u]) => m === 'post' && /\/mute$/.test(u));
        if (posts.length !== 2 || !/confirm_recent":true/.test(posts[1][2]) || /confirm_recent/.test(posts[0][2])) report(['recent-flag', JSON.stringify(posts)]);
    }, 'body'],
    ['func-cases-live', 'd=cases&s=default', async (p, report) => {
        const n = () => p.locator('[data-testid=mc-row]').count();
        const before = await n();
        await p.evaluate(() => window.dispatchEvent(new CustomEvent('cipherline:mod_case', { detail: { server_id: '00000000-0000-4000-8000-000000000001', case_number: 15, action: 'warn', status: 'open' } })));
        await p.waitForTimeout(500);
        const http = await p.evaluate(() => window.__http.filter(([m, u]) => m === 'get' && /\/cases$/.test(u)).length);
        if (http < 2 || before < 5) report(['live-refetch', http, before]);
    }, '.mc'],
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
