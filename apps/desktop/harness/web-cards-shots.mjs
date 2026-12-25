// Screenshots of the §27 surfaces at the window sizes the UI rules name. Start the server first:
//   npx vite --config harness/web-cards.vite.config.ts
//   node harness/web-cards-shots.mjs <out-dir>
import { createRequire } from 'node:module';
import { existsSync, mkdirSync, readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

const out = process.argv[2] ?? '/tmp/web-cards';
mkdirSync(out, { recursive: true });
const pw = createRequire(join(homedir(), '.local/share/playwright-mcp/package.json'))('playwright-core');
const base = join(homedir(), '.cache/hyperframes/chrome/chrome-headless-shell');
const v = existsSync(base) ? readdirSync(base).sort().pop() : null;
const browser = await pw.chromium.launch({ ...(v ? { executablePath: join(base, v, 'chrome-headless-shell-linux64/chrome-headless-shell') } : {}), args: ['--no-sandbox'] });
const url = `http://127.0.0.1:${process.env.APPS_PORT ?? 5477}/harness/web-cards.html`;
const problems = [];
const CASES = [['card', ''], ['share', 'pic=yes'], ['share', 'pic=no'], ['share', 'pic=taking'], ['share', 'pic=yes&long=1'], ['pin', ''], ['pin', 'plain=1']];
for (const [w, h, scale] of [[1000, 720, 1], [1366, 768, 1], [1920, 1080, 1], [1000, 720, 1.5]]) {
    const page = await browser.newPage({ viewport: { width: w, height: h }, deviceScaleFactor: scale });
    page.on('pageerror', (e) => problems.push(`${e.message}`));
    for (const theme of ['dark', 'light']) {
        for (const [view, extra] of CASES) {
            await page.goto(`${url}?view=${view}&theme=${theme}&${extra}`, { timeout: 180_000 });
            await page.waitForSelector(view === 'card' ? '.mapp-card' : view === 'share' ? '.mapp-invite-page' : '.cl-web-card', { timeout: 60_000 });
            await page.waitForTimeout(600);
            const name = `${view}${extra ? '-' + extra.replace(/[=&]/g, '') : ''}-${w}x${h}${scale > 1 ? '-x' + scale : ''}-${theme}`;
            const off = await page.evaluate(() => [...document.querySelectorAll('.mapp-card, .mapp-card *, .mapp-invite-page, .mapp-invite-page *, .cl-web-card, .cl-web-card button, [role=dialog], [role=dialog] button')]
                .filter((e) => { const r = e.getBoundingClientRect(); return r.width && (r.right > innerWidth + 1 || r.left < -1 || r.bottom > innerHeight + 1 && !e.closest('[class*=scroll], .cl-web-card')); })
                .map((e) => `${e.tagName}.${e.className}`).slice(0, 5));
            if (off.length) problems.push(`${name}: off screen ${off.join(' ')}`);
            await page.screenshot({ path: join(out, `${name}.png`) });
        }
    }
    // Keyboard only: in the question Cancel has the focus and Escape closes it.
    await page.goto(`${url}?view=pin&theme=dark`);
    await page.waitForSelector('.cl-web-card');
    const focused = await page.evaluate(() => document.activeElement?.textContent);
    if (focused !== 'Cancel') problems.push(`pin ${w}: focus is on ${focused}`);
    await page.keyboard.press('Escape');
    await page.waitForTimeout(300);
    if (await page.locator('.cl-web-card').count()) problems.push(`pin ${w}: Escape did not close`);
    await page.close();
}
await browser.close();
console.log(problems.length ? [...new Set(problems)].join('\n') : 'OK');
process.exit(problems.length ? 1 : 0);
