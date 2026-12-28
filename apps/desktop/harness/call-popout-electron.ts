/* eslint-disable -- harness, not shipped */
// Electron side of the call pop-out harness: the real host module (electron/call-popout.ts, html-fullscreen.ts), the built
// harness page under the app's content policy, a real LiveKit room, and a second process that publishes the pictures.
// Prints `CALLPOP {json}`; pictures go to SHOTS.
import { app, BrowserWindow, WebContentsView, ipcMain, screen, session, type WebContents } from 'electron';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { createCallPopout } from '../electron/call-popout';
import { popoutMay } from '../electron/call-popout-policy';
import { attachHtmlFullscreen } from '../electron/html-fullscreen';
import { titleBarOverlayFor } from '../electron/window-chrome';
import { appSteps } from './call-popout-app-steps';

const E = process.env as Record<string, string>;
const conf = JSON.parse(E.CONF) as { lk: string; key: string; me: string; peers: Record<string, string> };
const wait = (ms: number) => new Promise<void>((r) => { setTimeout(r, ms); });
const out: Record<string, unknown> = {};
const x = (...a: string[]) => execFileSync('xdotool', a, { encoding: 'utf8' }).trim();
async function until(f: () => boolean | Promise<boolean>, ms = 15_000) { for (let t = 0; t < ms; t += 100) { if (await f()) return true; await wait(100); } return false; }

const CSP = [
    "default-src 'self'", "script-src 'self' blob: 'wasm-unsafe-eval'", "style-src 'self' 'unsafe-inline'", `connect-src 'self' blob: ${conf.lk} ${conf.lk.replace('ws', 'http')}`,
    "img-src 'self' data: blob:", "media-src 'self' blob:", "font-src 'self' data:", "object-src 'self' blob:", "worker-src 'self' blob:", "base-uri 'self'", "form-action 'self'", "frame-ancestors 'none'",
].join('; ');

async function main() {
    const mime: Record<string, string> = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.wasm': 'application/wasm', '.woff2': 'font/woff2', '.svg': 'image/svg+xml', '.png': 'image/png' };
    const server = http.createServer((q, r) => {
        const f = path.join(E.DIST, decodeURIComponent(new URL(q.url!, 'http://x').pathname));
        if (!f.startsWith(E.DIST) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { r.writeHead(404); return r.end(); }
        r.writeHead(200, { 'content-type': mime[path.extname(f)] ?? 'application/octet-stream', 'content-security-policy': CSP }); fs.createReadStream(f).pipe(r);
    });
    await new Promise<void>((d) => server.listen(0, '127.0.0.1', d));
    const page = `http://127.0.0.1:${(server.address() as AddressInfo).port}/call-popout.html?lk=${encodeURIComponent(conf.lk)}&key=${encodeURIComponent(conf.key)}`;

    let saved: unknown = null, scale = 1;
    const host = createCallPopout({
        ipcMain, displays: () => screen.getAllDisplays(), displayFor: (r) => screen.getDisplayMatching(r),
        chrome: () => ({ titleBarStyle: 'hidden', titleBarOverlay: titleBarOverlayFor(process.platform, { color: '#0B0F1E', symbolColor: '#cccccc' }), backgroundColor: '#05070F' }),
        fullscreen: (w) => attachHtmlFullscreen(w, { displayBoundsFor: (b) => screen.getDisplayMatching(b).bounds, defer: (f, ms) => { setTimeout(f, ms); } }),
        zoom: (wc) => wc.setZoomFactor(scale),
        read: () => saved, write: (p) => { saved = p; },
    });
    session.defaultSession.setPermissionRequestHandler((wc, p, cb, d) => cb(wc.id === host.window()?.webContents.id ? popoutMay(p, d.isMainFrame) : E.SCENE === 'app' && p === 'media'));

    const errors: string[] = [];
    const listen = (wc: WebContents, who: string) => wc.on('console-message', (e) => { if (e.level === 'error' || /Content Security|Refused/.test(e.message)) errors.push(`${who}: ${e.message.slice(0, 300)}`); });

    const peers = new BrowserWindow({ x: 3840, y: 0, width: 300, height: 200, show: true, webPreferences: { partition: 'peers', backgroundThrottling: false } });
    listen(peers.webContents, 'peers');
    await peers.loadURL(`${page}&role=peers&tokens=${encodeURIComponent(JSON.stringify(conf.peers))}`);
    const P = <T,>(c: string) => peers.webContents.executeJavaScript(/^(share|cam)_/.test(c) ? `(async () => { await ${c}; return 0; })()` : c, true) as Promise<T>;
    if (!(await until(() => P<boolean>('!!window.ready || !!window.failed'), 30_000)) || await P('window.failed')) throw new Error(`peers: ${await P('window.failed || "never ready"')}`);

    // The same preferences as the app's own window (electron/main.ts).
    const main = new BrowserWindow({ x: 100, y: 60, width: 1280, height: 800, frame: false, titleBarStyle: 'hidden', webPreferences: { preload: E.PRELOAD, contextIsolation: true, sandbox: true, nodeIntegration: false, backgroundThrottling: false } });
    listen(main.webContents, 'app');
    host.attach(main);
    await main.loadURL(`${E.SCENE === 'app' ? page.replace('call-popout.html', 'call-popout-app.html') : page}&token=${encodeURIComponent(conf.me)}&kind=${E.KIND ?? ''}${E.SCENE === 'app' ? `&theme=${E.THEME}` : ''}`);
    const M = <T,>(c: string) => main.webContents.executeJavaScript(c, true) as Promise<T>;
    if (!(await until(() => M<boolean>('!!window.H || !!window.A || !!window.failed'), 30_000)) || await M('window.failed')) throw new Error(`app: ${await M('window.failed || "never ready"')}`);
    const Kwc = () => host.window()!.webContents;
    const K = <T,>(c: string) => Kwc().executeJavaScript(c, true) as Promise<T>;
    const shot = async (wc: WebContents, name: string) => { await wait(350); fs.writeFileSync(path.join(E.SHOTS, `${name}.png`), (await wc.capturePage()).toPNG()); };
    const kidVideos = () => K<any[]>(`Array.from(document.querySelectorAll('video')).map((v) => ({ w: v.videoWidth, box: Math.round(v.getBoundingClientRect().width), frames: v.getVideoPlaybackQuality().totalVideoFrames }))`);
    /** Pictures per second the pop-out's own <video>s present, and the decoder's rate, over 4 s. */
    const rate = async () => {
        const a = await kidVideos(), da = await M<any[]>('decode()'); await wait(4_000); const b = await kidVideos(), db = await M<any[]>('decode()');
        const sum = (l: any[]) => l.reduce((s, r) => s + (r.frames ?? 0), 0);
        const raf = await K<number>(`Promise.race([new Promise((r) => { let n = 0; const t = performance.now(); const f = () => { n++; if (performance.now() - t > 1000) r(n); else requestAnimationFrame(f); }; requestAnimationFrame(f); }), new Promise((r) => setTimeout(() => r(0), 2500))])`);
        const mraf = await M<number>(`Promise.race([new Promise((r) => { let n = 0; const t = performance.now(); const f = () => { n++; if (performance.now() - t > 1000) r(n); else requestAnimationFrame(f); }; requestAnimationFrame(f); }), new Promise((r) => setTimeout(() => r(0), 2500))])`);
        return { videos: b.length, perVideo: Math.round((sum(b) - sum(a)) / 4 / Math.max(1, b.length)), decodedPerSecond: Math.round((sum(db) - sum(da)) / 4), popRaf: raf, appRaf: mraf, popVisible: await K('document.visibilityState'), appVisible: await M('document.visibilityState') };
    };
    const step = async (name: string, f: () => Promise<unknown>) => { try { out[name] = await f(); } catch (e) { out[name] = `ERROR ${String((e as Error)?.message ?? e).slice(0, 300)}`; } console.log(`# ${name} ${JSON.stringify(out[name]).slice(0, 400)}`); };
    const only = E.ONLY?.split(',');
    const run = (name: string, f: () => Promise<unknown>) => (!only || only.includes(name) ? step(name, f) : Promise.resolve());

    // Real mouse and keyboard through X: hover, click, right click, Escape.
    const at = async (sel: string, i = 0) => {
        const r = await K<{ x: number; y: number }>(`(() => { const e = document.querySelectorAll(${JSON.stringify(sel)})[${i}].getBoundingClientRect(); return { x: e.left + e.width / 2, y: e.top + e.height / 2 }; })()`);
        const b = host.window()!.getContentBounds(); return [String(Math.round(b.x + r.x)), String(Math.round(b.y + r.y))];
    };
    const click = async (sel: string, i = 0, button = '1') => { x('mousemove', ...(await at(sel, i))); await wait(80); x('click', button); await wait(250); };
    // Nothing cut off, nothing outside, no scroll bars; the check itself is proven with one thing deliberately put outside.
    const outside = (wc: WebContents) => wc.executeJavaScript(`(() => { const bad = [];
        for (const e of document.querySelectorAll('button, .cl-popbar, .cl-popbar-name, .cl-console-inner, video, .cl-popcover *, .cl-popnote, .cl-popnote *, [role=menuitem], [role=alertdialog], [role=alertdialog] *, .annot-req-row, .annot-req-row *, [data-call-grid] > *')) {
            const s = getComputedStyle(e); let up = e.parentElement, scrolled = false; for (; up && up !== document.body; up = up.parentElement) if (/auto|scroll/.test(getComputedStyle(up).overflowX + getComputedStyle(up).overflowY) && (up.scrollWidth > up.clientWidth + 1 || up.scrollHeight > up.clientHeight + 1)) scrolled = true;
            if (scrolled) continue; const r = e.getBoundingClientRect(); if (!r.width || !r.height || s.visibility === 'hidden') continue;
            if (r.left < -1 || r.top < -1 || r.right > innerWidth + 1 || r.bottom > innerHeight + 1) bad.push((e.getAttribute('aria-label') || e.title || e.className || e.tagName).toString().slice(0, 50) + ' ' + [r.left, r.top, r.right, r.bottom].map(Math.round));
        }
        const names = document.querySelector('.cl-popbar-name'); const over = []; const bs = [...document.querySelectorAll('.cl-popbar button')].map((b) => b.getBoundingClientRect());
        for (let i = 1; i < bs.length; i++) if (bs[i].left < bs[i - 1].right - 1) over.push(i);
        return { bad, overlapping: over, nameWidth: names ? Math.round(names.getBoundingClientRect().width) : null, scrolls: document.documentElement.scrollWidth > innerWidth + 1 || document.documentElement.scrollHeight > innerHeight + 1 }; })()`, true) as Promise<{ bad: string[]; overlapping: number[]; nameWidth: number | null; scrolls: boolean }>;
    for (const p of Object.keys(conf.peers).slice(0, 3)) await P(`cam_${p}(true)`);
    if (E.SCENE === 'app') { await appSteps({ main, host, M, K, P, x, out, run, until, wait, shot, outside, kidVideos }); out.consoleErrors = errors; out.pageErrors = await M('window.errors ?? []'); return; }
    await until(async () => (await M<any[]>('decode()')).filter((r) => r.frames > 10).length >= 3, 20_000);

    await step('encrypted', async () => ({ rows: await M('decode()'), errors: await M('window.errors ?? []') }));
    await step('open', async () => {
        await M('H.pop(); 0');
        const ok = await until(async () => (await M<any>('H.snap()')).phase === 'open', 10_000);
        await until(async () => (await kidVideos()).filter((v) => v.frames > 5).length >= 3, 15_000);
        return { ok, snap: await M('H.snap()'), videos: await kidVideos(), sameProcess: Kwc().getOSProcessId() === main.webContents.getOSProcessId(), appVideos: await M(`document.querySelectorAll('video').length`) };
    });
    if (!host.window()) throw new Error('no window');
    await shot(Kwc(), 'pop-grid'); await shot(main.webContents, 'app-while-out');

    await run('looks', () => K(`(() => { const b = document.querySelector('.cl-popbar'); const s = getComputedStyle(b); const c = document.querySelector('#call-fullscreen-controls-root .cl-console-inner'); const cs = getComputedStyle(c);
        return { sheets: document.styleSheets.length, bar: [s.height, s.backgroundColor, s.fontFamily.slice(0, 60)], console: [c.getBoundingClientRect().width, c.getBoundingClientRect().height, cs.borderRadius], fonts: [...document.fonts].filter((f) => f.status === 'loaded').map((f) => f.family + ' ' + f.weight).slice(0, 6), fullscreenFlag: document.documentElement.dataset.clFullscreen, appFlag: opener ? 'x' : null }; })()`));
    await run('appUntouched', () => M(`({ flag: document.documentElement.dataset.clFullscreen ?? null, overlay: document.getElementById('call-fullscreen-root').childElementCount, controls: document.getElementById('call-fullscreen-controls-root').childElementCount, note: !!document.querySelector('.cl-popnote') })`));

    await run('theme', async () => {
        const read = () => K<string>(`getComputedStyle(document.querySelector('.cl-popbar')).backgroundColor`); const a = await read();
        await M(`H.theme('light'); 0`); await wait(300); const b = await read(); await shot(Kwc(), 'pop-light');
        await M(`H.theme('dark'); 0`); await wait(300); return { dark: a, light: b, back: await read() };
    });

    await run('tooltip', async () => {
        host.window()!.focus(); await wait(300);         const p = await at('.cl-popbar button', 2); x('mousemove', String(+p[0] - 6), p[1]); await wait(100); x('mousemove', ...p); await wait(900);
        const r = await K(`(() => { const t = document.querySelector('.cl-tip2'); if (!t) return null; const b = t.getBoundingClientRect(); return { text: t.textContent, inside: b.left >= 0 && b.top >= 0 && b.right <= innerWidth && b.bottom <= innerHeight, shown: getComputedStyle(t).opacity }; })()`);
        await shot(Kwc(), 'pop-tooltip'); return { pop: r, app: await M(`document.querySelectorAll('.cl-tip2').length`) };
    });
    await run('barClicks', async () => { // the bar is also the drag strip: a real mouse has to reach its buttons
        const w = host.window()!; const by = (l: string) => K<number>(`[...document.querySelectorAll('.cl-popbar button')].findIndex((b) => ${l}.test(b.getAttribute('aria-label')))`);
        const boxes = async () => (await kidVideos()).map((v) => v.box);
        await click('.cl-popbar button', await by('/one video/')); await wait(500); const focus = await boxes(); await shot(Kwc(), 'pop-focus-by-bar');
        await click('.cl-popbar button', await by('/grid/')); await wait(500); const grid = await boxes();
        await click('.cl-popbar button', await by('/on top/')); const pinned = w.isAlwaysOnTop(); await click('.cl-popbar button', await by('/on top/'));
        const b = w.getBounds(); const [bx, by2] = [b.x + 330, b.y + 17]; x('mousemove', String(bx), String(by2)); await wait(80); x('mousedown', '1'); for (let i = 1; i <= 5; i++) { x('mousemove', String(bx + i * 12), String(by2 + i * 8)); await wait(60); } x('mouseup', '1'); await wait(400);
        const a = w.getBounds();
        return { focus, grid, pinned, unpinned: !w.isAlwaysOnTop(), draggedBy: [a.x - b.x, a.y - b.y] };
    });
    await run('sizes', async () => {
        const w = host.window()!; const r: Record<string, unknown> = {}; w.setPosition(20, 20);
        for (const [n, wd, h] of [['smallest', 400, 260], ['narrow', 640, 400], ['min', 1000, 720], ['laptop', 1366, 768], ['large', 1920, 1040]] as const) {
            w.setContentSize(wd, h); await wait(900);
            for (const mode of ['grid', 'focus']) {
                await K(`[...document.querySelectorAll('.cl-popbar button')].find((b) => /${mode === 'grid' ? 'grid' : 'one video'}/.test(b.getAttribute('aria-label')))?.click()`); await wait(500);
                x('mousemove', String(w.getBounds().x + 60 + Math.round(Math.random() * 20)), String(w.getBounds().y + 90)); await wait(300);
                r[`${n} ${mode}`] = { is: w.getContentSize(), ...(await outside(Kwc())) }; await shot(Kwc(), `size-${n}-${mode}`);
            }
        }
        await K(`{ const b = document.createElement('button'); b.id = 'broken'; b.textContent = 'broken'; b.style.cssText = 'position:fixed;left:calc(100vw - 20px);top:50px;width:90px'; document.body.append(b); } 0`);
        r['CHECK PROOF: a button put outside is found'] = (await outside(Kwc())).bad; await K(`document.getElementById('broken').remove(); 0`);
        await K(`[...document.querySelectorAll('.cl-popbar button')].find((b) => /grid/.test(b.getAttribute('aria-label')))?.click()`); w.setContentSize(960, 600); await wait(500);
        for (const [n, wd, h] of [['min', 1000, 720], ['laptop', 1366, 768], ['large', 1920, 1080]] as const) { main.setContentSize(wd, h); await wait(500); r[`app ${n}`] = await outside(main.webContents); }
        return r;
    });
    await run('controls', async () => {
        const n = await K<number>(`document.querySelectorAll('#call-fullscreen-controls-root button').length`);
        const names = await K<string[]>(`[...document.querySelectorAll('#call-fullscreen-controls-root button')].map((b) => b.getAttribute('aria-label') || b.getAttribute('title') || b.textContent.trim())`);
        await M('window.pressed = []; 0');
        for (let i = 0; i < n; i++) if (!/ull ?screen/i.test(names[i])) await click('#call-fullscreen-controls-root button', i);
        return { names, pressed: await M('window.pressed') };
    });
    await run('menu', async () => {
        await K(`document.dispatchEvent(new PointerEvent('pointermove'))`);
        const v = await K<number>(`document.querySelectorAll('#call-fullscreen-root video').length`);
        await click('#call-fullscreen-root video', v - 1, '3'); await wait(300);
        const menu = await K(`(() => { const m = [...document.body.children].filter((e) => !e.id && getComputedStyle(e).position === 'fixed' || e.querySelector?.('[role=menu]')).filter((e) => !e.id)[0]; if (!m) return null; const b = (m.querySelector('[role=menu]') ?? m.firstElementChild ?? m).getBoundingClientRect(); return { text: m.textContent.slice(0, 160), inside: b.left >= 0 && b.top >= 0 && b.right <= innerWidth + 1 && b.bottom <= innerHeight + 1 }; })()`);
        await shot(Kwc(), 'pop-menu'); const inApp = await M(`document.body.children.length`);
        x('key', 'Escape'); await wait(300);
        const after = await K(`[...document.body.children].filter((e) => !e.id && e.textContent).length`);
        return { menu, appBodyChildren: inApp, goneAfterEscape: after === 0, stillOpen: (await M<any>('H.snap()')).phase };
    });
    await run('focusView', async () => {
        await click('#call-fullscreen-root video', 1); await wait(700);
        const big = await kidVideos(); await shot(Kwc(), 'pop-focus');
        const mainFocus = await M('H.mainFocus()'); host.window()!.focus(); x('key', 'Escape'); await wait(600);
        const back = await kidVideos();
        return { widths: big.map((v) => v.box), appFocus: mainFocus, afterEscape: back.map((v) => v.box), open: (await M<any>('H.snap()')).phase };
    });
    await run('keepsPicture', async () => { // layer choice follows the size and pixel ratio of THIS window
        const w = host.window()!; const read = async () => ({ dpr: await K('devicePixelRatio'), videos: (await kidVideos()).map((v) => [v.box, v.w]) });
        w.setContentSize(420, 300); await wait(5_000); const small = await read();
        w.setContentSize(1600, 950); await wait(5_000); const large = await read(); await shot(Kwc(), 'pop-1600');
        scale = 1.5; host.rezoom(); w.setContentSize(960, 600); await wait(3_000); const zoomed = await read(); await shot(Kwc(), 'pop-960-at-150'); scale = 1; host.rezoom(); await wait(500);
        return { small, large, zoomed, appDpr: await M('devicePixelRatio') };
    });
    await run('fps', async () => {
        const r: Record<string, unknown> = {};
        r.both = await rate();
        main.minimize(); await wait(1_500); r.appMinimized = { min: main.isMinimized(), ...(await rate()) }; await shot(Kwc(), 'pop-app-minimized');
        main.restore(); await wait(800); const b = main.getBounds();
        const cover = new BrowserWindow({ ...b, x: b.x - 20, y: b.y - 20, width: b.width + 40, height: b.height + 40, frame: false, backgroundColor: '#222222' }); await cover.loadURL('data:text/html,<body style="background:%23222">cover'); cover.setAlwaysOnTop(true); host.window()!.setPosition(2000, 100); await wait(1_500);
        r.appCovered = await rate(); cover.destroy();
        main.hide(); await wait(1_500); r.appHidden = await rate(); main.show(); await wait(500);
        const kid = host.window()!; kid.minimize(); await wait(4_000);
        const d0 = await M<any[]>('decode()'); await wait(4_000); const d1 = await M<any[]>('decode()');
        r.popMinimized = { popVisible: await K('document.visibilityState'), bytesPerSecond: Math.round((d1.reduce((s, q) => s + q.bytes, 0) - d0.reduce((s, q) => s + q.bytes, 0)) / 4), decodedPerSecond: Math.round((d1.reduce((s, q) => s + q.frames, 0) - d0.reduce((s, q) => s + q.frames, 0)) / 4) };
        kid.restore(); r.backAgainMs = await (async () => { const t = Date.now(); const a = (await kidVideos()).map((v) => v.frames); await until(async () => (await kidVideos()).every((v, i) => v.frames > (a[i] ?? 0) + 3), 10_000); return Date.now() - t; })();
        return r;
    });
    await run('sharedScreen', async () => {
        await P(`share_amy(true)`); const gate = await until(() => K<boolean>(`/watch/i.test(document.getElementById('call-fullscreen-root').textContent)`), 10_000); await shot(Kwc(), 'pop-share-gate');
        await M(`H.theme('light'); 0`); await wait(400); await shot(Kwc(), 'pop-share-gate-light'); await M(`H.theme('dark'); 0`); await wait(300);
        await K(`[...document.querySelectorAll('#call-fullscreen-root button')].find((b) => /watch/i.test(b.textContent + b.getAttribute('aria-label')))?.click()`);
        const seen = await until(async () => (await kidVideos()).some((v) => v.w >= 960), 15_000); await wait(1_000); await shot(Kwc(), 'pop-share');
        return { gate, seen, widths: (await kidVideos()).map((v) => v.w) };
    });
    await run('fullscreen', async () => {
        const w = host.window()!; const before = w.getBounds(); w.focus();
        const i = await K<number>(`[...document.querySelectorAll('.cl-popbar button')].findIndex((b) => /full screen/i.test(b.getAttribute('aria-label')))`);
        await click('.cl-popbar button', i); await wait(1_200);
        const on = { dom: await K('!!document.fullscreenElement'), bounds: w.getBounds(), display: screen.getDisplayMatching(before).bounds, app: main.isFullScreen(), label: await K(`document.querySelectorAll('.cl-popbar button')[${i}].getAttribute('aria-label')`) }; await shot(Kwc(), 'pop-full');
        x('key', 'Escape'); await wait(1_200);
        return { on, off: { dom: await K('!!document.fullscreenElement'), bounds: w.getBounds() }, before, phase: (await M<any>('H.snap()')).phase };
    });
    await run('keyboard', async () => {
        const w = host.window()!; w.focus(); await wait(200); await K(`document.body.focus(); 0`); const seen: string[] = [];
        for (let i = 0; i < 6; i++) { x('key', 'Tab'); await wait(120); seen.push(await K(`document.activeElement?.getAttribute('aria-label') || document.activeElement?.tagName`)); }
        main.focus(); await M(`document.getElementById('composer').focus()`); await wait(150); x('type', 'hello'); await wait(200);
        return { tabOrder: seen, typedInApp: await M(`document.getElementById('composer').value`) };
    });
    await run('locked', async () => {
        await M(`H.send({ type: 'locked', on: true }); 0`); await wait(400);
        const r = await K(`({ videos: document.querySelectorAll('video').length, text: document.body.innerText.replace(/\\s+/g, ' ').trim(), controls: document.getElementById('call-fullscreen-controls-root').childElementCount })`); await shot(Kwc(), 'pop-locked');
        await M(`H.send({ type: 'locked', on: false }); 0`); const back = await until(async () => (await kidVideos()).filter((v) => v.frames > 5).length >= 3, 10_000); return { locked: r, back };
    });
    await run('noVideo', async () => {
        for (const p of Object.keys(conf.peers)) { await P(`cam_${p}(false)`); await P(`share_${p}(false)`); } await wait(3_000); await shot(Kwc(), 'pop-people');
        const r = { phase: (await M<any>('H.snap()')).phase, videos: (await kidVideos()).length, text: await K(`document.getElementById('call-fullscreen-root').innerText.replace(/\\s+/g, ' ')`) };
        await P(`cam_amy(true)`); const back = await until(async () => (await kidVideos()).some((v) => v.frames > 5), 10_000); await wait(500); await shot(Kwc(), 'pop-one-video'); return { ...r, back };
    });
    await run('ends', async () => {
        const r: Record<string, unknown> = {};
        await M(`H.send({ type: 'call', id: null, now: Date.now() }); 0`); await wait(300); r.waiting = await K(`document.body.innerText.replace(/\\s+/g, ' ').trim()`);
        await M(`H.send({ type: 'call', id: 'call-2', now: Date.now() }); 0`); await wait(5_000); r.nextCallKeeps = (await M<any>('H.snap()')).face;
        const b = host.window()!.getBounds(); host.window()!.close(); await wait(500); r.closedByMember = await M('H.snap()'); r.noteGone = await M(`!document.querySelector('.cl-popnote')`);
        await M('H.pop(); 0'); await until(() => !!host.window(), 5_000); await until(async () => (await M<any>('H.snap()')).phase === 'open', 5_000); r.samePlace = [b, host.window()!.getBounds()];
        void K(`[...document.querySelectorAll('.cl-popbar button')].find((e) => /put the call back/i.test(e.getAttribute('aria-label'))).click()`).catch(() => 0); await wait(800); r.broughtBack = [(await M<any>('H.snap()')).phase, !!host.window()];
        await M('H.pop(); 0'); await until(async () => (await M<any>('H.snap()')).phase === 'open', 5_000); await M(`H.send({ type: 'call', id: null, now: Date.now() }); 0`); r.closesAfterEnd = await until(() => !host.window(), 6_000);
        await M(`H.send({ type: 'call', id: 'call-3', now: Date.now() }); H.pop(); 0`); await until(async () => (await M<any>('H.snap()')).phase === 'open', 5_000); await M(`H.send({ type: 'signed-out' }); 0`); await wait(300); r.signedOut = !host.window();
        return r;
    });
    await run('talking', async () => { // the floating video over a full-screen app, in the app's own window
        if (host.window()) { host.window()!.close(); await wait(500); }
        for (const p of ['bob', 'amy', 'cat']) await P(`cam_${p}(true)`);
        main.setPosition(0, 0); main.setContentSize(1366, 768); main.focus(); await wait(1_500);
        const F = () => M<{ label: string; box: number[]; frames: number; w: number } | null>('H.float()'); const who = async () => (await F())?.label.split("'")[0] ?? null;
        const mm = async (px: number, py: number) => { const b = main.getContentBounds(); x('mousemove', String(Math.round(b.x + px)), String(Math.round(b.y + py))); await wait(60); };
        const r: Record<string, unknown> = { beforeFullScreen: await F() };
        await M('H.app(true); 0'); await until(async () => ((await F())?.frames ?? 0) > 5, 10_000); r.start = await F(); await shot(main.webContents, 'talk-1366');
        // Amy talks, coughs from Cat, then silence, then Cat really talks.
        const seen: (string | null)[] = []; const track = async (ms: number) => { for (let t = 0; t < ms; t += 250) { const w = await who(); if (seen.at(-1) !== w) seen.push(w); await wait(250); } };
        await M(`H.talk(['amy']); 0`); await track(8_000); await M(`H.talk(['cat']); 0`); await track(700); await M(`H.talk([]); 0`); await track(5_000); r.afterCough = await who();
        await M(`H.talk(['cat']); 0`); await track(6_000); r.afterCatTalks = await who(); await M(`H.talk([]); 0`); await track(8_000); r.silence = await who(); r.seen = seen; r.told = await M('window.told');
        // A real mouse: drag to each corner, resize, over a sandboxed frame.
        const corners: number[][] = []; const cs = main.getContentSize();
        for (const [tx, ty] of [[60, 700], [60, 120], [1300, 700], [1300, 120]]) {
            const b = (await F())!.box; await mm(b[0] + b[2] / 2, b[1] + 40); x('mousedown', '1'); for (let i = 1; i <= 6; i++) await mm(b[0] + b[2] / 2 + (tx - b[0] - b[2] / 2) * i / 6, b[1] + 40 + (ty - b[1] - 40) * i / 6); x('mouseup', '1'); await wait(700); corners.push((await F())!.box);
        }
        r.corners = corners; r.content = cs;
        // Let go, it floats to its side (every place it is drawn at), and can be caught on the way.
        const drag = async (to: number[]) => { const b = (await F())!.box, from = [b[0] + b[2] / 2, b[1] + 40]; await mm(from[0], from[1]); x('mousedown', '1'); for (let i = 1; i <= 6; i++) await mm(from[0] + (to[0] - from[0]) * i / 6, from[1] + (to[1] - from[1]) * i / 6); };
        const way = () => M<number[][]>(`new Promise((done) => { const all = [], t0 = performance.now(); const tick = () => { const b = document.querySelector('.cl-talk').getBoundingClientRect(); all.push([Math.round(b.x), Math.round(b.y)]); performance.now() - t0 < 900 ? requestAnimationFrame(tick) : done(all); }; requestAnimationFrame(tick); })`);
        await drag([500, 300]); const held = (await F())!.box; const run = way(); x('mouseup', '1'); const w = await run;
        r.glide = { places: new Set(w.map(String)).size, held: held.slice(0, 2), end: w.at(-1), stillGliding: await M(`document.querySelector('.cl-talk').hasAttribute('data-gliding')`) };
        // Caught on the way: made inside the page, so a busy machine cannot let the float end before the press.
        r.caught = await M(`new Promise((done) => {
            const el = document.querySelector('.cl-talk'), box = () => { const b = el.getBoundingClientRect(); return [Math.round(b.x), Math.round(b.y)]; };
            const before = box(); el.focus(); el.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
            const t0 = performance.now(); const tick = () => {
                const mid = box(); if (mid[1] - before[1] < 20) return performance.now() - t0 < 3000 ? requestAnimationFrame(tick) : done({ never: before });
                const at = { pointerId: 7, button: 0, bubbles: true, clientX: mid[0] + 40, clientY: mid[1] + 40 };
                el.dispatchEvent(new PointerEvent('pointerdown', at)); el.dispatchEvent(new PointerEvent('pointermove', { ...at, clientY: at.clientY - 30 }));
                requestAnimationFrame(() => requestAnimationFrame(() => { const held = box(); el.dispatchEvent(new PointerEvent('pointerup', { ...at, clientY: at.clientY - 30 })); done({ before, mid, held }); }));
            }; requestAnimationFrame(tick);
        })`);
        await wait(900); await M(`document.querySelector('.cl-talk').focus(); 0`); x('key', 'Right'); await wait(200); x('key', 'Up'); await wait(900); // back to the top corner
        const b0 = (await F())!.box; await mm(b0[0], b0[1] + b0[3]); x('mousedown', '1'); for (let i = 1; i <= 5; i++) await mm(b0[0] - 16 * i, b0[1] + b0[3] + 9 * i); x('mouseup', '1'); await wait(300); r.resized = [b0[2], (await F())!.box[2]];
        await M(`document.querySelector('.cl-talk').focus(); 0`); x('key', 'Left'); await wait(200); x('key', 'Down'); await wait(700); r.arrowKeys = (await F())!.box; x('key', 'Up'); await wait(100); x('key', 'Right'); await wait(700);
        const b1 = (await F())!.box; await mm(b1[0] + b1[2] / 2, b1[1] + b1[3] / 2); await wait(300); await shot(main.webContents, 'talk-hover');
        // Beside a YouTube player, never on it.
        await M('H.player(true); 0'); await wait(600); r.player = { float: (await F())?.box, player: await M(`(() => { const b = document.querySelector('.cl-media-slot--video').getBoundingClientRect(); return [b.left, b.top, b.width, b.height].map(Math.round); })()`) }; await shot(main.webContents, 'talk-player'); await M('H.player(false); 0'); await wait(500);
        // A website is a native view above the whole page. Uncut it hides the video; cut by the app's own rule both show.
        const red = async () => { const b = (await F())!.box, o = main.getContentBounds(); return execFileSync('import', ['-window', 'root', '-crop', `40x40+${o.x + b[0] + Math.round(b[2] / 2)}+${o.y + b[1] + Math.round(b[3] / 2)}`, '-resize', '1x1!', 'txt:-'], { encoding: 'utf8' }).match(/#[0-9A-F]{6}/i)?.[0]; };
        const site = new WebContentsView({ webPreferences: { sandbox: true } }); main.contentView.addChildView(site); await site.webContents.loadURL('data:text/html,<body style="background:%23f00;margin:0">site');
        const area = { x: 0, y: 34, width: cs[0], height: cs[1] - 34, radius: 0 }; site.setBounds(area); await wait(700); const uncut = await red();
        const cut = await M<any>(`H.cut(${JSON.stringify(area)})`); site.setBounds(cut); await wait(700); const withCut = await red(); execFileSync('import', ['-window', 'root', '-crop', `${cs[0]}x${cs[1]}+0+0`, path.join(E.SHOTS, 'talk-website.png')]);
        r.website = { uncut, withCut, area, cut }; main.contentView.removeChildView(site); site.webContents.close();
        const sizes: Record<string, unknown> = {};
        for (const [n, w, h] of [['min', 1000, 720], ['large', 1920, 1040]] as const) { main.setContentSize(w, h); await wait(900); sizes[n] = { float: (await F())?.box, ...(await outside(main.webContents)) }; await shot(main.webContents, `talk-${n}`); }
        r.sizes = sizes;
        await P(`share_bob(true)`); await wait(1_500); r.shareDoesNotTakeOver = (await F())?.label; await M(`H.watch('bob'); 0`); await wait(1_200); r.watchedShareDoesNotEither = (await F())?.label;
        await M(`document.querySelector('.cl-talk-bar button[aria-label*="shared screen"]').click(); 0`); await wait(1_500); r.askedFor = await F(); await shot(main.webContents, 'talk-share'); await P(`share_bob(false)`); await wait(1_500); r.shareEnded = (await F())?.label;
        for (const p of ['bob', 'amy', 'cat']) await P(`cam_${p}(false)`); await wait(1_500); r.nobody = await F(); await P(`cam_bob(true)`); await until(async () => !!(await F()), 5_000); r.bobBack = (await F())?.label;
        await M(`[...document.querySelectorAll('.cl-talk-bar button')].at(-1).click(); 0`); await wait(300); r.hidden = await F(); await M('H.app(false); 0'); await wait(200); await M('H.app(true); 0'); await wait(600); r.stillHidden = await F();
        await M('H.unhide(); 0'); await wait(500); r.shownAgain = !!(await F()); await M('H.pop(); 0'); await until(() => !!host.window(), 5_000); await wait(1_000); r.awayWhileOut = await F(); await M('H.app(false); 0');
        return r;
    });
    out.consoleErrors = errors; out.pageErrors = await M('window.errors ?? []');
}

app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');
for (const s of ['disable-background-timer-throttling', 'disable-renderer-backgrounding', 'disable-backgrounding-occluded-windows']) if (E.APP_SWITCHES !== '0') app.commandLine.appendSwitch(s);
app.on('window-all-closed', () => {});
app.whenReady().then(main).catch((e) => { out.error = String(e?.stack ?? e); }).finally(() => { console.log(`CALLPOP ${JSON.stringify(out)}`); app.exit(0); });
setTimeout(() => { console.log(`CALLPOP ${JSON.stringify({ ...out, error: 'timeout' })}`); app.exit(3); }, 600_000);
