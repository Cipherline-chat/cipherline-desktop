// Server Settings → Apps and bots → Apps: screenshots + layout checks at the owner's four window sizes (apps-store S1).
//   PORT=5483 npx vite --config harness/apps-settings.vite.config.ts   then   OUT=<dir> node harness/apps-settings-shots.mjs
// The overflow check is proven on ?broken=1 (a 1400px app row) and MUST fail there.
import { createRequire } from 'node:module';
import { mkdirSync } from 'node:fs';
const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PW_CORE ?? '/home/antigravity/.local/share/playwright-mcp/node_modules/playwright-core');
const exe = process.env.PW_CHROMIUM_EXE ?? '/home/antigravity/.cache/hyperframes/chrome/chrome-headless-shell/linux-152.0.7977.30/chrome-headless-shell-linux64/chrome-headless-shell';
const BASE = process.env.BASE ?? 'http://127.0.0.1:5483/harness/apps-settings.html';
const OUT = process.env.OUT ?? '/tmp/apps-settings-shots';
mkdirSync(OUT, { recursive: true });
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const sizes = [['1000x720', 1000, 720, 1], ['1366x768', 1366, 768, 1], ['1920x1080', 1920, 1080, 1], ['2560x1440@1.5', 1706, 960, 1.5]];
const scenes = (process.env.SCENES ?? 'full,full-light,narrow-names,empty,loading,error,dialog,bots,bots-open,bots-light,bots-long,bots-empty,webhooks,webhooks-long,webhooks-empty,webhooks-edit').split(',');
let failures = 0;
const check = (ok, msg) => { console.log(`${ok ? 'PASS' : 'FAIL'} ${msg}`); if (!ok) failures++; };

async function layout(page, scene) {
    return page.evaluate((scene) => {
        const out = [];
        const vw = innerWidth, vh = innerHeight;
        if (document.scrollingElement.scrollWidth > vw + 1) out.push(`page scrolls sideways (${document.scrollingElement.scrollWidth} > ${vw})`);
        const pageEl = document.querySelector('.mapp-page') ?? document.querySelector('.app-settings');
        if (!pageEl) { out.push('Apps page not drawn'); return out; }
        const c = pageEl.getBoundingClientRect();
        if (c.right > vw + 1 || c.left < -1) out.push(`page leaves the window (${Math.round(c.left)}-${Math.round(c.right)})`);
        for (const el of pageEl.querySelectorAll('*')) {
            const r = el.getBoundingClientRect();
            if (!r.width || !r.height) continue;
            let p = el.parentElement, clipped = false;
            while (p && p !== pageEl) { const cs = getComputedStyle(p); if (/(auto|scroll|hidden)/.test(cs.overflowX)) { clipped = true; break; } p = p.parentElement; }
            if (clipped) continue;
            if (r.right > c.right + 1 || r.left < c.left - 1) { out.push(`${String(el.className || el.tagName).slice(0, 40)} sticks out (${Math.round(r.left)}-${Math.round(r.right)} vs ${Math.round(c.left)}-${Math.round(c.right)})`); break; }
        }
        // Badges and pills are never cut ("Not available on phor" once was, in the add cards).
        for (const el of pageEl.querySelectorAll('.mapp-phone-pill, .mapp-trust, .mapp-tag, .app-card-name')) { if (el.scrollWidth > el.clientWidth + 1) { out.push(`${el.className} text cut (${el.textContent.trim().slice(0, 30)})`); break; } }
        // Row text never squeezed to a sliver by the App settings button.
        for (const el of document.querySelectorAll('.mapp-row-main')) { const r = el.getBoundingClientRect(); if (r.width < 160) { out.push(`row text squeezed to ${Math.round(r.width)}px`); break; } }
        // Every App settings button is visible and reachable (inside the page horizontally).
        for (const b of document.querySelectorAll('.mapp-row-open button')) { const r = b.getBoundingClientRect(); if (r.right > c.right + 1 || r.width < 40) { out.push('App settings button cut off'); break; } }
        // The rail: the section is "Apps and bots" and Apps is selected.
        const rail = document.body.innerText;
        if (!/Apps and bots/i.test(rail)) out.push('rail has no "Apps and bots" section');
        if (/Bots and Webhooks/.test(rail)) out.push('old "Bots and Webhooks" label still drawn');
        if (scene.startsWith('full') && document.querySelectorAll('.mapp-row').length !== 3) out.push(`expected 3 app rows, got ${document.querySelectorAll('.mapp-row').length}`);
        if (scene.startsWith('full') && !document.querySelector('.mapp-row-pending')) out.push('pending version banner missing');
        if (scene === 'dialog') {
            const d = [...document.querySelectorAll('[role=dialog]')].pop();
            if (!d) out.push('App settings dialog did not open');
            else { const r = d.getBoundingClientRect(); if (r.right > vw + 1 || r.bottom > vh + 1 || r.left < -1 || r.top < -1) out.push('dialog leaves the window'); }
        }
        return out;
    }, scene);
}

async function open(page, scene, extra = '') {
    // bots* / webhooks* = those two pages; -long / -empty pick the data, -light the theme.
    const other = /^(bots|webhooks)/.exec(scene)?.[1];
    const s = scene === 'full-light' || scene === 'dialog' ? 'full' : other ? (scene.endsWith('-long') ? 'narrow-names' : scene.endsWith('-empty') ? 'empty' : 'full') : scene;
    const theme = scene.endsWith('-light') ? 'light' : 'dark';
    await page.goto(`${BASE}?s=${s}&theme=${theme}${other ? `&tab=${other === 'bots' ? 'apps' : other}` : ''}${extra}`);
    await page.waitForFunction(() => window.__ready === true, null, { timeout: 180000 });
    await page.waitForSelector(scene === 'loading' ? '.app-spin' : scene === 'error' ? '.dlg-error' : '.ab-head, .app-settings-empty', { timeout: 30000 });
    await sleep(900);
    if (scene === 'bots-open' || scene === 'bots-long' || scene === 'bots-light') {
        await page.locator('button[aria-label^="Manage "]').first().click();
        await sleep(500);
    }
    if (scene === 'webhooks-edit') { await page.locator('button[aria-label^="Edit "]').first().click(); await sleep(500); }
    if (scene === 'dialog') {
        await page.locator('.mapp-row-open button').nth(1).click();
        await page.waitForSelector('[role=dialog] >> text=Overview', { timeout: 30000 }).catch(() => {});
        await sleep(900);
    }
}

const browser = await chromium.launch({ executablePath: exe, args: ['--no-sandbox'] });
try {
    {
        const ctx = await browser.newContext({ viewport: { width: 1000, height: 720 } });
        const page = await ctx.newPage();
        await open(page, 'full', '&broken=1');
        const probs = await layout(page, 'full');
        check(probs.length > 0, `overflow check catches the deliberately broken 1400px row (${probs[0] ?? 'nothing found'})`);
        await page.screenshot({ path: `${OUT}/broken-proof-1000x720.png` });
        await page.setViewportSize({ width: 1920, height: 1080 });
        await open(page, 'full', '&broken=2');
        const p2 = await layout(page, 'full');
        check(p2.some(x => /text cut/.test(x)), `cut-pill check catches the old 260px add cards at 1920x1080 (${p2[0] ?? 'nothing found'})`);
        await ctx.close();
    }
    for (const [label, w, h, dpr] of sizes) {
        const ctx = await browser.newContext({ viewport: { width: w, height: h }, deviceScaleFactor: dpr });
        const page = await ctx.newPage();
        const errs = [];
        page.on('pageerror', e => errs.push(String(e)));
        for (const scene of scenes) {
            await open(page, scene);
            const probs = await layout(page, scene);
            check(probs.length === 0, `${scene} ${label}: ${probs.join('; ') || 'clean'}`);
            await page.screenshot({ path: `${OUT}/${scene}-${label}.png` });
        }
        check(errs.length === 0, `${label}: no page errors ${errs.join(' | ')}`);
        await ctx.close();
    }
} finally { await browser.close(); }
console.log(failures ? `${failures} FAILED` : 'ALL PASS');
process.exit(failures ? 1 : 0);
