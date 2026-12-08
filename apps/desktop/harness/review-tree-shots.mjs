// Before/after screenshots + checks of "Review changes" (AI change set and "Apply a template"), at the owner's window sizes, dark and light.
//   PORT=5392 npx vite --config harness/ai-review.vite.config.ts     then     BASE=http://127.0.0.1:5392 OUT=<dir> node harness/review-tree-shots.mjs
// Checks (CHECK=1): nothing inside the window sticks out sideways; the window and its Apply button are on screen; the decision buttons work
// (clicking "Use the template's" selects it and keeps the card); the tree shows a Delete badge for each deleted channel. BROKEN=1 forces a
// row wider than the window: the overflow check must then fail.
import { createRequire } from 'node:module';
import { mkdirSync } from 'node:fs';
const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PW_CORE ?? '/home/antigravity/Cipherline/node_modules/playwright-core');
const exe = process.env.PW_CHROMIUM_EXE ?? '/home/antigravity/.cache/ms-playwright/chromium_headless_shell-1255/chrome-headless-shell-linux64/chrome-headless-shell';
const BASE = process.env.BASE ?? 'http://127.0.0.1:5392';
const OUT = process.env.OUT ?? '/tmp/review-tree-shots';
const TAG = process.env.TAG ?? 'after';
const CHECK = process.env.CHECK === '1';
const BROKEN = process.env.BROKEN === '1';
mkdirSync(OUT, { recursive: true });
const SIZES = (process.env.SIZES ?? '1000x720,1366x768,1920x1080,1280x800@1.5').split(',').map((x) => { const [wh, d] = x.split('@'); const [w, h] = wh.split('x').map(Number); return { w, h, dpr: Number(d ?? 1) }; });
const THEMES = (process.env.THEMES ?? 'dark,light').split(',');
const SCENES = [
    ['ai', (th) => `${BASE}/harness/review-tree.html?theme=${th}`],
    ['ai-chosen', (th) => `${BASE}/harness/review-tree.html?theme=${th}&chosen=1`],
    ['template', (th) => `${BASE}/harness/templates.html?scene=review&template=gaming&theme=${th}`],
].filter(([n]) => !process.env.ONLY || process.env.ONLY.split(',').includes(n));
let failures = 0;
const fail = (...a) => { failures++; console.log('FAIL', ...a); };
const browser = await chromium.launch({ executablePath: exe, args: ['--no-sandbox'] });
try {
    for (const [scene, url] of SCENES) for (const th of THEMES) for (const s of SIZES) {
        const ctx = await browser.newContext({ viewport: { width: s.w, height: s.h }, deviceScaleFactor: s.dpr });
        const p = await ctx.newPage();
        const errs = [];
        p.on('pageerror', (e) => errs.push(String(e)));
        await p.goto(url(th), { waitUntil: 'load' });
        await p.waitForSelector('[role=dialog], .dlg-card', { timeout: 15000 });
        if (BROKEN) await p.addStyleTag({ content: '.ccr-item,.ccr-pv-ch{min-width:1400px !important}' });
        await p.waitForTimeout(1500);
        const name = `${TAG}-${scene}-${th}-${s.w}x${s.h}${s.dpr !== 1 ? `@${s.dpr}` : ''}`;
        await p.screenshot({ path: `${OUT}/${name}.png` });
        // the whole sheet, scrolled: a tall capture of the dialog body content
        const tall = await p.evaluate(() => { const b = document.querySelector('.dlg-body, [class*="dlg-body"]'); return b ? b.scrollHeight : 0; });
        if (s.w === 1366 && tall > 0) {
            const st = await p.addStyleTag({ content: '.dlg-card{max-height:none !important;height:auto !important} .dlg-body{max-height:none !important;overflow:visible !important;flex:none !important} .dlg-overlay,.dlg-backdrop{position:absolute !important;align-items:flex-start !important}' });
            await p.waitForTimeout(300);
            const card = p.locator('.dlg-card').first();
            await card.screenshot({ path: `${OUT}/${name}-full.png` });
            await st.evaluate((n) => n.remove());
            await p.waitForTimeout(300);
        }
        if (CHECK) {
            if (errs.length) fail(name, 'page errors', errs.slice(0, 2));
            const r = await p.evaluate(() => {
                const card = document.querySelector('.dlg-card'); if (!card) return { missing: true };
                const cb = card.getBoundingClientRect();
                const out = [];
                for (const el of card.querySelectorAll('*')) { const b = el.getBoundingClientRect(); if (b.width && (b.right > cb.right + 1 || b.left < cb.left - 1)) out.push(`${el.className || el.tagName}`.toString().slice(0, 60)); }
                const apply = [...card.querySelectorAll('button')].find((b) => /Apply|Add|Change|Delete/.test(b.textContent ?? '') && b.closest('.dlg-foot, footer, [class*=foot]'));
                const ab = apply?.getBoundingClientRect();
                return { off: cb.left < 0 || cb.right > innerWidth + 1 || cb.top < 0 || cb.bottom > innerHeight + 1, out: out.slice(0, 5), applyOn: !!ab && ab.bottom <= innerHeight && ab.right <= innerWidth, hscroll: document.documentElement.scrollWidth > innerWidth + 1 };
            });
            if (r.missing) fail(name, 'no dialog card');
            else {
                if (r.off) fail(name, 'window off screen');
                if (r.out.length) fail(name, 'sticks out sideways', r.out);
                if (!r.applyOn) fail(name, 'Apply button not on screen');
                if (r.hscroll) fail(name, 'horizontal page scroll');
            }
            if (TAG === 'after' && scene === 'ai' && th === 'dark' && s.w === 1000) {
                // the deletes: one red dropdown, a tick per delete, "Select all"
                if ((await p.locator('[data-testid=ccr-drop-deletes]').count()) !== 1) fail(name, 'no deletes dropdown');
                await p.locator('[data-testid=ccr-drop-deletes] .ccr-drop-btn').click();
                const dels = await p.locator('[data-testid=ccr-delete]').count();
                if (dels < 3) fail(name, 'delete rows', dels);
                await p.locator('[data-testid=ccr-delete-all] [role=checkbox]').click();
                const ticked = await p.locator('[data-testid=ccr-delete] [role=checkbox][aria-checked=true]').count();
                if (ticked !== 3) fail(name, 'select all ticked', ticked);
                await p.screenshot({ path: `${OUT}/${name}-deletes-open.png` });
                // "Use the assistant's" re-plans WITHOUT reloading the window: same element, dropdown still open, choice selected
                await p.locator('[data-testid=ccr-drop-moderation] .ccr-drop-btn').click();
                await p.evaluate(() => { window.__card = document.querySelector('.dlg-card'); window.__body = document.querySelector('.dlg-body'); window.__body.scrollTop = 120; });
                const radio = p.locator('[data-testid="tpl-conflict-moderation.spam"] [role=radio]').nth(1);
                await radio.click(); await p.waitForTimeout(150);
                if (!(await p.locator('[data-testid="tpl-conflict-moderation.spam"]').textContent()).includes('Updating')) fail(name, 'choice shows no progress');
                await p.waitForTimeout(900);
                const same = await p.evaluate(() => ({ card: window.__card === document.querySelector('.dlg-card'), replans: window.__replans ?? 0, top: document.querySelector('.dlg-body').scrollTop }));
                if (same.replans !== 1) fail(name, 're-plan did not run', same.replans);
                if (!same.card) fail(name, 'window was rebuilt by the choice');
                if ((await p.locator('[data-testid=ccr-drop-moderation][data-open=true]').count()) !== 1) fail(name, 'moderation dropdown closed by the choice');
                if ((await p.locator('[data-testid=ccr-delete] [role=checkbox][aria-checked=true]').count()) !== 3) fail(name, 'ticks lost by the choice');
                const sel = await p.locator('[data-testid="tpl-conflict-moderation.spam"] [role=radio][aria-checked=true]').textContent();
                if (!/assistant/.test(sel ?? '')) fail(name, 'choice not selected', sel);
                await p.screenshot({ path: `${OUT}/${name}-after-choosing.png` });
                // "Approve all changes" enables Apply
                await p.locator('[data-testid=ai-review-approve-all] [role=checkbox]').click();
                await p.waitForTimeout(1200);
                if (await p.locator('[data-testid=ai-review-apply] button').isDisabled()) fail(name, 'Apply still off after Approve all');
            }
            if (scene === 'ai' && th === 'dark' && s.w === 1366) {
                const h = await p.evaluate(() => document.querySelector('.dlg-body')?.scrollHeight ?? 0);
                console.log(TAG, name, 'review body height', h, 'px');
            }
            if (TAG === 'after' && scene === 'template' && th === 'dark' && s.w === 1366) {
                const card = '[data-testid="tpl-conflict-moderation.ladder"]';
                await p.locator('[data-testid=ccr-drop-moderation] .ccr-drop-btn').click();
                if (!(await p.locator(card).count())) fail(name, 'no ladder decision');
                else {
                    await p.locator(`${card} [role=radio]`).nth(1).click();
                    await p.waitForTimeout(700);
                    if (!(await p.locator(card).count())) fail(name, 'decision card vanished after choosing');
                    if ((await p.locator('[data-testid=ccr-drop-moderation][data-open=true]').count()) !== 1) fail(name, 'moderation dropdown closed by the choice');
                    const sel = await p.locator(`${card} [role=radio][aria-checked=true]`).textContent();
                    if (!/template/.test(sel ?? '')) fail(name, 'choice not selected', sel);
                    await p.screenshot({ path: `${OUT}/${name}-after-choosing.png` });
                }
            }
            // every dropdown open: still nothing sticks out sideways, and Apply stays on screen
            for (let i = 0; i < 4; i++) { const shut = p.locator('.ccr-drop-btn[aria-expanded=false]'); const n = await shut.count(); if (!n) break; for (let k = 0; k < n; k++) await shut.first().click(); }
            await p.waitForTimeout(200);
            const o = await p.evaluate(() => {
                const card = document.querySelector('.dlg-card'); const cb = card.getBoundingClientRect(); const out = [];
                for (const el of card.querySelectorAll('*')) { const b = el.getBoundingClientRect(); if (b.width && (b.right > cb.right + 1 || b.left < cb.left - 1)) out.push(`${el.className || el.tagName}`.toString().slice(0, 60)); }
                const ab = card.querySelector('.dlg-foot button:last-child, footer button:last-child')?.getBoundingClientRect();
                return { out: out.slice(0, 5), applyOn: !ab || ab.bottom <= innerHeight, hscroll: document.documentElement.scrollWidth > innerWidth + 1 };
            });
            if (o.out.length) fail(name, 'all open: sticks out sideways', o.out);
            if (!o.applyOn) fail(name, 'all open: Apply off screen');
            if (o.hscroll) fail(name, 'all open: horizontal page scroll');
            if (s.w === 1366 && s.dpr === 1) {
                const st = await p.addStyleTag({ content: '.dlg-card{max-height:none !important;height:auto !important} .dlg-body{max-height:none !important;overflow:visible !important;flex:none !important} .dlg-overlay,.dlg-backdrop{position:absolute !important;align-items:flex-start !important}' });
                await p.waitForTimeout(300);
                await p.locator('.dlg-card').first().screenshot({ path: `${OUT}/${name}-all-open-full.png` });
                await st.evaluate((n) => n.remove());
            }
        }
        await ctx.close();
    }
} finally { await browser.close(); }
console.log(failures ? `${failures} failure(s)` : 'all checks passed');
process.exit(failures && !BROKEN ? 1 : BROKEN ? (failures ? 0 : 1) : 0);
