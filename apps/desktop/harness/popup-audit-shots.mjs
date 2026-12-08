// Popup audit screenshots + layout checks.  npx vite --config harness/popup-audit.vite.config.ts (serves :5391)
//   OUT=<dir> SIZES=1000x720,1366x768 THEMES=dark,light LANGS=en,de,pseudo node harness/popup-audit-shots.mjs [scene ...]
import { createRequire } from 'node:module';
import { mkdirSync, writeFileSync } from 'node:fs';
const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PW_CORE ?? '/home/antigravity/Cipherline/node_modules/playwright-core');
const exe = process.env.PW_CHROMIUM_EXE ?? '/home/antigravity/.cache/ms-playwright/chromium_headless_shell-1243/chrome-headless-shell-linux64/chrome-headless-shell';
const BASE = process.env.BASE ?? 'http://127.0.0.1:5391/harness/popup-audit.html';
const OUT = process.env.OUT ?? '/tmp/popup-audit';
mkdirSync(OUT, { recursive: true });
const SIZES = (process.env.SIZES ?? '1000x720,1366x768').split(',').map(x => { const [wh, dsf] = x.split('@'); const [w, h] = wh.split('x').map(Number); return { w, h, dsf: Number(dsf ?? 1) }; });
const THEMES = (process.env.THEMES ?? 'dark,light').split(',');
const LANGS = (process.env.LANGS ?? 'en').split(',');
const SCENES = ['post', 'pin', 'schedule', 'schedule-weekly', 'move', 'rolemenu', 'rolemenu-gone', 'onboarding', 'newsched', 'style'];
const only = process.argv.slice(2);
const ACT = {
    'schedule-weekly': async p => { await p.locator('[role=dialog] button[aria-label="How often"]').click().catch(() => {}); await p.waitForTimeout(250); await p.locator('[role=option]').filter({ hasText: /week/i }).first().click().catch(() => {}); await p.waitForTimeout(300); },
};
// Layout check: the dialog card must sit inside the window, nothing inside it may stick out of it sideways, text must not be clipped,
// and the footer (when there is one) must be visible without scrolling.
const CHECK = () => {
    const out = [];
    const card = document.querySelector('.mcard');
    if (!card) return [['no-dialog']];
    const vw = innerWidth, vh = innerHeight; const cr = card.getBoundingClientRect();
    if (cr.left < 0 || cr.top < 0 || cr.right > vw + 0.5 || cr.bottom > vh + 0.5) out.push(['card-offscreen', Math.round(cr.left), Math.round(cr.top), Math.round(cr.right), Math.round(cr.bottom)]);
    if (document.documentElement.scrollWidth > vw + 1) out.push(['page-h-scroll']);
    for (const el of card.querySelectorAll('*')) {
        const r = el.getBoundingClientRect(); if (!r.width || !r.height) continue;
        const cs = getComputedStyle(el); if (cs.visibility === 'hidden' || cs.position === 'fixed') continue;
        let clipped = false; for (let a = el.parentElement; a && a !== card; a = a.parentElement) { const s = getComputedStyle(a); if (s.overflowX !== 'visible' || s.overflowY !== 'visible') { clipped = true; break; } }
        if (!clipped && (r.right > cr.right + 1 || r.left < cr.left - 1)) out.push(['sticks-out', el.className?.toString?.().slice(0, 40) || el.tagName, Math.round(r.left), Math.round(r.right)]);
        if (el.scrollWidth > el.clientWidth + 2 && cs.overflowX === 'hidden' && cs.textOverflow !== 'ellipsis' && el.children.length === 0) out.push(['text-clipped', el.textContent.slice(0, 40)]);
    }
    // The house frame (components/dialog/DialogFrame): a dlg-card with a .dlg-head and a .dlg-foot. A dialog without it is a finding.
    if (!card.classList.contains('dlg-card') || !card.querySelector('.dlg-head') || !card.querySelector('.dlg-foot')) out.push(['not-house-frame']);
    const foot = card.querySelector('.dlg-foot');
    if (foot) { const f = foot.getBoundingClientRect(); if (f.bottom > Math.min(vh, cr.bottom) + 1) out.push(['footer-hidden']); }
    return out;
};
const browser = await chromium.launch({ executablePath: exe, args: ['--no-sandbox'] });
const report = {};
let n = 0;
for (const id of SCENES.filter(s => !only.length || only.includes(s))) for (const lang of LANGS) for (const theme of THEMES) for (const sz of SIZES) {
    const ctx = await browser.newContext({ viewport: { width: sz.w, height: sz.h }, deviceScaleFactor: sz.dsf });
    const p = await ctx.newPage();
    const url = `${BASE}?d=${id}&theme=${theme}&lang=${lang}${process.env.LONG ? '&long=1' : ''}`;
    await p.goto(url); await p.waitForFunction(() => window.__ready); await p.waitForTimeout(700);
    if (ACT[id]) await ACT[id](p);
    await p.waitForTimeout(300);
    const tag = `${id}__${lang}__${theme}__${sz.w}x${sz.h}${sz.dsf > 1 ? '@' + sz.dsf : ''}`;
    const f = await p.evaluate(CHECK);
    if (f.length) report[tag] = f;
    await p.screenshot({ path: `${OUT}/${tag}.png` }); n++;
    await ctx.close();
}
await browser.close();
writeFileSync(`${OUT}/findings.json`, JSON.stringify(report, null, 1));
console.log(`${n} shots, ${Object.keys(report).length} with findings`);
for (const [k, v] of Object.entries(report)) console.log(k, JSON.stringify(v).slice(0, 300));
