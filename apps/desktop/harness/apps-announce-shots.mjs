// "Apps and bots are here" at the owner's window sizes, plus fit/overflow checks.
//   npx vite --config harness/apps-announce.vite.config.ts   (serves :5342)
//   node harness/apps-announce-shots.mjs                     (env: OUT=<dir>)
import { createRequire } from 'node:module';
import { mkdirSync } from 'node:fs';
const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PW_CORE ?? '/home/antigravity/.local/share/playwright-mcp/node_modules/playwright-core');
const exe = process.env.PW_CHROMIUM_EXE ?? '/usr/bin/google-chrome-stable';
const BASE = process.env.BASE ?? 'http://127.0.0.1:5342/harness/apps-announce.html';
const OUT = process.env.OUT ?? '/tmp/apps-announce-shots';
mkdirSync(OUT, { recursive: true });
const sizes = [['1000x720', 1000, 720, 1], ['1366x768', 1366, 768, 2], ['1920x1080', 1920, 1080, 1], ['390x760', 390, 760, 2]];
let failures = 0;
const browser = await chromium.launch({ executablePath: exe, args: ['--no-sandbox', '--headless=new'] });
try {
    for (const theme of ['', 'light']) {
        for (const [name, w, h, dsf] of sizes) {
            const page = await browser.newPage({ viewport: { width: w, height: h }, deviceScaleFactor: dsf });
            page.on('pageerror', (e) => { failures++; console.log('FAIL pageerror ' + e.message); });
            await page.goto(`${BASE}${theme ? '?theme=' + theme : ''}`, { waitUntil: 'domcontentloaded', timeout: 90000 });
            await page.waitForSelector('.aan-door', { timeout: 90000 });
            await page.waitForTimeout(2200);
            const r = await page.evaluate(() => {
                const card = document.querySelector('[role=dialog]');
                const b = card.getBoundingClientRect();
                const out = [...card.querySelectorAll('.aan-door, .aan-bot, .aan-say, .aan-keys, button')].filter((el) => {
                    const r = el.getBoundingClientRect();
                    return r.width > 0 && (r.left < b.left - .5 || r.right > b.right + .5);
                }).map((el) => String(el.className));
                return { b: { x: b.x, y: b.y, w: b.width, h: b.height }, out, hscroll: document.documentElement.scrollWidth > innerWidth + 1 };
            });
            const fits = r.b.x >= 0 && r.b.y >= 0 && r.b.x + r.b.w <= w + .5 && r.b.y + r.b.h <= h + .5;
            const ok = fits && !r.hscroll && !r.out.length;
            if (!ok) failures++;
            console.log(`${ok ? 'PASS' : 'FAIL'} ${theme || 'dark'} ${name} ${JSON.stringify(r)}`);
            await page.screenshot({ path: `${OUT}/${theme || 'dark'}-${name}.png` });
            await page.close();
        }
    }
} finally { await browser.close(); }
process.exit(failures ? 1 : 0);
