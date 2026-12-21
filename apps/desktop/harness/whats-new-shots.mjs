// Screenshots of the What's new dialog at the owner's window sizes, plus fit/overflow checks.
import { createRequire } from 'node:module';
import { mkdirSync } from 'node:fs';
const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PW_CORE ?? '/home/antigravity/.local/share/playwright-mcp/node_modules/playwright-core');
const exe = process.env.PW_CHROMIUM_EXE ?? '/usr/bin/google-chrome-stable';
const BASE = process.env.BASE ?? 'http://127.0.0.1:5341/harness/whats-new.html';
const OUT = process.env.OUT ?? '/tmp/whats-new-shots';
const SCENES = (process.env.SCENES ?? 'regular,next').split(',');
const WAIT = Number(process.env.WAIT ?? 2600);
mkdirSync(OUT, { recursive: true });
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const sizes = [['1000x720', 1000, 720, 1], ['1366x768', 1366, 768, 1], ['1920x1080', 1920, 1080, 1], ['1280x800@1.5', 1280, 800, 1.5]];
let failures = 0;
const browser = await chromium.launch({ executablePath: exe, args: ['--no-sandbox', '--headless=new'] });
try {
    for (const [name, w, h, dsf] of sizes) {
        const ctx = await browser.newContext({ viewport: { width: w, height: h }, deviceScaleFactor: dsf });
        const page = await ctx.newPage();
        page.on('pageerror', e => { failures++; console.log('FAIL pageerror ' + e.message); });
        for (const scene of SCENES) {
            const [sc, theme] = scene.split(':');
            await page.goto(`${BASE}?scene=${sc}${theme ? '&theme=' + theme : ''}`, { waitUntil: 'domcontentloaded', timeout: 90000 });
            await sleep(WAIT);
            const r = await page.evaluate(() => {
                const card = document.querySelector('[role=dialog], [role=alertdialog]');
                const b = card?.getBoundingClientRect();
                const clipped = [...(card?.querySelectorAll('*') ?? [])].filter(el => {
                    const s = getComputedStyle(el);
                    return s.overflowX === 'visible' && el.scrollWidth > el.clientWidth + 2 && el.clientWidth > 0 && !(el instanceof SVGElement);
                }).map(el => el.className).slice(0, 3);
                return { b: b && { x: b.x, y: b.y, w: b.width, h: b.height }, hscroll: document.documentElement.scrollWidth > innerWidth + 1, clipped, focused: document.activeElement?.textContent ?? '' };
            });
            const fits = r.b && r.b.x >= 0 && r.b.y >= 0 && r.b.x + r.b.w <= w + .5 && r.b.y + r.b.h <= h + .5;
            const ok = fits && !r.hscroll && r.clipped.length === 0;
            if (!ok) failures++;
            console.log(`${ok ? 'PASS' : 'FAIL'} ${scene} ${name} card=${JSON.stringify(r.b)} hscroll=${r.hscroll} clipped=${JSON.stringify(r.clipped)} focused="${r.focused}"`);
            await page.screenshot({ path: `${OUT}/${scene.replace(':', '-')}-${name}.png` });
        }
        await ctx.close();
    }
} finally { await browser.close(); }
process.exit(failures ? 1 : 0);
