// Leaderboard redo: screenshots + layout checks of the REAL components, every size x theme.
//   PORT=5482 npx vite --config harness/leaderboard.vite.config.ts
//   OUT=<dir> SIZES=1000x720,1366x768,1920x1080,2560x1440@1.5 THEMES=dark,light node harness/leaderboard-shots.mjs [scene ...]
// Layout check: nothing in the page leaves the viewport or its scroll pane horizontally, no text clipped by a fixed-size box,
// no horizontal page scroll. Prove it catches a break with BREAK=1 (injects a 1400px-wide child).
import { createRequire } from 'node:module';
import { mkdirSync } from 'node:fs';
const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PW_CORE ?? '/home/antigravity/Cipherline/node_modules/playwright-core');
const exe = process.env.PW_CHROMIUM_EXE ?? '/home/antigravity/.cache/ms-playwright/chromium_headless_shell-1243/chrome-headless-shell-linux64/chrome-headless-shell';
const BASE = process.env.BASE ?? `http://127.0.0.1:${process.env.PORT ?? 5482}/harness/leaderboard.html`;
const OUT = process.env.OUT ?? '/tmp/leaderboard-shots';
mkdirSync(OUT, { recursive: true });
const SIZES = (process.env.SIZES ?? '1000x720,1366x768,1920x1080,2560x1440@1.5').split(',').map(x => {
    const [wh, dsf] = x.split('@'); const [w, h] = wh.split('x').map(Number); return { w, h, dsf: Number(dsf ?? 1) };
});
const THEMES = (process.env.THEMES ?? 'dark').split(',');
const only = process.argv.slice(2);
const SCENES = (process.env.SCENES_JSON ? JSON.parse(process.env.SCENES_JSON) : null) ?? [
    ['before-settings', 'v=before&d=settings', 'activity'],
    ['before-member', 'v=before&d=member', ''],
    ['before-member-board', 'v=before&d=member', 'bottom'],
    ['after-settings', 'v=after&d=settings', ''],
    ['after-settings-activity', 'v=after&d=settings&view=activity', ''],
    ['after-settings-boardonly', 'v=after&d=settings&half=board', ''],
    ['after-settings-activityonly', 'v=after&d=settings&half=activity', ''],
    ['after-settings-off', 'v=after&d=settings&s=off', ''],
    ['after-settings-private', 'v=after&d=settings&s=private', ''],
    ['after-member', 'v=after&d=member', ''],
    ['after-member-progress', 'v=after&d=member', 'progress'],
    ['after-member-bottom', 'v=after&d=member', 'bottom'],
    ['after-member-voice', 'v=after&d=member', 'voice'],
    ['after-member-long', 'v=after&d=member&s=long', ''],
    ['after-member-many', 'v=after&d=member&s=many', 'bottom'],
    ['after-member-new', 'v=after&d=member&s=new', ''],
    ['after-member-optedout', 'v=after&d=member&s=optedout', ''],
    ['after-member-private', 'v=after&d=member&s=private', ''],
    ['after-member-off', 'v=after&d=member&s=off', ''],
    ['after-member-empty', 'v=after&d=member&s=empty', ''],
    ['after-member-nolevels', 'v=after&d=member&s=levelsoff', ''],
    ['after-member-error', 'v=after&d=member&s=error', ''],
];

const browser = await chromium.launch({ executablePath: exe, args: ['--no-sandbox'] });
let findings = 0;
for (const [id, qs, act] of SCENES) {
    if (only.length && !only.includes(id)) continue;
    for (const t of THEMES) for (const sz of SIZES) {
        const ctx = await browser.newContext({ viewport: { width: sz.w, height: sz.h }, deviceScaleFactor: sz.dsf });
        const p = await ctx.newPage();
        const errs = [];
        p.on('pageerror', e => errs.push(String(e)));
        await p.goto(`${BASE}?${qs}&theme=${t}`, { timeout: 90000 });
        await p.waitForTimeout(1200);
        if (act === 'activity') await p.evaluate(() => { const h = [...document.querySelectorAll('h3')].find(x => /Activity and levels/.test(x.textContent)); h?.scrollIntoView({ block: 'start' }); });
        if (act === 'voice') { await p.locator('[role=radio], button').filter({ hasText: /^Voice$/ }).first().click(); await p.waitForTimeout(600); }
        if (act === 'progress') { await p.locator('.seg button').filter({ hasText: /^My progress$/ }).first().click(); await p.waitForTimeout(600); }
        if (act === 'bottom') await p.evaluate(() => { const b = document.querySelector('.lbp-scroll, .spg-body'); if (b) b.scrollTop = b.scrollHeight; });
        if (process.env.BREAK) await p.evaluate(() => { const x = document.createElement('div'); x.style.width = '1400px'; x.style.height = '4px'; x.className = 'break-probe'; (document.querySelector('.ins-page, .lbp, .lbs, .mca') ?? document.body).appendChild(x); });
        await p.waitForTimeout(300);
        const bad = await p.evaluate(() => {
            const out = [];
            const vw = window.innerWidth;
            if (document.documentElement.scrollWidth > vw + 1) out.push(`page scrolls sideways (${document.documentElement.scrollWidth} > ${vw})`);
            const root = document.querySelector('.ins-page, .lbp, .lbs, .mca, .mcm');
            if (!root) { out.push('no page root'); return out; }
            for (const el of root.querySelectorAll('*')) {
                const r = el.getBoundingClientRect();
                if (r.width === 0 || r.height === 0) continue;
                const cs = getComputedStyle(el);
                if (cs.visibility === 'hidden' || el.closest('.sr-only')) continue;
                if (r.right > vw + 1 || r.left < -1) out.push(`off-screen: ${el.className || el.tagName} (${Math.round(r.left)}..${Math.round(r.right)})`);
                // a box that clips its text without an ellipsis
                if (el.children.length === 0 && el.textContent.trim() && el.scrollWidth > el.clientWidth + 1 && cs.overflowX !== 'visible' && cs.textOverflow !== 'ellipsis' && cs.overflowX !== 'auto' && cs.overflowX !== 'scroll') out.push(`clipped text: "${el.textContent.trim().slice(0, 40)}"`);
            }
            // anything wider than its scroll pane
            for (const sc of document.querySelectorAll('.lbp-scroll, .spg-body, [data-testid=scroller]')) if (sc.scrollWidth > sc.clientWidth + 1) out.push(`pane scrolls sideways: ${sc.className || sc.getAttribute('data-testid')}`);
            return [...new Set(out)].slice(0, 8);
        });
        if (errs.length) bad.push(...errs.map(e => 'pageerror: ' + e.slice(0, 160)));
        const tag = `${id}__${t}__${sz.w}x${sz.h}${sz.dsf !== 1 ? '@' + sz.dsf : ''}`;
        if (bad.length) { findings += bad.length; console.log('FINDINGS', tag, bad); }
        await p.screenshot({ path: `${OUT}/${tag}.png` });
        await ctx.close();
    }
}
await browser.close();
console.log(`done; findings=${findings}`);
