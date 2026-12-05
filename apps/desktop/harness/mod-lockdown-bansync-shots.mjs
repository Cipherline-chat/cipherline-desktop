// Lockdown upgrade + ban sync QA: screenshots + layout checks of the REAL screens, one browser, every size x theme.
//   npx vite --config harness/mod-lockdown-bansync.vite.config.ts        (serves :5376)
//   OUT=<dir> SIZES=1000x720,... THEMES=dark,light node harness/mod-lockdown-bansync-shots.mjs [scene ...]
// Every scene is checked at every size and theme (layout findings must be 0). The three owner-facing surfaces (dialog, banner,
// ban sync) are written at every size x theme; the rest only where KEEP says. KEEP=all writes everything.
// `SELFTEST=1` renders one deliberately broken case (a 2000 px wide element) to prove the checker catches it.
import { createRequire } from 'node:module';
import { mkdirSync } from 'node:fs';
const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PW_CORE ?? '/home/antigravity/Cipherline/node_modules/playwright-core');
const exe = process.env.PW_CHROMIUM_EXE ?? '/home/antigravity/.cache/ms-playwright/chromium_headless_shell-1243/chrome-headless-shell-linux64/chrome-headless-shell';
const BASE = process.env.BASE ?? 'http://127.0.0.1:5376/harness/mod-lockdown-bansync.html';
const OUT = process.env.OUT ?? '/tmp/mod-lockdown-bansync';
mkdirSync(OUT, { recursive: true });
const SIZES = (process.env.SIZES ?? '1000x720,1366x768,1920x1080,1280x800@2').split(',').map(x => {
    const [wh, dsf] = x.split('@'); const [w, h] = wh.split('x').map(Number); return { w, h, dsf: Number(dsf ?? 1) };
});
const THEMES = (process.env.THEMES ?? 'dark,light').split(',');
const only = process.argv.slice(2);
const ALL = /./;
const KEEP_DEFAULT = {
    'dlg-lockdown': ALL, 'banner-mod': ALL, 'bansync': ALL,
    'banner-member': /^(dark|light)__1000x720$/,
    'dlg-lockdown-chatonly': /^dark__1000x720$/,
    'dlg-lockdown-custom': /^dark__1366x768$/,
    'dlg-lift-partial': /^(dark|light)__1000x720$/,
    'bansync-off': /^dark__1366x768$/,
    'bansync-empty': /^light__1366x768$/,
    'raid': /^(dark|light)__1366x768$/,
};
const keep = (id, tag) => process.env.KEEP === 'all' || (KEEP_DEFAULT[id] && KEEP_DEFAULT[id].test(tag));

const SCENES = [
    ['dlg-lockdown', 'd=lockdown', async () => {}],
    ['dlg-lockdown-chatonly', 'd=lockdown&s=chatonly', async () => {}],
    ['dlg-lockdown-custom', 'd=lockdown', async p => {
        await p.locator('.ld-chip', { hasText: 'Event hosts' }).click(); await p.waitForTimeout(700);
        await p.locator('details.ld-more > summary').click(); await p.waitForTimeout(300);
    }],
    ['dlg-lift-partial', 'd=lift&s=partial', async p => { await p.getByRole('button', { name: 'Lift lockdown' }).click(); await p.waitForTimeout(500); }],
    ['banner-mod', 'd=banner&s=mod', async () => {}],
    ['banner-member', 'd=banner&s=member', async () => {}],
    ['bansync', 'd=bansync', async () => {}],
    ['bansync-off', 'd=bansync&s=off', async () => {}],
    ['bansync-empty', 'd=bansync&s=empty', async () => {}],
    ['raid', 'd=raid', async () => {}],
    // Functional checks (no screenshot).
    ['func-start-body', 'd=lockdown', async (p, report) => {
        await p.getByRole('radio', { name: 'Chat only' }).click().catch(() => p.locator('button', { hasText: 'Chat only' }).first().click());
        await p.waitForTimeout(500);
        await p.locator('.ld-remember input, .ld-remember .clc').first().click();
        await p.getByRole('button', { name: /Lock down$/ }).click(); await p.waitForTimeout(500);
        const http = await p.evaluate(() => window.__http);
        const post = http.find(([m, u]) => m === 'post' && /\/lockdown$/.test(u));
        if (!post) { report(['start-post-missing']); return; }
        const body = JSON.parse(post[2]);
        if (body.scope !== 'chat' || body.remember !== true || body.duration_minutes !== null || 'join_mode' in body || 'exempt_role_ids' in body) report(['start-body-wrong', post[2]]);
        if (!http.some(([m, u, b]) => m === 'post' && /lockdown\/preview$/.test(u) && /"scope":"chat"/.test(String(b)))) report(['re-preview-missing']);
    }],
    ['func-bansync-preban', 'd=bansync', async (p, report) => {
        await p.locator('[data-testid=bs-row] .clc').first().click();
        await p.getByRole('button', { name: /^Pre-ban 1$/ }).click(); await p.waitForTimeout(300);
        await p.getByRole('button', { name: 'Pre-ban', exact: true }).last().click(); await p.waitForTimeout(500);
        const http = await p.evaluate(() => window.__http);
        const post = http.find(([m, u]) => m === 'post' && /pre-ban$/.test(u));
        if (!post || JSON.parse(post[2]).user_ids.length !== 1) report(['preban-post-wrong', post?.[2]]);
    }],
];

const FIND = () => {
    const out = [];
    const root = document.querySelector('[data-testid=pane]');
    if (!root) return [['no-root']];
    const vw = innerWidth, vh = innerHeight;
    if (document.documentElement.scrollWidth > vw + 1) out.push(['page-h-scroll', document.documentElement.scrollWidth, vw]);
    if (root.scrollWidth > root.clientWidth + 1) out.push(['pane-h-scroll', root.scrollWidth, root.clientWidth]);
    const portals = [...document.querySelectorAll('[role=dialog],.dlg-card,.ld-raid')];
    for (const r of [root, ...portals]) for (const el of r.querySelectorAll('*')) {
        const cs = getComputedStyle(el);
        if (cs.display === 'none' || cs.visibility === 'hidden') continue;
        const b = el.getBoundingClientRect();
        if (b.width === 0 || b.height === 0) continue;
        if (el.closest('details:not([open])') && el.tagName !== 'SUMMARY' && !el.closest('summary')) continue;
        if (el.classList.contains('sr-only')) continue; // visually hidden by design (screen-reader label)
        const name = el.tagName.toLowerCase() + (typeof el.className === 'string' && el.className ? '.' + el.className.split(/\s+/).slice(0, 2).join('.') : '') + ' "' + (el.textContent || '').trim().slice(0, 36) + '"';
        if (b.right > vw + 1 || b.left < -1) out.push(['offscreen-x', name, Math.round(b.left), Math.round(b.right)]);
        const ell = cs.textOverflow === 'ellipsis';
        if (el.scrollWidth > el.clientWidth + 2 && el.clientWidth > 0 && el.children.length === 0 && (el.textContent || '').trim() && !ell && cs.overflowX !== 'auto' && cs.overflowX !== 'scroll') out.push(['text-clipped-x', name, el.scrollWidth, el.clientWidth]);
        if (el.tagName === 'BUTTON' && el.scrollWidth > el.clientWidth + 2 && !ell) out.push(['control-text-spill', name, el.scrollWidth, el.clientWidth]);
    }
    // A dialog taller than the window must scroll inside, never push its footer off screen.
    for (const card of document.querySelectorAll('.dlg-card')) {
        const foot = card.querySelector('.dlg-foot');
        if (foot) { const fb = foot.getBoundingClientRect(); if (fb.bottom > vh + 1) out.push(['dialog-footer-offscreen', Math.round(fb.bottom), vh]); }
    }
    return out;
};

const browser = await chromium.launch({ executablePath: exe, args: ['--no-sandbox'] });
let total = 0, findings = 0;
if (process.env.SELFTEST) {
    const ctx = await browser.newContext({ viewport: { width: 1000, height: 720 } });
    const page = await ctx.newPage();
    await page.goto(`${BASE}?d=bansync&theme=dark`, { timeout: 90000 });
    await page.waitForSelector('[data-testid=ban-sync-panel]', { timeout: 20000 });
    await page.evaluate(() => { const x = document.createElement('div'); x.style.width = '2000px'; x.style.height = '10px'; x.textContent = 'broken'; document.querySelector('[data-testid=pane] .ms-root').appendChild(x); });
    const f = await page.evaluate(FIND);
    console.log(f.length ? `SELFTEST ok: the checker caught the broken case (${f[0][0]})` : 'SELFTEST FAILED: nothing caught');
    await ctx.close();
}
for (const size of SIZES) for (const theme of THEMES) {
    const ctx = await browser.newContext({ viewport: { width: size.w, height: size.h }, deviceScaleFactor: size.dsf, reducedMotion: 'reduce' });
    for (const [id, query, act] of SCENES) {
        if (only.length && !only.some(o => id === o || (o.endsWith('*') && id.startsWith(o.slice(0, -1))))) continue;
        if (id.startsWith('func-') && (size.w !== 1366 || theme !== 'dark')) continue;
        const page = await ctx.newPage();
        page.setDefaultTimeout(12000);
        const errs = [];
        page.on('pageerror', e => errs.push(e.message));
        const extra = [];
        try {
            await page.goto(`${BASE}?${query}&theme=${theme}`, { timeout: 90000 });
            await page.waitForSelector('[data-testid=pane]', { timeout: 20000 });
            await page.evaluate(() => document.fonts.ready);
            await page.waitForTimeout(1300);
            await act(page, f => extra.push(f));
            await page.mouse.move(2, 2);
            await page.waitForTimeout(300);
            const f = [...(await page.evaluate(FIND)), ...extra];
            const tag = `${theme}__${size.w}x${size.h}${size.dsf > 1 ? '@' + size.dsf + 'x' : ''}`;
            if (!id.startsWith('func-') && keep(id, tag)) await page.screenshot({ path: `${OUT}/${id}__${tag}.png`, timeout: 40000 });
            total++;
            const uniq = [...new Map(f.map(x => [x.join('|'), x])).values()].slice(0, 8);
            findings += uniq.length + errs.length;
            console.log(`${uniq.length || errs.length ? 'FIND' : 'ok  '} ${id} ${tag}`, uniq.length ? JSON.stringify(uniq) : '', errs.length ? 'PAGEERR ' + errs[0] : '');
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
