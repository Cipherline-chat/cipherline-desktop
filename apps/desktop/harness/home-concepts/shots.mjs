// Home concept screenshots: every concept x theme x size (+ fresh account), full window, real Chromium.
//   HCN_PORT=5461 npx vite --config harness/home-concepts/vite.config.ts      (another shell)
//   node harness/home-concepts/shots.mjs <outDir> [concepts=current,a,b,c] [themes=dark,light] [sizes=1000x720,1366x768,1920x1080] [fresh=0|1]
// Also checks each shot for a horizontal scrollbar or anything drawn past the window's right edge.
import { createRequire } from 'node:module';
import fs from 'node:fs';
const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PW_CORE ?? '/home/antigravity/Cipherline/node_modules/playwright-core');
const exe = process.env.PW_CHROMIUM_EXE ?? '/home/antigravity/.cache/ms-playwright/chromium_headless_shell-1243/chrome-headless-shell-linux64/chrome-headless-shell';
const BASE = `http://127.0.0.1:${process.env.HCN_PORT ?? 5461}/harness/home-concepts/index.html`;
const [out = '/tmp/home-concepts', cs = 'current,a,b,c', ts = 'dark,light', ss = '1000x720,1366x768,1920x1080', fresh = '0', states = 'normal'] = process.argv.slice(2);
fs.mkdirSync(out, { recursive: true });
const browser = await chromium.launch({ executablePath: exe, args: ['--no-sandbox'] });
const findings = [];
for (const st of states.split(',')) for (const c of cs.split(',')) for (const t of ts.split(',')) for (const s of ss.split(',')) {
    const tag = `${c}-${t}-${s}${fresh === '1' ? '-fresh' : ''}${st !== 'normal' ? `-${st}` : ''}`;
    const [w, h] = s.split('x').map(Number);
    const ctx = await browser.newContext({ viewport: { width: w, height: h }, deviceScaleFactor: Number(process.env.DSF ?? 1), colorScheme: t === 'light' ? 'light' : 'dark', reducedMotion: 'reduce' });
    const page = await ctx.newPage();
    page.on('pageerror', e => findings.push(`${tag} PAGEERROR ${e.message}`));
    await page.goto(`${BASE}?concept=${c}&theme=${t}&caption=win${fresh === '1' ? '&fresh=1' : ''}&state=${st}`);
    await page.waitForFunction(() => window.__booted === true, null, { timeout: 120000 });
    await page.evaluate(() => document.fonts.ready);
    await page.waitForTimeout(2200);
    const bad = await page.evaluate(() => {
        const W = innerWidth; const r = [];
        if (document.documentElement.scrollWidth > W) r.push(`page scrolls sideways (${document.documentElement.scrollWidth})`);
        for (const el of document.querySelectorAll('.hd-host *')) {
            const b = el.getBoundingClientRect();
            if (b.width && b.right > W + 1) { r.push(`off-screen: ${el.className?.toString().slice(0, 40)} right=${Math.round(b.right)}`); if (r.length > 4) break; }
        }
        return r;
    });
    for (const b of bad) findings.push(`${tag} ${b}`);
    await page.screenshot({ path: `${out}/${tag}.png` });
    await ctx.close();
}
await browser.close();
console.log(findings.length ? findings.join('\n') : 'no findings');
