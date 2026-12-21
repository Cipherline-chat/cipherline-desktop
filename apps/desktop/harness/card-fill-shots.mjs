// Welcome / pinned styled cards fill their width (owner 2026-12-12). Screenshots + a width/overflow check over the server-guide harness.
//   WS_PORT=5461 npx vite --config harness/window-sizes.vite.config.ts   (then)   node harness/card-fill-shots.mjs <outDir> [label]
// Fails (exit 1) when a styled card is narrower than its column, or anything overflows the viewport sideways.
import fs from 'node:fs';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PW_CORE ?? '/home/antigravity/Cipherline/node_modules/playwright-core');
const exe = process.env.PW_CHROMIUM_EXE ?? '/home/antigravity/.cache/ms-playwright/chromium_headless_shell-1243/chrome-headless-shell-linux64/chrome-headless-shell';

const out = process.argv[2] ?? 'card-fill-shots';
const label = process.argv[3] ?? 'after';
const base = `http://127.0.0.1:${process.env.WS_PORT ?? 5461}/harness/server-guide.html`;
fs.mkdirSync(out, { recursive: true });

const cases = [
    { name: 'guide-1000x720-dark', w: 1000, h: 720, q: 'scene=arcade' },
    { name: 'guide-1366x768-dark', w: 1366, h: 768, q: 'scene=arcade' },
    { name: 'guide-1366x768-light', w: 1366, h: 768, q: 'scene=arcade&theme=light' },
    { name: 'guide-1920x1080-dark', w: 1920, h: 1080, q: 'scene=arcade' },
    { name: 'guide-390-phone-long', w: 390, h: 844, q: 'scene=arcade&body=long' },
    { name: 'guide-1000x720-long', w: 1000, h: 720, q: 'scene=arcade&body=long' },
    { name: 'guide-plain-1366', w: 1366, h: 768, q: 'scene=view' },
    { name: 'strip-480-dark', w: 520, h: 520, q: 'scene=arcade&view=strip&w=480' },
    { name: 'strip-900-light', w: 940, h: 520, q: 'scene=arcade&view=strip&w=900&theme=light' },
];

const browser = await chromium.launch({ executablePath: exe, args: ['--no-sandbox'] });
let bad = 0;
for (const c of cases) {
    const page = await browser.newPage({ viewport: { width: c.w, height: c.h }, deviceScaleFactor: 2 });
    await page.goto(`${base}?${c.q}`);
    await page.waitForFunction(() => (window).__ready === true, null, { timeout: 15000 });
    await page.waitForTimeout(400);
    const m = await page.evaluate(() => {
        const card = document.querySelector('[data-testid="guide-welcome-card"], [data-testid="cis-card"]');
        const shell = card?.closest('.icard-shell') ?? card;
        const col = shell?.parentElement;
        const r = shell?.getBoundingClientRect();
        const cs = col ? getComputedStyle(col) : null;
        const colInner = col ? col.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight) : 0;
        return { card: r ? Math.round(r.width) : 0, col: Math.round(colInner), right: r ? Math.round(r.right) : 0, scrollW: document.documentElement.scrollWidth, vw: innerWidth };
    });
    const fills = m.card >= m.col - 1;
    const overflow = m.scrollW > m.vw || m.right > m.vw;
    if (label === 'after' && (!fills || overflow)) bad++;
    console.log(`${c.name}: card ${m.card}px / column ${m.col}px ${fills ? 'FILLS' : 'narrow'}${overflow ? ' OVERFLOW' : ''}`);
    await page.screenshot({ path: `${out}/${label}-${c.name}.png` });
    await page.close();
}
await browser.close();
process.exit(bad ? 1 : 0);
