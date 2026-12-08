// Screenshots + an automated overflow check of the AI "Review changes" window at the sizes the owner's rule names:
// 1000x720 (Electron minimum), 1366x768, 1920x1080, and 1920x1080 at deviceScaleFactor 1.5 (HiDPI), plus 1000x720 at 1.5.
//   npx vite --config harness/ai-review.vite.config.ts      then      OUT=<dir> node harness/ai-review-shots.mjs
// Checks per size: the window card is inside the viewport; no element inside it sticks out of the card sideways; the card's body scrolls (not the page);
// the Reject / Apply buttons are inside the viewport. BROKEN=1 loads the page with a row that refuses to wrap: the check MUST then fail (exit 1).
import { createRequire } from 'node:module';
import { mkdirSync } from 'node:fs';
const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PW_CORE ?? '/home/antigravity/Cipherline/node_modules/playwright-core');
const exe = process.env.PW_CHROMIUM_EXE ?? '/home/antigravity/.cache/ms-playwright/chromium_headless_shell-1243/chrome-headless-shell-linux64/chrome-headless-shell';
const BASE = process.env.BASE ?? 'http://127.0.0.1:5362/harness/ai-review.html';
const OUT = process.env.OUT ?? '/tmp/ai-review-shots';
const BROKEN = process.env.BROKEN === '1';
mkdirSync(OUT, { recursive: true });
let failures = 0;
const sizes = [
    { name: 'min-1000x720', width: 1000, height: 720, dpr: 1 },
    { name: 'laptop-1366x768', width: 1366, height: 768, dpr: 1 },
    { name: 'large-1920x1080', width: 1920, height: 1080, dpr: 1 },
    { name: 'hidpi-1920x1080@1.5', width: 1920, height: 1080, dpr: 1.5 },
    { name: 'hidpi-min-1000x720@1.5', width: 1000, height: 720, dpr: 1.5 },
];
const browser = await chromium.launch({ executablePath: exe, args: ['--no-sandbox'] });
try {
    for (const s of sizes) {
        const ctx = await browser.newContext({ viewport: { width: s.width, height: s.height }, deviceScaleFactor: s.dpr });
        const page = await ctx.newPage();
        await page.goto(BROKEN ? `${BASE}?broken=1` : BASE, { waitUntil: 'load' });
        await page.waitForSelector('[data-testid="ai-review"]');
        await page.waitForTimeout(400);
        const r = await page.evaluate(() => {
            const vw = innerWidth, vh = innerHeight;
            const card = document.querySelector('.dlg-card');
            const cb = card.getBoundingClientRect();
            const out = { card: [Math.round(cb.left), Math.round(cb.top), Math.round(cb.right), Math.round(cb.bottom)], problems: [] };
            if (cb.left < -0.5 || cb.top < -0.5 || cb.right > vw + 0.5 || cb.bottom > vh + 0.5) out.problems.push(`window card leaves the viewport (${out.card.join(',')} in ${vw}x${vh})`);
            if (document.documentElement.scrollWidth > vw + 1) out.problems.push(`page scrolls horizontally (${document.documentElement.scrollWidth} > ${vw})`);
            let wide = 0;
            for (const el of card.querySelectorAll('*')) {
                const b = el.getBoundingClientRect();
                if (b.width === 0 || b.height === 0) continue;
                if (b.right > cb.right + 1.5 || b.left < cb.left - 1.5) { wide++; if (wide <= 3) out.problems.push(`<${el.tagName.toLowerCase()} class="${String(el.className).slice(0, 40)}"> sticks out sideways (${Math.round(b.left)}..${Math.round(b.right)} vs card ${Math.round(cb.left)}..${Math.round(cb.right)})`); }
            }
            for (const name of ['Reject', 'Apply']) {
                const btn = [...card.querySelectorAll('button')].find((b) => b.textContent.trim().startsWith(name));
                if (!btn) { out.problems.push(`no ${name} button`); continue; }
                const b = btn.getBoundingClientRect();
                if (b.left < 0 || b.right > vw || b.top < 0 || b.bottom > vh) out.problems.push(`${name} button is outside the viewport`);
            }
            const body = card.querySelector('[class*="dlg-body"], .dlg-body');
            out.bodyScrolls = body ? body.scrollHeight > body.clientHeight + 1 : null;
            return out;
        });
        await page.screenshot({ path: `${OUT}/${BROKEN ? 'BROKEN-' : ''}${s.name}.png` });
        const ok = r.problems.length === 0;
        if (!ok) failures++;
        console.log(`${ok ? 'ok  ' : 'FAIL'} ${s.name}  card=${r.card.join(',')} bodyScrolls=${r.bodyScrolls}${ok ? '' : `\n     - ${r.problems.join('\n     - ')}`}`);
        await ctx.close();
    }
} finally { await browser.close(); }
console.log(failures ? `${failures} size(s) FAILED` : 'all sizes ok');
process.exit(failures ? 1 : 0);
