// Explicit-image comfort filter QA: screenshots + layout checks of the REAL blur / reveal / upload-warning / settings components,
// one Playwright-managed browser (closed in `finally`; nothing is pkill'd), every size x theme. The verdict is seeded, not computed.
//   npx vite --config harness/explicit-blur.vite.config.ts            (serves :5373)
//   OUT=<dir> LABEL=<x> SIZES=1000x720,1920x1080 THEMES=dark,light node harness/explicit-blur-shots.mjs [scene ...]
// NOSHOT=1 runs the layout checks only. Output: <OUT>/<LABEL>/<scene>__<theme>__<WxH>[@2x].png and a findings list on stdout.
import { createRequire } from 'node:module';
import { mkdirSync } from 'node:fs';
const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PW_CORE ?? '/home/antigravity/Cipherline/node_modules/playwright-core');
const exe = process.env.PW_CHROMIUM_EXE ?? '/home/antigravity/.cache/ms-playwright/chromium_headless_shell-1243/chrome-headless-shell-linux64/chrome-headless-shell';
const BASE = process.env.BASE ?? 'http://127.0.0.1:5373/harness/explicit-blur.html';
const OUT = (process.env.OUT ?? '/tmp/explicit-blur-shots') + '/' + (process.env.LABEL ?? 'after');
mkdirSync(OUT, { recursive: true });
const SIZES = (process.env.SIZES ?? '1000x720,1366x768,1920x1080,1280x800@2').split(',').map(x => {
    const [wh, dsf] = x.split('@'); const [w, h] = wh.split('x').map(Number); return { w, h, dsf: Number(dsf ?? 1), tag: wh + (dsf ? `@${dsf}x` : '') };
});
const THEMES = (process.env.THEMES ?? 'dark,light').split(',');
// [name, harness scene, optional click sequence of selectors run before the shot]
const SCENES = [
    ['chat', 'chat', []],
    ['chat-revealed', 'chat', ['button.cl-xb-overlay--explicit']],
    ['members', 'members', []],
    ['members-revealed', 'members', ['button.cl-xb-overlay--explicit', 'img[data-explicit-blurred][role=button]']],
    ['server', 'server', []],
    ['server-revealed', 'server', ['img[data-explicit-blurred][role=button]']],
    ['upload-warning', 'upload', []],
    ['settings', 'settings', []],
];
const only = process.argv.slice(2);

const browser = await chromium.launch({ executablePath: exe, args: ['--no-sandbox'] });
const findings = [];
let n = 0;
try {
    for (const theme of THEMES) for (const sz of SIZES) {
        const ctx = await browser.newContext({ viewport: { width: sz.w, height: sz.h }, deviceScaleFactor: sz.dsf, reducedMotion: 'reduce' });
        for (const [name, scene, clicks] of SCENES) {
            if (only.length && !only.includes(name)) continue;
            const page = await ctx.newPage();
            const errs = [];
            page.on('pageerror', e => errs.push(String(e)));
            await page.goto(`${BASE}?s=${scene}&theme=${theme}`);
            await page.waitForFunction(() => window.__ready, null, { timeout: 30000 });
            await page.waitForTimeout(500);
            for (const sel of clicks) {
                const el = page.locator(sel).first();
                if (await el.count()) { await el.click(); await page.waitForTimeout(250); }
                else findings.push(`${name} ${theme} ${sz.tag}: click target missing: ${sel}`);
            }
            if (name === 'chat-revealed' || name === 'members-revealed' || name === 'server-revealed') await page.mouse.move(0, 0);
            const bad = await page.evaluate(() => {
                const out = [];
                const de = document.documentElement;
                if (de.scrollWidth > de.clientWidth + 1) out.push(`page scrolls sideways (${de.scrollWidth} > ${de.clientWidth})`);
                const stage = document.getElementById('stage');
                const dialog = document.querySelector('.dlg-card');
                const scope = [...(stage ? stage.querySelectorAll('*') : []), ...(dialog ? dialog.querySelectorAll('*') : [])];
                for (const el of scope) {
                    const r = el.getBoundingClientRect();
                    if (r.width === 0 || r.height === 0) continue;
                    if (r.right > innerWidth + 1 || r.left < -1) out.push(`${el.className || el.tagName} crosses the viewport (${Math.round(r.left)}..${Math.round(r.right)})`);
                    if (/cl-xb-pill|sd-rl|dlg-/.test(String(el.className)) && el.scrollWidth > el.clientWidth + 1 && getComputedStyle(el).overflow !== 'visible') out.push(`${el.className} text clipped: ${(el.textContent || '').slice(0, 40)}`);
                }
                // the pill must sit inside its overlay (no overflow out of the blurred box)
                for (const pill of document.querySelectorAll('.cl-xb-pill')) {
                    const o = pill.closest('.cl-xb-overlay').getBoundingClientRect(); const p = pill.getBoundingClientRect();
                    if (p.left < o.left - 1 || p.right > o.right + 1 || p.top < o.top - 1 || p.bottom > o.bottom + 1) out.push('pill overflows its overlay');
                }
                return [...new Set(out)].slice(0, 6);
            });
            if (bad.length) findings.push(`${name} ${theme} ${sz.tag}: ${bad.join(' | ')}`);
            if (errs.length) findings.push(`${name} ${theme} ${sz.tag}: PAGE ERROR ${errs[0]}`);
            if (!process.env.NOSHOT) {
                try { await page.screenshot({ path: `${OUT}/${name}__${theme}__${sz.tag}.png`, timeout: 120000, fullPage: true }); }
                catch (e) { findings.push(`${name} ${theme} ${sz.tag}: screenshot failed (${String(e).slice(0, 60)})`); }
            }
            await page.close();
            n++;
        }
        await ctx.close();
    }
} finally {
    await browser.close();
}
console.log(`shots: ${n} in ${OUT}`);
console.log(findings.length ? 'FINDINGS:\n' + findings.join('\n') : 'no layout findings');
