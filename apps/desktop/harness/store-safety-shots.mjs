// The damaged-data screens and dialogs at every desktop size: nothing clipped, off-screen or unreachable, and the buttons do what they say.
//   npx vite --config harness/store-safety.vite.config.ts   (serves :5332)
//   node harness/store-safety-shots.mjs                     (env: OUT=<dir> BASE PW_CORE PW_CHROMIUM_EXE)
import { createRequire } from 'node:module';
import { mkdirSync } from 'node:fs';
const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PW_CORE ?? '/home/antigravity/Cipherline/node_modules/playwright-core');
const BASE = process.env.BASE ?? 'http://127.0.0.1:5332/harness/store-safety.html';
const OUT = process.env.OUT ?? '/tmp/store-safety-shots';
mkdirSync(OUT, { recursive: true });
const sizes = [['min-1000x720', 1000, 720, 1], ['laptop-1366x768', 1366, 768, 1], ['large-1920x1080', 1920, 1080, 1], ['hidpi-1366x768@1.5', 1366, 768, 1.5]];
// midrun last: a store that is lost stays lost until a restart.
const views = ['lost', 'space', 'restoring', 'restored', 'restored-out', 'cut', 'replace', 'replace-both', 'midrun'];
let failures = 0;
const fail = (m) => { failures++; console.log('FAIL ' + m); };

/** Every piece of text and every button must be inside the window, and no text may be cut off by its own box. */
const problems = (page) => page.evaluate(() => {
    const out = [];
    if (document.documentElement.scrollWidth > innerWidth + 1) out.push('page scrolls sideways');
    for (const el of document.querySelectorAll('h1,h2,h3,p,button,[role=alert],.dlg-card,.dlg-card *')) {
        const b = el.getBoundingClientRect();
        if (b.width === 0 || b.height === 0 || getComputedStyle(el).visibility === 'hidden') continue;
        const what = `${el.tagName} "${(el.textContent ?? '').trim().slice(0, 40)}"`;
        if (b.left < -1 || b.right > innerWidth + 1 || b.top < -1 || b.bottom > innerHeight + 1) out.push(`outside the window: ${what}`);
        if (el.tagName === 'BUTTON' && (el.scrollWidth > el.clientWidth + 1 || el.scrollHeight > el.clientHeight + 2)) out.push(`text cut off: ${what}`);
        if (el.tagName === 'BUTTON') {
            const hit = document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2);
            if (!hit || !(el.contains(hit) || hit.contains(el))) out.push(`covered: ${what}`);
        }
    }
    return [...new Set(out)];
});

const browser = await chromium.launch({ executablePath: process.env.PW_CHROMIUM_EXE, args: ['--no-sandbox', '--no-proxy-server'] });
const open = async (query, w = 1000, h = 720, dsf = 1) => {
    const ctx = await browser.newContext({ viewport: { width: w, height: h }, deviceScaleFactor: dsf });
    const page = await ctx.newPage();
    page.on('pageerror', e => fail(`${query} pageerror ${e.message}`));
    await page.goto(`${BASE}?${query}`, { waitUntil: 'domcontentloaded', timeout: 60000 });
    await page.locator('body[data-ready="1"]').waitFor({ timeout: 60000 });
    await page.waitForTimeout(500);
    return page;
};
try {
    await (await open('v=lost')).close(); // the first load compiles everything
    await Promise.all(sizes.map(async ([name, w, h, dsf]) => {
        const page = await open('v=lost', w, h, dsf);
        for (const v of views) for (const long of [false, true]) {
            await page.evaluate(([v, long]) => window.show(v, long), [v, long]);
            // Until the dialog has faded in: a blank page has no problems either.
            const what = ['lost', 'space', 'restoring'].includes(v) ? 'h1' : '.dlg-card h2, .dlg-card [class*=title]';
            await page.waitForFunction((sel) => {
                const el = document.querySelector(sel);
                for (let n = el; n; n = n.parentElement) if (getComputedStyle(n).opacity !== '1') return false;
                return !!el && el.getBoundingClientRect().height > 0;
            }, what, { timeout: 10000 }).catch(() => fail(`${name} ${v}: nothing on screen`));
            for (const p of await problems(page)) fail(`${name} ${v}${long ? ' long' : ''}: ${p}`);
            await page.screenshot({ path: `${OUT}/${v}${long ? '-long' : ''}-${name}.png` });
        }
        await page.context().close();
    }));

    // The check itself, on a page that is broken on purpose.
    const bad = await open('v=lost&broken=1');
    if (!(await problems(bad)).some(p => p.startsWith('outside the window'))) fail('the check does not see a button that is off the window');

    // What the buttons do.
    const press = async (query, name, expected, key) => {
        const page = await open(query);
        const button = page.getByRole('button', { name, exact: true });
        if (key) { await button.focus(); await page.keyboard.press(key); } else await button.click();
        await page.waitForTimeout(300);
        const calls = await page.evaluate(() => window.calls);
        if (JSON.stringify(calls) !== JSON.stringify(expected)) fail(`${query} "${name}" did ${JSON.stringify(calls)}, not ${JSON.stringify(expected)}`);
        return page;
    };
    await press('v=lost', 'Sign in and restore a backup', ['accept', 'relaunch']);
    await press('v=lost', 'Restart and try again', ['retry', 'relaunch'], 'Enter');
    await press('v=lost', 'Show the kept files', ['folder']);
    await press('v=space', 'Restart and try again', ['retry', 'relaunch']);
    await press('v=midrun', 'Restart now', ['relaunch']);
    const seen = await press('v=restored', 'OK', ['seen']);
    if (await seen.locator('.dlg-card').count()) fail('the notice did not close');
    await press('v=cut', 'Open backups', ['seen']);
    const stuck = await press('v=lost&fail=1', 'Sign in and restore a backup', ['accept']);
    if (!await stuck.getByRole('alert').isVisible()) fail('a choice that could not be saved says nothing');
    await stuck.screenshot({ path: `${OUT}/lost-failed-min-1000x720.png` });
    const blocked = await open('v=midrun');
    await blocked.keyboard.press('Escape'); await blocked.mouse.click(5, 5); await blocked.waitForTimeout(300);
    if (!await blocked.locator('.dlg-card').count()) fail('the restart dialog can be closed');
} finally { await browser.close(); }
console.log(failures ? `${failures} failures` : 'ALL PASS');
process.exit(failures ? 1 : 0);
