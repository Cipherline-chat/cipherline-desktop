// Server Settings → Apps: automatic updates (contract §29), on the apps-settings harness page.
//   PORT=5483 npx vite --config harness/apps-settings.vite.config.ts   then   OUT=<dir> node harness/apps-autoupdate-shots.mjs
// ?broken=1 (a 1400px row) proves the overflow check: it MUST report there.
import { createRequire } from 'node:module';
import { mkdirSync } from 'node:fs';
const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PW_CORE ?? '/home/antigravity/.local/share/playwright-mcp/node_modules/playwright-core');
const exe = process.env.PW_CHROMIUM_EXE ?? '/home/antigravity/.cache/hyperframes/chrome/chrome-headless-shell/linux-152.0.7977.30/chrome-headless-shell-linux64/chrome-headless-shell';
const BASE = process.env.BASE ?? 'http://127.0.0.1:5483/harness/apps-settings.html';
const OUT = process.env.OUT ?? '/tmp/apps-autoupdate-shots';
mkdirSync(OUT, { recursive: true });
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const sizes = [['1000x720', 1000, 720, 1], ['1366x768', 1366, 768, 1], ['1920x1080', 1920, 1080, 1], ['1.5x', 1280, 720, 1.5]];
let failures = 0;
const check = (ok, msg) => { console.log(`${ok ? 'PASS' : 'FAIL'} ${msg}`); if (!ok) failures++; };
const shots = [];

const layout = (page) => page.evaluate(() => {
    const out = [];
    const root = document.querySelector('.mapp-page');
    if (document.scrollingElement.scrollWidth > innerWidth + 1) out.push('page scrolls sideways');
    const c = root.getBoundingClientRect();
    for (const el of root.querySelectorAll('*')) {
        const r = el.getBoundingClientRect();
        if (r.width && (r.right > c.right + 1 || r.left < c.left - 1)) { out.push(`${String(el.className).slice(0, 40)} sticks out`); break; }
    }
    for (const el of root.querySelectorAll('.mapp-row-main')) if (el.getBoundingClientRect().width < 160) { out.push('row text squeezed'); break; }
    for (const d of document.querySelectorAll('[role=dialog]')) {
        const r = d.getBoundingClientRect();
        if (r.width && (r.right > innerWidth + 1 || r.bottom > innerHeight + 1 || r.top < -1 || r.left < -1)) out.push('dialog leaves the window');
    }
    return out;
});

const browser = await chromium.launch({ executablePath: exe, args: ['--no-sandbox'] });
async function open(w, h, dsf, theme, upd, extra = '') {
    const ctx = await browser.newContext({ viewport: { width: w, height: h }, deviceScaleFactor: dsf });
    const page = await ctx.newPage();
    page.on('pageerror', (e) => check(false, `page error: ${e.message}`));
    await page.goto(`${BASE}?s=full&theme=${theme}&upd=${upd}${extra}`, { timeout: 240000 });
    await page.waitForFunction(() => window.__ready === true, null, { timeout: 180000 });
    await page.waitForSelector('.mapp-row', { timeout: 60000 });
    await sleep(700);
    return { ctx, page };
}
const sw = (page) => page.getByRole('switch', { name: 'Update apps automatically' }).or(page.getByRole('checkbox', { name: 'Update apps automatically' }));
const on = (page) => sw(page).evaluate((el) => el.getAttribute('aria-checked') ?? String(el.checked));
const shot = async (page, name, label) => { await page.screenshot({ path: `${OUT}/${name}.png` }); shots.push([name, label]); };
/** Press Tab until the focused element answers to `name`. */
async function tabTo(page, name, limit = 80) {
    for (let i = 0; i < limit; i++) {
        const got = await page.evaluate(() => { const e = document.activeElement; return `${e?.getAttribute('aria-label') ?? ''}|${e?.textContent?.trim() ?? ''}`; });
        if (got.split('|').some((x) => x === name)) return true;
        await page.keyboard.press('Tab');
    }
    return false;
}

try {
    {
        const { ctx, page } = await open(1000, 720, 1, 'dark', 'off', '&broken=1');
        check((await layout(page)).length > 0, 'the overflow check catches the deliberately broken row');
        await ctx.close();
    }
    for (const [label, w, h, dsf] of sizes) for (const theme of ['dark', 'light']) {
        for (const upd of ['off', 'on']) {
            const { ctx, page } = await open(w, h, dsf, theme, upd);
            const probs = await layout(page);
            check(!probs.length, `${label} ${theme} ${upd}: layout ${probs.join('; ')}`);
            await shot(page, `${upd}-${label}-${theme}`, `${upd === 'on' ? 'Switch on' : 'Switch off'} · ${label} ${theme}`);
            await ctx.close();
        }
    }
    // Keyboard only: switch on (with the question), then one app's own choice.
    for (const [label, w, h, dsf] of [sizes[0], sizes[2]]) {
        const { ctx, page } = await open(w, h, dsf, 'dark', 'off');
        check(await tabTo(page, 'Update apps automatically'), `${label}: the switch is reachable by Tab`);
        await shot(page, `key-focus-${label}`, `Keyboard focus on the switch · ${label}`);
        const boxBefore = await page.locator('.mapp-upd-card').boundingBox();
        await page.keyboard.press('Space');
        await page.waitForSelector('text=Turn on automatic updates?');
        await sleep(500);
        check(!(await layout(page)).length, `${label}: confirm fits`);
        await shot(page, `confirm-${label}`, `Asks first, says how many · ${label}`);
        check(await tabTo(page, 'Turn on', 6), `${label}: Turn on reachable`);
        await page.keyboard.press('Enter');
        await sleep(100);
        check(await on(page) === 'true', `${label}: the switch shows on before the server answered`);
        await shot(page, `saving-${label}`, `Saving, already shown on · ${label}`);
        await page.waitForSelector('.mapp-upd-line', { timeout: 15000 });
        await sleep(600);
        const boxAfter = await page.locator('.mapp-upd-card').boundingBox();
        check(Math.abs(boxBefore.y - boxAfter.y) < 2, `${label}: the card did not jump`);
        check(!(await layout(page)).length, `${label}: rows with "Updated" fit`);
        await shot(page, `updated-${label}`, `Updated, what is new · ${label}`);
        check(await tabTo(page, 'App settings for Event Calendar'), `${label}: app settings reachable`);
        await page.keyboard.press('Enter');
        await page.waitForSelector('text=Automatic updates', { timeout: 30000 });
        await sleep(700);
        check(await tabTo(page, 'Automatic updates for Event Calendar'), `${label}: the app's choice is reachable by Tab`);
        await page.keyboard.press('Enter');
        await sleep(400);
        await shot(page, `mode-open-${label}`, `One app's own choice · ${label}`);
        await page.keyboard.press('ArrowDown'); await page.keyboard.press('ArrowDown'); await page.keyboard.press('Enter');
        await sleep(700);
        const puts = await page.evaluate(() => window.__puts);
        check(puts.some((p) => p.mode), `${label}: the choice was saved by keyboard (${JSON.stringify(puts)})`);
        check(!(await layout(page)).length, `${label}: dialog fits`);
        await shot(page, `mode-saved-${label}`, `Saved at once · ${label}`);
        await ctx.close();
    }
    {
        const { ctx, page } = await open(1366, 768, 1, 'light', 'fail');
        await sw(page).press('Space');
        await page.waitForSelector('text=Turn on automatic updates?');
        await page.getByRole('button', { name: 'Turn on' }).click();
        await sleep(100);
        const during = await on(page);
        await page.waitForSelector('text=That did not save', { timeout: 15000 });
        check(during === 'true' && await on(page) === 'false', 'a failed save puts the switch back');
        await shot(page, 'failed-1366x768-light', 'Saving failed, switch is back · 1366x768');
        await ctx.close();
    }
    {
        const { ctx, page } = await open(1366, 768, 1, 'dark', 'off');
        await page.evaluate(() => window.__secondAdmin(true));
        await page.waitForSelector('.mapp-upd-line', { timeout: 15000 });
        check(await on(page) === 'true', 'a second admin turning it on shows without reopening');
        await ctx.close();
    }
    {
        const { ctx, page } = await open(1366, 768, 1, 'dark', 'absent');
        check(await page.locator('.mapp-upd-card').count() === 0, 'a server without the SQL shows no switch');
        await ctx.close();
    }
} finally { await browser.close(); }
console.log(`SHOTS ${JSON.stringify(shots)}`);
console.log(failures ? `${failures} FAILED` : 'all checks passed');
process.exit(failures ? 1 : 0);
