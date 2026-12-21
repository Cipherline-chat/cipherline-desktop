// A bot editing its own status card, in the REAL apps store + AppMessageRow (harness/apps-ui-main.tsx ?scene=edit).
//   APPS_PORT=5498 npx vite --config harness/apps-ui.vite.config.ts   then   node harness/apps-edit-shots.mjs
// Checks, at the owner's window sizes: the row is edited IN PLACE (same DOM node, one row), no horizontal overflow,
// the (edited) marker shows, a 30-edit burst costs 2 checks, and the feed does not jump when scrolled up.
import { createRequire } from 'node:module';
import { mkdirSync } from 'node:fs';
const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PW_CORE ?? '/home/antigravity/.local/share/playwright-mcp/node_modules/playwright-core');
const exe = process.env.PW_CHROMIUM_EXE ?? undefined;
const BASE = process.env.BASE ?? 'http://127.0.0.1:5498/harness/apps-ui.html';
const OUT = process.env.OUT ?? '/tmp/apps-edit-shots';
mkdirSync(OUT, { recursive: true });
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const sizes = [['1000x720', 1000, 720, 1], ['1366x768', 1366, 768, 1], ['1920x1080', 1920, 1080, 1], ['2560x1440@1.5', 1706, 960, 1.5]];
let failures = 0;
const check = (ok, msg) => { console.log(`${ok ? 'PASS' : 'FAIL'} ${msg}`); if (!ok) failures++; };

const overflow = (page) => page.evaluate(() => {
    const out = [];
    const doc = document.scrollingElement;
    if (doc.scrollWidth > innerWidth + 1) out.push(`page scrolls sideways (${doc.scrollWidth} > ${innerWidth})`);
    const col = document.querySelector('[data-testid=chat]');
    const scroller = col.querySelector('[data-testid=scroll]');
    if (scroller.scrollWidth > scroller.clientWidth + 1) out.push(`feed scrolls sideways (${scroller.scrollWidth} > ${scroller.clientWidth})`);
    const c = col.getBoundingClientRect();
    for (const el of col.querySelectorAll('.app-msg *')) {
        const r = el.getBoundingClientRect();
        if (r.width && (r.right > c.right + 1 || r.left < c.left - 1)) { out.push(`${el.className || el.tagName} sticks out of the column`); break; }
    }
    return out;
});

const browser = await chromium.launch({ executablePath: exe, headless: true });
for (const [name, w, h, dpr] of sizes) {
    const page = await (await browser.newContext({ viewport: { width: w, height: h }, deviceScaleFactor: dpr })).newPage();
    await page.goto(`${BASE}?scene=edit&theme=dark`);
    await page.waitForFunction(() => window.__ready === true, null, { timeout: 180000 });
    await sleep(800);
    await page.evaluate(() => { window.__rowNode = document.querySelector('[data-app-row]'); });
    await page.screenshot({ path: `${OUT}/edit-before-${name}.png` });
    check(await page.locator('.cl-chrome-text').count() === 0, `${name}: original has no (edited) marker`);

    await page.evaluate(() => window.__edit(1));
    await sleep(500);
    await page.evaluate(() => window.__edit(2));
    await sleep(500);
    check(await page.evaluate(() => window.__rowNode === document.querySelector('[data-app-row]')), `${name}: edited in place (same DOM node)`);
    check(await page.locator('[data-app-row]').count() === 1, `${name}: still exactly one row after edits`);
    check((await page.locator('.cl-chrome-text').getAttribute('data-chrome-text')) === '(edited)', `${name}: shows the member-style (edited) marker`);
    check((await page.locator('.app-msg-edited').getAttribute('title'))?.startsWith('Edited '), `${name}: edit time on hover`);
    check((await page.locator('.app-msg').innerText()).includes('checked 2 times'), `${name}: new text shown`);
    check(await page.locator('.app-msg button', { hasText: 'Refresh' }).count() === 1, `${name}: buttons survive the edit`);
    const o = await overflow(page);
    check(o.length === 0, `${name}: no overflow ${o.join('; ')}`);
    await page.screenshot({ path: `${OUT}/edit-after-${name}.png` });

    // 30 edits at once: two checks at most (the one in flight + the newest), the last wins.
    const calls0 = await page.evaluate(() => window.__openPostCalls);
    await page.evaluate(() => window.__editBurst(3, 32));
    await sleep(1200);
    const calls = (await page.evaluate(() => window.__openPostCalls)) - calls0;
    check(calls <= 2, `${name}: burst of 30 edits cost ${calls} check(s)`);
    check((await page.locator('.app-msg').innerText()).includes('checked 32 times'), `${name}: the newest of the burst is shown`);
    check(await page.locator('[data-app-row]').count() === 1, `${name}: one row after the burst`);

    // Scrolled up: an edit above the reader must not move what they read (harness feed has few rows; check at bottom stays at bottom).
    const gap = await page.evaluate(async () => {
        const s = document.querySelector('[data-testid=scroll]');
        s.scrollTop = s.scrollHeight;
        await new Promise(r => setTimeout(r, 100));
        const before = s.scrollHeight - s.clientHeight - s.scrollTop;
        window.__edit(33);
        await new Promise(r => setTimeout(r, 600));
        return [before, s.scrollHeight - s.clientHeight - s.scrollTop];
    });
    check(Math.abs(gap[1] - gap[0]) <= 2, `${name}: scroll position steady across an edit (${gap.join(' -> ')})`);
    await page.screenshot({ path: `${OUT}/edit-burst-${name}.png` });
    await page.context().close();
}

// Prove the overflow check can fail: a deliberately wide child.
{
    const page = await (await browser.newContext({ viewport: { width: 1000, height: 720 } })).newPage();
    await page.goto(`${BASE}?scene=edit&theme=dark`);
    await page.waitForFunction(() => window.__ready === true, null, { timeout: 180000 });
    await page.evaluate(() => { const d = document.createElement('div'); d.style.cssText = 'width:1400px;height:10px'; document.querySelector('.app-msg-main').appendChild(d); });
    check((await overflow(page)).length > 0, 'overflow check fails on a deliberately broken case');
}
await browser.close();
console.log(failures ? `${failures} FAILED` : 'all passed');
process.exit(failures ? 1 : 0);
