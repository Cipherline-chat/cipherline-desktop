// Keyboard check for the moderation / protection UI: Tab through each scene and report every stop that shows no focus
// indicator (no outline and no box-shadow ring), plus the order of stops. Run beside mod-ui-qa.vite.config.ts.
//   THEMES=dark,light node harness/mod-ui-qa-focus.mjs [scene ...]
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PW_CORE ?? '/home/antigravity/Cipherline/node_modules/playwright-core');
const exe = process.env.PW_CHROMIUM_EXE ?? '/home/antigravity/.cache/ms-playwright/chromium_headless_shell-1243/chrome-headless-shell-linux64/chrome-headless-shell';
const BASE = process.env.BASE ?? 'http://127.0.0.1:5371/harness/mod-ui-qa.html';
const SCENES = {
    ban: 'd=ban', kick: 'd=kick', report: 'd=report&s=x', wizard1: 'd=wizard&s=setup', wait: 'd=wait',
    moderation: 'd=settings&tab=moderation', safety: 'd=settings&tab=safety&s=custom', bans: 'd=settings&tab=bans',
};
const only = process.argv.slice(2);
const THEMES = (process.env.THEMES ?? 'dark,light').split(',');
const browser = await chromium.launch({ executablePath: exe, args: ['--no-sandbox'] });
let bad = 0;
for (const theme of THEMES) for (const [id, q] of Object.entries(SCENES)) {
    if (only.length && !only.includes(id)) continue;
    const page = await (await browser.newContext({ viewport: { width: 1000, height: 720 }, reducedMotion: 'reduce' })).newPage();
    await page.goto(`${BASE}?${q}&theme=${theme}`);
    await page.waitForSelector('[role=dialog], [data-testid]', { timeout: 20000 }).catch(() => {});
    await page.waitForTimeout(1200);
    if (id === 'wait') { await page.locator('[role=dialog] button').filter({ hasText: /^Join/ }).first().click(); await page.waitForTimeout(600); }
    const stops = [];
    for (let i = 0; i < 16; i++) {
        await page.keyboard.press('Tab');
        await page.waitForTimeout(60);
        const r = await page.evaluate(() => {
            const el = document.activeElement;
            if (!el || el === document.body) return null;
            // the kit draws its ring on a sibling/wrapper (.cap, .selt, .tg...), so look at the element and its wrapper
            const probe = [el, el.parentElement, el.closest('.clb, .clt, .sel, .seg, .clc, .clr')].filter(Boolean);
            const shown = probe.some(n => {
                const cs = getComputedStyle(n);
                const outline = cs.outlineStyle !== 'none' && parseFloat(cs.outlineWidth) > 0;
                const ring = cs.boxShadow !== 'none' && /rgb/.test(cs.boxShadow);
                const inner = n.querySelector('.cap, .selt, .cbox, .rbox, .tg');
                const icsFocus = inner ? getComputedStyle(inner).boxShadow : 'none';
                return outline || ring || /\b(37, 224, 200|2[0-9]{2}, \d+, \d+)\b/.test(icsFocus);
            });
            const label = (el.getAttribute('aria-label') || el.textContent || el.getAttribute('placeholder') || el.tagName).trim().slice(0, 40);
            return { tag: el.tagName.toLowerCase(), label, shown, inDialog: !!el.closest('[role=dialog]') };
        });
        if (r) stops.push(r);
    }
    const dead = stops.filter(s => !s.shown);
    bad += dead.length;
    console.log(`${dead.length ? 'FIND' : 'ok  '} ${id} ${theme}: ${stops.length} stops`, dead.length ? JSON.stringify(dead.map(d => d.tag + ' "' + d.label + '"')) : '');
    if (process.env.ORDER) console.log('   order:', stops.map(s => s.label).join(' > '));
    await page.context().close();
}
await browser.close();
console.log(bad ? `${bad} stop(s) without a visible focus indicator` : 'every stop shows a focus indicator');
