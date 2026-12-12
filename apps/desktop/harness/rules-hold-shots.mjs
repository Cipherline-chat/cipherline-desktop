// Screenshots of the composer rules notes at the four desktop window sizes, with an overflow check (every note and its Retry inside the
// chat pane, nothing scrolling sideways). `?broken=1` must FAIL the check, proving it can.
//   npx vite --config harness/rules-hold.vite.config.ts      (serves :5341)
//   node harness/rules-hold-shots.mjs                        (env: OUT=<dir> BASE PW_CHROMIUM_EXE)
import { createRequire } from 'node:module';
import { mkdirSync } from 'node:fs';
const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PW_CORE ?? '/home/antigravity/Cipherline/node_modules/playwright-core');
const exe = process.env.PW_CHROMIUM_EXE ?? '/home/antigravity/.cache/ms-playwright/chromium_headless_shell-1243/chrome-headless-shell-linux64/chrome-headless-shell';
const BASE = process.env.BASE ?? 'http://127.0.0.1:5341/harness/rules-hold.html';
const OUT = process.env.OUT ?? '/tmp/rules-hold-shots';
mkdirSync(OUT, { recursive: true });
const sizes = [['1000x720', 1000, 720, 1], ['1366x768', 1366, 768, 1], ['1920x1080', 1920, 1080, 1], ['2560x1440@1.5', 1706, 960, 1.5]];
let failures = 0;
const check = async (page) => page.evaluate(() => {
    const pane = document.querySelector('[data-testid=chat-pane]').getBoundingClientRect();
    const bad = [];
    for (const el of document.querySelectorAll('[data-rules-note] > div, [data-testid=rules-note-retry], [data-testid=broken]')) {
        const r = el.getBoundingClientRect();
        if (r.left < pane.left - 0.5 || r.right > pane.right + 0.5 || el.scrollWidth > el.clientWidth + 1) bad.push(el.getAttribute('data-testid') ?? el.parentElement?.getAttribute('data-rules-note'));
    }
    return bad;
});
const browser = await chromium.launch({ executablePath: exe, args: ['--no-sandbox'] });
try {
    for (const [name, w, h, dsf] of sizes) {
        const ctx = await browser.newContext({ viewport: { width: w, height: h }, deviceScaleFactor: dsf });
        const page = await ctx.newPage();
        page.on('pageerror', e => { failures++; console.log('FAIL pageerror ' + e.message); });
        await page.goto(BASE); await page.waitForTimeout(900);
        const bad = await check(page);
        const retry = await page.locator('[data-testid=rules-note-retry]').count();
        console.log(`${bad.length || retry !== 1 ? 'FAIL' : 'PASS'} ${name}: overflow=${JSON.stringify(bad)} retryButtons=${retry}`);
        if (bad.length || retry !== 1) failures++;
        await page.screenshot({ path: `${OUT}/rules-hold-${name}.png` });
        if (name === '1000x720') {
            await page.goto(BASE + '?broken=1'); await page.waitForTimeout(600);
            const b = await check(page);
            console.log(`${b.includes('broken') ? 'PASS' : 'FAIL'} broken case is caught: ${JSON.stringify(b)}`);
            if (!b.includes('broken')) failures++;
        }
        await ctx.close();
    }
} finally { await browser.close(); }
process.exit(failures ? 1 : 0);
