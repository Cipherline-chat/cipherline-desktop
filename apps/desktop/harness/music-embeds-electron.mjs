// Music link embeds (2026-12-08) in the REAL dev Electron (this worktree's main + preload + CSP + unfurler),
// two profiles = two devices, renderer from this worktree's Vite. No API is used (pictures inline).
//
//   1. SENDER: main's unfurler reads each LIVE music page; the composer's prepare path builds the previews.
//   2. RECEIVER (fresh profile): every request logged in main (Chromium webRequest + Node http/https) from
//      before the page loads; rows drawn at each size / theme / layout; zero requests to any music service.
//   3. EMBEDS OFF: Settings → Privacy → "Show embeds" off: no card, no request.
//   4. PLAY on purpose, one service at a time with a REAL mouse click (no autoplay override): which frame
//      mounted, which hosts it contacted, whether an <audio>/<video> in it is actually playing.
//
//   LE_PORT=5491 LE_CACHE=<dir> npx vite --config harness/link-embeds.vite.config.ts &
//   OUT=<dir> xvfb-run -a -s "-screen 0 2600x1700x24" node harness/music-embeds-electron.mjs
import { createRequire } from 'node:module';
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
const require = createRequire(import.meta.url);
const PW = process.env.PLAYWRIGHT_CORE ?? '/home/antigravity/.local/share/playwright-mcp/node_modules/playwright-core';
const { _electron } = require(PW);
const HERE = path.dirname(fileURLToPath(import.meta.url));
const APP = path.resolve(HERE, '..');
const OUT = process.env.OUT;
const PORT = process.env.LE_PORT ?? '5491';
const SCALE = process.env.SCALE ?? '1';
const SIZES = (process.env.SIZES ?? '1000x720,1366x768,1920x1080').split(',').map((s) => s.split('x').map(Number));
const PHASES = (process.env.PHASES ?? 'sender,receiver,off,play').split(',');
fs.mkdirSync(OUT, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = {};
const PAGE = (qs) => `http://127.0.0.1:${PORT}/harness/music-embeds.html?${qs}`;
const MUSIC = /(^|\.)(spotify\.com|scdn\.co|spotifycdn\.com|soundcloud\.com|sndcdn\.com|apple\.com|mzstatic\.com|bandcamp\.com|bcbits\.com|deezer\.com|dzcdn\.net|tidal\.com|tidalhifi\.com|youtube\.com|youtube-nocookie\.com|ytimg\.com|googlevideo\.com)$/i;

async function launch(profile) {
    const app = await _electron.launch({
        executablePath: path.join(APP, 'node_modules/electron/dist/electron'),
        args: [APP, '--no-sandbox', `--user-data-dir=${profile}`, '--password-store=basic', `--force-device-scale-factor=${SCALE}`],
        cwd: APP,
        env: { ...process.env, VITE_DEV_SERVER_URL: `http://127.0.0.1:${PORT}`, ELECTRON_ENABLE_LOGGING: '1' },
        timeout: 120000,
    });
    const mainLines = [];
    const onMain = (d) => { for (const l of String(d).split('\n')) if (/\[(unfurl)\]/.test(l)) mainLines.push(l.replace(/^.*?\[unfurl\]/, '[unfurl]').trim()); };
    app.process().stdout.on('data', onMain);
    app.process().stderr.on('data', onMain);
    const answerKeyringDialog = () => {
        try {
            const id = execFileSync('xdotool', ['search', '--name', 'Encryption at rest disabled'], { encoding: 'utf8' }).trim().split('\n')[0];
            if (id) { execFileSync('xdotool', ['windowfocus', '--sync', id]); execFileSync('xdotool', ['key', '--window', id, 'Return']); }
        } catch { /* not up yet */ }
    };
    let win = null;
    for (let i = 0; i < 240 && !win; i++) {
        win = app.windows().find((w) => w.url().startsWith(`http://127.0.0.1:${PORT}`)) ?? null;
        if (!win) { answerKeyringDialog(); await sleep(500); }
    }
    if (!win) throw new Error('no main window');
    const consoleLog = [];
    win.on('console', (m) => consoleLog.push(`[${m.type()}] ${m.text().slice(0, 300)}`));
    await sleep(3000);
    return { app, win, mainLines, consoleLog };
}
const setSize = (app, w, h) => app.evaluate(({ BrowserWindow }, [w, h]) => {
    const bw = BrowserWindow.getAllWindows().find((b) => b.webContents.getURL().includes('127.0.0.1')) ?? BrowserWindow.getAllWindows()[0];
    if (bw.isMaximized()) bw.unmaximize();
    bw.setContentSize(w, h);
    return bw.getContentSize();
}, [w, h]);
async function installRequestLog(app) {
    await app.evaluate(({ session }) => {
        globalThis.__reqLog = [];
        session.defaultSession.webRequest.onBeforeRequest((d, cb) => { globalThis.__reqLog.push(`chromium ${d.method} ${d.url.slice(0, 160)}`); cb({}); });
        const req = process.mainModule.require;
        for (const name of ['https', 'http']) {
            const mod = req(name);
            const orig = mod.request;
            mod.request = function (url) {
                try {
                    const u = typeof url === 'string' ? url : url instanceof URL ? url.href : `${url?.protocol ?? ''}//${url?.hostname ?? url?.host ?? ''}${url?.path ?? ''}`;
                    globalThis.__reqLog.push(`node-${name} ${String(u).slice(0, 160)}`);
                } catch { /* logging only */ }
                return orig.apply(this, arguments);
            };
        }
    });
}
const takeLog = (app) => app.evaluate(() => { const l = globalThis.__reqLog.slice(); globalThis.__reqLog.length = 0; return l; });
const hostOf = (line) => { try { return new URL(line.split(' ').pop()).hostname; } catch { return ''; } };
const hostsIn = (log) => [...new Set(log.map(hostOf).filter(Boolean))].sort();

/** Off-screen / clipped check: every music card inside the chat column, no horizontal scroll. */
const layoutProblems = (win) => win.evaluate(() => {
    const bad = [];
    const chat = document.getElementById('chat').getBoundingClientRect();
    const feed = document.getElementById('feed');
    if (feed.scrollWidth > feed.clientWidth + 1) bad.push(`feed scrolls sideways ${feed.scrollWidth}>${feed.clientWidth}`);
    for (const el of document.querySelectorAll('[data-embed="music"], [data-embed="music"] *')) {
        const r = el.getBoundingClientRect();
        if (r.width === 0) continue;
        if (r.right > chat.right + 0.5 || r.left < chat.left - 0.5) bad.push(`${el.className || el.tagName} out of chat ${Math.round(r.left)}..${Math.round(r.right)} vs ${Math.round(chat.left)}..${Math.round(chat.right)}`);
    }
    for (const el of document.querySelectorAll('[data-embed="music"] .cl-mu-play, [data-embed="music"] .cl-mu-open')) {
        if (el.scrollWidth > el.clientWidth + 1) bad.push(`${el.className} text clipped`);
    }
    return bad.slice(0, 20);
});

// ── 1. sender ───────────────────────────────────────────────────────────────
const MSGS = path.join(OUT, 'messages.json');
if (PHASES.includes('sender')) {
    const { app, win, mainLines, consoleLog } = await launch(fs.mkdtempSync(path.join(os.tmpdir(), 'mu-sender-')));
    await win.goto(PAGE('role=sender'));
    await win.waitForFunction(() => Array.isArray(window.__built), null, { timeout: 120000 });
    const built = await win.evaluate(() => window.__built);
    fs.writeFileSync(MSGS, JSON.stringify(built));
    results.sender = built.map((m) => ({ text: m.text, ms: m.ms, embeds: (m.embeds ?? []).map((e) => ({ kind: e.kind, site: e.site, title: e.title, description: e.description?.slice(0, 90), player: e.player, thumb: e.thumb ? `${e.thumb.width}x${e.thumb.height} ${e.thumb.inline_b64 ? 'inline' : 'att'}` : null, icon: !!e.author_icon })) }));
    results.senderMainLog = mainLines.slice();
    results.senderConsoleErrors = consoleLog.filter((l) => l.startsWith('[error]')).slice(0, 20);
    await app.close();
}
const messages = JSON.parse(fs.readFileSync(MSGS, 'utf8')).map(({ ms, ...m }) => m);

async function openReceiver(qs) {
    const r = await launch(fs.mkdtempSync(path.join(os.tmpdir(), 'mu-recv-')));
    await installRequestLog(r.app);
    await r.win.goto(PAGE(`role=receiver&${qs}`));
    await r.win.waitForFunction(() => window.__ready === true && typeof window.__inject === 'function', null, { timeout: 60000 });
    await r.win.evaluate((m) => window.__inject(m), messages);
    await r.win.waitForFunction((n) => document.querySelectorAll('[data-row]').length === n, messages.length, { timeout: 30000 });
    await sleep(1500);
    return r;
}

// ── 2. receiver: rows at every size / theme / layout ────────────────────────
if (PHASES.includes('receiver')) {
    results.receiver = {};
    for (const theme of ['dark', 'light']) {
        for (const layout of ['expanded', 'compact']) {
            const { app, win } = await openReceiver(`theme=${theme}&layout=${layout}`);
            for (const [w, h] of SIZES) {
                await setSize(app, w, h);
                await sleep(800);
                const key = `${theme}-${layout}-${w}x${h}`;
                results.receiver[key] = { problems: await layoutProblems(win) };
                const feed = await win.evaluate(() => { const f = document.getElementById('feed'); return { sh: f.scrollHeight, ch: f.clientHeight }; });
                const steps = Math.min(4, Math.max(1, Math.ceil(feed.sh / Math.max(1, feed.ch - 60))));
                for (let k = 0; k < steps; k++) {
                    await win.evaluate((k) => { const f = document.getElementById('feed'); f.scrollTop = k * (f.clientHeight - 60); }, k);
                    await sleep(250);
                    await win.screenshot({ path: path.join(OUT, `receiver-${key}@${SCALE}-${k + 1}.png`) });
                }
            }
            results.receiver[`${theme}-${layout}`] = {
                cards: await win.evaluate(() => [...document.querySelectorAll('[data-embed="music"]')].map((c) => ({
                    provider: c.getAttribute('data-music-provider'), kind: c.getAttribute('data-music-kind'),
                    title: c.querySelector('.cl-se-title')?.textContent, sub: c.querySelector('.cl-mu-sub')?.textContent ?? null,
                    cover: !!c.querySelector('.cl-mu-cover img'), play: c.querySelector('.cl-mu-play')?.textContent,
                }))),
                youtube: await win.evaluate(() => document.querySelectorAll('[data-sender-embed="youtube"], [data-embed="youtube"]').length),
                iframes: await win.evaluate(() => document.querySelectorAll('iframe').length),
            };
            const log = await takeLog(app);
            results.receiver[`${theme}-${layout}`].hosts = hostsIn(log);
            results.receiver[`${theme}-${layout}`].musicRequests = log.filter((l) => MUSIC.test(hostOf(l)));
            results.receiver[`${theme}-${layout}`].nodeRequests = log.filter((l) => l.startsWith('node-'));
            await app.close();
        }
    }
}

fs.writeFileSync(path.join(OUT, `results-scale${SCALE}.json`), JSON.stringify(results, null, 2));

// ── 3. "Show embeds" off ────────────────────────────────────────────────────
if (PHASES.includes('off')) {
    const { app, win } = await openReceiver('theme=dark&layout=expanded&embeds=off');
    await setSize(app, 1366, 768);
    await sleep(600);
    await win.screenshot({ path: path.join(OUT, `embeds-off-dark-1366x768@${SCALE}.png`) });
    const log = await takeLog(app);
    results.off = { cards: await win.evaluate(() => document.querySelectorAll('[data-embed]').length), iframes: await win.evaluate(() => document.querySelectorAll('iframe').length), musicRequests: log.filter((l) => MUSIC.test(hostOf(l))), hosts: hostsIn(log) };
    await app.close();
}

// ── 4. play each, with a real click ─────────────────────────────────────────
if (PHASES.includes('play')) {
    results.play = {};
    for (const theme of (process.env.PLAY_THEMES ?? 'dark').split(',')) {
        const { app, win } = await openReceiver(`theme=${theme}&layout=expanded`);
        await setSize(app, 1366, 768);
        await sleep(800);
        await takeLog(app);
        const providers = await win.evaluate(() => [...document.querySelectorAll('[data-embed="music"]')].map((c) => `${c.getAttribute('data-music-provider')}-${c.getAttribute('data-music-kind')}`));
        for (let i = 0; i < providers.length; i++) {
            const card = win.locator('[data-embed="music"]').nth(i);
            await card.locator('.cl-mu-play').scrollIntoViewIfNeeded();
            await card.locator('.cl-mu-play').click();
            await card.locator('iframe').waitFor({ timeout: 20000 }).catch(() => {});
            await sleep(9000);
            const src = await card.locator('iframe').getAttribute('src', { timeout: 1000 }).catch(() => null);
            const media = [];
            for (const f of win.frames()) {
                if (f === win.mainFrame()) continue;
                try {
                    const m = await f.evaluate(() => [...document.querySelectorAll('audio, video')].map((a) => ({ tag: a.tagName, t: Math.round(a.currentTime * 10) / 10, paused: a.paused, muted: a.muted, src: (a.currentSrc || '').slice(0, 60) })));
                    if (m.length) media.push({ frame: new URL(f.url()).host, m });
                } catch { /* detached */ }
            }
            const log = await takeLog(app);
            const key = `${providers[i]}-${theme}`;
            results.play[key] = { src, frames: win.frames().length - 1, media, hosts: hostsIn(log).filter((h) => h !== '127.0.0.1'), problems: {} };
            // the playing card at every window size (2026-12-09: our card wraps the service's player)
            for (const [w, h] of (process.env.PLAY_SIZES ? SIZES : [[1366, 768]])) {
                await setSize(app, w, h);
                await sleep(700);
                await card.evaluate((el) => el.scrollIntoView({ block: 'center' }));
                await sleep(400);
                results.play[key].problems[`${w}x${h}`] = await layoutProblems(win);
                results.play[key].loaded = await card.evaluate((el) => el.querySelector('.cl-mu-deck')?.getAttribute('data-loaded') ?? null);
                await win.screenshot({ path: path.join(OUT, `play-${providers[i]}-${theme}-${w}x${h}@${SCALE}.png`) });
            }
            await setSize(app, 1366, 768);
            await card.locator('.cl-mu-close').click({ timeout: 2000 }).catch(() => {});
            await sleep(500);
            results.play[key].framesAfterClose = await win.evaluate(() => document.querySelectorAll('[data-embed="music"] iframe').length);
            fs.writeFileSync(path.join(OUT, `results-scale${SCALE}.json`), JSON.stringify(results, null, 2));
        }
        await app.close();
    }
}

// ── POSITIVE CONTROL for the layout check: a card forced wider than the chat must be reported ──────────
if (PHASES.includes('control')) {
    const { app, win } = await openReceiver('theme=dark&layout=expanded');
    await setSize(app, 1000, 720);
    await sleep(600);
    const before = await layoutProblems(win);
    await win.addStyleTag({ content: '[data-embed="music"] { width: 900px !important; max-width: none !important; }' });
    await sleep(300);
    results.control = { before, broken: (await layoutProblems(win)).length };
    await app.close();
    fs.writeFileSync(path.join(OUT, `results-scale${SCALE}.json`), JSON.stringify(results, null, 2));
}

// ── 5. press the service's own play button inside its player ────────────────
// Most services ignore an autoplay request (SoundCloud honours it): the viewer presses the player's own
// button. Before pressing, HTMLMediaElement.prototype.play is wrapped in the frame so an <audio> that never
// joins the DOM is still found; then its currentTime is read twice, 4 s apart.
const PLAY_BUTTON = {
    spotify: 'button[data-testid="play-pause-button"]',
    applemusic: 'button:has-text("Play")',
    bandcamp: '.playbutton, #big_play_button',
    deezer: 'button[aria-label*="play" i], button[data-testid*="play" i], .control-play, button.play',
    tidal: '.playback-state-icon',
    soundcloud: '.playButton',
};
if (PHASES.includes('press')) {
    results.press = {};
    const { app, win } = await openReceiver(`theme=${process.env.PRESS_THEME ?? 'dark'}&layout=expanded`);
    await setSize(app, 1366, 768);
    await sleep(800);
    const providers = await win.evaluate(() => [...document.querySelectorAll('[data-embed="music"]')].map((c) => `${c.getAttribute('data-music-provider')}-${c.getAttribute('data-music-kind')}`));
    for (let i = 0; i < providers.length; i++) {
        const prov = providers[i].split('-')[0];
        if (process.env.PRESS_ONLY && !process.env.PRESS_ONLY.split(',').includes(prov)) continue;
        const card = win.locator('[data-embed="music"]').nth(i);
        await card.locator('.cl-mu-play').scrollIntoViewIfNeeded();
        await win.evaluate(() => { const w = window; w.__msgs = []; if (!w.__msgHooked) { w.__msgHooked = true; window.addEventListener('message', (e) => { let d = e.data; try { d = typeof d === 'string' ? d : JSON.stringify(d); } catch { d = String(d); } w.__msgs.push(`${e.origin} ${String(d).slice(0, 200)}`); }); } });
        await card.locator('.cl-mu-play').click();
        await card.locator('iframe').waitFor({ timeout: 20000 }).catch(() => {});
        await sleep(6000);
        const origin = new URL(await card.locator('iframe').getAttribute('src')).origin;
        const frame = win.frames().find((f) => f.url().startsWith(origin));
        const r = { pressed: false };
        if (frame) {
            await frame.evaluate(() => {
                const w = window; w.__media = w.__media ?? [];
                const orig = HTMLMediaElement.prototype.play;
                HTMLMediaElement.prototype.play = function () { if (!w.__media.includes(this)) w.__media.push(this); return orig.apply(this, arguments); };
                for (const a of document.querySelectorAll('audio, video')) if (!w.__media.includes(a)) w.__media.push(a);
            }).catch(() => {});
            const already = prov === 'soundcloud';
            if (!already) {
                const btn = frame.locator(PLAY_BUTTON[prov]).first();
                r.pressed = await btn.click({ timeout: 5000 }).then(() => true).catch((e) => String(e).slice(0, 120));
            }
            const read = () => frame.evaluate(() => (window.__media ?? []).map((a) => ({ tag: a.tagName, t: Math.round(a.currentTime * 10) / 10, paused: a.paused, dur: Math.round(a.duration || 0), src: (a.currentSrc || '').slice(0, 50) }))).catch(() => []);
            await sleep(3000);
            r.media1 = await read();
            await sleep(4000);
            r.media2 = await read();
            r.audible = await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().map((b) => b.webContents.isCurrentlyAudible()));
        }
        await card.scrollIntoViewIfNeeded();
        await win.screenshot({ path: path.join(OUT, `press-${providers[i]}-dark-1366x768@${SCALE}.png`) });
        r.messages = await win.evaluate(() => { const m = window.__msgs ?? []; const seen = new Map(); for (const x of m) { const k = x.slice(0, 90); seen.set(k, (seen.get(k) ?? 0) + 1); } return [...seen].map(([k, n]) => `${n}x ${k}`).slice(0, 40); });
        if (process.env.PRESS_SIZES) for (const [w, h] of SIZES) { await setSize(app, w, h); await sleep(600); await card.evaluate((el) => el.scrollIntoView({ block: 'center' })); await sleep(300); (r.problems ??= {})[`${w}x${h}`] = await layoutProblems(win); await win.screenshot({ path: path.join(OUT, `playing-${process.env.TAG ?? ''}${providers[i]}-${process.env.PRESS_THEME ?? 'dark'}-${w}x${h}@${SCALE}.png`) }); }
        await setSize(app, 1366, 768);
        results.press[providers[i]] = r;
        await card.locator('.cl-mu-close').click({ timeout: 2000 }).catch(() => {});
        await sleep(600);
        fs.writeFileSync(path.join(OUT, `results-scale${SCALE}.json`), JSON.stringify(results, null, 2));
    }
    await app.close();
}

fs.writeFileSync(path.join(OUT, `results-scale${SCALE}.json`), JSON.stringify(results, null, 2));
console.log(JSON.stringify(results, null, 2).slice(0, 20000));
