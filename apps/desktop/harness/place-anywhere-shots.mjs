// Shots + checks for harness/place-anywhere-main.tsx. env: BASE (default http://127.0.0.1:5471), OUT (dir), TAG (before|after)
//   scene menu   : right-click the "Hangout" category header (the menu, inside the window)
//   scene drag   : #announcements held over the gap above "Projects" (the drop cue)
//   scene blank  : right-click the empty space under the list, Add Divider "Off topic" (where it lands)
import { chromium, exe } from './reaction-center-measure.mjs';
import { mkdirSync, writeFileSync } from 'node:fs';
const BASE = process.env.BASE ?? 'http://127.0.0.1:5471';
const OUT = process.env.OUT ?? './place-anywhere-shots';
const TAG = process.env.TAG ?? 'after';
mkdirSync(OUT, { recursive: true });
const SIZES = [['min', 1000, 720, 1], ['laptop', 1366, 768, 1], ['large', 1920, 1080, 1], ['hidpi', 1708, 960, 1.5]].filter(s => !process.env.SIZES || process.env.SIZES.split(',').includes(s[0]));
const browser = await chromium.launch({ executablePath: exe, args: ['--no-sandbox'] });
const report = [];
const order = (page) => page.evaluate(() => [...document.querySelectorAll('#pane-left [data-channel-id], #pane-left [data-divider-id], #pane-left [aria-label$=", category"]')]
    .map(e => ({ e, r: e.getBoundingClientRect() })).filter(x => x.r.height > 0).sort((a, b) => a.r.top - b.r.top)
    .map(({ e }) => e.getAttribute('data-channel-id') ? '#' + e.getAttribute('data-channel-id') : e.getAttribute('data-divider-id') ? '~' + (e.textContent.trim() || 'divider') : '[' + e.getAttribute('aria-label').replace(', category', '') + ']'));
const offscreen = (page) => page.evaluate(() => {
    const bad = [];
    for (const e of document.querySelectorAll('[role="menu"], [role="menu"] *, [role="dialog"], #pane-left [data-channel-id], #pane-left [data-divider-id], [data-drop-indicator], [data-drop-label]')) {
        const r = e.getBoundingClientRect();
        if (r.width === 0 || r.height === 0) continue;
        if (r.left < -0.5 || r.top < -0.5 || r.right > innerWidth + 0.5 || r.bottom > innerHeight + 0.5) bad.push((e.getAttribute('role') ?? e.tagName) + ':' + (e.textContent ?? '').trim().slice(0, 24));
    }
    return { bad, hScroll: document.documentElement.scrollWidth > innerWidth };
});
async function open(page, theme) {
    await page.goto(`${BASE}/harness/place-anywhere.html?theme=${theme}`, { waitUntil: 'domcontentloaded', timeout: 180000 });
    await page.waitForFunction(() => window.__ready === true, null, { timeout: 180000 });
    await page.evaluate(() => Promise.race([document.fonts.ready, new Promise(r => setTimeout(r, 3000))]));
    await page.waitForTimeout(300);
}
const paneClip = async (page, extraBottom = 0) => {
    const b = await page.locator('#pane-left').boundingBox();
    const menu = await page.locator('[role="menu"]').first().boundingBox().catch(() => null);
    const right = Math.max(b.x + b.width, menu ? menu.x + menu.width + 12 : 0);
    return { x: 0, y: 0, width: Math.min(right + 12, (await page.viewportSize()).width), height: (await page.viewportSize()).height };
};
for (const [label, w, h, dpr] of SIZES) {
    for (const theme of ['dark', 'light']) {
        const ctx = await browser.newContext({ viewport: { width: w, height: h }, deviceScaleFactor: dpr });
        const page = await ctx.newPage();
        page.on('pageerror', e => console.log('PAGEERROR', e.message));
        // ── menu ──
        await open(page, theme);
        await page.locator('[aria-label="Hangout, category"]').click({ button: 'right' });
        await page.waitForTimeout(350);
        const menuItems = await page.locator('[role="menuitem"]').allInnerTexts();
        const m1 = await offscreen(page);
        await page.screenshot({ path: `${OUT}/${TAG}-${label}-${theme}-menu.png`, clip: await paneClip(page) });
        report.push({ tag: TAG, label, theme, scene: 'menu', menuItems, ...m1 });
        await page.keyboard.press('Escape');
        // ── drag ──
        await open(page, theme);
        // The user's case: a channel from above the categories, into the gap above "Projects"
        // (just under Hangout's last channel). The list grows a drop zone when the drag starts,
        // so the header is measured AFTER that, where the user sees it.
        const src = await page.locator('[data-channel-id="announcements"]').boundingBox();
        await page.mouse.move(src.x + 40, src.y + src.height / 2);
        await page.mouse.down();
        await page.mouse.move(src.x + 40, src.y + src.height / 2 + 12, { steps: 4 });
        await page.waitForTimeout(300);
        const hdr = await page.locator('[aria-label="Projects, category"]').boundingBox();
        await page.mouse.move(src.x + 40, hdr.y - 8, { steps: 25 });
        await page.waitForTimeout(400);
        const cue = await page.evaluate(() => ({
            line: document.querySelectorAll('[data-drop-indicator="ok"]').length,
            label: document.querySelector('[data-drop-label]')?.textContent ?? null,
        }));
        const m2 = await offscreen(page);
        await page.screenshot({ path: `${OUT}/${TAG}-${label}-${theme}-drag.png`, clip: await paneClip(page) });
        await page.mouse.up();
        await page.waitForTimeout(500);
        const dropped = await order(page);
        const patch = await page.evaluate(() => window.__requests.filter(r => r.method === 'PATCH').map(r => r.body));
        report.push({ tag: TAG, label, theme, scene: 'drag', cue, dropped, patch, ...m2 });
        // ── blank space: Add Divider ──
        await open(page, theme);
        const pane = await page.locator('#pane-left').boundingBox();
        await page.mouse.click(pane.x + pane.width / 2, pane.y + pane.height - 40, { button: 'right' });
        await page.waitForTimeout(300);
        const blankItems = await page.locator('[role="menuitem"]').allInnerTexts();
        await page.locator('[role="menuitem"]', { hasText: /Divider/ }).first().click();
        await page.waitForTimeout(400);
        await page.locator('[aria-label="Divider label"]').fill('Off topic');
        await page.keyboard.press('Enter');
        await page.waitForTimeout(900);
        const after = await order(page);
        const m3 = await offscreen(page);
        await page.screenshot({ path: `${OUT}/${TAG}-${label}-${theme}-blank.png`, clip: await paneClip(page) });
        const reqs = await page.evaluate(() => window.__requests.filter(r => r.method !== 'GET').map(r => ({ m: r.method, u: r.url.replace(/^.*\/servers\/s1/, ''), b: r.body })));
        report.push({ tag: TAG, label, theme, scene: 'blank', blankItems, after, reqs, ...m3 });
        // ── channel menu: Create Channel Below #memes (inside Hangout) ──
        await open(page, theme);
        await page.locator('[data-channel-id="memes"]').click({ button: 'right' });
        await page.waitForTimeout(300);
        const chItems = await page.locator('[role="menuitem"]').allInnerTexts();
        await page.screenshot({ path: `${OUT}/${TAG}-${label}-${theme}-chmenu.png`, clip: await paneClip(page) });
        let created = null;
        if (chItems.some(t => /Create Channel Below/.test(t))) {
            await page.locator('[role="menuitem"]', { hasText: 'Create Channel Below' }).click();
            await page.waitForTimeout(500);
            await page.locator('[aria-label="channel name"]').fill('lofi');
            await page.keyboard.press('Enter');
            await page.waitForTimeout(1200);
            created = { order: await order(page), reqs: await page.evaluate(() => window.__requests.filter(r => r.method !== 'GET').map(r => ({ m: r.method, u: r.url.replace(/^.*\/servers\/s1/, ''), b: r.body }))) };
            await page.screenshot({ path: `${OUT}/${TAG}-${label}-${theme}-created.png`, clip: await paneClip(page) });
        }
        report.push({ tag: TAG, label, theme, scene: 'chmenu', chItems, created, bad: [], hScroll: false });
        await ctx.close();
    }
}
await browser.close();
writeFileSync(`${OUT}/${TAG}-report.json`, JSON.stringify(report, null, 1));
for (const r of report) {
    const what = r.scene === 'chmenu' ? `${r.chItems.join(' | ')}  => ${r.created ? r.created.order.join(' ') : '-'}` : r.scene === 'menu' ? r.menuItems.join(' | ') : r.scene === 'drag' ? `cue=${JSON.stringify(r.cue)} → ${r.dropped.join(' ')}` : `${r.after.join(' ')}`;
    console.log(`${r.tag} ${r.label.padEnd(6)} ${r.theme.padEnd(5)} ${r.scene.padEnd(5)} off=${r.bad.length} hScroll=${r.hScroll}  ${what}`);
}
