// Screenshots + layout checks of App settings at the owner's four window sizes.
//   AP_PORT=5481 npx vite --config harness/app-perms.vite.config.ts   then   OUT=<dir> node harness/app-perms-shots.mjs
// Proves the overflow check works: it is run on ?broken=1 (a 1400px row inside the dialog) and MUST fail there.
import { createRequire } from 'node:module';
import { mkdirSync } from 'node:fs';
const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PW_CORE ?? '/home/antigravity/.local/share/playwright-mcp/node_modules/playwright-core');
const exe = process.env.PW_CHROMIUM_EXE ?? '/home/antigravity/.cache/hyperframes/chrome/chrome-headless-shell/linux-152.0.7977.30/chrome-headless-shell-linux64/chrome-headless-shell';
const BASE = process.env.BASE ?? 'http://127.0.0.1:5481/harness/app-perms.html';
const OUT = process.env.OUT ?? '/tmp/app-perms-shots';
mkdirSync(OUT, { recursive: true });
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const sizes = [['1000x720', 1000, 720, 1], ['1366x768', 1366, 768, 1], ['1920x1080', 1920, 1080, 1], ['2560x1440@1.5', 1706, 960, 1.5]];
const themes = (process.env.THEMES ?? 'dark').split(',');
const scenes = (process.env.SCENES ?? 'menu,overview,perms,perms-use,perms-member,settings,manager,card').split(',');
let failures = 0;
const check = (ok, msg) => { console.log(`${ok ? 'PASS' : 'FAIL'} ${msg}`); if (!ok) failures++; };

async function layout(page) {
    return page.evaluate(() => {
        const out = [];
        const vw = innerWidth, vh = innerHeight;
        if (document.scrollingElement.scrollWidth > vw + 1) out.push(`page scrolls sideways (${document.scrollingElement.scrollWidth} > ${vw})`);
        const boxes = [...document.querySelectorAll('[role=dialog], [role=menu]')];
        const card = document.querySelector('.mapp-admin-card');
        for (const box of boxes) {
            const c = box.getBoundingClientRect();
            if (!c.width) continue;
            if (c.left < -1 || c.top < -1 || c.right > vw + 1 || c.bottom > vh + 1) out.push(`${box.getAttribute('role')} leaves the window (${Math.round(c.left)},${Math.round(c.top)} ${Math.round(c.width)}x${Math.round(c.height)})`);
            for (const el of box.querySelectorAll('*')) {
                const r = el.getBoundingClientRect();
                if (!r.width || !r.height || getComputedStyle(el).position === 'fixed') continue;
                // Only what is actually drawn: inside a scroller, clipped content is fine.
                let p = el.parentElement, clipped = false;
                while (p && p !== box) { const cs = getComputedStyle(p); if (/(auto|scroll|hidden)/.test(cs.overflowX)) { clipped = true; break; } p = p.parentElement; }
                if (clipped) continue;
                if (r.right > c.right + 1 || r.left < c.left - 1) { out.push(`${String(el.className || el.tagName).slice(0, 40)} sticks out (${Math.round(r.left)}-${Math.round(r.right)} vs ${Math.round(c.left)}-${Math.round(c.right)})`); break; }
            }
            for (const el of box.querySelectorAll('.mapp-admin-row, .mapp-set-hero')) {
                const r = el.getBoundingClientRect(); const pr = el.parentElement.getBoundingClientRect();
                if (r.right > pr.right + 1) { out.push(`${el.className} wider than its block (${Math.round(r.width)} > ${Math.round(pr.width)})`); break; }
            }
        }
        for (const el of document.querySelectorAll('[role=dialog] *')) {
            const cs = getComputedStyle(el);
            if (el.children.length === 0 && el.clientWidth > 0 && el.scrollWidth > el.clientWidth + 1 && cs.overflowX === 'hidden' && cs.textOverflow !== 'ellipsis') { out.push(`text clipped in ${String(el.className || el.tagName).slice(0, 40)}`); break; }
        }
        // A row's words squeezed to a sliver by its control (a full-width input once did this).
        for (const el of document.querySelectorAll('.mapp-admin-row-text')) {
            const r = el.getBoundingClientRect();
            if (r.height && r.width < 120) { out.push(`row text squeezed to ${Math.round(r.width)}px`); break; }
        }
        // The footer's Save must stay on screen and clickable.
        const save = [...document.querySelectorAll('[role=dialog] button')].find(b => /Save/.test(b.textContent ?? ''));
        if (document.querySelector('[role=dialog]') && save) { const r = save.getBoundingClientRect(); if (r.bottom > vh + 1 || r.right > vw + 1) out.push('Save button off screen'); }
        return out;
    });
}

async function open(page, scene, theme, extra = '') {
    await page.goto(`${BASE}?scene=${scene}&theme=${theme}${extra}`);
    await page.waitForFunction(() => window.__ready === true, null, { timeout: 180000 });
    await sleep(1200);
    const editorRow = async (name) => page.getByRole('button', { name }).or(page.getByRole('option', { name })).first().click();
    if (scene === 'perms-use') { await editorRow(/New here/); await sleep(400); }
    if (scene === 'perms-member') { await editorRow(/Noisy Neighbour/); await sleep(400); }
}

const browser = await chromium.launch({ executablePath: exe, args: ['--no-sandbox'] });
try {
    {
        const ctx = await browser.newContext({ viewport: { width: 1000, height: 720 } });
        const page = await ctx.newPage();
        await open(page, 'overview', 'dark', '&broken=1');
        const probs = await layout(page);
        check(probs.length > 0, `overflow check catches the deliberately broken 1400px row (${probs[0] ?? 'nothing found'})`);
        await page.screenshot({ path: `${OUT}/broken-proof-1000x720.png` });
        await ctx.close();
    }
    for (const theme of themes) for (const [label, w, h, dpr] of sizes) {
        const ctx = await browser.newContext({ viewport: { width: w, height: h }, deviceScaleFactor: dpr });
        const page = await ctx.newPage();
        const errs = [];
        page.on('pageerror', e => errs.push(String(e)));
        for (const scene of scenes) {
            await open(page, scene, theme);
            const probs = await layout(page);
            check(probs.length === 0, `${scene} ${label} ${theme}: ${probs.join('; ') || 'clean'}`);
            await page.screenshot({ path: `${OUT}/${scene}-${label}-${theme}.png` });
        }
        check(errs.length === 0, `${label} ${theme}: no page errors ${errs.join(' | ')}`);
        await ctx.close();
    }
} finally { await browser.close(); }
console.log(failures ? `${failures} FAILED` : 'ALL PASS');
process.exit(failures ? 1 : 0);
