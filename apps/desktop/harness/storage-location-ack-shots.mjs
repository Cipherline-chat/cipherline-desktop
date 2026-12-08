// Storage-location move dialog: the two acknowledgement checkboxes, at the four desktop sizes.
//   npx vite --config harness/storage-location-ack.vite.config.ts   (serves :5331)
//   node harness/storage-location-ack-shots.mjs                     (env: OUT=<dir> BASE PW_CHROMIUM_EXE)
import { createRequire } from 'node:module';
import { mkdirSync } from 'node:fs';
const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PW_CORE ?? '/home/antigravity/Cipherline/node_modules/playwright-core');
const exe = process.env.PW_CHROMIUM_EXE ?? '/home/antigravity/.cache/ms-playwright/chromium_headless_shell-1243/chrome-headless-shell-linux64/chrome-headless-shell';
const BASE = process.env.BASE ?? 'http://127.0.0.1:5331/harness/storage-location-ack.html';
const OUT = process.env.OUT ?? '/tmp/slc-ack-shots';
mkdirSync(OUT, { recursive: true });
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const sizes = [['min-1000x720', 1000, 720, 1], ['laptop-1366x768', 1366, 768, 1], ['large-1920x1080', 1920, 1080, 1], ['hidpi-1280x800@1.5', 1280, 800, 1.5]];
let failures = 0;
const fail = (m) => { failures++; console.log('FAIL ' + m); };
const browser = await chromium.launch({ executablePath: exe, args: ['--no-sandbox', '--no-proxy-server'] });
try {
    for (const [name, w, h, dsf] of sizes) {
        const ctx = await browser.newContext({ viewport: { width: w, height: h }, deviceScaleFactor: dsf });
        const page = await ctx.newPage();
        page.on('pageerror', e => fail('pageerror ' + e.message));
        await page.goto(BASE, { waitUntil: 'domcontentloaded', timeout: 180000 });
        await page.getByText('Change location…').waitFor({ timeout: 180000 });
        await page.getByText('Change location…').click();
        await sleep(600);
        const cont = page.getByRole('button', { name: /Choose a folder/ });
        if (!(await cont.isDisabled())) fail(`${name} continue enabled before tick`);
        await page.screenshot({ path: `${OUT}/${name}-key-unticked.png` });
        const box = page.getByRole('checkbox', { name: /saved my recovery key/ });
        const bb = await box.boundingBox();
        if (!bb || bb.x < 0 || bb.x + bb.width > w || bb.y < 0 || bb.y + bb.height > h) fail(`${name} key checkbox off-screen`);
        // Keyboard: focus + Space toggles it.
        await box.focus(); await page.keyboard.press('Space'); await sleep(400);
        if ((await box.getAttribute('aria-checked')) !== 'true') fail(`${name} Space did not tick`);
        if (await cont.isDisabled()) fail(`${name} continue still disabled after tick`);
        await page.screenshot({ path: `${OUT}/${name}-key-ticked.png` });
        await cont.click(); await sleep(700);
        const ack = page.getByRole('checkbox', { name: /use this folder anyway/ });
        await ack.scrollIntoViewIfNeeded();
        const go = page.getByRole('button', { name: 'Restart and move' });
        if (!(await go.isDisabled())) fail(`${name} move enabled before ack`);
        await page.screenshot({ path: `${OUT}/${name}-review-unticked.png` });
        await ack.click(); await sleep(400);
        if (await go.isDisabled()) fail(`${name} move still disabled after ack`);
        const over = await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1);
        if (over) fail(`${name} horizontal overflow`);
        await page.screenshot({ path: `${OUT}/${name}-review-ticked.png` });
        console.log(`DONE ${name}`);
        await ctx.close();
    }
} finally { await browser.close(); }
console.log(failures ? `${failures} failures` : 'ALL PASS');
process.exit(failures ? 1 : 0);
