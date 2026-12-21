// Store reviews (S6): screenshots + layout checks of the REAL StoreReviewsSection on a bot's store page (and the rating
// badge on the store cards) at the owner's window sizes. The same check runs once on a deliberately broken review
// (1400 px wide) and MUST fail there.
//   APPS_PORT=5611 npx vite --config harness/apps-ui.vite.config.ts   then
//   BASE=http://127.0.0.1:5611/harness/apps-ui.html OUT=<dir> node harness/store-reviews-shots.mjs
import { createRequire } from 'node:module';
import { mkdirSync } from 'node:fs';
const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PW_CORE ?? '/home/antigravity/.local/share/playwright-mcp/node_modules/playwright-core');
const BASE = process.env.BASE ?? 'http://127.0.0.1:5611/harness/apps-ui.html';
const OUT = process.env.OUT ?? '/tmp/store-reviews-shots';
mkdirSync(OUT, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const sizes = [['1000x720', 1000, 720, 1], ['1366x768', 1366, 768, 1], ['1920x1080', 1920, 1080, 1], ['2560x1440@1.5', 1706, 960, 1.5]];
const scenes = (process.env.SCENES ?? 'browse,reviews,write,mine,dev,report,soon,none').split(',');
let failures = 0;
const check = (ok, msg) => { console.log(`${ok ? 'PASS' : 'FAIL'} ${msg}`); if (!ok) failures++; };

async function layout(page) {
    return page.evaluate(() => {
        const out = [];
        const vw = innerWidth, vh = innerHeight;
        if (document.scrollingElement.scrollWidth > vw + 1) out.push('page scrolls sideways');
        for (const d of document.querySelectorAll('[role=dialog]')) {
            const r = d.getBoundingClientRect();
            if (!r.width) continue;
            if (r.left < -1 || r.top < -1 || r.right > vw + 1 || r.bottom > vh + 1) out.push(`dialog ${d.className} leaves the window`);
        }
        const sec = document.querySelector('.srev');
        if (sec) {
            const sr = sec.getBoundingClientRect();
            for (const el of sec.querySelectorAll('*')) {
                const e = el.getBoundingClientRect();
                if (!e.width || !e.height) continue;
                if (e.right > sr.right + 1 || e.left < sr.left - 1) { out.push(`${el.className || el.tagName} sticks out of the reviews section`); break; }
                if (el.scrollWidth > el.clientWidth + 1 && el.clientWidth > 0) {
                    const cs = getComputedStyle(el);
                    if (cs.overflowX !== 'auto' && cs.overflowX !== 'scroll' && cs.textOverflow !== 'ellipsis' && cs.overflowX !== 'visible') { out.push(`${el.className} clips sideways`); break; }
                }
            }
            for (const b of sec.querySelectorAll('button')) {
                const e = b.getBoundingClientRect();
                if (e.width && e.width < 16) out.push(`button "${b.textContent.trim().slice(0, 20)}" is ${Math.round(e.width)} px wide`);
            }
        }
        return out;
    });
}

async function open(page, scene, theme) {
    const rv = { mine: 'mine', dev: 'dev', soon: 'soon', none: 'none' }[scene] ?? '';
    await page.goto(`${BASE}?scene=settings&theme=${theme}${rv ? '&rv=' + rv : ''}`, { timeout: 300000, waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => window.__ready === true, null, { timeout: 180000 });
    await sleep(400);
    await page.getByRole('button', { name: 'Cipherline Store' }).click();
    await page.waitForSelector('.bdir-card-btn', { timeout: 10000 });
    await sleep(600);
    if (scene === 'browse') return;
    await page.locator('.bdir-card-btn').first().click();
    await page.waitForSelector('.srev', { timeout: 10000 });
    await page.waitForSelector('.srev-top', { timeout: 10000 });
    await sleep(300);
    if (scene === 'write') {
        await page.locator('.srev-pick-stars [role=radio]').nth(3).click();
        await page.locator('.srev-compose textarea').fill('Great for support tickets. '.repeat(12));
    }
    if (scene === 'dev') await page.locator('.srev-item-actions button', { hasText: 'Reply' }).first().click();
    if (scene === 'report') { await page.locator('.srev-item-actions button', { hasText: 'Report' }).first().click(); await sleep(400); return; }
    await page.evaluate(() => document.querySelector(scene === 'write' || scene === 'dev' ? '.srev-compose, .srev-reply-compose' : '.srev')?.scrollIntoView({ block: 'start' }), null).catch(() => undefined);
    await page.evaluate((s) => document.querySelector(s === 'dev' ? '.srev-reply-compose' : '.srev')?.scrollIntoView({ block: 'start' }), scene);
    await sleep(300);
}

const browser = await chromium.launch({ executablePath: process.env.CHROME ?? '/usr/bin/google-chrome', args: ['--no-sandbox'] });
try {
    {
        const ctx = await browser.newContext({ viewport: { width: 1000, height: 720 } });
        const page = await ctx.newPage();
        await open(page, 'reviews', 'dark');
        await page.addStyleTag({ content: '.srev-item-body{min-width:1400px!important;white-space:nowrap!important}' });
        await sleep(200);
        const p = await layout(page);
        check(p.length > 0, `overflow check catches a deliberately broken review (${p[0] ?? 'nothing found'})`);
        await ctx.close();
    }
    for (const [label, w, h, dsf] of sizes) {
        for (const scene of scenes) {
            for (const theme of scene === 'reviews' && label === '1366x768' ? ['dark', 'light'] : ['dark']) {
                const ctx = await browser.newContext({ viewport: { width: w, height: h }, deviceScaleFactor: dsf });
                const page = await ctx.newPage();
                const errs = [];
                page.on('pageerror', (e) => errs.push(String(e)));
                try { await open(page, scene, theme); } catch (e) { errs.push('open: ' + String(e).slice(0, 160)); }
                const p = await layout(page);
                check(p.length === 0 && errs.length === 0, `${label} ${scene} ${theme}${p.length ? ': ' + p.join('; ') : ''}${errs.length ? ' errors: ' + errs.join('; ') : ''}`);
                await page.screenshot({ path: `${OUT}/${scene}-${theme}-${label}.png` });
                await ctx.close();
            }
        }
    }
} finally { await browser.close(); }
console.log(failures ? `${failures} FAILED` : 'all passed');
process.exit(failures ? 1 : 0);
