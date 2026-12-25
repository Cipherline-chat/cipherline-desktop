// Screenshots and checks of §40 / §41 UI. See abilities-message.vite.config.ts.
import { createRequire } from 'node:module';
import { mkdirSync } from 'node:fs';
const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PW_CORE ?? '/home/antigravity/Cipherline/node_modules/playwright-core');
const exe = process.env.PW_CHROMIUM_EXE ?? '/home/antigravity/.cache/ms-playwright/chromium_headless_shell-1243/chrome-headless-shell-linux64/chrome-headless-shell';
const BASE = process.env.BASE ?? 'http://127.0.0.1:5437/harness/abilities-message.html';
const OUT = process.argv[2] ?? '/home/antigravity/screenshots-all/app-abilities-2026-12-24/message-and-rules';
mkdirSync(OUT, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const browser = await chromium.launch({ executablePath: exe, args: ['--no-sandbox'] });
const errors = [];
const bad = [];
/** Anything drawn outside the window, or wider than its box. */
const offscreen = (page, sel) => page.evaluate((s) => [...document.querySelectorAll(s)].flatMap((e) => [e, ...e.querySelectorAll('*')]).filter((n) => {
    const r = n.getBoundingClientRect();
    if (!r.width || n.closest('svg')) return false;
    const cs = getComputedStyle(n);
    return r.left < -1 || r.top < -1 || r.right > innerWidth + 1 || r.bottom > innerHeight + 1 || (n.clientWidth && n.scrollWidth > n.clientWidth + 1 && !['auto', 'scroll', 'hidden'].includes(cs.overflowX));
}).map((n) => String(n.className || n.tagName)).slice(0, 8), sel);
const check = async (name, page, sel) => { const o = await offscreen(page, sel); if (o.length) bad.push([name, o]); };
async function open(width, height, dpr, query) {
    const ctx = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: dpr, reducedMotion: 'reduce' });
    const page = await ctx.newPage();
    page.setDefaultTimeout(180000);
    page.on('pageerror', (e) => errors.push(e.message));
    await page.goto(`${BASE}?${query}`, { waitUntil: 'domcontentloaded', timeout: 180000 });
    for (let i = 0; i < 3; i++) {
        try { await page.waitForFunction(() => window.__booted === true, null, { timeout: 60000 }); break; } catch { await page.reload({ waitUntil: 'domcontentloaded' }); }
    }
    await sleep(600);
    return { ctx, page };
}
/** Keyboard only from the open menu to the first app entry. */
async function toApps(page) {
    for (let i = 0; i < 20; i++) {
        if ((await page.evaluate(() => document.activeElement?.textContent?.trim())) === 'Apps') break;
        await page.keyboard.press('ArrowDown');
        await sleep(40);
    }
    await page.keyboard.press('ArrowRight');
    await sleep(350);
}
try {
    const SIZES = [['1000x720', 1000, 720, 1], ['1366x768', 1366, 768, 1], ['1920x1080', 1920, 1080, 1], ['1366x768-scale15', 1366, 768, 1.5]];
    for (const theme of ['dark', 'light']) {
        for (const [size, w, h, dpr] of SIZES) {
            const { ctx, page } = await open(w, h, dpr, `theme=${theme}`);
            const at = { 'top-left': [4, 4], 'top-right': [w - 4, 4], 'bottom-left': [4, h - 4], 'bottom-right': [w - 4, h - 4], 'right-middle': [w - 4, h / 2], 'bottom-middle': [w / 2, h - 4], middle: [w / 3, h / 4] };
            for (const [where, [x, y]] of Object.entries(at)) {
                await page.mouse.click(x, y, { button: 'right' });
                await sleep(250);
                await page.getByText('Apps', { exact: true }).hover();
                await sleep(450);
                await check(`menu-${size}-${theme}-${where}`, page, '.ctxm');
                const rows = await page.getByText('Make a ticket from this message').count();
                if (!rows) bad.push([`menu-${size}-${theme}-${where}`, ['submenu did not open']]);
                if (where === 'bottom-right' || (where === 'middle' && size === '1000x720')) await page.screenshot({ path: `${OUT}/menu-${size}-${theme}-${where}.png` });
                await page.keyboard.press('Escape'); await page.keyboard.press('Escape');
                await sleep(300);
            }
            // Keyboard: open the menu, walk to Apps, choose the first entry, then Tab through the window and cancel.
            await page.mouse.click(w / 3, h / 4, { button: 'right' });
            await sleep(300);
            await toApps(page);
            await page.keyboard.press('Enter');
            await page.getByTestId('mapp-hand-quote').waitFor({ timeout: 20000 });
            await sleep(500);
            await check(`hand-${size}-${theme}`, page, '.dlg-card');
            await page.screenshot({ path: `${OUT}/hand-${size}-${theme}.png` });
            await page.keyboard.press('Escape');
            await sleep(500);
            if (await page.getByTestId('mapp-hand-quote').count()) bad.push([`hand-${size}-${theme}`, ['Escape did not close']]);
            await page.click('#rule');
            await page.getByTestId('mapp-rule').waitFor();
            await sleep(600);
            await check(`rule-${size}-${theme}`, page, '.dlg-card');
            await page.screenshot({ path: `${OUT}/rule-${size}-${theme}.png` });
            await ctx.close();
        }
    }
    // A file, its box not ticked, and a long name.
    for (const [w, h] of [[1000, 720], [1366, 768]]) {
        const { ctx, page } = await open(w, h, 1, 'theme=dark&file=1');
        await page.mouse.click(w / 3, h / 4, { button: 'right' });
        await sleep(300);
        await toApps(page);
        await page.keyboard.press('Enter');
        await page.getByTestId('mapp-hand-quote').waitFor({ timeout: 20000 });
        await sleep(500);
        const box = page.getByRole('checkbox');
        console.log('ticked at first', await box.getAttribute('aria-checked'));
        await box.focus(); await page.keyboard.press('Space'); await sleep(200);
        console.log('after Space', await box.getAttribute('aria-checked'));
        await check(`file-${w}`, page, '.dlg-card');
        await page.screenshot({ path: `${OUT}/hand-file-${w}x${h}.png` });
        await ctx.close();
    }
    for (const which of ['message', 'scoped']) {
        for (const w of [280, 320, 400]) {
            const { ctx, page } = await open(w, 640, 1, `theme=dark&try=${which}`);
            await sleep(800);
            await check(`try-${which}-${w}`, page, '.try');
            await page.screenshot({ path: `${OUT}/try-${which}-${w}.png` });
            await ctx.close();
        }
    }
} finally { await browser.close(); }
console.log('problems:', JSON.stringify(bad, null, 1));
console.log('errors:', errors);
