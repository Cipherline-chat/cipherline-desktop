// Shots + layout check for harness/music-cards-main.tsx. env: BASE (default http://127.0.0.1:5477), OUT, CONCEPTS
import { chromium, exe } from './reaction-center-measure.mjs';
import { mkdirSync, writeFileSync } from 'node:fs';
const BASE = process.env.BASE ?? 'http://127.0.0.1:5477';
const OUT = process.env.OUT ?? './music-cards-shots';
mkdirSync(OUT, { recursive: true });
const SIZES = [['min', 1000], ['laptop', 1366], ['large', 1920]].filter(([l]) => !process.env.SIZES || process.env.SIZES.split(',').includes(l));
const CONCEPTS = (process.env.CONCEPTS ?? 'current,stage,strip').split(',');
const DPR = Number(process.env.DPR ?? 1);
const browser = await chromium.launch({ executablePath: exe, args: ['--no-sandbox'] });
const report = [];
for (const [label, w] of SIZES) {
    const ctx = await browser.newContext({ viewport: { width: w, height: 1900 }, deviceScaleFactor: DPR });
    const page = await ctx.newPage();
    for (const theme of ['dark', 'light']) for (const state of ['rest', 'playing']) for (const concept of CONCEPTS) {
        if (concept === 'current' && state === 'playing') continue; // see docs/worklog/shots/music-embeds-playing
        await page.goto(`${BASE}/harness/music-cards.html?theme=${theme}&concept=${concept}&state=${state}${process.env.BREAK ? '&break=1' : ''}`, { waitUntil: 'domcontentloaded', timeout: 120000 });
        await page.waitForFunction(() => window.__ready === true, null, { timeout: 120000 });
        await page.waitForTimeout(900);
        const m = await page.evaluate(() => {
            const feed = document.querySelector('#feed').getBoundingClientRect();
            const probs = [];
            for (const card of document.querySelectorAll('.cl-se')) {
                const c = card.getBoundingClientRect();
                if (c.right > feed.right + 0.5 || c.left < feed.left - 0.5) probs.push(`card off feed ${Math.round(c.right)}>${Math.round(feed.right)}`);
                for (const e of card.querySelectorAll('*')) {
                    if (e.closest('.cl-se-amb')) continue;
                    const b = e.getBoundingClientRect();
                    if (b.width === 0 || b.height === 0) continue;
                    if (b.right > c.right + 0.5 || b.left < c.left - 0.5) probs.push(`${e.tagName}.${String(e.className).slice(0, 30)} out of card`);
                    if ((e.tagName === 'BUTTON' || e.tagName === 'SPAN') && e.scrollWidth > e.clientWidth + 1 && getComputedStyle(e).overflow !== 'visible' && !String(e.className).includes('artist')) probs.push(`${e.tagName}.${String(e.className).slice(0, 30)} clipped text`);
                }
            }
            const last = [...document.querySelectorAll('.msg-row')].pop().getBoundingClientRect();
            return { probs, hScroll: document.documentElement.scrollWidth > innerWidth, chat: document.querySelector('#chat').getBoundingClientRect().toJSON(), bottom: last.bottom };
        });
        report.push({ label, w, theme, state, concept, problems: m.probs.length, sample: m.probs.slice(0, 4), hScroll: m.hScroll });
        await page.screenshot({ path: `${OUT}/${concept}-${state}-${theme}-${label}.png`, clip: { x: m.chat.x, y: m.chat.y, width: m.chat.width, height: Math.min(1890, m.bottom + 16) - m.chat.y } });
    }
    await ctx.close();
}
await browser.close();
writeFileSync(`${OUT}/report.json`, JSON.stringify(report, null, 1));
for (const r of report) console.log(`${r.label.padEnd(6)} ${r.theme.padEnd(5)} ${r.state.padEnd(7)} ${r.concept.padEnd(7)} problems=${r.problems} hScroll=${r.hScroll} ${r.sample.join(' | ')}`);
