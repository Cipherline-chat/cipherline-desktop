// Month One: a deterministic frame capture of the reveal, the mouse parallax and the claim.
//
//   node harness/month-one-video.mjs     (env: BASE=<harness url> OUT=<frames dir> FPS=30 PW_CORE=... PW_CHROMIUM_EXE=...)
//   ffmpeg -framerate 30 -i OUT/f%04d.png -c:v libx264 -pix_fmt yuv420p -crf 18 month-one.mp4
//
// Time is virtual: Playwright's clock drives timers + requestAnimationFrame (the effect, the
// confetti), and every CSS animation is paused and seeked to the same virtual time, so each
// frame is exact whatever the machine's speed.
import { createRequire } from 'node:module';
import { mkdirSync, rmSync } from 'node:fs';
const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PW_CORE ?? '/home/antigravity/.local/share/playwright-mcp/node_modules/playwright-core');
const BASE = process.env.BASE ?? 'http://127.0.0.1:5631/harness/month-one.html';
const OUT = process.env.OUT ?? '/tmp/month-one-frames';
const FPS = Number(process.env.FPS ?? 30);
const W = 1280, H = 720, DPR = 1.5;
rmSync(OUT, { recursive: true, force: true });
mkdirSync(OUT, { recursive: true });

const launch = { args: ['--no-sandbox'] };
if (process.env.PW_CHROMIUM_EXE) launch.executablePath = process.env.PW_CHROMIUM_EXE;
const browser = await chromium.launch(launch);
const ctx = await browser.newContext({ viewport: { width: W, height: H }, deviceScaleFactor: DPR, timezoneId: 'America/Chicago' });
const page = await ctx.newPage();
page.setDefaultTimeout(180000);
page.on('pageerror', (e) => console.log('pageerror ' + e.message));
await page.clock.install({ time: new Date('2026-12-14T16:00:00Z') });
await page.goto(`${BASE}?scene=dialog&delay=600&prev=bubbles`);
await page.evaluate(() => document.fonts.ready);
// CSS animations follow virtual time: each is paused when first seen and seeked to (now - birth).
await page.evaluate(() => {
    const born = new WeakMap();
    window.__seekAll = (now) => {
        for (const a of document.getAnimations()) {
            if (!born.has(a)) { born.set(a, now); a.pause(); }
            a.currentTime = now - born.get(a);
        }
    };
});

const ease = (u) => (u < 0.5 ? 4 * u * u * u : 1 - Math.pow(-2 * u + 2, 3) / 2);
const lerp = (a, b, u) => a + (b - a) * u;
let frame = 0;
let vnow = 0;   // virtual ms since the page loaded (CSS animations are seeked against it)
let mouse = { x: W * 0.5, y: H * 0.86 };
async function step(n, at) {
    for (let i = 0; i < n; i++) {
        if (at) { const p = at(i / Math.max(1, n - 1)); if (p) { mouse = p; await page.mouse.move(p.x, p.y); } }
        await page.clock.runFor(1000 / FPS);
        vnow += 1000 / FPS;
        await page.evaluate((t) => window.__seekAll(t), vnow);
        await page.screenshot({ path: `${OUT}/f${String(frame++).padStart(4, '0')}.png` });
    }
}
const sec = (s) => Math.round(s * FPS);
await page.mouse.move(mouse.x, mouse.y);

// 0-2.6 s: home, then the dialog opens and the reveal plays.
await step(sec(2.6));
const card = await page.$eval('.mo1-preview', (el) => { const r = el.getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height }; });
const claim = await page.$eval('.mo1-claim', (el) => { const r = el.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; });
const cx = card.x + card.w / 2, cy = card.y + card.h / 2;
// 2.6-3.4: glide onto the card.
const from = { ...mouse };
await step(sec(0.8), (u) => ({ x: lerp(from.x, cx - card.w * 0.3, ease(u)), y: lerp(from.y, cy + card.h * 0.2, ease(u)) }));
// 3.4-7.4: a slow figure-eight over (and a little beyond) the card: the wall leans with it.
await step(sec(4.0), (u) => {
    const a = u * Math.PI * 2;
    return { x: cx + Math.sin(a) * card.w * 0.75 - card.w * 0.3 * Math.cos(a * 0.5), y: cy + Math.sin(a * 2) * card.h * 0.42 + card.h * 0.2 * Math.cos(a) };
});
// 7.4-8.3: to the Claim button.
const f2 = { ...mouse };
await step(sec(0.9), (u) => ({ x: lerp(f2.x, claim.x, ease(u)), y: lerp(f2.y, claim.y, ease(u)) }));
await step(sec(0.25));
await page.mouse.down();
await step(2);
await page.mouse.up();
// 8.4-11.4: the claim lands (350 ms mock), confetti, "It's yours!".
await step(sec(3.0));
// 11.4-14: back over the card, slowly, then rest.
const f3 = { ...mouse };
await step(sec(1.4), (u) => ({ x: lerp(f3.x, cx + card.w * 0.35, ease(u)), y: lerp(f3.y, cy - card.h * 0.25, ease(u)) }));
await step(sec(1.2));
console.log(`FRAMES ${frame} -> ${OUT} at ${FPS} fps (${W * DPR}x${H * DPR})`);
await browser.close();
