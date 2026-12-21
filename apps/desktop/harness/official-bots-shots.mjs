// Screenshots + layout checks of the seven official bots at the owner's four window sizes (desktop, dark theme).
//   APPS_PORT=5471 npx vite --config harness/apps-ui.vite.config.ts      (needs harness/official-bots-fixture.json:
//   run official-bots/e2e/harness-fixture.e2e.test.ts after the live e2e)       then      node harness/official-bots-shots.mjs
// What is drawn: the REAL AppMessageRow / settings card / private reply / modal / command palette components, fed the
// REAL decrypted bodies the bots sent in the live run. Only the network (appsApi) and the Electron bridge are faked.
// The overflow check is proven on a deliberately broken page (?broken=1) which MUST fail it.
import { createRequire } from 'node:module';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PW_CORE ?? '/home/antigravity/.local/share/playwright-mcp/node_modules/playwright-core');
const here = dirname(fileURLToPath(import.meta.url));
const BASE = process.env.BASE ?? 'http://127.0.0.1:5471/harness/apps-ui.html';
const OUT = process.env.OUT ?? '/home/antigravity/screenshots-all/bots-2026-12-15/desktop';
mkdirSync(OUT, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const fixture = JSON.parse(readFileSync(join(here, 'official-bots-fixture.json'), 'utf8'));
const BOTS = (process.env.BOTS ?? fixture.bots.map((b) => b.id).join(',')).split(',');
const sizes = [['1000x720', 1000, 720, 1], ['1366x768', 1366, 768, 1], ['1920x1080', 1920, 1080, 1], ['2560x1440-hidpi1.5', 1706, 960, 1.5]];
// The command each bot's "form" view opens (bots with a modal in the live run show that modal instead).
const FORMCMD = { polls: 'poll', giveaways: 'giveaway start', reminders: 'remind me' };
const MODAL = new Set(['suggestions', 'birthdays', 'tickets', 'tags']);
const HAS = (bot, view) => {
    const keys = { post: 1, settings: 1, private: 1, modal: 1 };
    void keys; return true;
};
void HAS;
let failures = 0;
const results = [];
const check = (ok, msg) => { results.push({ ok, msg }); if (!ok) failures++; console.log(`${ok ? 'PASS' : 'FAIL'} ${msg}`); };

/** Everything visible stays inside its column / the window; nothing scrolls sideways; popovers stay on screen. */
async function layout(page) {
    return page.evaluate(() => {
        const out = [];
        const vw = innerWidth, vh = innerHeight;
        const doc = document.scrollingElement;
        if (doc.scrollWidth > vw + 1) out.push(`page scrolls sideways (${doc.scrollWidth} > ${vw})`);
        const col = document.querySelector('[data-testid=chat]');
        if (col) {
            const c = col.getBoundingClientRect();
            const scroller = col.querySelector('[data-testid=scroll]') ?? col;
            if (scroller.scrollWidth > scroller.clientWidth + 1) out.push(`chat column scrolls sideways (${scroller.scrollWidth} > ${scroller.clientWidth})`);
            for (const el of col.querySelectorAll('.app-msg *, .app-tail *, .app-ephemeral *, .app-embed *')) {
                const r = el.getBoundingClientRect();
                if (!r.width || !r.height || getComputedStyle(el).position === 'fixed') continue;
                if (el.closest('.cl-xb-content--blurred')) continue;
                if (r.right > c.right + 1 || r.left < c.left - 1) { out.push(`${el.className || el.tagName} sticks out of the chat column (${Math.round(r.left)}-${Math.round(r.right)} vs ${Math.round(c.left)}-${Math.round(c.right)})`); break; }
            }
        }
        for (const sel of ['[data-testid=members]', '[data-testid=channels]']) {
            const box = document.querySelector(sel);
            if (!box) continue;
            const c = box.getBoundingClientRect();
            if (box.scrollWidth > box.clientWidth + 1) out.push(`${sel} scrolls sideways`);
            for (const el of box.querySelectorAll('*')) {
                const r = el.getBoundingClientRect();
                if (!r.width || !r.height || getComputedStyle(el).position === 'fixed' || el.closest('.app-profile-pop')) continue;
                if (r.right > c.right + 1 || r.left < c.left - 1) { out.push(`${el.className || el.tagName} sticks out of ${sel}`); break; }
            }
        }
        for (const el of document.querySelectorAll('[role=dialog], [role=listbox], .app-palette, .app-cmdform, [role=menu]')) {
            const r = el.getBoundingClientRect();
            if (!r.width) continue;
            if (r.left < -1 || r.top < -1 || r.right > vw + 1 || r.bottom > vh + 1) out.push(`${el.getAttribute('role') ?? el.className} leaves the window (${Math.round(r.left)},${Math.round(r.top)} ${Math.round(r.width)}x${Math.round(r.height)})`);
            for (const k of el.querySelectorAll('*')) {
                const r2 = k.getBoundingClientRect();
                if (r2.width && getComputedStyle(k).position !== 'fixed' && (r2.right > r.right + 1 || r2.left < r.left - 1)) { out.push(`${k.className || k.tagName} sticks out of its ${el.getAttribute('role') ?? el.className}`); break; }
            }
            if (el.scrollWidth > el.clientWidth + 1 && getComputedStyle(el).overflowX !== 'visible') out.push(`${el.getAttribute('role') ?? el.className} scrolls sideways`);
        }
        for (const el of document.querySelectorAll('.app-msg *, .app-tail *, .app-ephemeral *, .app-palette *, .app-cmdform *, [role=dialog] *')) {
            const cs = getComputedStyle(el);
            if (el.children.length === 0 && el.scrollWidth > el.clientWidth + 1 && cs.overflowX === 'hidden' && cs.textOverflow !== 'ellipsis' && el.clientWidth > 0) { out.push(`text clipped in ${el.className || el.tagName}`); break; }
        }
        return out;
    });
}

async function open(page, bot, view, extra = '') {
    const real = view === 'form' ? 'form' : view;
    await page.goto(`${BASE}?scene=obots&bot=${bot}&view=${real}&theme=dark${extra}`, { waitUntil: 'domcontentloaded', timeout: 180000 });
    await page.waitForFunction(() => window.__ready === true, null, { timeout: 180000 });
    await sleep(900);
    const first = fixture.bots.find((b) => b.id === bot).commands[0].name;
    if (view === 'palette') {
        await page.focus('[data-testid=composer]');
        await page.keyboard.type(first);
        await sleep(500);
    }
    if (view === 'form') {
        await page.focus('[data-testid=composer]');
        await page.keyboard.type(FORMCMD[bot] ?? first);
        await sleep(300);
        await page.keyboard.press('Enter');
        await sleep(700);
    }
    if (view === 'private' || view === 'settings') {
        await page.evaluate(() => { const s = document.querySelector('[data-testid=scroll]'); s.scrollTop = s.scrollHeight; });
        await sleep(200);
    }
}

const browser = await chromium.launch({ executablePath: process.env.PW_CHROMIUM_EXE ?? undefined, args: ['--no-sandbox'] });
const shots = [];
const viewsFor = (bot) => ['post', 'settings', 'private', MODAL.has(bot) ? 'modal' : 'form', 'palette'];
const hasBody = (bot, view) => {
    const OB = { polls: { post: 1, private: 1 }, giveaways: { post: 1, settings: 1, private: 1 }, suggestions: { post: 1, settings: 1, modal: 1, private: 1 }, reminders: { post: 1, settings: 1, private: 1 }, birthdays: { post: 1, settings: 1, modal: 1, private: 1 }, tickets: { post: 1, settings: 1, modal: 1, private: 1 }, tags: { post: 1, settings: 1, modal: 1, private: 1 } };
    return view === 'form' || view === 'palette' || !!OB[bot]?.[view];
};
for (const [sname, w, h, dsf] of sizes) {
    const ctx = await browser.newContext({ viewport: { width: w, height: h }, deviceScaleFactor: dsf });
    const page = await ctx.newPage();
    page.on('pageerror', (e) => console.log('pageerror', String(e).slice(0, 160)));
    for (const bot of BOTS) {
        for (const view of viewsFor(bot)) {
            if (!hasBody(bot, view)) { if (sname === sizes[0][0]) console.log(`SKIP ${bot} ${view}: the live run captured no such body for this bot`); continue; }
            await open(page, bot, view);
            const n = await page.evaluate(() => ({ rows: document.querySelectorAll('[data-app-row]').length, eph: document.querySelectorAll('.app-ephemeral').length, dlg: document.querySelectorAll('[role=dialog]').length, pal: document.querySelectorAll('.app-palette').length, form: document.querySelectorAll('.app-cmdform').length }));
            const shown = view === 'post' ? n.rows > 0 : view === 'settings' || view === 'private' ? n.eph > 0 : view === 'modal' ? n.dlg > 0 : view === 'palette' ? n.pal > 0 : n.form > 0 || n.dlg > 0;
            check(shown, `${bot} ${view} ${sname}: drawn (${JSON.stringify(n)})`);
            const issues = await layout(page);
            check(issues.length === 0, `${bot} ${view} ${sname}: no overflow / off-screen${issues.length ? ' :: ' + issues.join(' | ') : ''}`);
            const file = `${bot}-${view}-${sname}.png`;
            await page.screenshot({ path: join(OUT, file) });
            shots.push({ bot, view, size: sname, file });
        }
    }
    await ctx.close();
}
// Prove the check can fail: the same check on a deliberately broken page (a 900 px embed) must report a problem.
{
    const ctx = await browser.newContext({ viewport: { width: 1000, height: 720 } });
    const page = await ctx.newPage();
    const bot = BOTS.includes('polls') ? 'polls' : BOTS[0];
    await open(page, bot, 'post', '&broken=1');
    const issues = await layout(page);
    check(issues.length > 0, `the overflow check catches a deliberately broken page (${bot}, 900 px embed): ${issues[0] ?? 'NOT CAUGHT'}`);
    await page.screenshot({ path: join(OUT, '_proof-broken-case-1000x720.png') });
    await ctx.close();
}
await browser.close();
writeFileSync(join(OUT, 'shots.json'), JSON.stringify({ shots, results }, null, 1));
console.log(`\n${results.filter((r) => r.ok).length} passed, ${failures} failed, ${shots.length} screenshots in ${OUT}`);
process.exit(failures ? 1 : 0);
