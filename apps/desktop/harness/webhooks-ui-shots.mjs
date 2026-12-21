// Screenshots + layout checks of the Webhooks page at the owner's four window sizes, in both themes.
//   WH_PORT=5472 npx vite --config harness/webhooks-ui.vite.config.ts   then   node harness/webhooks-ui-shots.mjs
// Proves the overflow check works: the same check is run on ?broken=1 (a 1400px row) and MUST fail there.
import { createRequire } from 'node:module';
import { mkdirSync } from 'node:fs';
const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PW_CORE ?? '/home/antigravity/.local/share/playwright-mcp/node_modules/playwright-core');
const BASE = process.env.BASE ?? 'http://127.0.0.1:5472/harness/webhooks-ui.html';
const OUT = process.env.OUT ?? '/tmp/webhooks-ui-shots';
mkdirSync(OUT, { recursive: true });
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const sizes = [['1000x720', 1000, 720, 1], ['1366x768', 1366, 768, 1], ['1920x1080', 1920, 1080, 1], ['2560x1440@1.5', 1706, 960, 1.5]];
const themes = (process.env.THEMES ?? 'dark,light').split(',');
const scenes = (process.env.SCENES ?? 'server,create,reveal,edit,channel,empty,chat').split(',');
let failures = 0;
const check = (ok, msg) => { console.log(`${ok ? 'PASS' : 'FAIL'} ${msg}`); if (!ok) failures++; };

async function layout(page) {
    return page.evaluate(() => {
        const out = [];
        const vw = innerWidth, vh = innerHeight;
        const doc = document.scrollingElement;
        if (doc.scrollWidth > vw + 1) out.push(`page scrolls sideways (${doc.scrollWidth} > ${vw})`);
        const boxes = [...document.querySelectorAll('[role=dialog]')];
        const col = document.querySelector('[data-testid=settings]') ?? document.querySelector('[data-testid=scroll]');
        if (col && !boxes.length) boxes.push(col);
        for (const box of boxes) {
            const c = box.getBoundingClientRect();
            if (!c.width) continue;
            if (box.getAttribute('role') === 'dialog' && (c.left < -1 || c.top < -1 || c.right > vw + 1 || c.bottom > vh + 1)) out.push(`dialog leaves the window (${Math.round(c.left)},${Math.round(c.top)} ${Math.round(c.width)}x${Math.round(c.height)})`);
            for (const el of box.querySelectorAll('.wh-panel *, .app-msg *, .wh-create *')) {
                const r = el.getBoundingClientRect();
                if (!r.width || !r.height || getComputedStyle(el).position === 'fixed') continue;
                if (r.right > c.right + 1 || r.left < c.left - 1) { out.push(`${String(el.className || el.tagName).slice(0, 40)} sticks out (${Math.round(r.left)}-${Math.round(r.right)} vs ${Math.round(c.left)}-${Math.round(c.right)})`); break; }
            }
        }
        for (const el of document.querySelectorAll('.wh-panel *, .app-msg *, [role=dialog] *')) {
            const cs = getComputedStyle(el);
            if (el.children.length === 0 && el.clientWidth > 0 && el.scrollWidth > el.clientWidth + 1 && cs.overflowX === 'hidden' && cs.textOverflow !== 'ellipsis') { out.push(`text clipped in ${String(el.className || el.tagName).slice(0, 40)}`); break; }
        }
        return out;
    });
}

async function open(page, scene, theme, extra = '') {
    const base = ['create', 'reveal', 'edit'].includes(scene) ? 'server' : scene;
    await page.goto(`${BASE}?scene=${base}&theme=${theme}${extra}`);
    await page.waitForFunction(() => window.__ready === true, null, { timeout: 180000 });
    await sleep(900);
    if (scene === 'channel' || scene === 'empty') {
        await page.getByRole('radio', { name: 'Webhooks' }).or(page.getByRole('tab', { name: 'Webhooks' })).or(page.getByRole('button', { name: 'Webhooks', exact: true })).first().click();
        await sleep(700);
    }
    if (scene === 'create' || scene === 'reveal') {
        await page.getByRole('button', { name: 'New webhook' }).first().click();
        await sleep(500);
        await page.getByRole('textbox', { name: 'Name' }).fill('Release notes');
        await sleep(200);
    }
    if (scene === 'reveal') {
        await page.getByRole('button', { name: 'Create webhook' }).click();
        await sleep(900);
    }
    if (scene === 'edit') {
        await page.getByRole('button', { name: 'Edit' }).nth(1).click();
        await sleep(500);
    }
}

const browser = await chromium.launch({ args: ['--no-sandbox'] });
try {
    {
        const ctx = await browser.newContext({ viewport: { width: 1000, height: 720 } });
        const page = await ctx.newPage();
        page.setDefaultNavigationTimeout(240000);
        await open(page, 'server', 'dark', '&broken=1');
        const probs = await layout(page);
        check(probs.length > 0, `overflow check catches the deliberately broken 1400px row (${probs[0] ?? 'nothing found'})`);
        await page.screenshot({ path: `${OUT}/broken-proof-1000x720.png` });
        await ctx.close();
    }
    for (const [name, w, h, dsf] of sizes) {
        for (const theme of themes) {
            const ctx = await browser.newContext({ viewport: { width: w, height: h }, deviceScaleFactor: dsf });
            const page = await ctx.newPage();
            page.setDefaultNavigationTimeout(240000);
        page.setDefaultNavigationTimeout(240000);
            const errors = [];
            page.on('pageerror', e => errors.push(e.message));
            for (const scene of scenes) {
                try { await open(page, scene, theme); } catch (e) { check(false, `${scene} ${theme} ${name}: could not open (${e.message.split('\n')[0]})`); continue; }
                const probs = await layout(page);
                check(probs.length === 0, `${scene} ${theme} ${name}: nothing clipped or off-screen${probs.length ? ' -> ' + probs.join('; ') : ''}`);
                const info = await page.evaluate(() => ({ rows: document.querySelectorAll('.wh-row').length, imgs: document.querySelectorAll('.wh-avatar-img').length, text: document.body.innerText + ' ' + [...document.querySelectorAll('input')].map(i => i.value).join(' ') }));
                if (scene === 'server') check(info.rows === 4 && info.imgs >= 1 && info.text.includes('Posts to'), `${scene} ${theme} ${name}: 4 webhooks, avatar drawn, "Posts to" shown (rows ${info.rows}, pictures ${info.imgs})`);
                if (scene === 'channel') check(info.rows === 2, `${scene} ${theme} ${name}: only this channel's 2 webhooks (rows ${info.rows})`);
                if (scene === 'empty') check(info.text.includes('No webhooks in this channel yet.'), `${scene} ${theme} ${name}: empty state`);
                if (scene === 'reveal') check(info.text.includes('#sk='), `${scene} ${theme} ${name}: the new Sealed URL is shown with its key fragment`);
                if (scene === 'chat') check(info.imgs >= 1 && info.text.includes('WEBHOOK'), `${scene} ${theme} ${name}: webhook post with its avatar and WEBHOOK tag`);
                await page.screenshot({ path: `${OUT}/${scene}-${theme}-${name}.png` });
            }
            check(errors.length === 0, `${theme} ${name}: no page errors${errors.length ? ' -> ' + errors.join(' | ') : ''}`);
            await ctx.close();
        }
    }
} finally { await browser.close(); }
console.log(failures ? `${failures} FAILED` : 'ALL PASS');
process.exit(failures ? 1 : 0);
