// node harness/listening-artist-shots.mjs  (env: OUT BASE PREFIX)
// For each window size: the status lines alone, then the profile popover with the leaving dialog raised.
// Checks: which element is on top at the dialog's Visit button (elementFromPoint), and that no
// listening line escapes its panel.
import { createRequire } from 'node:module';
import { mkdirSync } from 'node:fs';
const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PW_CORE ?? '/home/antigravity/Cipherline/node_modules/playwright-core');
const exe = process.env.PW_CHROMIUM_EXE ?? '/home/antigravity/.cache/ms-playwright/chromium_headless_shell-1243/chrome-headless-shell-linux64/chrome-headless-shell';
const BASE = process.env.BASE ?? 'http://127.0.0.1:5353/harness/listening-artist.html';
const OUT = process.env.OUT ?? '/tmp/listening-artist';
const PREFIX = process.env.PREFIX ?? 'after';
mkdirSync(OUT, { recursive: true });
const SIZES = [['min', 1000, 720, 1], ['laptop', 1366, 768, 1], ['large', 1920, 1080, 1], ['hidpi', 1280, 800, 1.5]];
const browser = await chromium.launch({ executablePath: exe, args: ['--no-sandbox'] });
try {
    for (const [name, width, height, dsf] of SIZES) {
        const ctx = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: dsf, reducedMotion: 'reduce' });
        const page = await ctx.newPage();
        page.setDefaultTimeout(240_000);
        page.on('pageerror', (e) => console.log('pageerror ' + e.message));
        for (const leave of [false, true]) {
            await page.goto(`${BASE}${leave ? '?leave=1' : ''}`);
            await page.locator('[data-scene="members"]').waitFor();
            await page.evaluate(() => document.fonts.ready);
            await new Promise((r) => setTimeout(r, leave ? 1200 : 600));
            const report = await page.evaluate(() => {
                const lines = [...document.querySelectorAll('[data-testid="status-line-listening"]')].map((n) => n.textContent);
                const escapes = [];
                for (const s of ['sidebar', 'members']) {
                    const root = document.querySelector(`[data-scene="${s}"]`); const r0 = root.getBoundingClientRect();
                    for (const n of root.querySelectorAll('[data-testid="status-line-listening"] *')) { const r = n.getBoundingClientRect(); if (r.width && r.right > r0.right + 0.5) escapes.push(n.textContent); }
                }
                // Where the dialog card and the profile popover overlap, which one is on top?
                const card = document.querySelector('.lcd-card'); const pop = document.querySelector('[data-testid="profile-popover"]');
                let top = null;
                if (card && pop) {
                    const a = card.getBoundingClientRect(), b = pop.getBoundingClientRect();
                    const x = (Math.max(a.left, b.left) + Math.min(a.right, b.right)) / 2, y = (Math.max(a.top, b.top) + Math.min(a.bottom, b.bottom)) / 2;
                    const hit = document.elementFromPoint(x, y);
                    top = card.contains(hit) ? 'dialog' : pop.contains(hit) ? 'profile popover' : (hit?.className || hit?.tagName);
                }
                return { lines, escapes, dialog: !!card, topWhereTheyOverlap: top };
            });
            console.log(`${PREFIX} ${name} ${leave ? 'leave' : 'lines'}: ${JSON.stringify(report)}`);
            await page.screenshot({ path: `${OUT}/${PREFIX}-${name}-${leave ? 'leave' : 'lines'}.png` });
        }
        await ctx.close();
    }
} finally { await browser.close(); }
