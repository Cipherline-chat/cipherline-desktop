// Screenshots and checks of Settings → Privacy → Connections (§31.5). See abilities-connections.vite.config.ts.
import { createRequire } from 'node:module';
import { mkdirSync } from 'node:fs';
const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PW_CORE ?? '/home/antigravity/Cipherline/node_modules/playwright-core');
const exe = process.env.PW_CHROMIUM_EXE ?? '/home/antigravity/.cache/ms-playwright/chromium_headless_shell-1243/chrome-headless-shell-linux64/chrome-headless-shell';
const BASE = process.env.BASE ?? 'http://127.0.0.1:5433/harness/abilities-connections.html';
const OUT = process.argv[2];
mkdirSync(OUT, { recursive: true });
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const browser = await chromium.launch({ executablePath: exe, args: ['--no-sandbox'] });
const errors = [];
const SHOTS = [
    ['01-1000x720-dark', 1000, 720, 1, 'dark', ''], ['02-1000x720-light', 1000, 720, 1, 'light', ''],
    ['03-1366x768-dark', 1366, 768, 1, 'dark', ''], ['04-1920x1080-light', 1920, 1080, 1, 'light', ''],
    ['05-1366x768-scale15-dark', 1366, 768, 1.5, 'dark', ''], ['06-nothing-yet', 1000, 720, 1, 'dark', '&yes=none'],
    ['07-could-not-load', 1000, 720, 1, 'light', '&yes=fail'],
];
try {
    for (const [name, width, height, dpr, theme, extra] of SHOTS) {
        const ctx = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: dpr, reducedMotion: 'reduce' });
        const page = await ctx.newPage();
        page.setDefaultTimeout(180000);
        page.on('pageerror', e => errors.push(e.message));
        await page.goto(`${BASE}?tab=privacy&theme=${theme}${extra}`, { waitUntil: 'domcontentloaded', timeout: 180000 });
        for (let i = 0; i < 3; i++) {
            try { await page.waitForFunction(() => window.__booted === true, null, { timeout: 45000 }); break; }
            catch { await page.reload({ waitUntil: 'domcontentloaded' }); }
        }
        const card = page.locator('[data-setting="connections"]');
        await card.waitFor();
        await sleep(1500);
        await card.evaluate(e => e.scrollIntoView({ block: 'center' }));
        await sleep(500);
        const over = await card.evaluate(e => [e, ...e.querySelectorAll('*')].filter(n => n.getBoundingClientRect().right > e.getBoundingClientRect().right + 1 || (n.clientWidth && n.scrollWidth > n.clientWidth + 1 && getComputedStyle(n).overflowX !== 'visible')).map(n => n.className));
        console.log(name, 'overflow:', JSON.stringify(over));
        await page.screenshot({ path: `${OUT}/${name}.png` });
        if (name === '01-1000x720-dark') {
            // Keyboard only: Tab to the first switch, flip it, Tab to "Take back", press it.
            const sw = card.locator('input[type="checkbox"], [role="switch"]').first();
            await sw.focus();
            const before = await sw.evaluate(e => e.checked ?? e.getAttribute('aria-checked'));
            await page.keyboard.press('Space');
            await sleep(300);
            console.log('switch', before, '->', await sw.evaluate(e => e.checked ?? e.getAttribute('aria-checked')));
            const lines = await card.locator('.mapp-conn-line').count();
            await page.keyboard.press('Tab');
            console.log('focused', await page.evaluate(() => document.activeElement?.getAttribute('aria-label')));
            await page.screenshot({ path: `${OUT}/08-keyboard-focus.png` });
            await page.keyboard.press('Enter');
            await sleep(500);
            console.log('lines', lines, '->', await card.locator('.mapp-conn-line').count(), '|', await card.locator('.mapp-conn-said').textContent());
        }
        await ctx.close();
    }
} finally { await browser.close(); }
console.log('errors:', errors);
