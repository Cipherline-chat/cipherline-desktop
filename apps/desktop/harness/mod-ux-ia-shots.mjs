// Moderation / protection UI QA: screenshots + layout checks of the real components, one browser, every size x theme.
//   npx vite --config harness/mod-ui-qa.vite.config.ts            (serves :5371)
//   OUT=<dir> LABEL=before|after SIZES=1000x720,1920x1080 THEMES=dark,light node harness/mod-ui-qa-shots.mjs [scene ...]
// Output: <OUT>/<LABEL>/<scene>__<theme>__<WxH>[@2x].png and a findings list (overflow / off-screen / clipped) on stdout.
import { createRequire } from 'node:module';
import { mkdirSync } from 'node:fs';
const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PW_CORE ?? '/home/antigravity/Cipherline/node_modules/playwright-core');
const exe = process.env.PW_CHROMIUM_EXE ?? '/home/antigravity/.cache/ms-playwright/chromium_headless_shell-1243/chrome-headless-shell-linux64/chrome-headless-shell';
const BASE = process.env.BASE ?? 'http://127.0.0.1:5371/harness/mod-ui-qa.html';
const OUT = (process.env.OUT ?? '/tmp/mod-ux-ia') + '/' + (process.env.LABEL ?? 'after');
mkdirSync(OUT, { recursive: true });
const SIZES = (process.env.SIZES ?? '1000x720,1366x768,1920x1080,1280x800@2').split(',').map(x => {
    const [wh, dsf] = x.split('@'); const [w, h] = wh.split('x').map(Number); return { w, h, dsf: Number(dsf ?? 1), tag: x.replace('@', '@') + (dsf ? 'x' : '') };
});
const THEMES = (process.env.THEMES ?? 'dark,light').split(',');
const only = process.argv.slice(2);

const click = async (p, re, scope = '[role=dialog], .mcard, body') => { await p.locator(`${scope} button`).filter({ hasText: new RegExp(re, 'i') }).first().click(); await p.waitForTimeout(450); };
const tabBtn = async (p, name) => { await p.locator('button, [role=tab]').filter({ hasText: new RegExp('^' + name + '$', 'i') }).first().click().catch(() => {}); await p.waitForTimeout(500); };

// [scene id, query, actions]
const SCENES = [
    ['ia-safety', 'd=settings&tab=safety', async () => {}],
    ['ia-safety-attention', 'd=settings&tab=safety&s=attention', async () => {}],
    ['ia-safety-slur', 'd=settings&tab=safety&s=slur', async () => {}],
    ['ia-safety-slur-off', 'd=settings&tab=safety&s=slur-off', async () => {}],
    ['ia-safety-slur-click', 'd=settings&tab=safety&s=slur', async p => { await p.locator('[data-testid=attention-row] button').filter({ hasText: /^Turn on$/ }).click(); await p.waitForTimeout(1500); }],
    ['ia-safety-slur-dismissed', 'd=settings&tab=safety&s=slur', async p => { await p.locator('[data-testid=attention-dismiss]').click(); await p.waitForTimeout(600); }],
    ['ia-members', 'd=settings&tab=members', async () => {}],
    ['ia-members-banned', 'd=settings&tab=members&chip=banned', async () => {}],
    ['ia-members-timedout', 'd=settings&tab=members&chip=timed_out', async () => {}],
    ['ia-moderation', 'd=settings&tab=moderation', async () => {}],
    ['ia-moderation-help', 'd=settings&tab=moderation', async p => { await p.locator('button[aria-label^="Help:"]').click(); await p.waitForTimeout(400); }],
    ['ia-rules', 'd=settings&tab=rules', async () => {}],
    ['ia-audit', 'd=settings&tab=audit', async () => {}],
    ['ia-welcome', 'd=settings&tab=welcome', async () => {}],
    ['ia-automations', 'd=settings&tab=automations', async () => {}],
    ['ia-search-ban', 'd=settings&tab=overview', async p => { await p.locator('[data-testid=settings-search]').fill('ban'); await p.waitForTimeout(400); }],
    ['ia-search-immune', 'd=settings&tab=overview', async p => { await p.locator('[data-testid=settings-search]').fill('immune'); await p.waitForTimeout(400); }],
    ['ia-search-none', 'd=settings&tab=overview', async p => { await p.locator('[data-testid=settings-search]').fill('zzzzqq'); await p.waitForTimeout(400); }],
    ['ia-search-pick-banned', 'd=settings&tab=overview', async p => { await p.locator('[data-testid=settings-search]').fill('banned'); await p.waitForTimeout(300); await p.keyboard.press('Enter'); await p.waitForTimeout(900); }],
    ['ia-members-banbyid', 'd=settings&tab=members', async p => { await p.locator('button').filter({ hasText: /^Ban by ID/ }).click(); await p.waitForTimeout(600); }],
    ['ia-members-moderate', 'd=settings&tab=members', async p => { await p.locator('button').filter({ hasText: /^Moderate/ }).first().click(); await p.waitForTimeout(800); }],
];
async function pickReport(p, label) {
    const dlg = p.locator('[role=dialog]').last();
    await dlg.locator('button, [role=combobox]').filter({ hasText: /Select a reason/ }).first().click();
    await p.waitForTimeout(350);
    await p.locator('[role=option]').filter({ hasText: new RegExp(label) }).first().click();
    await p.waitForTimeout(500);
}

const FIND = () => {
    // Layout findings inside the visible UI (dialogs / the settings dock).
    const out = [];
    const vw = innerWidth, vh = innerHeight;
    const roots = [...document.querySelectorAll('[role=dialog], .mcard, .dlg-card')];
    const scope = roots.length ? roots : [document.body];
    const seen = new Set();
    for (const r of scope) for (const el of r.querySelectorAll('*')) {
        if (seen.has(el)) continue; seen.add(el);
        const cs = getComputedStyle(el);
        if (cs.display === 'none' || cs.visibility === 'hidden') continue;
        const b = el.getBoundingClientRect();
        if (b.width === 0 || b.height === 0) continue;
        const name = (el.tagName.toLowerCase() + (el.className && typeof el.className === 'string' ? '.' + el.className.split(/\s+/).slice(0, 2).join('.') : '')) + ' "' + (el.textContent || '').trim().slice(0, 40) + '"';
        if (el.classList && el.classList.contains('sr-only')) continue;
        const isBtn = el.tagName === 'BUTTON' || el.getAttribute('role') === 'button';
        if (b.right > vw + 1 || b.left < -1) out.push(['offscreen-x', name, Math.round(b.left), Math.round(b.right)]);
        if (isBtn && (b.bottom > vh + 1 && !el.closest('[class*=scroll],[style*="overflow"]'))) out.push(['button-below-fold', name, Math.round(b.bottom)]);
        // text that overflows its own box and is not scrollable/ellipsised
        if (el.scrollWidth > el.clientWidth + 2 && el.clientWidth > 0 && !['visible'].includes(cs.overflowX) && cs.overflowX !== 'auto' && cs.overflowX !== 'scroll' && cs.textOverflow !== 'ellipsis' && el.children.length === 0 && (el.textContent || '').trim()) out.push(['text-clipped-x', name, el.scrollWidth, el.clientWidth]);
        if (cs.overflowX === 'visible' && el.children.length === 0 && el.scrollWidth > el.clientWidth + 2 && el.clientWidth > 0 && (el.textContent || '').trim() && cs.whiteSpace === 'nowrap') out.push(['nowrap-overflow', name, el.scrollWidth, el.clientWidth]);
    }
    // a scrollport that scrolls horizontally
    for (const el of document.querySelectorAll('*')) { const cs = getComputedStyle(el); if ((cs.overflowX === 'auto' || cs.overflowX === 'scroll') && el.scrollWidth > el.clientWidth + 2 && el.clientWidth > 100) out.push(['h-scroll', (el.className || '').toString().slice(0, 50), el.scrollWidth, el.clientWidth]); }
    return out;
};

const browser = await chromium.launch({ executablePath: exe, args: ['--no-sandbox'] });
let total = 0;
for (const size of SIZES) for (const theme of THEMES) {
    const ctx = await browser.newContext({ viewport: { width: size.w, height: size.h }, deviceScaleFactor: size.dsf, reducedMotion: 'reduce' });
    for (const [id, query, act] of SCENES) {
        if (only.length && !only.some(o => id === o || (o.endsWith('*') && id.startsWith(o.slice(0, -1))))) continue;
        const page = await ctx.newPage();
        page.setDefaultTimeout(12000);
        const errs = [];
        page.on('pageerror', e => errs.push(e.message));
        try {
            await page.goto(`${BASE}?${query}&theme=${theme}`, { timeout: 90000 });
            await page.waitForSelector('[role=dialog], .mcard, [data-testid]', { timeout: 20000 }).catch(() => {});
            await page.evaluate(() => document.fonts.ready);
            await page.waitForTimeout(1100);
            await act(page);
            await page.mouse.move(2, 2);
            await page.waitForTimeout(300);
            await page.evaluate(() => Promise.all(document.getAnimations().filter(a => a.effect?.getComputedTiming().iterations !== Infinity).map(a => a.finished.catch(() => {}))));
            const f = await page.evaluate(FIND);
            const file = `${OUT}/${id}__${theme}__${size.w}x${size.h}${size.dsf > 1 ? '@' + size.dsf + 'x' : ''}.png`;
            await page.screenshot({ path: file, timeout: 40000 });
            total++;
            const uniq = [...new Map(f.map(x => [x.join('|'), x])).values()].slice(0, 8);
            console.log(`${uniq.length ? 'FIND' : 'ok  '} ${id} ${theme} ${size.w}x${size.h}`, uniq.length ? JSON.stringify(uniq) : '', errs.length ? 'PAGEERR ' + errs[0] : '');
        } catch (e) {
            console.log(`FAIL ${id} ${theme} ${size.w}x${size.h}: ${String(e.message).split('\n')[0]}`);
            try { await page.screenshot({ path: `${OUT}/${id}__${theme}__${size.w}x${size.h}.FAILED.png` }); } catch {}
        }
        await page.close();
    }
    await ctx.close();
}
await browser.close();
console.log('shots', total, '->', OUT);
