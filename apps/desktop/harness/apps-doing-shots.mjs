// Screenshots + layout checks of what apps can do in a server, at the owner's four window sizes.
//   AD_PORT=5521 npx vite --config harness/apps-doing.vite.config.ts   then   OUT=<dir> node harness/apps-doing-shots.mjs
// Proves the overflow check works: it is run on ?broken=1 (a 1400px block inside the sheet) and MUST fail there.
import { createRequire } from 'node:module';
import { mkdirSync } from 'node:fs';
const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PW_CORE ?? '/home/antigravity/.local/share/playwright-mcp/node_modules/playwright-core');
const exe = process.env.PW_CHROMIUM_EXE ?? '/home/antigravity/.cache/hyperframes/chrome/chrome-headless-shell/linux-152.0.7977.30/chrome-headless-shell-linux64/chrome-headless-shell';
const BASE = process.env.BASE ?? 'http://127.0.0.1:5521/harness/apps-doing.html';
const OUT = process.env.OUT ?? '/tmp/apps-doing-shots';
mkdirSync(OUT, { recursive: true });
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const sizes = [['1000x720', 1000, 720, 1], ['1366x768', 1366, 768, 1], ['1920x1080', 1920, 1080, 1], ['2560x1440@1.5', 1706, 960, 1.5]];
const themes = (process.env.THEMES ?? 'dark,light').split(',');
const scenes = (process.env.SCENES ?? 'list,new,email,consent,install,notify').split(',');
let failures = 0;
const check = (ok, msg) => { console.log(`${ok ? 'PASS' : 'FAIL'} ${msg}`); if (!ok) failures++; };

async function layout(page) {
    return page.evaluate(() => {
        const out = [];
        const vw = innerWidth, vh = innerHeight;
        if (document.scrollingElement.scrollWidth > vw + 1) out.push(`page scrolls sideways (${document.scrollingElement.scrollWidth} > ${vw})`);
        const boxes = [...document.querySelectorAll('[role=dialog], [role=menu]')];
        if (!boxes.length) out.push('nothing drawn');
        for (const box of boxes) {
            const c = box.getBoundingClientRect();
            if (!c.width) continue;
            // A menu squeezed to the width of its button wraps its words one letter a line.
            if (box.getAttribute('role') === 'menu' && c.width < 150) out.push(`menu is only ${Math.round(c.width)}px wide`);
            if (c.left < -1 || c.top < -1 || c.right > vw + 1 || c.bottom > vh + 1) out.push(`${box.getAttribute('role')} leaves the window (${Math.round(c.left)},${Math.round(c.top)} ${Math.round(c.width)}x${Math.round(c.height)})`);
            // Anything wider than the box that holds it, scrolled or not: a dialog never scrolls sideways.
            for (const el of [box, ...box.querySelectorAll('*')]) {
                const cs = getComputedStyle(el);
                if (/(auto|scroll)/.test(cs.overflowY + cs.overflowX) && el.scrollWidth > el.clientWidth + 1) { out.push(`${String(el.className || el.tagName).slice(0, 40)} scrolls sideways (${el.scrollWidth} > ${el.clientWidth})`); break; }
            }
            for (const el of box.querySelectorAll('button, input, select, textarea')) {
                const r = el.getBoundingClientRect();
                if (r.width && (r.right > c.right + 1 || r.left < c.left - 1)) { out.push(`${el.tagName} "${(el.textContent || el.getAttribute('aria-label') || '').slice(0, 30)}" sticks out`); break; }
            }
            for (const el of box.querySelectorAll('*')) {
                const cs = getComputedStyle(el);
                if (el.children.length === 0 && el.clientWidth > 0 && el.scrollWidth > el.clientWidth + 1 && cs.overflowX === 'hidden' && cs.textOverflow !== 'ellipsis' && !el.classList.contains('sr-only') && !el.classList.contains('mab-sr')) { out.push(`text clipped in ${String(el.className || el.tagName).slice(0, 40)}`); break; }
            }
        }
        // The dialog's own footer buttons stay on screen and clickable.
        for (const b of document.querySelectorAll('[role=dialog] button')) {
            if (!/^(Close|Cancel|Add app|Email me|Not now)$/.test((b.textContent ?? '').trim())) continue;
            const r = b.getBoundingClientRect(); const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
            if (r.bottom > vh + 1 || r.right > vw + 1 || !(hit === b || b.contains(hit))) out.push(`"${b.textContent.trim()}" is not reachable`);
        }
        return out;
    });
}

const browser = await chromium.launch({ executablePath: exe, args: ['--no-sandbox'] });
async function open(page, scene, theme, extra = '') {
    await page.goto(`${BASE}?scene=${scene}&theme=${theme}${extra}`, { timeout: 300000 });
    await page.waitForFunction(() => window.__ready === true, null, { timeout: 180000 });
    await page.waitForSelector('[role=dialog], [role=menu]', { timeout: 60000 }).catch(() => undefined);
    await sleep(1200);
    if (scene === 'email') { await page.getByRole('button', { name: /^Edit$/ }).first().click(); await sleep(900); }
}
try {
    {
        const ctx = await browser.newContext({ viewport: { width: 1000, height: 720 } });
        const page = await ctx.newPage();
        await open(page, 'list', 'dark', '&broken=1');
        const probs = await layout(page);
        check(probs.length > 0, `overflow check catches the deliberately broken 1400px block (${probs[0] ?? 'nothing found'})`);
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
            if (scene === 'email') {
                // The email step's own fields, mid-form.
                await page.locator('[role=dialog] textarea').first().evaluate(el => el.scrollIntoView({ block: 'center' }));
                await sleep(400);
                const mid = await layout(page);
                check(mid.length === 0, `email ${label} ${theme} at the email step: ${mid.join('; ') || 'clean'}`);
                await page.screenshot({ path: `${OUT}/email-${label}-${theme}-fields.png` });
            }
            if (scene === 'new' || scene === 'email') {
                // Scrolled to the end: the save button must be there and clickable.
                await page.evaluate(() => { for (const el of document.querySelectorAll('[role=dialog] *')) if (el.scrollHeight > el.clientHeight + 1 && /(auto|scroll)/.test(getComputedStyle(el).overflowY)) el.scrollTop = el.scrollHeight; });
                await sleep(500);
                const save = await page.evaluate(() => {
                    const b = [...document.querySelectorAll('[role=dialog] button')].find(x => /^Save/.test((x.textContent ?? '').trim()));
                    if (!b) return 'no save button';
                    const r = b.getBoundingClientRect(); const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
                    return hit === b || b.contains(hit) ? '' : `"${b.textContent.trim()}" is not reachable`;
                });
                const after = await layout(page);
                check(!save && after.length === 0, `${scene} ${label} ${theme} scrolled to the end: ${[save, ...after].filter(Boolean).join('; ') || 'save reachable, clean'}`);
                await page.screenshot({ path: `${OUT}/${scene}-${label}-${theme}-end.png` });
            }
        }
        check(errs.length === 0, `${label} ${theme}: no page errors ${errs.join(' | ')}`);
        await ctx.close();
    }
} finally { await browser.close(); }
console.log(failures ? `${failures} FAILED` : 'ALL PASS');
process.exit(failures ? 1 : 0);
