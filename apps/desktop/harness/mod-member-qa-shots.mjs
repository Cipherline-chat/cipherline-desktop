// Member-experience QA: screenshots + layout checks of the real ModState components, one browser, every size x theme.
//   npx vite --config harness/mod-member-qa.vite.config.ts            (serves :5372)
//   OUT=<dir> LABEL=<x> SIZES=1000x720,1920x1080 THEMES=dark,light node harness/mod-member-qa-shots.mjs [scene ...]
// NOSHOT=1 runs the layout checks only. Output: <OUT>/<LABEL>/<scene>__<theme>__<WxH>[@2x].png and a findings list (horizontal overflow / clipped text / off-screen) on stdout.
import { createRequire } from 'node:module';
import { mkdirSync } from 'node:fs';
const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PW_CORE ?? '/home/antigravity/Cipherline/node_modules/playwright-core');
const exe = process.env.PW_CHROMIUM_EXE ?? '/home/antigravity/.cache/ms-playwright/chromium_headless_shell-1243/chrome-headless-shell-linux64/chrome-headless-shell';
const BASE = process.env.BASE ?? 'http://127.0.0.1:5372/harness/mod-member-qa.html';
const OUT = (process.env.OUT ?? '/tmp/mod-member-qa') + '/' + (process.env.LABEL ?? 'after');
mkdirSync(OUT, { recursive: true });
const SIZES = (process.env.SIZES ?? '1000x720,1366x768,1920x1080,1280x800@2').split(',').map(x => {
    const [wh, dsf] = x.split('@'); const [w, h] = wh.split('x').map(Number); return { w, h, dsf: Number(dsf ?? 1), tag: wh + (dsf ? `@${dsf}x` : '') };
});
const THEMES = (process.env.THEMES ?? 'dark,light').split(',');
const SCENES = ['timeout', 'timeout-bar', 'timeout-end', 'hold', 'quarantine', 'lockdown', 'warned', 'kicked', 'banned', 'banned-perm', 'home',
    'join-young', 'join-banned', 'join-email', 'join-pow', 'join-refused', 'join-paused', 'join-full', 'invites-paused', 'invites-mods',
    'waiting', 'rules-line', 'rules-line-changed', 'rules-line-long', 'rules-line-compare', 'rules-gate', 'rules-changed', 'update', 'paused', 'slowmode', 'blocked', 'ratelimit', 'removed', 'friend-pause'];
const only = process.argv.slice(2);

const browser = await chromium.launch({ executablePath: exe, args: ['--no-sandbox'] });
const findings = [];
let n = 0;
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
            // Layout checks: nothing may scroll sideways, no modstate element may cross the viewport, no text may be cut by its own box.
            const bad = await page.evaluate(() => {
                const out = [];
                const de = document.documentElement;
                if (de.scrollWidth > de.clientWidth + 1) out.push(`page scrolls sideways (${de.scrollWidth} > ${de.clientWidth})`);
                for (const el of document.querySelectorAll('.ms, .ms *')) {
                    const r = el.getBoundingClientRect();
                    if (r.width === 0 || r.height === 0) continue;
                    if (r.right > innerWidth + 1 || r.left < -1) out.push(`${el.className || el.tagName} crosses the viewport (${Math.round(r.left)}..${Math.round(r.right)})`);
                    const cs = getComputedStyle(el);
                    if ((el.tagName === 'H1' || el.tagName === 'H3' || el.tagName === 'P' || el.tagName === 'B') && el.scrollWidth > el.clientWidth + 1 && cs.overflow !== 'visible') out.push(`${el.tagName} text clipped: ${(el.textContent || '').slice(0, 40)}`);
                }
                return [...new Set(out)].slice(0, 6);
            });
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
console.log(`shots: ${n} in ${OUT}`);
console.log(findings.length ? 'FINDINGS:\n' + findings.join('\n') : 'no layout findings');
