// BOT row at five widths x four scenes; asserts no horizontal overflow (proven on ?broken=1).
import { createRequire } from 'node:module';
import { mkdirSync } from 'node:fs';
const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PW_CORE ?? '/home/antigravity/Cipherline/node_modules/playwright-core');
const exe = process.env.PW_CHROMIUM_EXE ?? '/home/antigravity/.cache/ms-playwright/chromium_headless_shell-1243/chrome-headless-shell-linux64/chrome-headless-shell';
const BASE = process.env.BASE ?? 'http://127.0.0.1:5473/harness/bot-voice-row.html';
const OUT = process.env.OUT ?? '/tmp/bot-voice-row-shots';
mkdirSync(OUT, { recursive: true });
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const widths = [220, 280, 340, 420];
const H = 520;
let failures = 0;
const browser = await chromium.launch({ executablePath: exe, args: ['--no-sandbox'] });
try {
    const ctx = await browser.newContext({ viewport: { width: 520, height: 520 }, deviceScaleFactor: 2 });
    const page = await ctx.newPage();
    page.on('pageerror', e => { failures++; console.log('FAIL pageerror ' + e.message); });
    const overflow = () => page.evaluate(() => { const r = document.querySelector('#root > div'); const m = document.querySelector('.ctxm'); const mb = m ? m.getBoundingClientRect() : null; return r.scrollWidth > r.clientWidth + 1 || (mb && (mb.right > innerWidth + 1 || mb.bottom > innerHeight + 1)); });
    page.setDefaultTimeout(120000); await page.goto(`${BASE}?scene=list&w=220&broken=1`); await sleep(700);
    const proven = await overflow(); console.log(`${proven ? 'PASS' : 'FAIL'} detector flags the deliberately broken case`); if (!proven) failures++;
    for (const scene of ['list', 'menu', 'modmenu', 'off', 'muted']) for (const w of widths) {
        await page.goto(`${BASE}?scene=${scene}&w=${w}`); await sleep(600);
        const bad = await overflow(); console.log(`${bad ? 'FAIL' : 'PASS'} ${scene} @${w}px no overflow`); if (bad) failures++;
        await page.screenshot({ path: `${OUT}/${scene}-${w}.png` });
    }
} finally { await browser.close(); }
process.exit(failures ? 1 : 0);
