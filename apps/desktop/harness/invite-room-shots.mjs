// Screenshots and layout checks of the invite dialog and the live room card at the owner's window sizes, dark and light.
//   INV_PORT=5497 npx vite --config harness/invite-room.vite.config.ts
//   OUT=<dir> node harness/invite-room-shots.mjs
// The clipped / off-screen check is also run on ?broken=1 (900px rows) and MUST fail there.
import { createRequire } from 'node:module';
import { mkdirSync, writeFileSync } from 'node:fs';
const require = createRequire('/home/antigravity/.local/share/playwright-mcp/package.json');
const { chromium } = require('playwright-core');
const exe = process.env.PW_CHROMIUM_EXE ?? '/home/antigravity/.cache/hyperframes/chrome/chrome-headless-shell/linux-152.0.7977.30/chrome-headless-shell-linux64/chrome-headless-shell';
const BASE = process.env.BASE ?? `http://127.0.0.1:${process.env.INV_PORT ?? 5497}/harness/invite-room.html`;
const OUT = process.env.OUT ?? '/tmp/invite-room-shots';
mkdirSync(OUT, { recursive: true });
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const sizes = [['1000x720', 1000, 720], ['1366x768', 1366, 768], ['1920x1080', 1920, 1080], ['2560x1440', 2560, 1440]];
let failures = 0;
const results = [];
const check = (ok, msg) => { console.log(`${ok ? 'PASS' : 'FAIL'} ${msg}`); results.push({ ok: !!ok, msg }); if (!ok) failures++; };

/** Anything of the dialog or a card that leaves the window or its box, or is cut off without an ellipsis. */
const layout = (page) => page.evaluate(() => {
    const out = [];
    const name = (el) => `${el.tagName.toLowerCase()}.${String(el.getAttribute('class') ?? '').split(' ')[0]}`;
    if (document.scrollingElement.scrollWidth > innerWidth + 1) out.push('page scrolls sideways');
    const roots = [...document.querySelectorAll('.mapp-invite, .mapp-room, .mapp-applink, .mapp-card')];
    for (const root of roots) {
        const box = root.getBoundingClientRect();
        const dialog = root.classList.contains('mapp-invite');
        if (box.left < -1 || box.right > innerWidth + 1) out.push(`${name(root)} leaves the window sideways`);
        if (dialog && (box.top < -1 || box.bottom > innerHeight + 1)) out.push(`${name(root)} leaves the window`);
        const column = root.closest('#chat')?.getBoundingClientRect();
        if (column && box.right > column.right + 1) out.push(`${name(root)} is wider than the chat column`);
        for (const el of root.querySelectorAll('*')) {
            const r = el.getBoundingClientRect();
            if (!r.width || !r.height || el.closest('.cl-kit.clb i, .l, .bloom, .sr-only')) continue;
            const scroller = el.closest('.mapp-invite-list');
            if (scroller && scroller !== el) { const s = scroller.getBoundingClientRect(); if (r.bottom < s.top || r.top > s.bottom) continue; }
            if (r.right > box.right + 1 || r.left < box.left - 1) out.push(`${name(el)} sticks out of ${name(root)}`);
            const cs = getComputedStyle(el);
            if (el.tagName !== 'INPUT' && el.clientWidth && el.scrollWidth > el.clientWidth + 1 && /(hidden|clip)/.test(cs.overflowX) && cs.textOverflow !== 'ellipsis' && !el.matches('.cap, .inv-cut, .srch, button, [class*="avatar"], .dlg-row-av, .inv-face')) out.push(`${name(el)} is cut off`);
        }
    }
    const dlg = document.querySelector('.mapp-invite');
    if (dlg) for (const el of dlg.querySelectorAll('.dlg-foot button, .dlg-head button, .srch input')) {
        const r = el.getBoundingClientRect();
        const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
        if (!hit || !(el === hit || el.contains(hit) || hit.contains(el))) out.push(`${name(el)} cannot be reached`);
    }
    return [...new Set(out)].slice(0, 20);
});

const browser = await chromium.launch({ executablePath: exe });
const errors = [];
const open = async (page, scene, theme, extra = '') => {
    await page.goto(`${BASE}?scene=${scene}&theme=${theme}${extra}`, { timeout: 240000 });
    await page.waitForFunction(() => window.__ready === true, null, { timeout: 180000 });
    await sleep(900);
};
for (const [label, width, height] of sizes) {
    for (const theme of ['dark', 'light']) {
        const ctx = await browser.newContext({ viewport: { width, height } });
        const page = await ctx.newPage();
        page.on('pageerror', e => errors.push(String(e)));
        await open(page, 'invite', theme);
        await page.screenshot({ path: `${OUT}/invite-${label}-${theme}.png` });
        check((await layout(page)).length === 0, `invite ${label} ${theme}: ${(await layout(page)).join('; ') || 'nothing clipped or off screen'}`);
        // send to a person, to the group that never finishes, and to the one that fails
        for (const key of [`d:00000000-0000-4000-8000-000000002001`, `g:00000000-0000-4000-8000-000000002002`, `g:00000000-0000-4000-8000-000000002003`]) {
            await page.locator(`[data-invite-row="${key}"] button`).click();
            await sleep(250);
        }
        await page.locator('.mapp-invite-copy').click();
        await page.locator(`[data-invite-row="g:00000000-0000-4000-8000-000000002003"]`).scrollIntoViewIfNeeded();
        await sleep(600);
        await page.screenshot({ path: `${OUT}/invite-sent-${label}-${theme}.png` });
        check((await layout(page)).length === 0, `invite after sending ${label} ${theme}: ${(await layout(page)).join('; ') || 'nothing clipped or off screen'}`);
        await page.locator('.mapp-invite input').first().fill('channel-2');
        await sleep(400);
        await page.screenshot({ path: `${OUT}/invite-search-${label}-${theme}.png` });
        check(await page.locator('.mapp-invite-more').count() === 1, `invite ${label} ${theme}: 300 channels are cut to a page with "keep typing"`);

        await open(page, 'cards', theme);
        const before = await page.locator('[data-msg="loading"] .mapp-room').boundingBox();
        await page.locator('[data-msg="removed"] .inv-btn button').click();
        await sleep(700);
        await page.screenshot({ path: `${OUT}/cards-${label}-${theme}.png` });
        check((await layout(page)).length === 0, `cards ${label} ${theme}: ${(await layout(page)).join('; ') || 'nothing clipped or off screen'}`);
        const heights = await page.evaluate(() => [...document.querySelectorAll('.mapp-room')].map(e => Math.round(e.getBoundingClientRect().height)));
        check(new Set(heights).size === 1, `cards ${label} ${theme}: every state is as tall as the loading one (${heights.join(', ')}, loading ${Math.round(before.height)})`);
        await page.locator('#chat').evaluate(el => { el.scrollTop = el.scrollHeight; });
        await sleep(600);
        await page.screenshot({ path: `${OUT}/cards-end-${label}-${theme}.png` });
        await ctx.close();
    }
}
// Control: the check must see a row that is too wide.
{
    const ctx = await browser.newContext({ viewport: { width: 1000, height: 720 } });
    const page = await ctx.newPage();
    for (const scene of ['invite', 'cards']) {
        await open(page, scene, 'dark', '&broken=1');
        const found = await layout(page);
        check(found.length > 0, `broken control (${scene}): the check finds it (${found.slice(0, 3).join('; ')})`);
    }
    await ctx.close();
}
await browser.close();
check(errors.length === 0, `no page errors ${errors.slice(0, 3).join(' | ')}`);
writeFileSync(`${OUT}/summary.json`, JSON.stringify({ failures, results }, null, 2));
console.log(`${results.length - failures}/${results.length} passed; pictures in ${OUT}`);
process.exit(failures ? 1 : 0);
