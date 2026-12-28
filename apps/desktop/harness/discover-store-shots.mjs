// Discover tabs + Cipherline Store (apps-store S2): screenshots + layout checks of the REAL Discover page at the owner's
// window sizes. PORT=5497 npx vite --config harness/discover-store.vite.config.ts, then
//   OUT=<dir> node harness/discover-store-shots.mjs [scene ...]
// Layout check: nothing leaves the window, no sideways scroll of the page or a scroll pane, no clipped text without an
// ellipsis or clamp. The scene `broken` widens a card to 1400px and MUST report findings (proves the check fires).
import { createRequire } from 'node:module';
import { mkdirSync } from 'node:fs';
const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PW_CORE ?? '/home/antigravity/.local/share/playwright-mcp/node_modules/playwright-core');
const exe = process.env.PW_CHROMIUM_EXE ?? '/home/antigravity/.cache/hyperframes/chrome/chrome-headless-shell/linux-152.0.7977.30/chrome-headless-shell-linux64/chrome-headless-shell';
const BASE = process.env.BASE ?? `http://127.0.0.1:${process.env.PORT ?? 5497}/harness/discover-store.html`;
const OUT = process.env.OUT ?? '/tmp/discover-store-shots';
mkdirSync(OUT, { recursive: true });
const SIZES = (process.env.SIZES ?? '1000x720,1366x768,1920x1080,2560x1440@1.5').split(',').map(x => {
    const [wh, dsf] = x.split('@'); const [w, h] = wh.split('x').map(Number); return { w, h, dsf: Number(dsf ?? 1) };
});
const THEMES = (process.env.THEMES ?? 'dark').split(',');
const only = process.argv.slice(2);
const SCENES = [
    ['phone-store', 'tab=apps&phone=1', ''],
    ['phone-store-page', 'tab=apps&phone=1', 'open:pocket-buzzer'],
    ['phone-store-works-on', 'tab=apps&phone=1', 'open:pocket-buzzer,bottom'],
    ['servers', 'tab=servers', ''],
    ['apps', 'tab=apps', ''],
    ['apps-bottom', 'tab=apps', 'bottom'],
    ['apps-category', 'tab=apps', 'cat:Games'],
    ['apps-search', 'tab=apps', 'search:trivia'],
    ['apps-search-none', 'tab=apps', 'search:zzz'],
    ['app-page', 'tab=apps', 'open:watch-party'],
    ['app-page-connected', 'tab=apps&s=long', 'open:pixel-trivia'],
    ['apps-ratings', 'tab=apps', ''],
    ['app-page-reviews', 'tab=apps', 'open:watch-party,bottom'],
    ['app-page-reviews-long', 'tab=apps&s=long', 'open:watch-party,bottom'],
    ['app-page-no-reviews', 'tab=apps', 'open:pixel-trivia,bottom'],
    ['app-page-cannot-review', 'tab=apps&s=noreview', 'open:event-calendar,bottom'],
    ['add-menu', 'tab=apps', 'menu'],
    ['preset', 'tab=apps&preset=1', ''],
    ['preset-page', 'tab=apps&preset=1', 'open:table-flip'],
    ['consent', 'tab=apps', 'consent'],
    ['minor', 'tab=apps&age=minor', 'cat:Games'],
    ['apps-only', 'tab=apps&tabs=apps', ''],
    ['apps-empty', 'tab=apps&s=empty', ''],
    ['apps-error', 'tab=apps&s=error', ''],
    ['bots', 'tab=bots', ''],
    ['bot-page', 'tab=bots', 'bot'],
    ['bot-add-menu', 'tab=bots', 'botmenu'],
    ['bot-add-wait', 'tab=bots&pv=slow', 'botadd'],
    ['bot-add-fail', 'tab=bots&pv=fail', 'botadd'],
    ['bot-add-ready', 'tab=bots', 'botadd'],
    ['bot-minor', 'tab=bots&age=minor', 'bot'],
    ['bots-preset', 'tab=bots&preset=1', ''],
    ['bots-preset-added', 'tab=bots&preset=1', 'bot'],
    ['bots-preset-arrow', 'tab=bots&preset=1', 'bot2,arrow'],
    ['preset-arrow', 'tab=apps&preset=1', 'arrow'],
    ['preset-long', 'tab=apps&preset=1&s=long', ''],
    ['long', 'tab=apps&s=long', ''],
    ['app-shots', 'tab=apps', 'open:watch-party,shots'],
    ['app-shots-long', 'tab=apps&s=long', 'open:watch-party,shots'],
    ['app-shot-viewer', 'tab=apps', 'open:watch-party,viewer'],
    ['broken', 'tab=apps&broken=1', ''],
];

const browser = await chromium.launch({ executablePath: exe, args: ['--no-sandbox'] });
let findings = 0, brokenCaught = 0;
for (const [id, qs, act] of SCENES) {
    if (only.length && !only.includes(id)) continue;
    for (const t of THEMES) for (const sz of SIZES) {
        const ctx = await browser.newContext({ viewport: { width: sz.w, height: sz.h }, deviceScaleFactor: sz.dsf });
        const p = await ctx.newPage();
        const errs = [];
        p.on('pageerror', e => errs.push(String(e)));
        await p.goto(`${BASE}?${qs}&theme=${t}`, { timeout: 90000 });
        await p.waitForSelector('[data-testid=discover-pane]', { timeout: 30000 });
        await p.waitForTimeout(1200);
        if (act === 'bottom') await p.evaluate(() => { for (const b of document.querySelectorAll('.dst-main, .dsc-body')) b.scrollTop = b.scrollHeight; });
        if (act.startsWith('cat:')) { await p.locator('.dst-side-item').filter({ hasText: act.slice(4) }).first().click(); await p.waitForTimeout(400); }
        if (act.startsWith('search:')) { await p.locator('.dsc-search input').fill(act.slice(7)); await p.waitForTimeout(500); }
        if (act.startsWith('open:')) { await p.locator(`[data-testid=dst-card][data-slug="${act.slice(5).split(',')[0]}"] .dst-card-open`).click(); await p.waitForTimeout(700); }
        if (act.endsWith(',bottom')) { await p.waitForTimeout(600); await p.evaluate(() => { for (const b of document.querySelectorAll('.dst-main, .dsc-body')) b.scrollTop = b.scrollHeight; }); await p.waitForTimeout(300); }
        if (act.endsWith(',shots') || act.endsWith(',viewer')) await p.locator('.dst-shots').scrollIntoViewIfNeeded();
        if (act.endsWith(',viewer')) { await p.locator('.dst-shot').first().click(); await p.waitForTimeout(700); }
        if (act === 'menu') { await p.locator('[data-testid=dst-card]').first().locator('[data-testid=dst-add-to-server] button').click(); await p.waitForTimeout(500); }
        if (act === 'consent') { await p.locator('[data-testid=dst-card][data-slug="table-flip"] [data-testid=dst-add-to-server] button').click(); await p.waitForTimeout(400); await p.getByRole('option', { name: /Pixel Farm/ }).click(); await p.waitForTimeout(700); }
        if (act === 'bot' || act === 'botmenu' || act === 'botadd') { await p.locator('.bdir-card-btn').first().click(); await p.waitForTimeout(900); }
        if (act === 'botmenu') { await p.locator('[data-testid=dst-add-to-server] button').click(); await p.waitForTimeout(500); }
        if (act.startsWith('bot2')) { await p.locator('.bdir-card-btn').nth(1).click(); await p.waitForTimeout(900); }
        if (act.endsWith('arrow')) { await p.locator('.dst-add-more button').first().click(); await p.waitForTimeout(600); }
        if (act === 'botadd') { await p.locator('[data-testid=dst-add-to-server] button').click(); await p.waitForTimeout(500); await p.getByRole('option').filter({ hasNot: p.locator('[disabled]') }).first().click(); await p.waitForTimeout(700); }
        await p.waitForTimeout(250);
        const bad = await p.evaluate(() => {
            const out = [];
            const vw = window.innerWidth, vh = window.innerHeight;
            if (document.documentElement.scrollWidth > vw + 1) out.push(`page scrolls sideways (${document.documentElement.scrollWidth} > ${vw})`);
            const roots = [...document.querySelectorAll('.dsc-root, .dlg-card, [role=listbox], [role=menu]')];
            if (!roots.length) out.push('no page root');
            for (const root of roots) for (const el of [root, ...root.querySelectorAll('*')]) {
                const r = el.getBoundingClientRect();
                if (r.width === 0 || r.height === 0) continue;
                const cs = getComputedStyle(el);
                if (cs.visibility === 'hidden' || el.closest('.sr-only, .dsc-sr')) continue;
                // Inside a sideways-scrolling strip (narrow side list) an item may sit past the edge on purpose.
                let clip = el.parentElement, clipped = false;
                while (clip && clip !== document.body) { const o = getComputedStyle(clip).overflowX; if (o === 'auto' || o === 'scroll') { const cr = clip.getBoundingClientRect(); clipped = cr.right <= vw + 1 && cr.left >= -1; break; } clip = clip.parentElement; }
                if (clipped) continue;
                if (r.right > vw + 1 || r.left < -1) out.push(`off-screen: ${String(el.className).slice(0, 40) || el.tagName} (${Math.round(r.left)}..${Math.round(r.right)})`);
                if (r.bottom > vh + 1 && (el.closest('.dlg-card, [role=listbox]')) && !el.closest('.dlg-body, [role=listbox] [role=option]')) out.push(`below the window: ${String(el.className).slice(0, 40) || el.tagName}`);
                if (el.children.length === 0 && el.textContent.trim() && el.scrollWidth > el.clientWidth + 1 && cs.overflowX !== 'visible' && cs.textOverflow !== 'ellipsis' && cs.overflowX !== 'auto' && cs.overflowX !== 'scroll' && !(cs.webkitLineClamp && cs.webkitLineClamp !== 'none')) out.push(`clipped text: "${el.textContent.trim().slice(0, 40)}"`);
            }
            for (const sc of document.querySelectorAll('.dst-main, .dsc-body, .bdir-results, .dlg-body')) if (sc.scrollWidth > sc.clientWidth + 1) out.push(`pane scrolls sideways: ${String(sc.className).slice(0, 40)}`);
            return [...new Set(out)].slice(0, 8);
        });
        if (errs.length) bad.push(...errs.map(e => 'pageerror: ' + e.slice(0, 160)));
        const tag = `${id}__${t}__${sz.w}x${sz.h}${sz.dsf !== 1 ? '@' + sz.dsf : ''}`;
        if (id === 'broken') { if (bad.length) brokenCaught++; else { findings++; console.log('FINDINGS', tag, ['negative control NOT caught']); } }
        else if (bad.length) { findings += bad.length; console.log('FINDINGS', tag, bad); }
        await p.screenshot({ path: `${OUT}/${tag}.png` });
        await ctx.close();
    }
}
await browser.close();
console.log(`done; findings=${findings}; negative control caught at ${brokenCaught} size(s)`);
