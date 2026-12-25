// Screenshots and layout checks for harness/ab-status.html.   node harness/ab-status-shots.mjs <outDir>
import { createRequire } from 'node:module';
import { mkdirSync, readFileSync } from 'node:fs';
import * as path from 'node:path';
const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PW_CORE ?? '/home/antigravity/Cipherline/node_modules/playwright-core');
const OUT = process.argv[2] ?? '/tmp/ab-status-shots';
// The built harness, served from disk by the browser's own request interception (no dev server).
const DIST = process.argv[3] ?? '/tmp/ab-status-dist';
const BASE = 'http://ab.test/harness/ab-status.html';
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.wasm': 'application/wasm', '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.png': 'image/png' };
mkdirSync(OUT, { recursive: true });
let failures = 0;
const check = (name, ok, extra = '') => { if (!ok) failures++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${extra ? '  ' + extra : ''}`); };
const browser = await chromium.launch({ executablePath: process.env.PW_CHROMIUM_EXE ?? '/usr/bin/google-chrome', args: ['--no-sandbox'] });
const serve = (target) => target.route('http://ab.test/**', (route) => {
    const file = path.join(DIST, new URL(route.request().url()).pathname);
    try { return route.fulfill({ body: readFileSync(file), contentType: TYPES[path.extname(file)] ?? 'application/octet-stream' }); }
    catch { return route.fulfill({ status: 404, body: '' }); }
});
const SIZES = [['1000x720', 1000, 720, 1], ['1366x768', 1366, 768, 1], ['1920x1080', 1920, 1080, 1], ['1366x768@1.5', 1366, 768, 1.5]];
/** Things that stick out of the window, or out of their own card. */
const overflow = (page) => page.evaluate(() => {
    const bad = [];
    if (document.documentElement.scrollWidth > innerWidth) bad.push('page scrolls sideways');
    for (const s of document.querySelectorAll('[data-shot], [role="dialog"]')) {
        const box = s.getBoundingClientRect();
        for (const el of s.querySelectorAll('button, .mapp-toofar, .mapp-prox, .pfa-row, .fa-card, p')) {
            const r = el.getBoundingClientRect();
            if (r.width && (r.right > box.right + 1 || r.left < box.left - 1)) bad.push(`${el.className || el.tagName} out of ${s.dataset.shot ?? 'dialog'}`);
        }
    }
    return bad;
});
for (const theme of ['dark', 'light', 'midnight', 'hc-dark', 'hc-light']) {
    for (const [label, width, height, scale] of theme === 'dark' || theme === 'light' ? SIZES : [SIZES[1]]) {
        for (const scene of ['main', 'ask']) {
            const ctx = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: scale });
            await serve(ctx); const page = await ctx.newPage(); page.setDefaultTimeout(180000);
            const errors = [];
            page.on('pageerror', (e) => errors.push(e.message));
            await page.goto(`${BASE}?theme=${theme}&scene=${scene}&long=${width === 1000 ? 1 : ''}`);
            await page.waitForSelector(scene === 'ask' ? '[role="dialog"]' : '.mapp-prox', { timeout: 120000 }).catch(() => errors.push('did not render'));
            await page.waitForTimeout(500);
            const bad = [...errors, ...(await overflow(page))];
            check(`${theme} ${label} ${scene}`, bad.length === 0, bad.join('; '));
            await page.screenshot({ path: `${OUT}/${scene}-${theme}-${label}.png` });
            await ctx.close();
        }
    }
}
// Keyboard only: Off is reachable and works; the question takes focus and "Turn on" is reachable.
{
    const page = await browser.newPage({ viewport: { width: 1366, height: 768 } }); page.setDefaultTimeout(180000); await serve(page); await serve(page);
    await page.goto(`${BASE}?theme=dark`);
    await page.waitForSelector('.mapp-prox');
    let found = false;
    for (let i = 0; i < 40 && !found; i++) { await page.keyboard.press('Tab'); found = await page.evaluate(() => document.activeElement?.getAttribute('aria-label') === 'Turn proximity off'); }
    check('keyboard reaches Off', found);
    if (found) await page.screenshot({ path: `${OUT}/focus-off.png` });
    await page.keyboard.press('Enter');
    await page.waitForTimeout(200);
    check('Enter on Off takes the line away', (await page.$('.mapp-prox')) === null);
    await page.goto(`${BASE}?theme=dark&scene=ask`);
    await page.waitForSelector('[role="dialog"]');
    await page.waitForTimeout(400);
    check('the question holds focus', await page.evaluate(() => !!document.activeElement?.closest('[role="dialog"]')));
    await page.keyboard.press('Escape');
    await page.waitForTimeout(500);
    check('Escape answers "not now"', (await page.$('[role="dialog"]')) === null);
    await page.close();
}
// The overflow check itself: one deliberately broken case must be caught.
{
    const page = await browser.newPage({ viewport: { width: 1000, height: 720 } }); page.setDefaultTimeout(180000); await serve(page); await serve(page);
    await page.goto(`${BASE}?theme=dark`);
    await page.waitForSelector('.mapp-prox');
    await page.addStyleTag({ content: '.mapp-prox{width:600px!important;flex:none}' });
    check('the check catches a broken layout', (await overflow(page)).length > 0);
    await page.close();
}
await browser.close();
console.log(failures ? `${failures} FAILED` : 'all passed');
process.exit(failures ? 1 : 0);
