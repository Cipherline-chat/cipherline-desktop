// Screenshots + checks for harness/embed-logos-main.tsx. OUT=<dir> IG_PORT=5491 node harness/embed-logos-shots.mjs
// Per theme × layout × window size (chat column: 1000×720 → 480, 1366×768 → 760, 1920×1080 → 1200, 2560×1440 @1.5 → 1500):
// a crop per row, and checks: every card inside the column, no horizontal scroll, each chip's mark (svg[data-brand])
// and the media box's size (a vertical video's box must be taller than wide).
import { createRequire } from 'node:module';
import fs from 'node:fs';
const require = createRequire(import.meta.url);
const pw = require(process.env.PW ?? '/home/antigravity/.local/share/playwright-mcp/node_modules/playwright-core');
const OUT = process.env.OUT;
fs.mkdirSync(OUT, { recursive: true });
const PORT = process.env.IG_PORT ?? '5491';
const SIZES = [['min', 1000, 720, 480, 1], ['laptop', 1366, 768, 760, 1], ['large', 1920, 1080, 1200, 1], ['hidpi', 2560, 1440, 1500, 1.5]];
const THEMES = (process.env.THEMES ?? 'dark,light').split(',');
const LAYOUTS = (process.env.LAYOUTS ?? 'expanded,compact').split(',');
const ONLY = process.env.ONLY ? process.env.ONLY.split(',') : null;
const ROWS = process.env.ROWS ?? '';
const b = await pw.chromium.launch({ executablePath: process.env.CHROME ?? '/usr/bin/google-chrome', args: ['--no-sandbox'] });
const report = [];
for (const theme of THEMES) for (const layout of LAYOUTS) for (const [name, w, h, col, dpr] of SIZES) {
    if (ONLY && !ONLY.includes(name)) continue;
    const scale = process.env.DPR ? Number(process.env.DPR) : dpr;
    const ctx = await b.newContext({ viewport: { width: Math.round(w / dpr), height: Math.round(h / dpr) }, deviceScaleFactor: scale });
    const p = await ctx.newPage();
    const only = ROWS ? `&only=${ROWS}` : '';
    await p.goto(`http://127.0.0.1:${PORT}/harness/embed-logos.html?layout=${layout}&theme=${theme}&col=${Math.round(col / dpr)}${only}`, { timeout: 180000 });
    await p.waitForSelector('[data-row]', { timeout: 120000 });
    await p.waitForTimeout(1500);
    const rows = await p.$$('[data-row]');
    const checks = [];
    for (const r of rows) {
        const c = await r.evaluate((row) => {
            const col = row.closest('[data-col]').getBoundingClientRect();
            const card = row.lastElementChild.getBoundingClientRect();
            const box = row.querySelector('[data-media-box]')?.getBoundingClientRect();
            return {
                key: row.dataset.row,
                inside: card.left >= col.left - 0.5 && card.right <= col.right + 0.5,
                marks: [...row.querySelectorAll('[data-brand]')].map((e) => e.getAttribute('data-brand')),
                box: box ? [Math.round(box.width), Math.round(box.height)] : null,
            };
        });
        checks.push(c);
        await r.screenshot({ path: `${OUT}/${theme}-${layout}-${name}-${c.key}.png` });
    }
    const hscroll = await p.$eval('[data-col]', (e) => e.scrollWidth > e.clientWidth + 1);
    report.push({ theme, layout, name, hscroll, checks });
    await ctx.close();
}
await b.close();
fs.writeFileSync(`${OUT}/report.json`, JSON.stringify(report, null, 1));
for (const r of report) {
    const rows = r.checks.map((c) => `${c.key}:${c.inside ? '' : 'OUTSIDE '}${c.box ?? ''}${c.marks.length ? ' [' + c.marks + ']' : ''}`);
    console.log(r.theme, r.layout, r.name, 'hscroll=' + r.hscroll, rows.join(' | '));
}
