// node harness/late-preview-check.mjs   (vite: npx vite --config harness/late-preview.vite.config.ts)
// Pastes a link, presses Enter at once, and reports what went out and what the feed shows afterwards.
import { createRequire } from 'module';
const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT_CORE ?? 'playwright-core');
const BASE = process.env.BASE ?? 'http://127.0.0.1:5439/harness/late-preview.html';
const browser = await chromium.launch(process.env.PW_CHROMIUM_EXE ? { executablePath: process.env.PW_CHROMIUM_EXE } : {});
let n = 0;
async function run(name, { delay, text = 'https://example.com/slow', wait = 0, then }) {
    const page = await browser.newPage({ viewport: { width: 1200, height: 800 } });
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.goto(`${BASE}?delay=${delay}`, { timeout: 180000 });
    const box = page.locator('textarea, [contenteditable="true"]').last();
    await box.waitFor({ timeout: 60000 });
    await box.click();
    await page.keyboard.insertText(text);
    await page.waitForTimeout(wait);
    await page.keyboard.press('Enter');
    if (then) await then(page);
    await page.waitForTimeout(Math.max(delay, 1500) + 5000);
    const log = await page.evaluate(() => window.__log);
    const rows = await page.evaluate(() => window.__rows());
    const shown = await page.getByText('A SLOW PAGE TITLE').count();
    console.log(`\n## ${name} (unfurl ${delay} ms)`);
    for (const l of log) console.log(`  ${l.t}ms ${l.e}`, l.e === 'send' ? `${l.d.type} text=${JSON.stringify(l.d.text)} embeds=${JSON.stringify((l.d.embeds ?? []).map((e) => e.title ?? '(site only)'))}` : '');
    console.log('  rows:', rows.map((r) => `${r.id} ${JSON.stringify(r.content.text)} [${(r.content.embeds ?? []).map((e) => e.title ?? '(site only)')}]`).join(' | '), `titleOnScreen=${shown}`);
    if (errors.length) console.log('  pageerrors:', errors.slice(0, 3));
    await page.close();
    n++;
}
const only = process.argv[2];
const cases = {
    'enter-at-once': { delay: 4000 },
    'enter-at-once-fast-site': { delay: 800 },
    'enter-after-chip-started': { delay: 4000, wait: 1000 },
    'no-scheme-www': { delay: 800, text: 'www.example.com/slow' },
    'no-scheme-bare': { delay: 800, text: 'example.com/slow' },
    'link-then-next-message': { delay: 4000, then: async (p) => { await p.waitForTimeout(1800); await p.keyboard.insertText('and a second one'); await p.keyboard.press('Enter'); } },
    'enter-then-more-typing': { delay: 4000, then: async (p) => { await p.keyboard.insertText(' typing on'); } },
    'enter-twice': { delay: 4000, then: async (p) => { await p.waitForTimeout(200); await p.keyboard.press('Enter'); } },
    'leave-chat': { delay: 4000, then: async (p) => { await p.click('#leave'); await p.waitForTimeout(6000); await p.click('#leave'); } },
    'very-slow-site': { delay: 18000 },
    'slower-than-hold': { delay: 11000 },
    'two-fast-in-a-row': { delay: 3000, then: async (p) => { await p.waitForTimeout(100); await p.keyboard.insertText('after it'); await p.keyboard.press('Enter'); } },
};
for (const [k, v] of Object.entries(cases)) if (!only || only.split(',').includes(k)) await run(k, v);
await browser.close();
