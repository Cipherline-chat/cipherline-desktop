// Screenshots + layout checks of the Discord claim dialog at the owner's four window sizes.
//   npx vite --config harness/claim-dialog.vite.config.ts   then   node harness/claim-dialog-shots.mjs
import { createRequire } from 'node:module';
import { mkdirSync } from 'node:fs';
const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PW_CORE ?? '/home/antigravity/Cipherline/node_modules/playwright-core');
const exe = process.env.PW_CHROMIUM_EXE ?? '/home/antigravity/.cache/ms-playwright/chromium_headless_shell-1243/chrome-headless-shell-linux64/chrome-headless-shell';
const BASE = process.env.BASE ?? 'http://127.0.0.1:5341/harness/claim-dialog.html';
const OUT = process.env.OUT ?? '/tmp/claim-dialog-shots';
mkdirSync(OUT, { recursive: true });
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const sizes = [['1000x720', 1000, 720, 1], ['1366x768', 1366, 768, 1], ['1920x1080', 1920, 1080, 1], ['1280x800@1.5', 1280, 800, 1.5]];
const scenes = (process.env.SCENES ?? 'single,many,nonick,nonadmin,claim,messages,banned').split(',');
const ADMIN_SCENES = ['single', 'many', 'nonick'];
let failures = 0;
const check = (ok, msg) => { console.log(`${ok ? 'PASS' : 'FAIL'} ${msg}`); if (!ok) failures++; };
const browser = await chromium.launch({ executablePath: exe, args: ['--no-sandbox'] });
try {
    for (const [name, w, h, dsf] of sizes) {
        const ctx = await browser.newContext({ viewport: { width: w, height: h }, deviceScaleFactor: dsf });
        const page = await ctx.newPage();
        page.on('pageerror', e => { failures++; console.log('FAIL pageerror ' + e.message); });
        for (const scene of scenes) {
            await page.goto(`${BASE}?scene=${scene}`);
            await page.waitForSelector('[role=dialog]');
            await sleep(700);
            const m = await page.evaluate(() => {
                const card = document.querySelector('[role=dialog]');
                const r = (el) => el.getBoundingClientRect();
                const c = r(card), foot = r(card.querySelector('.dlg-foot')), body = card.querySelector('.dlg-body');
                const dds = [...card.querySelectorAll('.claim-fact > dd')].map(d => Math.round(r(d).left));
                const lefts = [...card.querySelectorAll('.dlg-text, .claim-grants-label, .claim-facts, .claim-footnote, .dlg-note')].map(e => Math.round(r(e).left));
                const notes = [...card.querySelectorAll('.dlg-note')].map(n => n.className);
                return {
                    card: { x: c.x, y: c.y, w: c.width, h: c.height }, foot: { x: foot.x, w: foot.width },
                    bodyScrolls: body.scrollHeight > body.clientHeight + 1, hOverflow: card.scrollWidth > card.clientWidth + 1,
                    dds, lefts, notes, focused: document.activeElement?.textContent?.trim() ?? '',
                };
            });
            const fits = m.card.x >= 0 && m.card.x + m.card.w <= w && m.card.y >= 0 && m.card.y + m.card.h <= h;
            check(fits, `${scene} ${name}: dialog fits the window (${Math.round(m.card.w)}x${Math.round(m.card.h)})`);
            check(Math.abs(m.foot.x - m.card.x) <= 1.5 && Math.abs(m.foot.w - m.card.w) <= 3, `${scene} ${name}: footer band spans the card (foot ${Math.round(m.foot.w)} vs card ${Math.round(m.card.w)})`);
            check(new Set(m.dds).size <= 1, `${scene} ${name}: fact values share one left edge ${JSON.stringify([...new Set(m.dds)])}`);
            check(new Set(m.lefts).size === 1, `${scene} ${name}: body blocks share one left edge ${JSON.stringify([...new Set(m.lefts)])}`);
            check(!m.hOverflow, `${scene} ${name}: no horizontal overflow`);
            const warn = m.notes.filter(n => /warn/.test(n)).length;
            const expectWarn = ADMIN_SCENES.includes(scene) ? 1 : 0;
            check(warn === expectWarn, `${scene} ${name}: admin warning ${expectWarn ? 'shown' : 'absent'} (callouts: ${m.notes.length})`);
            if (scene !== 'claim') check(m.focused === 'OK', `${scene} ${name}: OK has first focus ("${m.focused}")`);
            await page.screenshot({ path: `${OUT}/${scene}-${name}.png` });
            if (scene === 'single' && name === '1000x720') {
                const seq = [];
                for (let i = 0; i < 3; i++) { await page.keyboard.press('Shift+Tab'); seq.push(await page.evaluate(() => document.activeElement?.textContent?.trim())); }
                check(seq.join('|') === 'Unclaim|Report|OK', `keyboard: Shift+Tab from OK -> ${seq.join(' -> ')} (trap wraps)`);
                await page.keyboard.press('Shift+Tab');
                await page.screenshot({ path: `${OUT}/focus-unclaim-${name}.png` });
            }
            if (m.bodyScrolls) console.log(`NOTE ${scene} ${name}: body scrolls`);
        }
        await ctx.close();
    }
} finally { await browser.close(); }
console.log(failures ? `${failures} FAILED` : 'ALL PASS');
process.exit(failures ? 1 : 0);
