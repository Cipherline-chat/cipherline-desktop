// Settings → Advanced → Make a suggestion: screenshots + overflow check in real Chromium.
//   SR_PORT=5547 npx vite --config harness/settings-redesign.vite.config.ts
//   SR_PORT=5547 node harness/suggestion-shots.mjs <outDir>
import { createRequire } from 'node:module';
import { mkdirSync } from 'node:fs';
const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PW_CORE ?? '/home/antigravity/Cipherline/node_modules/playwright-core');
const exe = process.env.PW_CHROMIUM_EXE ?? '/home/antigravity/.cache/ms-playwright/chromium_headless_shell-1243/chrome-headless-shell-linux64/chrome-headless-shell';
const SR = `http://127.0.0.1:${process.env.SR_PORT ?? 5311}/harness/settings-redesign.html`;
const OUT = process.argv[2] ?? '/tmp/suggestion-shots';
mkdirSync(OUT, { recursive: true });
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const SIZES = [
    ['1000x720', 1000, 720, 1],
    ['1366x768', 1366, 768, 1],
    ['1920x1080', 1920, 1080, 1],
    ['1280x800@1.5', 1280, 800, 1.5],
];

/** Anything inside the dialog (or the card) that leaves the window or overflows its box sideways. */
async function overflow(page, sel) {
    return page.evaluate((sel) => {
        const root = document.querySelector(sel);
        if (!root) return [`${sel} missing`];
        const vw = innerWidth, vh = innerHeight, bad = [];
        const r0 = root.getBoundingClientRect();
        if (r0.left < 0 || r0.right > vw + 0.5 || r0.top < 0 || r0.bottom > vh + 0.5) bad.push(`${sel} leaves the window ${JSON.stringify([r0.left, r0.top, r0.right, r0.bottom].map(Math.round))}`);
        for (const el of root.querySelectorAll('*')) {
            const r = el.getBoundingClientRect();
            if (!r.width) continue;
            if (r.right > r0.right + 1 || r.left < r0.left - 1) bad.push(`${el.tagName}.${el.className} sticks out sideways`);
            if (el.scrollWidth > el.clientWidth + 1 && getComputedStyle(el).overflowX !== 'visible' && el.tagName !== 'TEXTAREA' && el.tagName !== 'INPUT') bad.push(`${el.tagName}.${el.className} scrolls sideways`);
        }
        if (document.documentElement.scrollWidth > vw + 1) bad.push('page scrolls sideways');
        return bad.slice(0, 8);
    }, sel);
}

const browser = await chromium.launch({ executablePath: exe, args: ['--no-sandbox'] });
const problems = [];
try {
    for (const [name, w, h, dpr] of SIZES) {
        const ctx = await browser.newContext({ viewport: { width: w, height: h }, deviceScaleFactor: dpr });
        const page = await ctx.newPage();
        page.setDefaultTimeout(180000);
        page.on('pageerror', e => problems.push(`${name}: pageerror ${e.message}`));
        await page.goto(`${SR}?tab=advanced&bridgePlatform=windows`, { waitUntil: 'domcontentloaded' });
        await page.waitForFunction(() => window.__booted === true);
        await page.waitForSelector('text=Make a suggestion');
        await sleep(1500);
        await page.evaluate(() => {
            const c = [...document.querySelectorAll('.sd-card')].find(x => x.textContent.includes('Help & feedback'));
            c.scrollIntoView({ block: 'center' });
        });
        await sleep(500);
        await page.screenshot({ path: `${OUT}/card-${name}.png` });
        for (const p of await overflow(page, '.sd-card:has(.rp-report-btn--quiet)')) problems.push(`${name} card: ${p}`);

        await page.click('text=Make a suggestion');
        await page.waitForSelector('.sg-card');
        await sleep(700);
        await page.screenshot({ path: `${OUT}/modal-empty-${name}.png` });
        for (const p of await overflow(page, '.sg-card')) problems.push(`${name} empty: ${p}`);

        // Validation state
        await page.click('text=Send suggestion');
        await sleep(300);
        await page.screenshot({ path: `${OUT}/modal-errors-${name}.png` });

        await page.click('.sg-cats >> text=Improvement');
        await page.fill('#sg-title', 'Remember my volume for each voice channel, including a very long title that keeps going');
        await page.fill('#sg-details', 'When I move between channels I have to set people\'s volume again.\n\nIt would be great if each channel remembered it. https://example.com/a-very-long-link-that-should-wrap-without-pushing-the-dialog-wider-than-the-window-at-all');
        await page.click('.sg-contact button[role="checkbox"]');
        await sleep(400);
        await page.screenshot({ path: `${OUT}/modal-filled-${name}.png` });
        for (const p of await overflow(page, '.sg-card')) problems.push(`${name} filled: ${p}`);

        await page.click('text=Send suggestion');
        await page.waitForSelector('text=Thanks, we got it');
        await sleep(700);
        await page.screenshot({ path: `${OUT}/modal-sent-${name}.png` });
        for (const p of await overflow(page, '.sg-card')) problems.push(`${name} sent: ${p}`);

        if (name === '1000x720') {
            // Prove the check bites: a deliberately too-wide dialog must be reported.
            await page.click('text=Send another');
            await page.addStyleTag({ content: '.sg-card .rp-body { min-width: 1400px; }' });
            await sleep(300);
            const caught = await overflow(page, '.sg-card');
            console.log('broken case caught:', caught.length > 0, caught[0] ?? '');
            if (!caught.length) problems.push('overflow check did NOT catch the broken case');
        }
        console.log('shot', name);
        await ctx.close();
    }
    // The error path (429) at the smallest window.
    {
        const ctx = await browser.newContext({ viewport: { width: 1000, height: 720 } });
        const page = await ctx.newPage();
        await page.goto(`${SR}?tab=advanced&bridgePlatform=windows&suggest=fail`, { waitUntil: 'domcontentloaded' });
        await page.waitForFunction(() => window.__booted === true);
        await page.waitForSelector('text=Make a suggestion');
        await sleep(1200);
        await page.click('text=Make a suggestion');
        await page.waitForSelector('.sg-card');
        await page.click('.sg-cats >> text=New feature');
        await page.fill('#sg-title', 'Polls in channels');
        await page.click('text=Send suggestion');
        await page.waitForSelector('.sg-card .rp-notice--err');
        await sleep(400);
        await page.screenshot({ path: `${OUT}/modal-ratelimited-1000x720.png` });
        await ctx.close();
    }
} finally {
    await browser.close();
}
console.log(problems.length ? 'PROBLEMS:\n' + problems.join('\n') : 'no overflow or page errors');
