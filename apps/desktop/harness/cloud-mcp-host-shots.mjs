// Cloud AI connector QA (docs/plans/cloud-mcp.md section 8): screenshots + layout and keyboard checks of the REAL CloudReviewHost / AiChangeReview
// and the REAL Settings → Advanced AI cards, every scene at every size and theme.
//   PORT=5397 npx vite --config harness/cloud-mcp-host.vite.config.ts      (serves :5397)
//   node harness/cloud-mcp-host-shots.mjs [scene | prefix* ...]
//   env: OUT=<dir for every PNG kept>  GRID=<dir for the min/laptop/large grids>  SIZES=1000x720,...  THEMES=dark,light
// `broken` is the positive control (the address box forced 1400 px wide): the run FAILS unless the check finds it at every size.
import { createRequire } from 'node:module';
import { mkdirSync, readFileSync } from 'node:fs';
const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PW_CORE ?? '/home/antigravity/Cipherline/node_modules/playwright-core');
const exe = process.env.PW_CHROMIUM_EXE ?? '/home/antigravity/.cache/ms-playwright/chromium_headless_shell-1255/chrome-headless-shell-linux64/chrome-headless-shell';
const BASE = process.env.BASE ?? `http://127.0.0.1:${process.env.PORT ?? 5397}/harness/cloud-mcp-host.html`;
const OUT = process.env.OUT ?? '/tmp/claude-1001/shots-cloud-mcp-host';
const GRID = process.env.GRID ?? null;
mkdirSync(OUT, { recursive: true });
if (GRID) mkdirSync(GRID, { recursive: true });
const SIZES = (process.env.SIZES ?? '1000x720,1366x768,1920x1080,1280x800@1.5').split(',').map((x) => {
    const [wh, dsf] = x.split('@'); const [w, h] = wh.split('x').map(Number); return { w, h, dsf: Number(dsf ?? 1) };
});
const THEMES = (process.env.THEMES ?? 'dark,light').split(',');
const only = process.argv.slice(2);
const settle = (p, ms = 400) => p.waitForTimeout(ms);

const SCENES = [
    ['review-normal', 'd=review&s=normal', async (p) => { await settle(p, 1300); }, '[data-testid=ai-review]'],
    ['review-long', 'd=review&s=long', async (p) => { await settle(p, 1300); }, '[data-testid=ai-review]'],
    ['review-direct', 'd=review&s=direct', async (p, report) => {
        await settle(p, 1300);
        const rows = await p.locator('[data-testid=ai-review-direct-row]').count();
        if (rows !== 3) report(['direct-rows', rows]);
        // the delete and the ban need their own ticks: Apply stays off until every red row is ticked
        const boxes = await p.locator('[data-testid=ai-review-red] input[type=checkbox], [data-testid=ai-review-red] [role=checkbox]').count();
        if (boxes < 4) report(['red-ticks', boxes]);
        if (!(await p.locator('[data-testid=ai-review-apply] button').isDisabled())) report(['apply-enabled-before-ticks']);
        await p.locator('[data-testid=ai-review-direct]').evaluate((e) => e.scrollIntoView({ block: 'start' })); await settle(p, 200);
    }, '[data-testid=ai-review]'],
    ['review-leaveout', 'd=review&s=normal', async (p, report) => {
        await settle(p, 1300);
        await p.locator('button[aria-label^="Leave out Message filters"]').click(); await settle(p, 200);
        const t = await p.locator('[data-testid=ai-review-apply] button').textContent();
        if (!/Apply 2 of 3 groups/.test(t ?? '')) report(['apply-label', t]);
    }, '[data-testid=ai-review]'],
    ['review-replan', 'd=review&s=replan', async (p, report) => {
        await settle(p, 1300);
        for (const box of await p.locator('[data-testid=ai-review-red] input[type=checkbox], [data-testid=ai-review-red] [role=checkbox]').all()) await box.click({ force: true });
        await settle(p, 200);
        const apply = p.locator('[data-testid=ai-review-apply] button');
        if (await apply.isDisabled()) { report(['apply-still-disabled', await p.locator('.dlg-foot, footer').first().textContent().catch(() => '')]); return; }
        await apply.click(); // a real (trusted) click
        await settle(p, 900);
        if (!(await p.locator('[data-testid=ai-review-replanned]').count())) report(['no-replan-banner']);
        if (!(await p.locator('[data-testid=ai-review-apply] button').isDisabled())) report(['gate-did-not-restart']);
    }, '[data-testid=ai-review]'],
    ['pill-normal', 'd=review&s=normal', async (p) => { await settle(p, 600); await p.keyboard.press('Escape'); await settle(p, 500); }, '[data-testid=ai-cloud-review-waiting]'],
    ['settings-list', 'd=settings&s=list', async () => {}, '[data-testid=cloud-ai-settings]'],
    ['settings-long', 'd=settings&s=long', async () => {}, '[data-testid=cloud-ai-settings]'],
    ['settings-empty', 'd=settings&s=empty', async () => {}, '[data-testid=cloud-ai-settings]'],
    ['settings-error', 'd=settings&s=error', async () => {}, '[data-testid=cloud-ai-settings]'],
    ['settings-loading', 'd=settings&s=loading', async () => {}, '[data-testid=cloud-ai-settings]'],
    ['settings-unavailable', 'd=settings&s=unavailable', async () => {}, '[data-testid=cloud-ai-settings]'],
    ['settings-confirm', 'd=settings&s=long', async (p) => { await p.locator('button[aria-label^="Disconnect "]').first().click(); await settle(p, 500); }, '[role=dialog]'],
    ['broken', 'd=settings&s=broken', async () => {}, '[data-testid=cloud-ai-settings]'],
];

// Scroll the settings card into view first (it sits under the local card) so what is checked is what a person sees.
const FIND = (rootSel) => {
    const out = [];
    const root = document.querySelector(rootSel);
    if (!root) return [['no-root', rootSel]];
    const vw = innerWidth, vh = innerHeight;
    if (document.documentElement.scrollWidth > vw + 1) out.push(['page-h-scroll', document.documentElement.scrollWidth, vw]);
    const main = document.querySelector('.sd-main');
    if (main && main.scrollWidth > main.clientWidth + 1) out.push(['pane-h-scroll', main.scrollWidth, main.clientWidth]);
    const portals = [...document.querySelectorAll('[role=menu],[role=dialog],[role=listbox],[data-testid=ai-cloud-review-waiting]')];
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
        if (el.tagName === 'BUTTON' && el.scrollWidth > el.clientWidth + 2 && !ell) out.push(['control-text-spill', name, el.scrollWidth, el.clientWidth]);
    }
    for (const dlg of document.querySelectorAll('[role=dialog]')) {
        const b = dlg.getBoundingClientRect();
        if (b.width && (b.bottom > vh + 1 || b.top < -1)) out.push(['dialog-off-viewport', Math.round(b.top), Math.round(b.bottom), vh]);
    }
    // Every enabled button of an open dialog must be reachable on screen (the footer never falls below the window).
    for (const b of document.querySelectorAll('[role=dialog] button')) {
        const r = b.getBoundingClientRect();
        if (r.width && (r.bottom > vh + 1 || r.top < -1) && !b.closest('[data-scroll], .dlg-body, .cl-modal-body')) out.push(['dialog-button-offscreen', (b.textContent || '').trim().slice(0, 30)]);
    }
    const pill = document.querySelector('[data-testid=ai-cloud-review-waiting]');
    if (pill) { const r = pill.getBoundingClientRect(); if (r.left < 0 || r.right > vw || r.top < 0) out.push(['pill-offscreen', Math.round(r.left), Math.round(r.right)]); }
    return out;
};
const KBD = () => {
    const el = document.activeElement;
    if (!el || el === document.body) {
        const scope = document.querySelector('[role=dialog]') ?? document.querySelector('[data-testid=cloud-ai-settings], [data-testid=ai-cloud-review-waiting]') ?? document.body;
        const has = [...scope.querySelectorAll('button:not([disabled]), a[href], input:not([disabled]), [tabindex="0"]')].some((x) => { const r = x.getBoundingClientRect(); return r.width > 0 && r.height > 0; });
        return has ? [['kbd-no-focus']] : [];
    }
    const b = el.getBoundingClientRect();
    const cs = getComputedStyle(el);
    const out = [];
    if (b.width === 0 || b.height === 0 || b.bottom < 0 || b.top > innerHeight) out.push(['kbd-focus-offscreen', el.tagName, (el.getAttribute('aria-label') || el.textContent || '').trim().slice(0, 30)]);
    const ring = (cs.outlineStyle !== 'none' && parseFloat(cs.outlineWidth) > 0) || (cs.boxShadow && cs.boxShadow !== 'none');
    if (!ring) out.push(['kbd-no-ring', el.tagName + '.' + String(el.className).split(/\s+/).slice(0, 2).join('.'), (el.getAttribute('aria-label') || el.textContent || '').trim().slice(0, 30)]);
    return out;
};
// Settings card: Tab from the card's top must reach Copy, every Disconnect and Refresh with a visible ring.
const KBD_WALK = async (p) => {
    const out = [];
    const ok = await p.evaluate(() => { const c = document.querySelector('[data-testid=cloud-ai-settings]'); if (!c) return false; c.scrollIntoView({ block: 'start' }); const f = c.querySelector('button'); f?.focus(); return !!f; });
    if (!ok) return out;
    const want = await p.evaluate(() => [...document.querySelectorAll('[data-testid=cloud-ai-settings] button:not([disabled])')].map((b) => (b.getAttribute('aria-label') || b.textContent || '').trim()));
    const seen = new Set();
    for (let i = 0; i < want.length + 2; i++) {
        const f = await p.evaluate(() => { const a = document.activeElement; if (!a || !a.closest('[data-testid=cloud-ai-settings]')) return null; const cs = getComputedStyle(a); const r = a.getBoundingClientRect(); return { n: (a.getAttribute('aria-label') || a.textContent || '').trim(), ring: (cs.outlineStyle !== 'none' && parseFloat(cs.outlineWidth) > 0) || (cs.boxShadow && cs.boxShadow !== 'none'), vis: r.width > 0 && r.height > 0 }; });
        if (f) { seen.add(f.n); if (!f.ring) out.push(['kbd-no-ring', f.n]); if (!f.vis) out.push(['kbd-invisible', f.n]); }
        await p.keyboard.press('Tab');
    }
    for (const w of want) if (!seen.has(w)) out.push(['kbd-unreachable', w]);
    return out;
};

const KEEP = {
    'review-normal': /^(dark__(1000x720|1366x768|1920x1080|1280x800@1\.5x))$/,
    'review-long': /^light__1000x720$/,
    'review-direct': /^(dark__(1000x720|1920x1080)|light__1366x768)$/,
    'review-replan': /^dark__1366x768$/,
    'review-leaveout': /^light__1366x768$/,
    'pill-normal': /^dark__1000x720$/,
    'pill-local': /^dark__1000x720$/,
    'settings-list': /^(dark__(1000x720|1366x768|1920x1080|1280x800@1\.5x))$/,
    'settings-long': /^(light__(1000x720|1366x768|1920x1080))$/,
    'settings-empty': /^dark__1000x720$/,
    'settings-error': /^light__1000x720$/,
    'settings-loading': /^dark__1000x720$/,
    'settings-unavailable': /^dark__1000x720$/,
    'settings-confirm': /^dark__1000x720$/,
    'broken': /^dark__1000x720$/,
};
const keep = (id, tag) => process.env.KEEP === 'all' || (KEEP[id] && KEEP[id].test(tag));

const browser = await chromium.launch({ executablePath: exe, args: ['--no-sandbox'] });
let total = 0, findings = 0;
const perScene = {};
const shots = {};
for (const size of SIZES) for (const theme of THEMES) {
    const ctx = await browser.newContext({ viewport: { width: size.w, height: size.h }, deviceScaleFactor: size.dsf, reducedMotion: 'reduce' });
    for (const [id, query, act, rootSel] of SCENES) {
        if (only.length && !only.some((o) => id === o || (o.endsWith('*') && id.startsWith(o.slice(0, -1))))) continue;
        const page = await ctx.newPage();
        page.setDefaultTimeout(12000);
        const errs = [];
        page.on('pageerror', (e) => errs.push(e.message));
        const extra = [];
        const tag = `${theme}__${size.w}x${size.h}${size.dsf > 1 ? '@' + size.dsf + 'x' : ''}`;
        try {
            await page.goto(`${BASE}?${query}&theme=${theme}`, { timeout: 90000 });
            await page.evaluate(() => document.fonts.ready);
            await page.waitForTimeout(900);
            await act(page, (f) => extra.push(f));
            await page.waitForSelector(rootSel, { timeout: 15000 }).catch(() => {});
            if (id.startsWith('settings') || id === 'broken') await page.evaluate(() => document.querySelector('[data-testid=cloud-ai-settings]')?.scrollIntoView({ block: 'start' }));
            await page.mouse.move(2, 2);
            await page.waitForTimeout(250);
            const f = [...(await page.evaluate(FIND, rootSel)), ...extra];
            if (keep(id, tag)) { const path = `${OUT}/${id}__${tag}.png`; await page.screenshot({ path, timeout: 40000 }); shots[`${id}__${tag}`] = path; }
            if (/^settings-(list|long|empty|error)$/.test(id)) f.push(...(await KBD_WALK(page)));
            else {
                await page.evaluate(() => { const a = document.activeElement; if (a && a !== document.body && !document.querySelector('[role=dialog]')) a.blur(); });
                await page.keyboard.press('Tab'); await page.waitForTimeout(100);
                if (await page.evaluate(() => document.activeElement === document.body)) { await page.keyboard.press('Tab'); await page.waitForTimeout(100); }
                f.push(...(await page.evaluate(KBD)));
            }
            total++;
            const uniq = [...new Map(f.map((x) => [x.join('|'), x])).values()].slice(0, 8);
            const n = uniq.length + (errs.length ? 1 : 0);
            perScene[id] = (perScene[id] ?? 0) + n;
            if (id !== 'broken') findings += n;
            console.log(`${n ? 'FIND' : 'ok  '} ${id} ${tag}`, uniq.length ? JSON.stringify(uniq) : '', errs.length ? 'PAGEERR ' + errs[0] : '');
        } catch (e) {
            if (id !== 'broken') findings++;
            perScene[id] = (perScene[id] ?? 0) + 1;
            console.log(`FAIL ${id} ${tag}: ${String(e.message).split('\n')[0]}`);
        }
        await page.close();
    }
    await ctx.close();
}

// The min / laptop / large grids (JPEG, so they stay small enough to commit).
if (GRID) {
    const grids = [
        ['grid-review-dark', ['review-normal__dark__1000x720', 'review-normal__dark__1366x768', 'review-normal__dark__1920x1080']],
        ['grid-settings-dark', ['settings-list__dark__1000x720', 'settings-list__dark__1366x768', 'settings-list__dark__1920x1080']],
        ['grid-settings-long-light', ['settings-long__light__1000x720', 'settings-long__light__1366x768', 'settings-long__light__1920x1080']],
        ['grid-hidpi-and-states', ['review-normal__dark__1280x800@1.5x', 'settings-list__dark__1280x800@1.5x', 'review-replan__dark__1366x768']],
        ['grid-pills-and-edge-states', ['pill-local__dark__1000x720', 'review-long__light__1000x720', 'settings-confirm__dark__1000x720']],
        ['grid-settings-states', ['settings-loading__dark__1000x720', 'settings-error__light__1000x720', 'settings-unavailable__dark__1000x720']],
        ['grid-review-direct', ['review-direct__dark__1000x720', 'review-direct__light__1366x768', 'review-direct__dark__1920x1080']],
    ];
    const gctx = await browser.newContext({ viewport: { width: 2400, height: 560 }, deviceScaleFactor: 1 });
    for (const [name, ids] of grids) {
        const imgs = ids.filter((k) => shots[k]).map((k) => ({ k, b64: readFileSync(shots[k]).toString('base64') }));
        if (!imgs.length) continue;
        const page = await gctx.newPage();
        await page.setContent(`<html><body style="margin:0;background:#111;color:#ddd;font:14px sans-serif;display:flex;gap:12px;padding:12px;align-items:flex-start">${imgs.map((i) => `<figure style="margin:0"><img src="data:image/png;base64,${i.b64}" style="height:480px;display:block;border:1px solid #333"><figcaption style="padding-top:6px">${i.k}</figcaption></figure>`).join('')}</body></html>`);
        await page.waitForTimeout(200);
        await page.screenshot({ path: `${GRID}/${name}.jpg`, type: 'jpeg', quality: 80, fullPage: true });
        await page.close();
    }
    await gctx.close();
}
await browser.close();
console.log('PER_SCENE', JSON.stringify(perScene));
const brokenRuns = SIZES.length * THEMES.length;
if (!only.length || only.includes('broken')) {
    const caught = perScene.broken ?? 0;
    console.log(caught >= brokenRuns ? `POSITIVE CONTROL OK: the deliberately broken scene was flagged (${caught} findings over ${brokenRuns} runs)` : `POSITIVE CONTROL FAILED: broken scene flagged only ${caught} times over ${brokenRuns} runs`);
    if (caught < brokenRuns) process.exitCode = 2;
}
console.log(`scenes checked ${total}, layout/functional findings (excluding the positive control) ${findings} -> ${OUT}`);
if (findings) process.exitCode = 1;
