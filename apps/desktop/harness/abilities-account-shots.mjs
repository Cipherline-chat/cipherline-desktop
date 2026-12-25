// Screenshots and checks of the account question (§36). See abilities-account-main.tsx.
import { createRequire } from 'node:module';
import { mkdirSync } from 'node:fs';
const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PW_CORE ?? '/home/antigravity/Cipherline/node_modules/playwright-core');
const exe = process.env.PW_CHROMIUM_EXE ?? '/home/antigravity/.cache/ms-playwright/chromium_headless_shell-1243/chrome-headless-shell-linux64/chrome-headless-shell';
const BASE = process.env.BASE ?? 'http://127.0.0.1:5433/harness/abilities-account.html';
const OUT = process.argv[2];
mkdirSync(OUT, { recursive: true });
const browser = await chromium.launch({ executablePath: exe, args: ['--no-sandbox'] });
const errors = [];
const SHOTS = [
    ['sheet-01-steam-1000x720-dark', 1000, 720, 1, 'dark', 'steam'], ['sheet-02-unlinked-1000x720-light', 1000, 720, 1, 'light', 'unlinked'],
    ['sheet-03-minecraft-1366x768-dark', 1366, 768, 1, 'dark', 'minecraft'], ['sheet-04-noid-1920x1080-light', 1920, 1080, 1, 'light', 'noid'],
    ['sheet-05-unlinked-1366x768-scale15-dark', 1366, 768, 1.5, 'dark', 'unlinked'],
];
try {
    for (const [name, width, height, dpr, theme, variant] of SHOTS) {
        const ctx = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: dpr, reducedMotion: 'reduce' });
        const page = await ctx.newPage();
        page.setDefaultTimeout(180000);
        page.on('pageerror', (e) => errors.push(e.message));
        await page.goto(`${BASE}?variant=${variant}&theme=${theme}`, { waitUntil: 'domcontentloaded', timeout: 180000 });
        const sheet = page.locator('[data-testid="mapp-account-sheet"]');
        await sheet.waitFor();
        await page.waitForTimeout(800);
        const off = await page.locator('[role="dialog"]').first().evaluate((d) => {
            const r = d.getBoundingClientRect();
            const clipped = [...d.querySelectorAll('*')].filter((n) => n.getBoundingClientRect().right > r.right + 1 || n.getBoundingClientRect().bottom > innerHeight + 1).map((n) => String(n.className));
            return { inWindow: r.top >= 0 && r.left >= 0 && r.bottom <= innerHeight && r.right <= innerWidth, clipped };
        });
        console.log(name, JSON.stringify(off));
        await page.screenshot({ path: `${OUT}/${name}.png` });
        if (name.startsWith('sheet-01')) {
            const seen = [];
            for (let i = 0; i < 5; i++) {
                seen.push(await page.evaluate(() => document.activeElement?.getAttribute('aria-label') || document.activeElement?.textContent?.trim().slice(0, 30)));
                await page.keyboard.press('Tab');
            }
            console.log('tab order', JSON.stringify(seen));
            await page.screenshot({ path: `${OUT}/sheet-06-keyboard.png` });
            await page.keyboard.press('Escape');
            await page.waitForTimeout(500);
            console.log('escape ->', JSON.stringify(await page.evaluate(() => window.__answer)), 'open:', await sheet.count());
        }
        await ctx.close();
    }
} finally { await browser.close(); }
console.log('errors:', errors);
