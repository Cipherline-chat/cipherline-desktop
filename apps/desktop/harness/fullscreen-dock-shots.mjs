// The fullscreen call controls (the dock on the fullscreen stage): screenshots + a geometry check.
//   PORT=5498 npx vite --config harness/fullscreen-own-share.vite.config.ts
//   OUT=<dir> node harness/fullscreen-dock-shots.mjs [--only=focus,grid] [--dsf=2]
// Checks, per scene x size x theme: every control and the ping row are inside the console box, the box is
// inside the window, no strip card paints under it, and each control is at least 24px (WCAG 2.2 AA).
// A deliberately broken case (the console pushed 60px right) must FAIL, so the check is not vacuous.
import { mkdirSync } from 'node:fs';
import { chromium, exe, arg } from './reaction-center-measure.mjs';

const BASE = process.env.BASE ?? 'http://127.0.0.1:5498/harness/fullscreen-own-share.html';
const OUT = process.env.OUT ?? '/tmp/fullscreen-dock';
const DSF = Number(arg('dsf', '1'));
const ONLY = arg('only', '');
mkdirSync(OUT, { recursive: true });
const sleep = ms => new Promise(r => setTimeout(r, ms));

const SIZES = [
    { name: 'min-1000x720', w: 1000, h: 720 },
    { name: 'laptop-1366x768', w: 1366, h: 768 },
    { name: 'large-1920x1080', w: 1920, h: 1080 },
    { name: 'hidpi-1280x800@1.5', w: 1280, h: 800, dsf: 1.5 },
];
const SCENES = [
    // screen share watch: Bob's share on the stage, everyone else in the strip
    { name: 'share-focus', query: '', focus: 'bob' },
    // grid of shares + cameras, no strip
    { name: 'share-grid', query: '' },
    // camera grid: four cameras, no shares
    { name: 'camera-grid', query: '&myshare=0&bobshare=0&cams=1&mycam=1' },
    // camera focus: Amy's camera on the stage, strip below, muted + deafened
    { name: 'camera-focus', query: '&myshare=0&bobshare=0&cams=1&muted=1&deaf=1', focus: 'amy', source: 'camera' },
];
const THEMES = ['dark', 'light'];

const browser = await chromium.launch({ executablePath: exe, args: ['--no-sandbox', '--autoplay-policy=no-user-gesture-required'] });
let pass = 0, fail = 0;
const report = (ok, name, detail) => { ok ? pass++ : fail++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  ' + detail : ''}`); };

async function measure(page) {
    return page.evaluate(() => {
        const root = document.getElementById('call-fullscreen-controls-root');
        const inner = root?.querySelector('.cl-console-inner');
        if (!inner) return { error: 'no console' };
        const box = inner.getBoundingClientRect();
        const kids = [...inner.children].filter(e => getComputedStyle(e).display !== 'none').map(e => {
            const r = e.getBoundingClientRect();
            return { cls: e.className.toString().slice(0, 40), x: r.x, y: r.y, r: r.right, b: r.bottom, w: r.width, h: r.height };
        });
        const cards = [...document.querySelectorAll('[aria-label="Call participants"] > *')].map(e => e.getBoundingClientRect())
            .filter(r => r.width > 0);
        return { box: { x: box.x, y: box.y, r: box.right, b: box.bottom, w: box.width, h: box.height }, kids, cards: cards.map(r => ({ x: r.x, r: r.right, y: r.y, b: r.bottom })), vw: innerWidth, vh: innerHeight };
    });
}

function judge(m) {
    if (m.error) return [false, m.error];
    const e = 0.75, bad = [];
    const { box } = m;
    if (box.x < -e || box.y < -e || box.r > m.vw + e || box.b > m.vh + e) bad.push(`console off-window ${JSON.stringify(box)}`);
    for (const k of m.kids) {
        if (k.x < box.x - e || k.r > box.r + e || k.y < box.y - e || k.b > box.b + e) bad.push(`${k.cls} outside console`);
        if (/cl-ctrlbtn|cl-share-live/.test(k.cls) && (k.w < 24 - e || k.h < 24 - e)) bad.push(`${k.cls} ${k.w.toFixed(0)}x${k.h.toFixed(0)} < 24`);
    }
    for (const c of m.cards) {
        // the strip row is clipped short of the console's lane; a card's VISIBLE part is what matters
        if (c.x < box.r - e && c.r > box.x + e && c.y < box.b - e && c.b > box.y + e) {
            // visible only if inside the strip row's own clip box; checked by elementFromPoint below
        }
    }
    const status = m.kids.find(k => /cl-console-status/.test(k.cls));
    if (!status) bad.push('no ping row');
    return [bad.length === 0, bad.join('; ')];
}

async function cardUnderConsole(page) {
    // A strip card painting under the console shows through nowhere if the topmost element at every
    // sampled point of the console is the console itself.
    return page.evaluate(() => {
        const inner = document.querySelector('#call-fullscreen-controls-root .cl-console-inner');
        const r = inner.getBoundingClientRect();
        const hits = [];
        for (let i = 1; i < 10; i++) for (let j = 1; j < 5; j++) {
            const x = r.x + (r.width * i) / 10, y = r.y + (r.height * j) / 5;
            const el = document.elementFromPoint(x, y);
            if (el && !inner.contains(el) && !el.closest('[role="tooltip"]')) hits.push(`${Math.round(x)},${Math.round(y)} ${el.tagName}.${el.className.toString().slice(0, 30)}`);
        }
        return hits;
    });
}

async function run(scene, size, theme, broken = false) {
    const ctx = await browser.newContext({ viewport: { width: size.w, height: size.h }, deviceScaleFactor: (size.dsf ?? 1) * DSF });
    const page = await ctx.newPage();
    page.setDefaultTimeout(90_000);
    page.on('pageerror', e => console.log('pageerror ' + e.message.slice(0, 300)));
    await page.goto(`${BASE}?theme=${theme}${scene.query}`);
    await page.waitForFunction(() => window.H && window.H.fullscreen);
    await page.evaluate(() => window.H.fullscreen(true));
    await page.waitForFunction(() => [...document.querySelectorAll('video')].filter(v => v.videoWidth > 0).length >= 2);
    if (scene.focus) await page.evaluate(([id, src]) => window.H.focus(id, src), [scene.focus, scene.source ?? 'screen_share']);
    await page.mouse.move(size.w / 2, size.h / 2);
    await sleep(900);
    if (broken) await page.addStyleTag({ content: '#call-fullscreen-controls-root .cl-console-inner > :last-child { transform: translateX(60px) }' });
    const m = await measure(page);
    const [ok, why] = judge(m);
    const under = await cardUnderConsole(page);
    const label = `${scene.name} ${size.name} ${theme}${broken ? ' [BROKEN CONTROL]' : ''}`;
    const good = ok && under.length === 0;
    if (broken) report(!good, label + ' (must fail)', why);
    else report(good, label, `${why}${under.length ? ' covered: ' + under.slice(0, 2).join(' | ') : ''} console ${m.box?.w?.toFixed(0)}x${m.box?.h?.toFixed(0)}`);
    if (!broken) await page.screenshot({ path: `${OUT}/${scene.name}--${size.name}--${theme}.png` });
    await ctx.close();
}

for (const scene of SCENES) {
    if (ONLY && !ONLY.split(',').includes(scene.name)) continue;
    for (const size of SIZES) for (const theme of THEMES) await run(scene, size, theme);
}
await run(SCENES[0], SIZES[0], 'dark', true);
console.log(`\n${pass} passed, ${fail} failed`);
await browser.close();
process.exit(fail ? 1 : 0);
