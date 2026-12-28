// An open app, a call and a chat together: pictures of every state, with an overflow and off-screen check.
//   npx vite build --config harness/app-call-chat.vite.config.ts && npx vite preview --config harness/app-call-chat.vite.config.ts   (:5561, ACC_PORT)
//   OUT=<dir> [ONLY=01,04] [SIZES=1920x1080,1366x768] [THEMES=dark] [SET=preview|all] node harness/app-call-chat-shots.mjs
import { createRequire } from 'node:module';
import { mkdirSync, existsSync, readFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
const { chromium } = createRequire(process.env.PLAYWRIGHT_CORE ?? join(homedir(), '.local/share/playwright-mcp/package.json'))('playwright-core');
const BASE = process.env.BASE ?? 'http://127.0.0.1:5561', OUT = process.env.OUT ?? join(tmpdir(), 'app-call-chat'), APPS = process.env.APPS ?? join(tmpdir(), 'app-call-chat-apps');
const ONLY = process.env.ONLY?.split(','), THEMES = (process.env.THEMES ?? 'dark').split(',');
const BIG = '1920x1080', LAPTOP = '1366x768', SMALL = '1000x720';
const PREVIEW = [
    ['01-app-chat-call-4-people', 'app=board&chat=app&people=4', [BIG, LAPTOP]],
    ['02-app-general-beside-it-call-4-people', 'app=board&chat=general&people=4', [BIG, LAPTOP]],
    ['03-app-chat-call-2-videos', 'app=board&chat=app&people=2&cams=2', [BIG, LAPTOP]],
    ['04-app-chat-dragged-small-4-people-2-videos', 'app=board&chat=app&people=4&cams=2&share=0.25', [BIG, LAPTOP]],
    ['05-app-chat-dragged-tall-4-people-2-videos', 'app=board&chat=app&people=4&cams=2&share=0.7', [BIG, LAPTOP]],
    ['06-chat-closed-4-people-2-videos', 'app=board&chat=app&people=4&cams=2&close=1', [BIG, LAPTOP]],
    ['07-event-calendar-no-chat-call-4-people', 'app=cal&chat=none&people=4', [BIG, LAPTOP]],
    ['08-app-chat-6-videos', 'app=board&chat=app&people=6&cams=6', [LAPTOP]],
];
const ALL = [
    ...PREVIEW,
    ['10-no-call', 'app=board&chat=app&people=0', [BIG, LAPTOP, SMALL]],
    ['11-long-names', 'app=board&chat=app&people=4&cams=2&long=1', [BIG, LAPTOP, SMALL]],
    ['12-small-window', 'app=board&chat=app&people=4&cams=2', [SMALL]],
    ['13-small-window-voice', 'app=board&chat=app&people=4', [SMALL]],
    ['14-small-window-6-videos', 'app=board&chat=app&people=6&cams=6', [SMALL]],
    ['15-calendar-general-beside-it', 'app=cal&chat=general&people=4&cams=2', [BIG, LAPTOP, SMALL]],
    ['16-calendar-no-call', 'app=cal&chat=none&people=0', [LAPTOP]],
    ['17-no-app', 'app=none&people=4&cams=2', [BIG, LAPTOP, SMALL]],
    ['18-voice-chat-dragged-tall', 'app=board&chat=app&people=4&share=0.75', [LAPTOP, SMALL]],
    ['19-14-people-1-video', 'app=board&chat=app&people=14&cams=1&share=0.62', [LAPTOP]],
    ['20-call-on-another-server', 'app=board&chat=app&people=4&cams=2&call=away', [BIG, LAPTOP]],
    ['21-group-call', 'app=board&chat=app&people=4&cams=2&call=group', [BIG, LAPTOP]],
    ['22-dm-call-voice', 'app=board&chat=app&people=2&call=dm', [LAPTOP]],
    ['24-shared-screen-and-2-videos', 'app=board&chat=app&people=4&cams=2&screens=kenji', [BIG, LAPTOP]],
    ['25-waiting-for-the-key', 'app=board&chat=app&people=0&note=key', [BIG, LAPTOP, SMALL]],
    ['26-new-device-notice', 'app=board&chat=app&people=4&cams=2&call=group&note=device', [BIG, LAPTOP, SMALL]],
    ['27-app-in-full-screen', 'app=board&chat=app&people=4&cams=2&full=1', [BIG, LAPTOP, SMALL]],
    ['28-calendar-and-call', 'app=cal&chat=none&people=4&cams=2', [LAPTOP]],
    ['31-no-chat-half-full-3-videos', 'app=none&people=6&cams=3', [BIG, LAPTOP, SMALL]],
    ['32-no-chat-6-videos', 'app=none&people=6&cams=6', [BIG, LAPTOP, SMALL]],
    ['33-no-chat-crowded-14-videos', 'app=none&people=16&cams=14', [BIG, LAPTOP, SMALL]],
    ['34-no-chat-very-crowded-24-videos', 'app=none&people=24&cams=24', [BIG, LAPTOP, SMALL]],
    ['35-no-chat-group-crowded', 'app=none&people=10&cams=8&call=group', [BIG, LAPTOP, SMALL]],
    ['36-no-chat-voice-crowded', 'app=none&people=16', [LAPTOP]],
    ['37-no-chat-shared-screen-and-8-videos', 'app=none&people=10&cams=8&screens=kenji', [LAPTOP, SMALL]],
    ['38-app-chat-shared-screen-and-3-videos', 'app=board&chat=app&people=4&cams=3&screens=mira', [BIG, LAPTOP, SMALL]],
    ['23-ringing', 'app=board&chat=app&people=0&ring=1', [BIG, LAPTOP, SMALL]],
];
const only = (l) => (ONLY ? l.filter(([n]) => ONLY.some((o) => n.startsWith(o))) : l);
const states = only(process.env.SET === 'all' ? ALL : PREVIEW);
mkdirSync(OUT, { recursive: true });
const launch = () => chromium.launch({ executablePath: process.env.CHROME ?? '/usr/bin/google-chrome', args: ['--no-sandbox', '--autoplay-policy=no-user-gesture-required'] });

/** What sticks out of the window or its panel, or is cut without an ellipsis. */
const check = () => {
    const bad = [], W = innerWidth, H = innerHeight;
    if (document.scrollingElement.scrollWidth > W) bad.push('the page scrolls sideways');
    const panel = document.querySelector('#panel')?.getBoundingClientRect();
    for (const e of document.querySelectorAll('button, [role=button], input, [contenteditable=true], video, h1, h2, h3, h4, [role=separator]')) {
        const r = e.getBoundingClientRect(), s = getComputedStyle(e);
        if (!r.width || !r.height || s.visibility === 'hidden' || s.opacity === '0' || e.closest('[aria-hidden=true], [inert], .sr-only')) continue;
        const name = `${e.tagName.toLowerCase()} "${(e.getAttribute('aria-label') ?? e.getAttribute('title') ?? e.textContent ?? '').trim().slice(0, 40)}"`;
        if (r.right > W + 1 || r.left < -1) bad.push(`off the window: ${name} ${Math.round(r.left)}..${Math.round(r.right)}`);
        if (panel && e.closest('#panel') && (r.right > panel.right + 1 || r.left < panel.left - 1)) bad.push(`out of the panel: ${name}`);
    }
    const card = document.querySelector('.mapp-panelchat-card')?.getBoundingClientRect();
    const zone = document.querySelector('[data-call-scroll-zone]')?.getBoundingClientRect();
    if (card) {
        if (card.bottom > H || card.height < 200) bad.push(`chat window ${Math.round(card.height)}px high, bottom ${Math.round(card.bottom)}`);
        if (zone && zone.bottom > card.top) bad.push('the call area lies under the chat window');
        const box = document.querySelector('.mapp-panelchat-card [contenteditable=true], .mapp-panelchat-card textarea')?.getBoundingClientRect();
        if (!box || box.bottom > card.bottom || box.width < 40) bad.push(`no usable message box (${box ? Math.round(box.width) : 0}px)`);
    }
    // Nobody in the call is out of sight, and with the line of pictures no row of the list peeks out half cut.
    const line = document.querySelector('[data-call-people="line"]'), bar = document.querySelector('.cl-calldock')?.getBoundingClientRect();
    if (zone && line) {
        const seenTo = Math.min(zone.bottom, bar?.top ?? Infinity);
        for (const r of document.querySelectorAll('.cl-memberrow')) if (r.getBoundingClientRect().top < seenTo - 1) bad.push('a row of the list is in sight under the line');
        const l = document.querySelector('.cl-peopleline')?.getBoundingClientRect();
        if (l && l.bottom > seenTo + 1) bad.push(`the line of people ends ${Math.round(l.bottom - seenTo)}px under the controls`);
        const people = document.querySelectorAll('.cl-peopleline-person:not(.cl-peopleline-more)').length + Number(document.querySelector('.cl-peopleline-more')?.textContent.slice(1) ?? 0), all = (window.__call?.participants ?? []).length;
        if (people + document.querySelectorAll('#panel video').length < all) bad.push(`${all - people - document.querySelectorAll('#panel video').length} people nowhere to be seen`);
    }
    const dock = document.querySelector('.cl-calldock')?.getBoundingClientRect();
    // The controls hold the panel's bottom edge; a chat window ends above them, without them it is the call area's end.
    const aside = document.querySelector('[data-call-scroll-zone]')?.parentElement?.getBoundingClientRect();
    if (dock?.height && aside && aside.bottom - dock.bottom > 2) bad.push(`controls ${Math.round(aside.bottom - dock.bottom)}px above the panel's bottom`);
    if (dock?.height && card && card.bottom > dock.top + 1) bad.push(`the chat window reaches ${Math.round(card.bottom - dock.top)}px under the controls`);
    return { bad, frame: (() => { const f = document.querySelector('iframe')?.getBoundingClientRect(); return f && `${Math.round(f.width)}x${Math.round(f.height)}`; })(),
        videos: [...document.querySelectorAll('#panel video')].map((v) => { const r = v.getBoundingClientRect(); return `${Math.round(r.width)}x${Math.round(r.height)}`; }), chat: card && Math.round(card.height), zone: zone && Math.round(zone.height) };
};

/** The picture for `<app>-<W>x<H>`; a pane with a broken pixel in its size counts as the nearest one. */
function appPicture(name, theme) {
    const [, app, w, h] = name.match(/^(\w+)-(\d+)x(\d+)$/), end = theme.includes('light') ? '-light' : '';
    for (const dw of [0, 1, -1]) for (const dh of [0, 1, -1]) { const f = join(APPS, `${app}-${Number(w) + dw}x${Number(h) + dh}${end}.png`); if (existsSync(f)) return f; }
    return join(APPS, 'none.png');
}

async function shoot(browser, [name, query, sizes], size, theme, take) {
    const [w, h] = size.split('x').map(Number);
    const ctx = await browser.newContext({ viewport: { width: w, height: h }, deviceScaleFactor: Number(process.env.SCALE ?? 1) });
    const page = await ctx.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message.slice(0, 200)));
    await page.route('**/__app/*.png', (r) => { const f = appPicture(new URL(r.request().url()).pathname.split('/').pop().replace('.png', ''), theme); return existsSync(f) ? r.fulfill({ body: readFileSync(f), contentType: 'image/png' }) : r.fulfill({ status: 404 }); });
    await page.goto(`${BASE}/harness/app-call-chat.html?${query}&theme=${theme}`, { timeout: 120000 });
    await page.waitForFunction('window.__ready', null, { timeout: 120000 });
    await page.waitForTimeout(2500);
    if (query.includes('close=1')) { await page.getByRole('button', { name: 'Close this chat' }).click(); await page.waitForTimeout(800); }
    const seen = await page.evaluate(check);
    if (take) {
        for (const f of page.frames()) if (await f.evaluate(() => [...document.images].some((i) => !i.naturalWidth)).catch(() => false)) seen.bad.push('the app\'s picture is missing');
        await page.mouse.move(w / 2, 4); await page.waitForTimeout(700);
        await page.screenshot({ path: join(OUT, `${name}-${size}${theme === 'dark' ? '' : `-${theme}`}.png`) });
        console.log(`${seen.bad.length || errors.length ? 'BAD ' : 'ok  '} ${name} ${size} ${theme} chat=${seen.chat} call=${seen.zone} videos=[${seen.videos}] ${seen.bad.join('; ')} ${errors.join('; ')}`);
    }
    await ctx.close();
    return seen;
}

const jobs = states.flatMap((s) => (process.env.SIZES?.split(',') ?? s[2]).flatMap((size) => THEMES.map((theme) => [s, size, theme])));
// First the size the app has in each state, then the real app's picture at that size, then the pictures.
let browser = await launch();
const need = new Set();
for (const [s, size, theme] of jobs) { const app = s[1].match(/app=(\w+)/)[1]; if (app === 'none') continue; const f = (await shoot(browser, s, size, theme, false)).frame; if (f) need.add(`${app}-${f}${theme.includes('light') ? '-light' : ''}`); }
await browser.close();
const missing = [...need].filter((n) => !existsSync(join(APPS, `${n}.png`)));
if (missing.length) spawnSync(process.execPath, ['harness/app-call-chat-apps.mjs', APPS, ...missing], { stdio: 'inherit' });
browser = await launch();
let bad = 0;
for (const [s, size, theme] of jobs) bad += (await shoot(browser, s, size, theme, true)).bad.length ? 1 : 0;
// The check itself: a button pushed out of the window has to be reported.
const broken = await shoot(browser, ['broken', 'app=board&chat=app&people=4&broken=1'], LAPTOP, 'dark', false);
console.log(broken.bad.some((b) => b.includes('off the window')) ? 'the check sees the broken case' : 'THE CHECK IS BLIND');
await browser.close();
console.log(`${jobs.length} pictures, ${bad} with something wrong`);
