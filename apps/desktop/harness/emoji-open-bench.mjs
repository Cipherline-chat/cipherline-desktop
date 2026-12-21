// node harness/emoji-open-bench.mjs   (vite --config harness/emoji-open-bench.vite.config.ts serves :5534)
// env: PW_CHROMIUM_EXE, THROTTLE (CPU slowdown, default 1), OPENS (default 6)
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PW_CORE ?? '/home/antigravity/cl-call-test/node_modules/playwright-core');
const exe = process.env.PW_CHROMIUM_EXE ?? '/usr/bin/google-chrome';
const BASE = process.env.BASE ?? 'http://127.0.0.1:5534/harness/emoji-open-bench.html' + (process.env.HOST === '0' ? '?host=0' : '');
const rate = Number(process.env.THROTTLE ?? 1), opens = Number(process.env.OPENS ?? 6);
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const browser = await chromium.launch({ executablePath: exe, args: ['--no-sandbox'], headless: true });
const page = await (await browser.newContext({ viewport: { width: 1366, height: 768 } })).newPage();
page.on('pageerror', e => console.log('pageerror', e.message));
await page.goto(BASE, { timeout: 180_000 });
await page.waitForFunction(() => window.__setOpen);
await sleep(1500);
if (rate > 1) await (await page.context().newCDPSession(page)).send('Emulation.setCPUThrottlingRate', { rate });
const times = [];
for (let i = 0; i < opens; i++) {
    const ms = await page.evaluate(() => new Promise(res => {
        const t0 = performance.now();
        window.__setOpen(true);
        const ph = {};
        const tick = () => {
            const b = document.querySelector('[data-cl-emoji-picker]');
            const now = Math.round(performance.now() - t0);
            if (b && !('shown' in ph) && getComputedStyle(b).display !== 'none') ph.shown = now;
            if (b && !('op' in ph) && b.style.opacity === '1') ph.op = now;
            window.__ph = ph;
            const box = document.querySelector('[data-cl-emoji-picker]');
            const root = document.querySelector('em-emoji-picker')?.shadowRoot;
            const visible = box && box.style.opacity === '1' && getComputedStyle(box).display !== 'none' && getComputedStyle(box).visibility !== 'hidden' && box.getBoundingClientRect().top >= 0;
            if (visible && root && root.querySelectorAll('button[aria-label]').length > 20) requestAnimationFrame(() => res(Math.round(performance.now() - t0) + ' ' + JSON.stringify(ph)));
            else requestAnimationFrame(tick);
        };
        tick();
    }));
    times.push(ms);
    await page.evaluate(() => window.__setOpen(false));
    await sleep(400 * rate);
}
console.log(`emoji open @${rate}x CPU (ms): first=${times[0]} repeats=[${times.slice(1).join(', ')}]`);
const s = await page.evaluate(() => [1, 2, 3].map(() => window.__searchBench('the')).concat([window.__searchBench('fox')]));
console.log(`search filter 2000 msgs @${rate}x (ms): 'the' x3=[${s.slice(0, 3).join(', ')}] 'fox'=${s[3]}`);
await browser.close();
