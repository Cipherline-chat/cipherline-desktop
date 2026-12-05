// Calls channel cards (HuddleButton): gap between consecutive cards after calls ended.
//   WS_PORT=5391 npx vite --config harness/window-sizes.vite.config.ts
//   node harness/callgap-shots.mjs <outDir> <label>
import { createRequire } from 'node:module';
import { mkdirSync } from 'node:fs';
const require = createRequire(import.meta.url);
const { chromium } = require('/home/antigravity/Cipherline/node_modules/playwright-core');
const exe = '/home/antigravity/.cache/ms-playwright/chromium_headless_shell-1243/chrome-headless-shell-linux64/chrome-headless-shell';
const [OUT, LABEL] = process.argv.slice(2);
mkdirSync(OUT, { recursive: true });
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const SIZES = [['1000x720', 1000, 720], ['1366x768', 1366, 768]];
const browser = await chromium.launch({ executablePath: exe, args: ['--no-sandbox'] });
try {
    for (const [name, w, h] of SIZES) {
        const page = await browser.newPage({ viewport: { width: w, height: h } });
        await page.goto('http://127.0.0.1:5391/harness/window-sizes.html?scene=callgap', { waitUntil: 'domcontentloaded', timeout: 120000 });
        await page.waitForSelector('[data-testid="huddle-start"], .group\\/huddle', { timeout: 120000 });
        await sleep(1500);
        // The viewer collapses and re-expands the two live channels (stores an explicit "expanded" for each).
        for (const nm of ['Mythic+', 'Raids']) {
            const card = page.locator('.group\\/huddle', { hasText: nm }).first();
            await card.getByRole('button', { name: 'Collapse' }).click();
            await sleep(500);
            await card.getByRole('button', { name: 'Expand' }).click();
            await sleep(500);
        }
        await page.evaluate(() => window.__endCalls());
        await sleep(1500);
        const rows = await page.evaluate(() => {
            const cards = [...document.querySelectorAll('.group\\/huddle')];
            return cards.map((c, i) => {
                const r = c.getBoundingClientRect();
                const prev = i ? cards[i - 1].getBoundingClientRect() : null;
                return { name: c.textContent.slice(0, 14), h: Math.round(r.height), gapFromPrev: prev ? Math.round(r.top - prev.bottom) : null };
            });
        });
        console.log(name, JSON.stringify(rows));
        const first = page.locator('.group\\/huddle').first();
        const b = await first.boundingBox();
        await page.screenshot({ path: `${OUT}/${LABEL}-${name}.png`, clip: { x: Math.max(0, b.x - 16), y: Math.max(0, b.y - 16), width: Math.min(w - b.x + 16, 330), height: Math.min(h - b.y + 16, 330) } });
        await page.close();
    }
} finally { await browser.close(); }
