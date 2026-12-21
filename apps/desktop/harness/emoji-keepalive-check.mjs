// Checks the kept-alive picker: reopen = empty search + focus + placed on screen + Escape/outside click close it.
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { chromium } = require('/home/antigravity/cl-call-test/node_modules/playwright-core');
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
let fails = 0; const check = (ok, w) => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${w}`); if (!ok) fails++; };
const browser = await chromium.launch({ executablePath: '/usr/bin/google-chrome', args: ['--no-sandbox'], headless: true });
for (const [w, h] of [[1000, 720], [1366, 768], [1920, 1080]]) {
    const page = await (await browser.newContext({ viewport: { width: w, height: h } })).newPage();
    page.on('pageerror', e => { console.log('pageerror', e.message); fails++; });
    await page.goto('http://127.0.0.1:5534/harness/emoji-open-bench.html'); await page.waitForFunction(() => window.__setOpen); await sleep(1200);
    const st = () => page.evaluate(() => { const b = document.querySelector('[data-cl-emoji-picker]'); const r = document.querySelector('em-emoji-picker')?.shadowRoot; const i = r?.querySelector('input[type=search]'); const bb = b?.getBoundingClientRect(); return { n: document.querySelectorAll('[data-cl-emoji-picker]').length, vis: b ? getComputedStyle(b).visibility : null, top: bb?.top, bottom: bb?.bottom, right: bb?.right, q: i?.value, focus: r?.activeElement === i, sx: document.documentElement.scrollWidth }; });
    await page.evaluate(() => window.__setOpen(true)); await sleep(1200);
    await page.evaluate(() => { const i = document.querySelector('em-emoji-picker').shadowRoot.querySelector('input[type=search]'); i.focus(); }); await page.keyboard.type('smile'); await sleep(500);
    check((await st()).q === 'smile', `[${w}x${h}] typed a search`);
    await page.keyboard.press('Escape'); await sleep(500);
    let s = await st(); check(s.n === 1 && s.vis === 'hidden', `[${w}x${h}] Escape hides it, one instance kept (${JSON.stringify(s)})`);
    await page.evaluate(() => window.__setOpen(true)); await sleep(600);
    s = await st(); check(s.vis === 'visible' && s.top >= 0 && s.bottom <= h && s.right <= w && s.sx <= w, `[${w}x${h}] reopened inside the window ${JSON.stringify(s)}`);
    check(s.q === '' && s.focus, `[${w}x${h}] reopened with empty search and focus`);
    if (w === 1366) await page.screenshot({ path: '/tmp/claude-1001/s/604957995267/scratchpad/reopen.png' });
    await page.mouse.click(5, 5); await sleep(500);
    s = await st(); check(s.vis === 'hidden', `[${w}x${h}] outside click hides it`);
    await page.close();
}
{
    const page = await (await browser.newContext({ viewport: { width: 1366, height: 768 } })).newPage();
    await page.goto('http://127.0.0.1:5534/harness/emoji-open-bench.html'); await page.waitForFunction(() => window.__setOpen); await sleep(800);
    await page.click('#cs'); await page.keyboard.type('hello', { delay: 20 });
    check((await page.evaluate(() => window.__commits ?? [])).length === 0, 'search: nothing published while typing');
    await sleep(300);
    check(JSON.stringify(await page.evaluate(() => window.__commits)) === '["hello"]', 'search: one settled query "hello" published after the pause');
    await page.keyboard.press('Control+A'); await page.keyboard.press('Backspace');
    check(JSON.stringify(await page.evaluate(() => window.__commits)) === '["hello",""]', 'search: clearing publishes at once');
    await page.keyboard.type('abc'); await sleep(300); await page.evaluate(() => window.__externalClear()); await sleep(100);
    check(await page.inputValue('#cs') === '', 'search: an outside clear (chat switch) empties the box');
    await page.close();
}
await browser.close(); process.exit(fails ? 1 : 0);
