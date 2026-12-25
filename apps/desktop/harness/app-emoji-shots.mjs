// Shared by the browser checks of emojis in apps (contract §21, harness/app-emoji-main.tsx):
// app-emoji-forum.mjs (writing and reacting, every way of closing, keyboard, window sizes), app-emoji-kiosk.mjs (inside
// App Settings, dark, light, 1.5x) and app-emoji-panel.mjs (side panels, full screen, Watch Party). Start the server first:
//   AST_PORT=5491 npx vite --config harness/app-settings-tab.vite.config.ts
//   for d in kiosk forum watchparty; do node packages/miniapps-builtin/build.mjs packages/miniapps-builtin/$d --out X/$d; done
//   BUILDS=X OUT=<dir> node harness/app-emoji-forum.mjs
import { createRequire } from 'node:module';
import { createServer } from 'node:http';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { extname, join, normalize } from 'node:path';
const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PW_CORE ?? '/home/antigravity/.npm/_npx/e41f203b7505f1fb/node_modules/playwright-core');
const exe = process.env.PW_CHROMIUM_EXE ?? '/home/antigravity/.cache/hyperframes/chrome/chrome-headless-shell/linux-152.0.7977.30/chrome-headless-shell-linux64/chrome-headless-shell';
const BASE = process.env.BASE ?? 'http://127.0.0.1:5491/harness/app-emoji.html';
const OUT = process.env.OUT ?? '/tmp/app-emoji-shots';
const BUILDS = process.env.BUILDS;
mkdirSync(OUT, { recursive: true });
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.woff2': 'font/woff2', '.json': 'application/json', '.svg': 'image/svg+xml', '.webp': 'image/webp' };
const srv = createServer((req, res) => {
    const parts = decodeURIComponent(new URL(req.url, 'http://x').pathname).split('/').filter(Boolean);
    const root = normalize(join(BUILDS, parts.shift() ?? '', 'files'));
    const p = normalize(join(root, parts.join('/')));
    if (!p.startsWith(root) || !existsSync(p)) { res.writeHead(404); res.end(); return; }
    res.writeHead(200, { 'content-type': types[extname(p)] ?? 'application/octet-stream', 'access-control-allow-origin': '*' });
    res.end(readFileSync(p));
});
await new Promise(r => srv.listen(0, '127.0.0.1', r));
const frames = encodeURIComponent(`http://127.0.0.1:${srv.address().port}`);

const results = [];
export const check = (ok, msg) => { console.log(`${ok ? 'PASS' : 'FAIL'} ${msg}`); results.push({ ok: !!ok, msg }); return !!ok; };
const browser = await chromium.launch({ executablePath: exe });
const errors = [];
export async function open({ app, scene, w = 0, size = [1366, 768, 1], theme = 'dark' }) {
    const page = await browser.newPage({ viewport: { width: size[0], height: size[1] }, deviceScaleFactor: size[2] });
    page.on('pageerror', e => errors.push(`${app} ${scene}: ${e.message}`));
    await page.goto(`${BASE}?app=${app}&scene=${scene}&w=${w}&theme=${theme}&fresh=1&frames=${frames}`, { timeout: 240_000, waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => window.__ready, null, { timeout: 240_000 });
    return page;
}
export async function appFrame(page) {
    for (let i = 0; i < 200; i++) {
        for (const f of page.frames()) {
            if (f === page.mainFrame()) continue;
            const el = await f.frameElement().catch(() => null);
            const box = el && await el.boundingBox().catch(() => null);
            if (box && box.width > 0 && box.height > 0 && await f.locator('button').count().catch(() => 0)) return f;
        }
        await sleep(100);
    }
    throw new Error('no app frame');
}
/** A mouse press as Electron reports it: the main process tells the host, then the app gets the click. */
export async function tap(page, locator) {
    await locator.scrollIntoViewIfNeeded();
    const b = await locator.boundingBox();
    await page.evaluate(([x, y]) => window.__pointerDown(x, y), [b.x + b.width / 2, b.y + b.height / 2]);
    await locator.click();
}
const picker = (page) => page.locator('em-emoji-picker');
/** The picker is wholly in the window, on top (the dialog does not cover it), and beside its button. */
export async function placed(page, frame, button, name) {
    await picker(page).waitFor({ timeout: 30_000 });
    await sleep(500);
    const at = await page.evaluate(() => {
        const el = document.querySelector('em-emoji-picker');
        const r = el.getBoundingClientRect();
        const hit = (x, y) => { const e = document.elementFromPoint(x, y); return !!e && (e === el || el.contains(e) || e.closest('em-emoji-picker') === el); };
        return { l: r.left, t: r.top, r: r.right, b: r.bottom, vw: innerWidth, vh: innerHeight, top: hit(r.left + 20, r.top + 20) && hit(r.right - 20, r.bottom - 20) && hit(r.left + r.width / 2, r.top + r.height / 2) };
    });
    check(at.l >= 0 && at.t >= 0 && at.r <= at.vw + 0.5 && at.b <= at.vh + 0.5, `${name}: picker inside the window (${JSON.stringify([at.l, at.t, at.r, at.b].map(Math.round))} of ${at.vw}x${at.vh})`);
    check(at.top, `${name}: picker on top`);
    if (button) {
        const b = await button.boundingBox();
        const gapX = Math.max(0, at.l - (b.x + b.width), b.x - at.r), gapY = Math.max(0, at.t - (b.y + b.height), b.y - at.b);
        check(gapX <= 24 && gapY <= 24, `${name}: beside its button (gap ${Math.round(gapX)},${Math.round(gapY)})`);
    }
    const tabs = await page.evaluate(() => [...document.querySelector('em-emoji-picker').shadowRoot.querySelectorAll('nav button')].map(b => b.getAttribute('aria-label')));
    check(tabs.length > 3 && !tabs.some(t => /my emoji/i.test(t ?? '')), `${name}: tabs have no My Emojis (${tabs.slice(0, 3).join(' | ')} …)`);
}
export const finish = async () => {
    check(errors.length === 0, `no page errors ${errors.slice(0, 5).join(' / ')}`);
    writeFileSync(join(OUT, 'summary.json'), JSON.stringify(results, null, 1));
    console.log(`${results.filter(r => r.ok).length} passed, ${results.filter(r => !r.ok).length} failed`);
    await browser.close(); srv.close();
};
export { OUT, sleep, picker };
