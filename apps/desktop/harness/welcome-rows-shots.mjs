// Welcome rows screenshots (harness/welcome-rows-main.tsx).
//   WR_PORT=5467 npx vite --config harness/welcome-rows.vite.config.ts      (another shell)
//   node harness/welcome-rows-shots.mjs --out=<dir> [--themes=dark,light] [--sizes=min,laptop,large,hidpi]
// Files:
//   <out>/<feed>-<theme>-<size>.png         the whole window
//   <out>/hover-<theme>-<n>.png             the animated-GIF card at rest (0) and playing while hovered (1..)
//   <out>/report.json                       per shot: overflow check, "A former member" count, card count
// Checks (exit 1 on failure): no welcome card leaves the chat pane, no row reads "A former member"
// (also with the per-user lookup failing with 429, the original bug), and the overflow check is
// proven live by a deliberately broken control.
import { chromium, exe, arg } from './reaction-center-measure.mjs';
import fs from 'fs';
import path from 'path';

const BASE = `http://127.0.0.1:${process.env.WR_PORT ?? 5467}/harness/welcome-rows.html`;
const out = arg('out', '/tmp/welcome-rows-shots');
const THEMES = arg('themes', 'dark,light').split(',').filter(Boolean);
const ALL_SIZES = {
    min: { width: 1000, height: 720, dsf: 1 },
    laptop: { width: 1366, height: 768, dsf: 1 },
    large: { width: 1920, height: 1080, dsf: 1 },
    hidpi: { width: 1280, height: 800, dsf: 1.5 },
};
const SIZES = arg('sizes', 'min,laptop,large').split(',').filter(Boolean);
const FEEDS = arg('feeds', 'welcome,mixed').split(',').filter(Boolean);
fs.mkdirSync(out, { recursive: true });

const measure = `(() => {
    const pane = document.querySelector('main.app-pane3-sheet') ?? document.querySelector('main');
    const pr = pane.getBoundingClientRect();
    const cards = [...document.querySelectorAll('.cl-welcome')];
    const escaped = cards.filter(c => { const r = c.getBoundingClientRect(); return r.right > pr.right + 0.5 || r.left < pr.left - 0.5; }).length;
    const text = document.body.innerText;
    return { cards: cards.length, escaped, former: (text.match(/A former member/g) ?? []).length, deleted: (text.match(/Deleted user/g) ?? []).length };
})()`;

const browser = await chromium.launch({ executablePath: exe, args: ['--force-color-profile=srgb'] });
const report = [];
let failed = false;
try {
    for (const theme of THEMES) for (const size of SIZES) for (const feed of FEEDS) {
        const s = ALL_SIZES[size];
        const ctx = await browser.newContext({ viewport: { width: s.width, height: s.height }, deviceScaleFactor: s.dsf, reducedMotion: 'no-preference' });
        const page = await ctx.newPage();
        await page.goto(`${BASE}?theme=${theme}&feed=${feed}`, { timeout: 240_000 });
        await page.waitForFunction(() => window.__ready === true, null, { timeout: 60_000 });
        await page.waitForSelector('.cl-welcome', { timeout: 30_000 });
        await page.waitForTimeout(1500);
        const m = await page.evaluate(measure);
        const file = `${feed}-${theme}-${size}.png`;
        await page.screenshot({ path: path.join(out, file) });
        report.push({ file, ...m });
        if (m.escaped || m.former) failed = true;
        // A taller window too for the welcome feed at the min size, so every card is in one picture.
        if (feed === 'welcome' && size === 'laptop') {
            await page.evaluate(() => { const sc = [...document.querySelectorAll('*')].find(e => e.scrollHeight > e.clientHeight + 40 && getComputedStyle(e).overflowY !== 'visible' && e.querySelector('.cl-welcome')); if (sc) sc.scrollTop = 0; });
            await page.waitForTimeout(500);
            await page.screenshot({ path: path.join(out, `${feed}-${theme}-${size}-top.png`) });
        }
        await ctx.close();
    }

    // The original bug, reproduced: every per-user lookup fails with 429. The rows must still name everyone.
    {
        const ctx = await browser.newContext({ viewport: { width: 1366, height: 768 } });
        const page = await ctx.newPage();
        await page.goto(`${BASE}?theme=dark&feed=welcome&lookup=429`, { timeout: 240_000 });
        await page.waitForFunction(() => window.__ready === true, null, { timeout: 60_000 });
        await page.waitForSelector('.cl-welcome');
        await page.waitForTimeout(1500);
        const m = await page.evaluate(measure);
        report.push({ file: 'lookup-429 (no screenshot)', ...m });
        if (m.former) failed = true;
        await ctx.close();
    }

    // Negative control: the overflow check must SEE a card that leaves the pane.
    {
        const ctx = await browser.newContext({ viewport: { width: 1000, height: 720 } });
        const page = await ctx.newPage();
        await page.goto(`${BASE}?theme=dark&feed=welcome`, { timeout: 240_000 });
        await page.waitForFunction(() => window.__ready === true, null, { timeout: 60_000 });
        await page.waitForSelector('.cl-welcome');
        await page.addStyleTag({ content: '.cl-welcome{width:2200px!important;max-width:none!important}' });
        await page.waitForTimeout(300);
        const m = await page.evaluate(measure);
        report.push({ file: 'control-broken (expect escaped > 0)', ...m });
        if (!m.escaped) failed = true;
        await ctx.close();
    }

    // Animated avatar: at rest (first frame) and playing while the card is hovered.
    for (const theme of THEMES) {
        const ctx = await browser.newContext({ viewport: { width: 1366, height: 768 }, deviceScaleFactor: 2 });
        const page = await ctx.newPage();
        await page.goto(`${BASE}?theme=${theme}&feed=mixed`, { timeout: 240_000 });
        await page.waitForFunction(() => window.__ready === true, null, { timeout: 60_000 });
        const card = page.locator('.cl-welcome', { has: page.locator('img') }).first();
        await card.waitFor();
        await page.waitForTimeout(1500);
        const box = await card.boundingBox();
        const clip = { x: box.x - 12, y: box.y - 10, width: Math.min(560, box.width + 24), height: box.height + 20 };
        await page.screenshot({ path: path.join(out, `hover-${theme}-0-rest.png`), clip });
        const srcRest = await card.locator('img').first().getAttribute('src');
        await card.hover();
        await page.waitForTimeout(400);
        const srcs = new Set();
        for (let i = 1; i <= 8; i++) {
            await page.screenshot({ path: path.join(out, `hover-${theme}-${i}.png`), clip });
            srcs.add(await card.locator('img').first().getAttribute('src'));
            await page.waitForTimeout(120);
        }
        report.push({ file: `hover-${theme}`, restIsStill: !!srcRest && srcRest.startsWith('blob:') === false || srcRest !== [...srcs][0], playingSrcDiffers: ![...srcs].includes(srcRest) });
        await ctx.close();
    }
} finally {
    await browser.close();
}
fs.writeFileSync(path.join(out, 'report.json'), JSON.stringify(report, null, 2));
console.log(JSON.stringify(report, null, 2));
if (failed) { console.error('FAILED'); process.exit(1); }
