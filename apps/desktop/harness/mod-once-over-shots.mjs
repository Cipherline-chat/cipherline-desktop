// Moderation UI once-over (2026-11-28): every moderation / safety / rules / automations pane of the REAL Server Settings, through the
// mod-ui-qa harness (stubbed network), at the four required sizes in both themes, plus one full-height capture per pane and theme.
//   PORT=5471 npx vite --config harness/mod-ui-qa.vite.config.ts
//   OUT=<dir> LABEL=before|after node harness/mod-once-over-shots.mjs [scene ...]
// Output: <OUT>/<LABEL>/<scene>__<theme>__<WxH>[@2x].jpg, <scene>__<theme>__full.jpg, and layout findings on stdout.
import { createRequire } from 'node:module';
import { mkdirSync } from 'node:fs';
const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PW_CORE ?? '/home/antigravity/Cipherline/node_modules/playwright-core');
const exe = process.env.PW_CHROMIUM_EXE ?? '/home/antigravity/.cache/ms-playwright/chromium_headless_shell-1243/chrome-headless-shell-linux64/chrome-headless-shell';
const BASE = process.env.BASE ?? `http://127.0.0.1:${process.env.PORT ?? 5471}/harness/mod-ui-qa.html`;
const OUT = (process.env.OUT ?? '/tmp/mod-once-over') + '/' + (process.env.LABEL ?? 'after');
mkdirSync(OUT, { recursive: true });
const SIZES = (process.env.SIZES ?? '1000x720,1366x768,1920x1080,1280x800@2').split(',').map(x => {
    const [wh, dsf] = x.split('@'); const [w, h] = wh.split('x').map(Number); return { w, h, dsf: Number(dsf ?? 1) };
});
const THEMES = (process.env.THEMES ?? 'dark,light').split(',');
const FULL = process.env.FULL !== '0';
const only = process.argv.slice(2);

const tryClick = async (p, loc) => { try { await loc.first().click({ timeout: 3000 }); await p.waitForTimeout(600); return true; } catch { return false; } };
const byText = (p, re, sel = 'button, [role=tab], [role=radio]') => p.locator(sel).filter({ hasText: re });
const module = id => async p => { await tryClick(p, p.locator(`[data-testid=module-${id}] button`)); };
const pickOption = async (p, ariaLabel, re) => {
    if (!await tryClick(p, p.locator(`[aria-label="${ariaLabel}"]`))) return;
    await tryClick(p, p.locator('[role=option]').filter({ hasText: re }));
};

// [scene, query, action]
const SCENES = [
    ['safety-home', 'd=settings&tab=safety', async () => {}],
    ['safety-join', 'd=settings&tab=safety', module('join')],
    ['safety-spam', 'd=settings&tab=safety', module('spam')],
    ['safety-rogue', 'd=settings&tab=safety', module('rogue')],
    ['safety-dm', 'd=settings&tab=safety', module('dm')],
    ['safety-recovery', 'd=settings&tab=safety', async p => { await tryClick(p, p.locator('[data-testid=recover-channels] button')); }],
    ['safety-advanced', 'd=settings&tab=safety', async p => { await tryClick(p, p.locator('button.ms-fold')); await p.locator('[data-testid=safety-knobs], [data-testid=safety-who-moderates]').first().scrollIntoViewIfNeeded().catch(() => {}); }],
    ['wizard-kind', 'd=wizard&s=setup', async () => {}],
    ['wizard-join', 'd=wizard&s=setup', async p => { await tryClick(p, byText(p, /^Next$/)); }],
    ['wizard-mods', 'd=wizard&s=setup', async p => { for (let i = 0; i < 3; i++) await tryClick(p, byText(p, /^Next$/)); }],
    ['rules-text', 'd=settings&tab=rules', async () => {}],
    ['rules-filters', 'd=settings&tab=rules', async p => { await tryClick(p, byText(p, /^Filters/)); }],
    ['rules-lists', 'd=settings&tab=rules', async p => { await tryClick(p, byText(p, /^Word & link lists/)); }],
    ['rules-test', 'd=settings&tab=rules', async p => { await tryClick(p, byText(p, /^Test a message/)); }],
    ['moderation-cases', 'd=settings&tab=moderation', async () => {}],
    ['moderation-tools', 'd=settings&tab=moderation', async p => { await tryClick(p, byText(p, /^Reports & tools/)); }],
    ['audit-log', 'd=settings&tab=audit', async () => {}],
    ['audit-logsettings', 'd=settings&tab=audit', async p => { await tryClick(p, p.locator('.aud-view, button').filter({ hasText: /^(Log settings|Logs|Mod log)/ })); }],
    ['welcome', 'd=settings&tab=welcome', async () => {}],
    ['welcome-rolemenu', 'd=settings&tab=welcome', async p => { await tryClick(p, byText(p, /New role menu/)); }],
    ['automations-recipes', 'd=settings&tab=automations', async () => {}],
    ['automations-recipe-open', 'd=settings&tab=automations', async p => { await tryClick(p, p.locator('[data-testid=mcm-recipe-lock_overnight] button').filter({ hasText: /^Set up$/ })); }],
    ['automations-builder', 'd=settings&tab=automations', async p => {
        if (!await tryClick(p, byText(p, /^Start building$/))) { await tryClick(p, byText(p, /build your own/i)); await tryClick(p, byText(p, /Start a new automation/)); }
        await pickOption(p, 'Add a step', /^Send a notice/);
        await pickOption(p, 'Add a step', /^Post a scheduled message/);
        await p.locator('section[aria-label=Then]').scrollIntoViewIfNeeded().catch(() => {});
    }],
    ['automations-schedule', 'd=settings&tab=automations', async p => {
        if (!await tryClick(p, byText(p, /^Start building$/))) { await tryClick(p, byText(p, /build your own/i)); await tryClick(p, byText(p, /Start a new automation/)); }
        await pickOption(p, 'When', /^On a schedule/);
    }],
    ['automations-messages', 'd=settings&tab=automations', async p => { await tryClick(p, byText(p, /^Messages$/)); }],
    ['card-builder', 'd=settings&tab=automations', async p => { await tryClick(p, byText(p, /^Messages$/)); await tryClick(p, byText(p, /New card/)); await tryClick(p, byText(p, /^Rules$/)); }],
];

const FIND = () => {
    const out = [];
    const vw = innerWidth;
    const root = document.querySelector('[role=dialog]') ?? document.body;
    for (const el of root.querySelectorAll('*')) {
        const cs = getComputedStyle(el);
        if (cs.display === 'none' || cs.visibility === 'hidden') continue;
        const b = el.getBoundingClientRect();
        if (b.width === 0 || b.height === 0) continue;
        const name = el.tagName.toLowerCase() + (typeof el.className === 'string' && el.className ? '.' + el.className.split(/\s+/).slice(0, 2).join('.') : '') + ' "' + (el.textContent || '').trim().slice(0, 40) + '"';
        if (b.right > vw + 1 || b.left < -1) out.push(['offscreen-x', name]);
        if (el.children.length === 0 && (el.textContent || '').trim() && el.scrollWidth > el.clientWidth + 2 && el.clientWidth > 0 && cs.overflowX !== 'visible' && cs.overflowX !== 'auto') out.push([cs.textOverflow === 'ellipsis' ? 'truncated' : 'text-clipped-x', name]);
    }
    for (const el of document.querySelectorAll('*')) { const cs = getComputedStyle(el); if ((cs.overflowX === 'auto' || cs.overflowX === 'scroll') && el.scrollWidth > el.clientWidth + 2 && el.clientWidth > 100) out.push(['h-scroll', String(el.className).slice(0, 50)]); }
    return out;
};
const paneScroll = () => { let m = 0; for (const el of document.querySelectorAll('*')) { const s = getComputedStyle(el); if (/(auto|scroll)/.test(s.overflowY) && el.scrollHeight > el.clientHeight + 4) m = Math.max(m, el.scrollHeight - el.clientHeight); } return m; };

const browser = await chromium.launch({ executablePath: exe, args: ['--no-sandbox'] });
let total = 0;
const shoot = async (ctx, id, query, act, theme, tag, full) => {
    const page = await ctx.newPage();
    page.setDefaultTimeout(12000);
    const errs = [];
    page.on('pageerror', e => errs.push(e.message));
    try {
        await page.goto(`${BASE}?${query}&theme=${theme}`, { timeout: 90000 });
        await page.waitForSelector('[data-testid], [role=dialog]', { timeout: 20000 }).catch(() => {});
        await page.evaluate(() => document.fonts.ready);
        await page.waitForTimeout(1000);
        await act(page);
        await page.mouse.move(2, 2);
        await page.waitForTimeout(350);
        const f = await page.evaluate(FIND);
        if (full) {
            const vp = page.viewportSize();
            const extra = await page.evaluate(paneScroll);
            await page.setViewportSize({ width: vp.width, height: Math.min(vp.height + extra + 40, 7000) });
            await page.waitForTimeout(400);
        }
        await page.screenshot({ path: `${OUT}/${id}__${theme}__${tag}.jpg`, type: 'jpeg', quality: 72, timeout: 40000 });
        total++;
        const uniq = [...new Map(f.map(x => [x.join('|'), x])).values()].slice(0, 6);
        console.log(`${uniq.length ? 'FIND' : 'ok  '} ${id} ${theme} ${tag}`, uniq.length ? JSON.stringify(uniq) : '', errs.length ? 'PAGEERR ' + errs[0].slice(0, 160) : '');
    } catch (e) {
        console.log(`FAIL ${id} ${theme} ${tag}: ${String(e.message).split('\n')[0]}`);
    }
    await page.close();
};
const want = id => !only.length || only.some(o => id === o || (o.endsWith('*') && id.startsWith(o.slice(0, -1))));
for (const size of SIZES) for (const theme of THEMES) {
    const ctx = await browser.newContext({ viewport: { width: size.w, height: size.h }, deviceScaleFactor: size.dsf, reducedMotion: 'reduce' });
    for (const [id, query, act] of SCENES) if (want(id)) await shoot(ctx, id, query, act, theme, `${size.w}x${size.h}${size.dsf > 1 ? '@' + size.dsf + 'x' : ''}`, false);
    await ctx.close();
}
if (FULL) for (const theme of THEMES) {
    const ctx = await browser.newContext({ viewport: { width: 1000, height: 720 }, deviceScaleFactor: 1, reducedMotion: 'reduce' });
    for (const [id, query, act] of SCENES) if (want(id)) await shoot(ctx, id, query, act, theme, 'full', true);
    await ctx.close();
}
await browser.close();
console.log('shots', total, '->', OUT);
