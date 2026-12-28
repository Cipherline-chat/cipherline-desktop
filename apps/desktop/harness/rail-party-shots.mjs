// Shots and checks for harness/rail-party-main.tsx.  npx vite --config harness/rail-party.vite.config.ts
//   node harness/rail-party-shots.mjs <outDir>
import { createRequire } from 'node:module';
const { chromium } = createRequire(import.meta.url)(process.env.PW_CORE ?? '/home/antigravity/cl-call-test/node_modules/playwright-core');
const out = process.argv[2] ?? '.';
const base = 'http://127.0.0.1:5391/harness/rail-party.html';
const browser = await chromium.launch({ executablePath: process.env.PW_CHROMIUM_EXE ?? '/usr/bin/google-chrome', args: ['--no-sandbox'] });
let bad = 0;
const check = (ok, what) => { if (!ok) { bad++; console.log('FAIL', what); } };
for (const theme of ['dark', 'light', 'midnight', 'contrast']) {
    for (const [w, h] of [[1000, 720], [1366, 768], [1920, 1080]]) {
        const page = await browser.newPage({ viewport: { width: w, height: h }, deviceScaleFactor: 2 });
        page.on('pageerror', (e) => check(false, e.message));
        await page.goto(`${base}?theme=${theme}`);
        await page.waitForSelector('[data-testid="rail-party-badge"]', { timeout: 30000 });
        await page.hover('[data-testid="tile-2"]');
        await page.waitForTimeout(500);
        const count = await page.locator('[data-testid="rail-party-badge"]').count();
        check(count === 3, `${theme} ${w}: rail badges ${count} (want s1, s2, folder)`);
        const boxes = await page.locator('[data-testid="rail-party-badge"]').evaluateAll((els) => els.map((e) => e.getBoundingClientRect().toJSON()));
        check(boxes.every((r) => r.left >= 0 && r.top >= 0 && r.right <= 72), `${theme} ${w}: a badge leaves the rail ${JSON.stringify(boxes)}`);
        await page.screenshot({ path: `${out}/${theme}-${w}-hover.png`, clip: { x: 0, y: 0, width: 330, height: 360 } });
        await page.mouse.move(600, 600);
        await page.click('[data-folder-id="f"]');
        await page.waitForTimeout(700);
        const all = await page.locator('[data-testid="rail-party-badge"]').count();
        check(all === 5, `${theme} ${w}: with the folder open ${all} badges`);
        await page.screenshot({ path: `${out}/${theme}-${w}-folder.png`, clip: { x: 0, y: 0, width: 620, height: 520 } });
        await page.close();
    }
}
await browser.close();
console.log(bad ? `${bad} problems` : 'all good');
process.exit(bad ? 1 : 0);
