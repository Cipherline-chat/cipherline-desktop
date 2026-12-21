// Screenshots + box checks for harness/ig-embeds-main.tsx: idle and playing (Instagram's own frame, live), per window size.
//   OUT=<dir> IG_PORT=5491 node harness/ig-embeds-shots.mjs
// Window sizes → chat column: the Electron minimum 1000×720 with channel + member lists (~480 px), 1366×768 (~760),
// 1920×1080 (~1200), and 2560×1440 at device scale 1.5.
import { createRequire } from 'node:module';
import fs from 'node:fs';
const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PW ?? '/home/antigravity/.local/share/playwright-mcp/node_modules/playwright-core');
const EXE = process.env.CHROME ?? '/usr/bin/google-chrome';
const OUT = process.env.OUT;
fs.mkdirSync(OUT, { recursive: true });
const PORT = process.env.IG_PORT ?? '5491';
const SIZES = [['min', 1000, 720, 480, 1], ['laptop', 1366, 768, 760, 1], ['large', 1920, 1080, 1200, 1], ['hidpi', 2560, 1440, 1500, 1.5]];
const LAYOUTS = (process.env.LAYOUTS ?? 'expanded,compact').split(',');
const ONLY = process.env.ONLY ? process.env.ONLY.split(',') : null;
const report = [];
const b = await chromium.launch({ executablePath: EXE, args: ['--no-sandbox', '--autoplay-policy=no-user-gesture-required'] });
for (const layout of LAYOUTS) for (const [name, w, h, col, dpr] of SIZES) {
    if (ONLY && !ONLY.includes(name)) continue;
    const ctx = await b.newContext({ viewport: { width: Math.round(w / dpr), height: Math.round(h / dpr) }, deviceScaleFactor: dpr });
    const p = await ctx.newPage();
    await p.goto(`http://127.0.0.1:${PORT}/harness/ig-embeds.html?layout=${layout}&col=${Math.round(col / dpr)}&theme=${process.env.THEME ?? "dark"}`, { timeout: 180000 });
    await p.waitForTimeout(1500);
    await p.screenshot({ path: `${OUT}/${layout}-${name}-idle.png` });
    const rows = await p.$$('[data-row]');
    const checks = [];
    for (let i = 0; i < rows.length; i++) {
        const play = await rows[i].$('button[aria-label^="Play Instagram"]');
        if (play) await play.click();
        await p.waitForTimeout(6000);
        // Press Instagram's own play in the middle of the visible box (its play button sits over the media's centre).
        const box = await rows[i].$('[data-media-box="player"]');
        const bb = box && await box.boundingBox();
        if (bb && process.env.CLICK_IG !== '0') { await p.mouse.click(bb.x + bb.width / 2, bb.y + bb.height / 2); await p.waitForTimeout(2500); }
        const r = await rows[i].evaluate((row) => {
            const col = row.closest('[data-col]').getBoundingClientRect();
            const card = row.querySelector('.cl-ve').getBoundingClientRect();
            const bx = row.querySelector('[data-media-box="player"]')?.getBoundingClientRect();
            const f = row.querySelector('iframe');
            return { card: [card.x, card.width, card.height].map(Math.round), box: bx && [bx.width, bx.height].map(Math.round), insideCol: card.left >= col.left - 0.5 && card.right <= col.right + 0.5, frame: f && f.getAttribute('style') };
        });
        const fr = p.frames().find((f) => f.url().includes('instagram.com/'));
        const inside = fr ? await fr.evaluate(() => { const v = document.querySelector('video'); return { videoW: v && v.videoWidth, videoH: v && v.videoHeight, playing: v ? !v.paused : null, vw: window.innerWidth }; }).catch((e) => e.message) : null;
        checks.push({ row: i, ...r, inside });
        await rows[i].screenshot({ path: `${OUT}/${layout}-${name}-row${i}-playing.png` });
    }
    report.push({ layout, name, checks });
    await ctx.close();
}
await b.close();
fs.writeFileSync(`${OUT}/report.json`, JSON.stringify(report, null, 1));
console.log(JSON.stringify(report.map((r) => ({ l: r.layout, n: r.name, c: r.checks.map((c) => `${c.row}:${c.box}|inCol=${c.insideCol}|${c.frame}|${JSON.stringify(c.inside)}`) })), null, 1));
