// Opens "Lock after inactivity" and picks an option at real display scales and window sizes. Fails on any
// page error (the shipped crash was React error 185 on opening, at 2.1x and 2.4x here) or a menu outside the window.
// Uses --force-device-scale-factor, not Playwright's deviceScaleFactor: only the former snaps borders to
// device pixels the way a real display does, which is what the crash needed.
//   npx vite --config harness/lock-select.vite.config.ts      (serves :5347)
//   node harness/lock-select-shots.mjs                        (env: OUT=<dir> BASE PW_CORE PW_CHROMIUM_EXE)
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PW_CORE ?? 'playwright');
const BASE = process.env.BASE ?? 'http://127.0.0.1:5347/harness/lock-select.html';
const OUT = process.env.OUT;
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const SCALES = [1, 1.25, 1.5, 1.75, 2, 2.1, 2.25, 2.4, 2.5];
const SIZES = [[1000, 720], [1366, 768], [1920, 1080]];
const failures = [];
let runs = 0;
for (const scale of SCALES) {
    const browser = await chromium.launch({
        executablePath: process.env.PW_CHROMIUM_EXE || undefined,
        args: ['--no-sandbox', `--force-device-scale-factor=${scale}`],
        ignoreDefaultArgs: ['--hide-scrollbars'],
    });
    try {
        for (const [width, height] of SIZES) for (const near of ['top', 'bottom']) {
            runs++;
            const page = await browser.newPage({ viewport: null });
            page.setDefaultTimeout(60000);
            const errors = [];
            page.on('pageerror', e => errors.push(e.message));
            const cdp = await page.context().newCDPSession(page);
            const { windowId } = await cdp.send('Browser.getWindowForTarget');
            await cdp.send('Browser.setWindowBounds', { windowId, bounds: { width, height } });
            await page.goto(`${BASE}?top=${near === 'top' ? 0 : height - 330}`);
            const trigger = page.locator('.sd-row', { hasText: 'Lock after inactivity' }).locator('.selt');
            await trigger.evaluate((el, n) => el.scrollIntoView({ block: n === 'top' ? 'start' : 'end' }), near);
            await trigger.click();
            await sleep(450);
            if (!errors.length) {
                const off = await page.evaluate(() => {
                    const r = document.querySelector('.selm').getBoundingClientRect();
                    return r.top < 0 || r.left < 0 || r.bottom > innerHeight + 1 || r.right > innerWidth + 1;
                });
                if (off) errors.push('menu leaves the window');
                // With room below, the menu must not scroll (a scrollbar wraps the longest label).
                const scrolls = await page.evaluate(() => { const m = document.querySelector('.selm'); return m.scrollHeight > m.clientHeight + 1; });
                if (scrolls && near === 'top') errors.push('menu scrolls although there is room');
                if (OUT && scale === 2.1 && near === 'top') await page.screenshot({ path: `${OUT}/lock-select-${width}.png` });
                await page.locator('.selm button', { hasText: '15 minutes' }).click({ timeout: 5000 }).catch(e => errors.push(e.message.split('\n')[0]));
                await sleep(500);
                if (!errors.length && !(await trigger.innerText()).includes('15 minutes')) errors.push('pick did not stick');
            }
            if (errors.length) failures.push(`scale=${scale} ${width}x${height} ${near}: ${errors[0].slice(0, 120)}`);
            await page.close();
        }
    } finally { await browser.close(); }
}
console.log(failures.join('\n'));
console.log(`${runs - failures.length}/${runs} clean`);
process.exit(failures.length ? 1 : 0);
