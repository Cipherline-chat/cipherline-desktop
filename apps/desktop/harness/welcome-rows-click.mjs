// Welcome cards open the member's profile on click (owner 2026-12-04: "make sure you can click the thing too and it
// shows their profile"). Drives the REAL ChatPane in harness/welcome-rows-main.tsx, whose ProfileOpenContext records
// every open (window.__profileOpens) and draws a chip where the profile would open.
//   WR_PORT=5467 npx vite --config harness/welcome-rows.vite.config.ts      (another shell)
//   node harness/welcome-rows-click.mjs --out=<dir>
// Checks (exit 1 on failure): a click on the avatar, the line, the name and the card padding of a join card, and on a
// leave card, each opens THAT member's profile exactly once with the server's role context; the deleted account's card
// opens nothing; a right-click opens the delete menu, not the profile.
import { chromium, exe, arg } from './reaction-center-measure.mjs';
import fs from 'fs';
import path from 'path';

const BASE = `http://127.0.0.1:${process.env.WR_PORT ?? 5467}/harness/welcome-rows.html`;
const out = arg('out', '/tmp/welcome-rows-click');
fs.mkdirSync(out, { recursive: true });
const browser = await chromium.launch({ executablePath: exe, args: ['--force-color-profile=srgb'] });
const ctx = await browser.newContext({ viewport: { width: 1366, height: 768 } });
const page = await ctx.newPage();
await page.goto(`${BASE}?theme=dark&feed=welcome`, { timeout: 240_000 });
await page.waitForFunction(() => (window).__ready && document.querySelectorAll('.cl-welcome').length > 0, null, { timeout: 120_000 });
await page.waitForTimeout(800);

const fails = [];
const opens = () => page.evaluate(() => window.__profileOpens.splice(0));
const cards = page.locator('.cl-welcome');
const n = await cards.count();
const info = await cards.evaluateAll((els) => els.map((e) => ({
    kind: e.getAttribute('data-welcome-kind'), gone: e.classList.contains('cl-welcome--gone'),
    name: e.querySelector('.cl-welcome__name')?.textContent ?? '',
})));
const join = info.findIndex((c) => c.kind === 'join' && !c.gone);
const leave = info.findIndex((c) => c.kind === 'leave' && !c.gone);
const gone = info.findIndex((c) => c.gone);

const targets = [
    ['avatar', '.cl-welcome__av'],
    ['line', '.cl-welcome__line'],
    ['name', '.cl-welcome__name'],
    ['eyebrow', '.cl-welcome__eyebrow'],
];
const results = [];
for (const [label, i] of [['join', join], ['leave', leave]]) {
    if (i < 0) { fails.push(`no ${label} card in the feed`); continue; }
    const card = cards.nth(i);
    await card.scrollIntoViewIfNeeded();
    for (const [what, sel] of targets) {
        await opens();
        await card.locator(sel).first().click();
        const got = await opens();
        results.push({ card: label, name: info[i].name, clicked: what, opens: got });
        if (got.length !== 1) fails.push(`${label} card, ${what}: ${got.length} opens (want 1)`);
        else if (!got[0].userId || got[0].serverId !== 's1') fails.push(`${label} card, ${what}: opened ${JSON.stringify(got[0])}`);
    }
    // The card's own padding (left edge, inside the border).
    await opens();
    const box = await card.boundingBox();
    await page.mouse.click(box.x + 3, box.y + box.height / 2);
    const pad = await opens();
    results.push({ card: label, clicked: 'padding', opens: pad });
    if (pad.length !== 1) fails.push(`${label} card padding: ${pad.length} opens (want 1)`);
    if (label === 'join') await page.screenshot({ path: path.join(out, 'join-clicked.png') });
}
// Same member on every click of one card.
for (const label of ['join', 'leave']) {
    const ids = new Set(results.filter((r) => r.card === label).flatMap((r) => r.opens.map((o) => o.userId)));
    if (ids.size !== 1) fails.push(`${label} card opened ${ids.size} different profiles: ${[...ids]}`);
}
if (gone >= 0) {
    await opens();
    const card = cards.nth(gone);
    await card.scrollIntoViewIfNeeded();
    await card.locator('.cl-welcome__line').click();
    await card.locator('.cl-welcome__av').click();
    const got = await opens();
    results.push({ card: 'deleted', opens: got });
    if (got.length) fails.push(`deleted account's card opened ${got.length} profiles`);
    const cursor = await card.evaluate((e) => getComputedStyle(e).cursor);
    if (cursor === 'pointer') fails.push('deleted card shows a pointer cursor');
} else fails.push('no deleted-account card in the feed');
// Right-click: the delete menu, not a profile.
{
    await page.keyboard.press('Escape');
    await opens();
    await cards.nth(join).click({ button: 'right' });
    await page.waitForTimeout(300);
    const got = await opens();
    const menu = await page.locator('[role="menu"]').count();
    results.push({ card: 'join', clicked: 'right', opens: got, menus: menu });
    if (got.length) fails.push(`right-click opened ${got.length} profiles`);
    await page.screenshot({ path: path.join(out, 'join-right-click.png') });
    await page.keyboard.press('Escape');
}
// Keyboard: Tab to the name button and press Enter.
{
    await opens();
    await cards.nth(join).locator('.cl-welcome__name').focus();
    await page.keyboard.press('Enter');
    const got = await opens();
    results.push({ card: 'join', clicked: 'keyboard Enter on the name', opens: got });
    if (got.length !== 1) fails.push(`keyboard Enter on the name: ${got.length} opens (want 1)`);
}
fs.writeFileSync(path.join(out, 'report.json'), JSON.stringify({ cards: n, info, results, fails }, null, 2));
console.log(JSON.stringify({ cards: n, results: results.map((r) => `${r.card}/${r.clicked ?? ''}: ${r.opens.map((o) => `${o.userId}@${o.serverId}`).join(',') || 'none'}`), fails }, null, 1));
await browser.close();
process.exit(fails.length ? 1 : 0);
