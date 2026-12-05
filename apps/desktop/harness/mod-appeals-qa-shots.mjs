// Appeals QA: screenshots + layout checks of the real appeal sheet, Mod inbox appeal pane, waiting room, rail tiles and listening-only pill,
// one browser, every size x theme.
//   npx vite --config harness/mod-appeals-qa.vite.config.ts           (serves :5373)
//   OUT=<dir> LABEL=<x> SIZES=1000x720,1920x1080 THEMES=dark,light node harness/mod-appeals-qa-shots.mjs [scene ...]
// NOSHOT=1 runs the layout checks only. Output: <OUT>/<LABEL>/<scene>__<theme>__<WxH>[@2x].png and a findings list on stdout.
import { createRequire } from 'node:module';
import { mkdirSync } from 'node:fs';
const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PW_CORE ?? '/home/antigravity/Cipherline/node_modules/playwright-core');
const exe = process.env.PW_CHROMIUM_EXE ?? '/home/antigravity/.cache/ms-playwright/chromium_headless_shell-1243/chrome-headless-shell-linux64/chrome-headless-shell';
const BASE = process.env.BASE ?? 'http://127.0.0.1:5373/harness/mod-appeals-qa.html';
const OUT = (process.env.OUT ?? '/tmp/mod-appeals-qa') + '/' + (process.env.LABEL ?? 'after');
mkdirSync(OUT, { recursive: true });
const SIZES = (process.env.SIZES ?? '1000x720,1366x768,1920x1080,1280x800@2').split(',').map(x => {
    const [wh, dsf] = x.split('@'); const [w, h] = wh.split('x').map(Number); return { w, h, dsf: Number(dsf ?? 1), tag: wh + (dsf ? `@${dsf}x` : '') };
});
const THEMES = (process.env.THEMES ?? 'dark,light').split(',');
const SCENES = [
    'appeal-compose', 'appeal-compose-long', 'appeal-compose-fail', 'appeal-after-rejected', 'appeal-pending', 'appeal-accepted', 'appeal-rejected', 'appeal-rejected-lost',
    'appeal-off', 'appeal-ended', 'appeal-notready', 'appeal-error', 'appeal-loading',
    'banned-appeal', 'timeout-appeal', 'home-appeals', 'listening-only', 'waiting-room', 'removed-rail',
    'inbox-appeal', 'inbox-appeal-long', 'inbox-appeal-answered', 'inbox-appeal-nokey', 'inbox-appeal-cannot', 'inbox-appeal-mismatch', 'inbox-appeal-syncing',
    'inbox-appeal-nopermission', 'inbox-appeal-error', 'inbox-appeal-confirm',
];
const only = process.argv.slice(2);

const browser = await chromium.launch({ executablePath: exe, args: ['--no-sandbox'] });
const findings = [];
let n = 0, checks = 0;
try {
    for (const theme of THEMES) for (const sz of SIZES) {
        const ctx = await browser.newContext({ viewport: { width: sz.w, height: sz.h }, deviceScaleFactor: sz.dsf, reducedMotion: 'reduce' });
        for (const scene of SCENES) {
            if (only.length && !only.includes(scene)) continue;
            const page = await ctx.newPage();
            const errs = [];
            page.on('pageerror', e => errs.push(String(e)));
            await page.goto(`${BASE}?s=${scene}&theme=${theme}`);
            await page.waitForTimeout(700);
            const bad = await page.evaluate(() => {
                const out = [];
                const de = document.documentElement;
                if (de.scrollWidth > de.clientWidth + 1) out.push(`page scrolls sideways (${de.scrollWidth} > ${de.clientWidth})`);
                if (de.scrollHeight > de.clientHeight + 1 && getComputedStyle(document.body).overflow !== 'hidden' && !document.querySelector('.mod, .ms-page')) out.push(`page scrolls vertically (${de.scrollHeight} > ${de.clientHeight})`);
                const sel = '.ms, .ms *, .mi-card, .mi-card *, .mi-row, .mi-row *, .mi-rail, .mi-rail *, .mi-d-head, .mi-d-head *';
                for (const el of document.querySelectorAll(sel)) {
                    const r = el.getBoundingClientRect();
                    if (r.width === 0 || r.height === 0) continue;
                    if (r.right > innerWidth + 1 || r.left < -1 || r.bottom > innerHeight + 1 && !el.closest('.mi-d-scroll, .mi-list, .mi-detail, .ms-page, .mcard, .mod')) out.push(`${el.className || el.tagName} crosses the viewport (${Math.round(r.left)}..${Math.round(r.right)} x ..${Math.round(r.bottom)})`);
                    const cs = getComputedStyle(el);
                    if (['H1', 'H2', 'H3', 'P', 'B', 'BLOCKQUOTE', 'LABEL'].includes(el.tagName) && el.scrollWidth > el.clientWidth + 1 && cs.overflow !== 'visible' && cs.overflowX !== 'auto' && cs.overflowX !== 'scroll') out.push(`${el.tagName} text clipped: ${(el.textContent || '').slice(0, 40)}`);
                }
                // The card of a modal must stay inside the viewport and never be taller than it (its body scrolls instead).
                const card = document.querySelector('.mcard');
                if (card) { const r = card.getBoundingClientRect(); if (r.top < -1 || r.bottom > innerHeight + 1 || r.left < -1 || r.right > innerWidth + 1) out.push(`modal card off-screen (${Math.round(r.top)}..${Math.round(r.bottom)})`); }
                return [...new Set(out)].slice(0, 6);
            });
            checks++;
            if (bad.length) findings.push(`${scene} ${theme} ${sz.tag}: ${bad.join(' | ')}`);
            if (errs.length) findings.push(`${scene} ${theme} ${sz.tag}: PAGE ERROR ${errs[0]}`);
            if (!process.env.NOSHOT) {
                try { await page.screenshot({ path: `${OUT}/${scene}__${theme}__${sz.tag}.png`, timeout: 120000 }); }
                catch (e) { findings.push(`${scene} ${theme} ${sz.tag}: screenshot failed (${String(e).slice(0, 60)})`); }
            }
            await page.close();
            n++;
        }
        await ctx.close();
    }
} finally {
    await browser.close();
}
console.log(`shots: ${n} in ${OUT} (${checks} layout checks)`);
console.log(findings.length ? 'FINDINGS:\n' + findings.join('\n') : 'no layout findings');
