// The command form's suggestion list must never be cut off (dropdown clipping, 2026-12-25).
//   APPS_PORT=5471 npx vite --config harness/apps-ui.vite.config.ts   then   OUT=/tmp/ac node harness/apps-ac-shots.mjs
// "Cut off" = some part of the list is outside the window, or something else is painted over / clips it.
import { createRequire } from 'node:module';
import { mkdirSync } from 'node:fs';
const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PW_CORE ?? '/home/antigravity/.local/share/playwright-mcp/node_modules/playwright-core');
const BASE = process.env.BASE ?? 'http://127.0.0.1:5471/harness/apps-ui.html';
const OUT = process.env.OUT ?? '/tmp/apps-ac-shots';
mkdirSync(OUT, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const sizes = [['1000x720', 1000, 720, 1], ['1366x768', 1366, 768, 1], ['1920x1080', 1920, 1080, 1], ['2560x1440@1.5', 1706, 960, 1.5]];
let failures = 0;
const check = (ok, msg) => { console.log(`${ok ? 'PASS' : 'FAIL'} ${msg}`); if (!ok) failures++; };
const fullyShown = (page, sel) => page.evaluate((s) => {
    const el = document.querySelector(s);
    if (!el) return 'missing';
    const r = el.getBoundingClientRect();
    if (r.left < 0 || r.top < 0 || r.right > innerWidth || r.bottom > innerHeight) return `leaves the window ${Math.round(r.top)}..${Math.round(r.bottom)} of ${innerHeight}`;
    for (const [x, y] of [[r.left + 8, r.top + 8], [r.right - 8, r.top + 8], [r.left + 8, r.bottom - 8], [r.right - 8, r.bottom - 8]]) {
        if (!el.contains(document.elementFromPoint(x, y))) return `covered or clipped at ${Math.round(x)},${Math.round(y)}`;
    }
    return 'ok';
}, sel);

const browser = await chromium.launch(process.env.PW_CHROMIUM_EXE ? { executablePath: process.env.PW_CHROMIUM_EXE } : {});
for (const theme of ['dark', 'light']) {
    for (const [name, w, h, dpr] of sizes) {
        const page = await browser.newPage({ viewport: { width: w, height: h }, deviceScaleFactor: dpr });
        await page.goto(`${BASE}?scene=palette&theme=${theme}&ac=1`, { timeout: 180000 });
        await page.waitForFunction(() => window.__ready === true, null, { timeout: 180000 });
        await sleep(600);
        await page.focus('[data-testid=composer]');
        await page.keyboard.type('ticket op');
        await sleep(300);
        await page.keyboard.press('Enter');
        await sleep(600);
        await page.keyboard.type('a');
        await page.waitForSelector('.app-ac-item', { timeout: 10000 }).catch(() => undefined);
        await sleep(300);
        const items = await page.locator('.app-ac-item').count();
        const res = await fullyShown(page, '.app-ac');
        check(items === 8 && res === 'ok', `${name} ${theme} suggestions: ${items} items, ${res}`);
        await page.screenshot({ path: `${OUT}/ac-${name}-${theme}.png` });
        if (items) {
            await page.locator('.app-ac-item').last().click();
            await sleep(200);
            check(await page.locator('.app-cmdform-input').first().inputValue() === 'Something else entirely', `${name} ${theme} picking the last suggestion fills the field`);
        }
        // Much bigger by default, drag to resize, size kept; running the command puts the cursor back.
        const box = () => page.locator('.app-cmdform').boundingBox();
        const b0 = await box();
        check(b0.height >= 320 && b0.y >= 0, `${name} ${theme} form is roomy and in the window: ${Math.round(b0.width)}x${Math.round(b0.height)} at y=${Math.round(b0.y)}`);
        const drag = async (sel, dx, dy) => {
            const g = await page.locator(sel).boundingBox();
            await page.mouse.move(g.x + g.width / 2, g.y + g.height / 2);
            await page.mouse.down();
            await page.mouse.move(g.x + g.width / 2 + dx, g.y + g.height / 2 + dy, { steps: 6 });
            await page.mouse.up();
            await sleep(150);
        };
        await drag('.app-cmdform-grip', 0, -2000);
        const big = await box();
        check(big.height > b0.height && big.y >= 0, `${name} ${theme} dragged up: ${Math.round(big.height)} tall, top ${Math.round(big.y)}`);
        await page.screenshot({ path: `${OUT}/big-${name}-${theme}.png` });
        await drag('.app-cmdform-corner', -2000, 2000);
        const small = await box();
        check(small.height <= 302 && small.width <= 342, `${name} ${theme} dragged small: ${Math.round(small.width)}x${Math.round(small.height)}`);
        check(await page.evaluate(() => { const r = document.querySelector('.app-cmdform').getBoundingClientRect(); return [...document.querySelectorAll('.app-cmdform-foot button')].every((b) => { const q = b.getBoundingClientRect(); return q.bottom <= r.bottom + 1 && q.right <= r.right + 1; }); }), `${name} ${theme} Run and Cancel stay inside when small`);
        await page.screenshot({ path: `${OUT}/small-${name}-${theme}.png` });
        await page.locator('.app-cmdform-grip').dblclick();
        check(Math.abs((await box()).height - b0.height) < 2, `${name} ${theme} double-click resets`);
        await page.locator('.app-cmdform-input').first().focus();
        await page.keyboard.press('Enter');
        await sleep(300);
        check(await page.evaluate(() => !document.querySelector('.app-cmdform') && document.activeElement?.getAttribute('data-testid') === 'composer'), `${name} ${theme} after running, the cursor is in the message box`);
        // ↑ brings the command back; Enter reopens its form with what was entered before.
        await page.keyboard.press('ArrowUp');
        await sleep(300);
        const back = await page.locator('[data-testid=composer]').inputValue();
        await page.keyboard.press('Enter');
        await sleep(500);
        const again = await page.locator('.app-cmdform-input').first().inputValue().catch(() => 'no form');
        check(back === '/ticket open' && again === 'Something else entirely', `${name} ${theme} up arrow: "${back}", form has "${again}"`);
        await page.keyboard.press('Escape'); // closes the suggestion list only
        await sleep(200);
        check(await page.locator('.app-cmdform').count() === 1 && await page.locator('.app-ac').count() === 0, `${name} ${theme} Esc closes the list first`);
        await page.locator('.app-cmdform .selt').first().click();
        await sleep(500);
        const sel = await fullyShown(page, '.selm.cl-portal.open');
        check(sel === 'ok', `${name} ${theme} choices menu: ${sel}`);
        await page.screenshot({ path: `${OUT}/select-${name}-${theme}.png` });
        await page.close();
    }
}
await browser.close();
console.log(failures ? `${failures} FAILED` : 'all passed');
process.exit(failures ? 1 : 0);
