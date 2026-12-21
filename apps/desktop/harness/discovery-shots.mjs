// Server discovery phase 1: screenshots + layout checks of the REAL Discover page, preview, report dialog and the
// Server settings → Discovery tab, every size x theme.
//   PORT=5593 npx vite --config harness/discovery.vite.config.ts
//   OUT=<dir> SIZES=1000x720,1366x768,1920x1080,2560x1440@1.5 THEMES=dark,light node harness/discovery-shots.mjs [scene ...]
// Layout check: nothing leaves the viewport, no text clipped by a fixed box without an ellipsis, no sideways scroll of the
// page or of a scroll pane. BREAK=1 injects a 1400px child to prove the check fires.
import { createRequire } from 'node:module';
import { mkdirSync } from 'node:fs';
const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PW_CORE ?? '/home/antigravity/Cipherline/node_modules/playwright-core');
const exe = process.env.PW_CHROMIUM_EXE ?? '/home/antigravity/.cache/ms-playwright/chromium_headless_shell-1243/chrome-headless-shell-linux64/chrome-headless-shell';
const BASE = process.env.BASE ?? `http://127.0.0.1:${process.env.PORT ?? 5593}/harness/discovery.html`;
const OUT = process.env.OUT ?? '/tmp/discovery-shots';
mkdirSync(OUT, { recursive: true });
const SIZES = (process.env.SIZES ?? '1000x720,1366x768,1920x1080,2560x1440@1.5').split(',').map(x => {
    const [wh, dsf] = x.split('@'); const [w, h] = wh.split('x').map(Number); return { w, h, dsf: Number(dsf ?? 1) };
});
const THEMES = (process.env.THEMES ?? 'dark').split(',');
const only = process.argv.slice(2);
const SCENES = [
    ['pane', 'd=pane', ''],
    ['pane-bottom', 'd=pane', 'bottom'],
    ['pane-long', 'd=pane&s=long', 'bottom'],
    ['pane-category', 'd=pane', 'category'],
    ['pane-none', 'd=pane&s=none', ''],
    ['pane-empty', 'd=pane&s=empty', ''],
    ['pane-error', 'd=pane&s=error', ''],
    ['pane-unavailable', 'd=pane&s=unavailable', ''],
    ['pane-loading', 'd=pane&s=loading', ''],
    ['preview', 'd=pane', 'preview'],
    ['preview-long', 'd=pane&s=long', 'preview-long'],
    ['preview-member', 'd=pane', 'preview-member'],
    ['preview-gone', 'd=pane&open=not-a-server', ''],
    ['report', 'd=pane', 'report'],
    ['report-child', 'd=pane', 'report-child'],
    ['settings-notready', 'd=settings&s=notready', ''],
    ['settings-notready-form', 'd=settings&s=notready', 'bottom'],
    ['settings-ready', 'd=settings&s=ready', ''],
    ['settings-ready-form', 'd=settings&s=ready', 'bottom'],
    ['settings-confirm-public', 'd=settings&s=ready', 'submit'],
    ['settings-pending', 'd=settings&s=pending', ''],
    ['settings-changes', 'd=settings&s=changes', ''],
    ['settings-listed', 'd=settings&s=listed', ''],
    ['settings-hidden', 'd=settings&s=hidden', ''],
    ['settings-delisted', 'd=settings&s=delisted', ''],
    ['settings-manager', 'd=settings&s=manager', ''],
    ['settings-soon', 'd=settings&s=soon', ''],
    ['settings-spot-gate', 'd=settings&s=notready', 'spot:rules_screen'],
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
        await p.waitForTimeout(1400);
        const card = (slug) => p.locator(`[data-slug="${slug}"] button`).first();
        if (act === 'bottom') await p.evaluate(() => { for (const b of document.querySelectorAll('.dsc-body, .dock-pane-scroll, [data-testid=scroller]')) b.scrollTop = b.scrollHeight; document.querySelector('[data-testid=dsy-search-note]')?.scrollIntoView({ block: 'end' }); });
        if (act === 'category') { await p.locator('.dsc-chip').filter({ hasText: /^Tech$/ }).click(); await p.waitForTimeout(500); }
        if (act === 'preview' || act === 'report' || act === 'report-child') { await card('retro-game-night').click(); await p.waitForTimeout(800); }
        if (act === 'preview-long') { await p.evaluate(() => { const b = document.querySelector('.dsc-body'); b.scrollTop = b.scrollHeight; }); await p.locator('.dsc-card-btn').last().click(); await p.waitForTimeout(800); }
        if (act === 'preview-member') { await card('pixel-painters').click(); await p.waitForTimeout(800); }
        if (act === 'report' || act === 'report-child') { await p.locator('[data-testid=dsc-report-open]').click(); await p.waitForTimeout(500); }
        if (act === 'report-child') { await p.locator('[data-testid=dsc-report] [role=combobox], [data-testid=dsc-report] .sel, [data-testid=dsc-report] button[aria-haspopup]').first().click(); await p.waitForTimeout(250); await p.getByText('Grooming or targeting children').click(); await p.waitForTimeout(400); }
        if (act === 'submit') { await p.locator('[data-testid=dsy-status] button').filter({ hasText: 'Send for review' }).click(); await p.waitForTimeout(600); }
        if (act.startsWith('spot:')) { await p.locator(`[data-id="${act.slice(5)}"] button`).filter({ hasText: 'Take me there' }).click(); await p.waitForTimeout(1300); }
        if (process.env.BREAK) await p.evaluate(() => { const x = document.createElement('div'); x.style.width = '1400px'; x.style.height = '4px'; (document.querySelector('.dsc-col, .dsy') ?? document.body).appendChild(x); });
        await p.waitForTimeout(300);
        const bad = await p.evaluate((act) => {
            const out = [];
            const vw = window.innerWidth, vh = window.innerHeight;
            if (document.documentElement.scrollWidth > vw + 1) out.push(`page scrolls sideways (${document.documentElement.scrollWidth} > ${vw})`);
            const roots = [...document.querySelectorAll('.dsc-root, .dsy, .dlg-card, .dsy-back')];
            if (!roots.length) out.push('no page root');
            for (const root of roots) for (const el of [root, ...root.querySelectorAll('*')]) {
                const r = el.getBoundingClientRect();
                if (r.width === 0 || r.height === 0) continue;
                const cs = getComputedStyle(el);
                if (cs.visibility === 'hidden' || el.closest('.sr-only, .dsc-sr')) continue;
                if (r.right > vw + 1 || r.left < -1) out.push(`off-screen: ${String(el.className).slice(0, 40) || el.tagName} (${Math.round(r.left)}..${Math.round(r.right)})`);
                if (el.closest('.dlg-card') && (r.bottom > vh + 1 && !el.closest('.dlg-body'))) out.push(`below the window: ${String(el.className).slice(0, 40) || el.tagName}`);
                if (el.children.length === 0 && el.textContent.trim() && el.scrollWidth > el.clientWidth + 1 && cs.overflowX !== 'visible' && cs.textOverflow !== 'ellipsis' && cs.overflowX !== 'auto' && cs.overflowX !== 'scroll' && !(cs.webkitLineClamp && cs.webkitLineClamp !== 'none')) out.push(`clipped text: "${el.textContent.trim().slice(0, 40)}"`);
            }
            for (const sc of document.querySelectorAll('.dsc-body, .dsc-preview-body, .dlg-body')) if (sc.scrollWidth > sc.clientWidth + 1) out.push(`pane scrolls sideways: ${sc.className}`);
            if (act.startsWith('spot:') && !document.querySelector('.dsy-spot')) out.push('Take me there: nothing outlined');
            if (act.startsWith('spot:') && !document.querySelector('[data-testid=dsy-back]')) out.push('Take me there: no way back');
            return [...new Set(out)].slice(0, 8);
        }, act);
        if (errs.length) bad.push(...errs.map(e => 'pageerror: ' + e.slice(0, 160)));
        const tag = `${id}__${t}__${sz.w}x${sz.h}${sz.dsf !== 1 ? '@' + sz.dsf : ''}`;
        if (bad.length) { findings += bad.length; console.log('FINDINGS', tag, bad); }
        await p.screenshot({ path: `${OUT}/${tag}.png` });
        await ctx.close();
    }
}
await browser.close();
console.log(`done; findings=${findings}`);
