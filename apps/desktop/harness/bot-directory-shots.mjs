// Screenshots + layout checks of the bot directory and the read-only install review at the owner's four window sizes.
//   APPS_PORT=5611 npx vite --config harness/apps-ui.vite.config.ts   then   BASE=http://127.0.0.1:5611/harness/apps-ui.html node harness/bot-directory-shots.mjs
// The same overflow check runs once on a deliberately broken card (900 px wide) and MUST fail there.
import { createRequire } from 'node:module';
import { mkdirSync } from 'node:fs';
const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PW_CORE ?? '/home/antigravity/.local/share/playwright-mcp/node_modules/playwright-core');
const BASE = process.env.BASE ?? 'http://127.0.0.1:5611/harness/apps-ui.html';
const OUT = process.env.OUT ?? '/tmp/bot-directory-shots';
mkdirSync(OUT, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const sizes = [['1000x720', 1000, 720, 1], ['1366x768', 1366, 768, 1], ['1920x1080', 1920, 1080, 1], ['2560x1440@1.5', 1706, 960, 1.5]];
const scenes = (process.env.SCENES ?? 'browse,search,category,detail,hero,install,report,empty,blocked').split(',');
let failures = 0;
const check = (ok, msg) => { console.log(`${ok ? 'PASS' : 'FAIL'} ${msg}`); if (!ok) failures++; };

async function layout(page) {
    return page.evaluate(() => {
        const out = [];
        const vw = innerWidth, vh = innerHeight;
        if (document.scrollingElement.scrollWidth > vw + 1) out.push('page scrolls sideways');
        for (const d of document.querySelectorAll('[role=dialog], .mcard, [role=listbox]')) {
            const r = d.getBoundingClientRect();
            if (!r.width) continue;
            if (r.left < -1 || r.top < -1 || r.right > vw + 1 || r.bottom > vh + 1) out.push(`${d.className} leaves the window (${Math.round(r.left)},${Math.round(r.top)} ${Math.round(r.width)}x${Math.round(r.height)})`);
            for (const el of d.querySelectorAll('*')) {
                const e = el.getBoundingClientRect();
                if (!e.width || !e.height) continue;
                const cs = getComputedStyle(el);
                if (cs.position === 'fixed') continue;
                // Inside a scrolling ancestor that clips horizontally? then it must not exceed it.
                if (e.right > r.right + 1 || e.left < r.left - 1) { out.push(`${el.className || el.tagName} sticks out of the dialog`); break; }
            }
            for (const sc of d.querySelectorAll('.bdir-results, .dlg-body, .bdir-cats')) {
                const cs = getComputedStyle(sc);
                if (sc.scrollWidth > sc.clientWidth + 1 && cs.overflowX !== 'auto' && cs.overflowX !== 'scroll') out.push(`${sc.className} has hidden sideways overflow`);
                if (sc.classList.contains('bdir-results') && sc.scrollWidth > sc.clientWidth + 1) out.push('results scroll sideways');
            }
        }
        for (const el of document.querySelectorAll('.mcard *')) {
            const cs = getComputedStyle(el);
            if (el.children.length === 0 && el.clientWidth > 0 && el.scrollWidth > el.clientWidth + 1 && cs.overflowX === 'hidden' && cs.textOverflow !== 'ellipsis' && !cs.webkitLineClamp?.match(/\d/)) { out.push(`text clipped in ${el.className || el.tagName}`); break; }
        }
        return out;
    });
}

async function open(page, scene, theme, extra = '') {
    const qs = scene === 'empty' ? '&empty=1' : scene === 'blocked' ? '&noinstall=1' : '';
    await page.goto(`${BASE}?scene=settings&theme=${theme}${qs}${extra}`, { timeout: 300000, waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => window.__ready === true, null, { timeout: 180000 });
    await sleep(400);
    await page.getByRole('button', { name: 'Cipherline Store' }).click();
    await page.waitForSelector('.bdir-card-btn, .bdir-empty', { timeout: 10000 });
    await page.waitForSelector('.bdir-icon', { timeout: 3000 }).catch(() => undefined); // pictures decode
    await sleep(500);
    if (scene === 'search') { await page.getByRole('textbox', { name: 'Search bots' }).fill('poll'); await sleep(700); }
    if (scene === 'category') { await page.locator('.bdir-cat', { hasText: 'Moderation' }).click(); await sleep(600); }
    if (['detail', 'hero', 'install', 'report', 'blocked'].includes(scene)) {
        await page.locator('.bdir-card-btn').first().click();
        await page.waitForSelector('.bdir-hero', { timeout: 10000 });
        await sleep(400);
        if (scene !== 'hero') await page.locator('.bcs-info').first().click().catch(() => undefined);
        else await sleep(600); // pictures decode
        await sleep(200);
    }
    if (scene === 'install') { await page.getByRole('button', { name: 'Add to server' }).click(); await page.waitForSelector('.bcs', { timeout: 10000 }); await sleep(500); }
    if (scene === 'report') { await page.getByRole('button', { name: 'Report this bot' }).click(); await sleep(500); }
}

const browser = await chromium.launch({ args: ['--no-sandbox'] });
try {
    {
        const ctx = await browser.newContext({ viewport: { width: 1000, height: 720 } });
        const page = await ctx.newPage();
        await open(page, 'browse', 'dark');
        await page.addStyleTag({ content: '.bdir-card-btn{min-width:900px!important}' });
        await sleep(200);
        const p = await layout(page);
        check(p.length > 0, `overflow check catches a deliberately broken card (${p[0] ?? 'nothing found'})`);
        await ctx.close();
    }
    for (const [label, w, h, dsf] of sizes) {
        for (const scene of scenes) {
            for (const theme of (scene === 'browse' || scene === 'hero') && label === '1366x768' ? ['dark', 'light'] : ['dark']) {
                const ctx = await browser.newContext({ viewport: { width: w, height: h }, deviceScaleFactor: dsf });
                const page = await ctx.newPage();
                const errs = [];
                page.on('pageerror', (e) => errs.push(String(e)));
                await open(page, scene, theme);
                const p = await layout(page);
                check(p.length === 0 && errs.length === 0, `${label} ${scene} ${theme}${p.length ? ': ' + p.join('; ') : ''}${errs.length ? ' errors: ' + errs.join('; ') : ''}`);
                await page.screenshot({ path: `${OUT}/${scene}-${theme}-${label}.png` });
                await ctx.close();
            }
        }
    }
} finally { await browser.close(); }
console.log(failures ? `${failures} FAILED` : 'ALL PASS');
process.exit(failures ? 1 : 0);
