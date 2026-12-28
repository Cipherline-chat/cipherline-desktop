// The small floating window (contract §23): drives harness/mini-game-main.tsx (the REAL open app, frame layer and small
// window over a test game that counts its own page loads) with real mouse and keyboard, and fails when a check does.
//
//   npx vite --config harness/mini-game.vite.config.ts      (another shell)
//   node harness/mini-game-shots.mjs --out=<dir> [--only=<name,…>]
import { chromium, arg } from './reaction-center-measure.mjs';
import fs from 'fs';
import path from 'path';

const port = process.env.MG_PORT ?? 5261;
const out = arg('out', '/tmp/mini-game');
const only = arg('only', '').split(',').filter(Boolean);
const exe = process.env.CHROME ?? '/usr/bin/google-chrome';
fs.mkdirSync(out, { recursive: true });

const TABLE = 'b0000000-0000-4000-8000-000000000001', PARTY = 'b0000000-0000-4000-8000-000000000002';
const APP = 'a0000000-0000-4000-8000-00000000000b', APP2 = 'a0000000-0000-4000-8000-00000000000c';

/** Stands in for YouTube's player page: says it is playing, and counts its own loads. */
const PLAYER = `<!doctype html><body style="margin:0;background:#20305a;color:#fff;font:600 18px system-ui;display:flex;align-items:center;justify-content:center;height:100vh;text-align:center">
<div>test video<br><span id="n"></span></div><script>
const P = window.__p = { boot: Math.random().toString(36).slice(2, 8), s: 0, clicks: 0 };
addEventListener('click', () => P.clicks++);
setInterval(() => { P.s += 0.25; document.getElementById('n').textContent = 'player ' + P.boot + ' · ' + P.s.toFixed(0) + ' s'; if (P.to) P.to.postMessage(JSON.stringify({ event: 'infoDelivery', info: { playerState: 1, currentTime: P.s, duration: 600 } }), '*'); }, 250);
addEventListener('message', (e) => { P.to = e.source; });
</script>`;

const browser = await chromium.launch({ executablePath: exe, args: ['--autoplay-policy=no-user-gesture-required'] });
let fails = 0, checks = 0;
const ok = (cond, what) => { checks++; if (!cond) { fails++; console.log('  FAIL', what); } };
const sleep = (ms) => new Promise(r => setTimeout(r, ms));

async function start(q = '', { width = 1366, height = 768, dsf = 1, reduced = false } = {}) {
    const context = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: dsf, reducedMotion: reduced ? 'reduce' : 'no-preference' });
    await context.route('https://www.youtube-nocookie.com/**', r => r.fulfill({ contentType: 'text/html', body: PLAYER }));
    const page = await context.newPage();
    page.on('pageerror', e => { fails++; console.log('  PAGE ERROR', e.message); });
    await page.goto(`http://127.0.0.1:${port}/harness/mini-game.html?${q}`);
    await page.waitForFunction(() => window.__ready, null, { timeout: 60000 });
    return { page, context };
}
const frameOf = (page, app = APP) => ({
    async handle() {
        const el = await page.$(`iframe[data-mapp-frame="${app}"]`);
        return el ? el.contentFrame() : null;
    },
});
const T = async (page, app = APP) => (await (await frameOf(page, app).handle())?.evaluate(() => ({ ...window.__t })).catch(() => null)) ?? null;
const ready = async (page, app = APP, session) => {
    for (let i = 0; i < 100; i++) { const t = await T(page, app); if (t?.ready && (!session || t.ready === session)) return t; await sleep(100); }
    throw new Error('the app did not start');
};
const store = (page) => page.evaluate(() => { const s = window.__store.get(); return { stage: s.stage?.installId ?? null, small: window.__store.smallApp(), views: Object.keys(s.views), float: s.float?.installId ?? null }; });
const enter = async (page, app = APP, session = TABLE) => {
    await ready(page, app);
    await page.evaluate(([a, s]) => window.__store.setSession(a, s), [app, session]);
    return ready(page, app, session);
};
const openRow = (page, app) => page.click(`[data-mapp-row="${app}"]`);
const win = (page) => page.locator('.mapp-mini');
const rect = (page, sel) => page.evaluate((s) => { const r = document.querySelector(s)?.getBoundingClientRect(); return r ? { x: r.x, y: r.y, w: r.width, h: r.height, r: r.right, b: r.bottom } : null; }, sel);
const overlaps = (a, b) => !!a && !!b && a.x < b.r - 0.5 && b.x < a.r - 0.5 && a.y < b.b - 0.5 && b.y < a.b - 0.5;
const inside = async (page, label) => {
    const r = await rect(page, '.mapp-mini');
    const v = page.viewportSize();
    ok(r && r.x >= 0 && r.y >= 0 && r.r <= v.width && r.b <= v.height, `${label}: window inside the screen ${JSON.stringify(r)}`);
    ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `${label}: no sideways scroll`);
};
/** The frame is drawn within the picture box, and the window's own words are not cut off. */
const sits = async (page, label, app = APP) => {
    await sleep(150);
    const pic = await rect(page, '.mapp-mini-picture'), fr = await rect(page, `.mapp-positioned[data-mapp-view="${app}"]`);
    ok(pic && fr && fr.x >= pic.x - 1 && fr.r <= pic.r + 1 && fr.y >= pic.y - 1 && fr.b <= pic.b + 1, `${label}: the frame lies in the picture ${JSON.stringify({ pic, fr })}`);
    const cut = await page.evaluate(() => [...document.querySelectorAll('.mapp-mini button, .mapp-mini-need')].filter(e => !e.classList.contains('mapp-mini-picture') && e.scrollWidth > e.clientWidth + 1).map(e => e.textContent));
    ok(cut.length === 0, `${label}: nothing cut off in the window ${cut}`);
};
const shot = (page, name) => page.screenshot({ path: path.join(out, `${name}.png`) });

const askInside = async (page, label) => {
    const r = await rect(page, '.mapp-mini-ask'), v = page.viewportSize();
    ok(r && r.x >= 0 && r.y >= 0 && r.r <= v.width && r.b <= v.height, `${label}: the choice is on screen ${JSON.stringify(r)}`);
};
const scenes = {};
const scene = (name, fn) => { scenes[name] = fn; };

/** The owner's case: open a table, go to a DM, come back: the same table, the same frame. */
scene('table-dm-back', async () => {
    const { page, context } = await start();
    const a = await enter(page);
    await shot(page, 'table-1-big');
    await page.click('[data-testid="rail-dm"]');
    await win(page).waitFor();
    await sits(page, 'dm'); await inside(page, 'dm');
    ok(!overlaps(await rect(page, '.mapp-mini'), await rect(page, '[data-testid="composer"]')), 'dm: the message box is clear');
    await shot(page, 'table-2-in-a-dm');
    await sleep(62000); // longer than a hidden frame lives
    let b = await T(page);
    ok(b?.boot === a.boot && b.ticks > a.ticks + 300, `the same page runs on (${a.boot}/${a.ticks} → ${b?.boot}/${b?.ticks})`);
    await page.click('[data-testid="rail-a"]');
    await sleep(300);
    b = await T(page);
    ok(b?.boot === a.boot && b.ready === TABLE, 'back: the same frame on the same table');
    ok(await win(page).count() === 0, 'back: no small window');
    await shot(page, 'table-3-back');
    await context.close();
});

/** Every way into the small window, each time the same frame, and every way back. */
scene('ways-in', async () => {
    const { page, context } = await start();
    const a = await enter(page);
    const same = async (label) => { const b = await T(page); ok(b?.boot === a.boot, `${label}: same frame`); };
    const ways = {
        'header-x': () => page.getByRole('button', { name: 'Close Table Flip', exact: true }).click(),
        'row-again': () => openRow(page, APP),
        'other-server': () => page.click('[data-testid="rail-b"]'),
        dm: () => page.click('[data-testid="rail-dm"]'),
        home: () => page.click('[data-testid="rail-home"]'),
        settings: () => page.click('[data-testid="rail-settings"]'),
        'other-app': () => openRow(page, APP2),
    };
    const backs = ['picture', 'button', 'row', 'picture', 'button', 'picture', 'button'];
    let i = 0;
    for (const [name, go] of Object.entries(ways)) {
        await go();
        await win(page).waitFor({ timeout: 4000 }).catch(() => ok(false, `${name}: no small window`));
        await sits(page, name); await inside(page, name);
        const s = await store(page);
        ok(s.small === APP, `${name}: the table is in the small window`);
        ok(await page.evaluate((x) => !window.__store.coversChat('s1') || !!x, name === 'other-app'), `${name}: covers no chat`);
        await same(name);
        await shot(page, `way-${name}`);
        let back = backs[i++];
        if (back === 'row' && await page.locator(`[data-mapp-row="${APP}"]`).count() === 0) back = 'picture';
        if (back === 'picture') await page.locator('.mapp-mini-picture').click();
        else if (back === 'button') await page.locator('.mapp-mini-back').click();
        else await openRow(page, APP);
        if (name === 'settings') await page.evaluate(() => window.__settings(false));
        await sleep(300);
        ok((await store(page)).stage === APP && await win(page).count() === 0, `${name}: back by ${back}`);
        await same(`${name} back`);
    }
    await context.close();
});

/** Nothing typed or clicked reaches the app while it is small; the keyboard works on the window. */
scene('input-keys', async () => {
    const { page, context } = await start();
    await enter(page);
    await page.click('[data-testid="rail-dm"]');
    await win(page).waitFor();
    const before = await T(page);
    const r = await rect(page, '.mapp-mini-picture');
    await page.mouse.move(r.x + r.w / 2, r.y + r.h / 2);
    await page.mouse.down(); await page.mouse.move(100, 100, { steps: 8 }); await page.mouse.up();
    await sleep(300);
    let w = await rect(page, '.mapp-mini');
    ok(w.x < 60 && w.y < 120 && await win(page).count() === 1, `drag: settles in the corner, without opening ${JSON.stringify(w)}`);
    await shot(page, 'drag-top-start');
    await page.locator('.mapp-mini-picture').focus();
    await page.keyboard.press('ArrowRight'); await page.keyboard.press('ArrowDown'); await sleep(350);
    w = await rect(page, '.mapp-mini');
    ok(w.r > 1300 && w.b > 700, `arrows move it ${JSON.stringify(w)}`);
    // the grip
    const g = await rect(page, '.mapp-mini-grip');
    await page.mouse.move(g.x + g.w / 2, g.y + g.h / 2); await page.mouse.down();
    await page.mouse.move(g.x - 300, g.y - 200, { steps: 6 }); await page.mouse.up(); await sleep(350);
    ok(Math.round((await rect(page, '.mapp-mini')).w) === 420, 'resize: 420 at most');
    await sits(page, 'resized'); await inside(page, 'resized');
    await shot(page, 'resized-420');
    await page.locator('.mapp-mini-grip').focus();
    for (let i = 0; i < 15; i++) await page.keyboard.press('ArrowRight');
    await sleep(350);
    ok(Math.round((await rect(page, '.mapp-mini')).w) === 200, 'resize by keyboard: 200 at least');
    await sits(page, '200'); await inside(page, '200');
    await shot(page, 'resized-200');
    const after = await T(page);
    ok(after.clicks === before.clicks && after.keys === before.keys && after.boot === before.boot, 'no click or key reached the app');
    // Tab never lands in the app
    let inApp = false;
    for (let i = 0; i < 40; i++) { await page.keyboard.press('Tab'); inApp ||= await page.evaluate(() => document.activeElement?.tagName === 'IFRAME'); }
    ok(!inApp, 'tab never enters the small app');
    await page.locator('.mapp-mini-picture').focus(); await page.keyboard.press('Enter'); await sleep(300);
    ok((await store(page)).stage === APP && await win(page).count() === 0, 'Enter opens it');
    await context.close();
});

/** Let go, the window floats to its side with the picture on it, and can be caught on the way. */
scene('glide', async () => {
    const { page, context } = await start();
    await enter(page);
    await page.click('[data-testid="rail-dm"]');
    await win(page).waitFor();
    await sleep(300);
    const sample = () => page.evaluate((app) => new Promise((done) => {
        const all = [], t0 = performance.now();
        const tick = () => {
            const w = document.querySelector('.mapp-mini').getBoundingClientRect();
            const p = document.querySelector('.mapp-mini-picture').getBoundingClientRect();
            const f = document.querySelector(`.mapp-positioned[data-mapp-view="${app}"]`).getBoundingClientRect();
            all.push({ x: w.x, y: w.y, off: Math.hypot(f.x + f.width / 2 - p.x - p.width / 2, f.y + f.height / 2 - p.y - p.height / 2) });
            if (performance.now() - t0 < 700) requestAnimationFrame(tick); else done(all);
        };
        requestAnimationFrame(tick);
    }), APP);
    const drag = async (x, y) => {
        const r = await rect(page, '.mapp-mini-bar');
        await page.mouse.move(r.x + 60, r.y + r.h / 2); await page.mouse.down();
        await page.mouse.move(x, y, { steps: 10 });
        await sleep(100);
    };
    await drag(400, 250);
    const held = await rect(page, '.mapp-mini');
    const run = sample();
    await page.mouse.up();
    const way = await run;
    const end = way[way.length - 1];
    const steps = new Set(way.map(p => `${Math.round(p.x)},${Math.round(p.y)}`)).size;
    ok(steps > 8 && Math.hypot(end.x - held.x, end.y - held.y) > 100, `it floats there (${steps} places, ${JSON.stringify({ held, end })})`);
    ok(way.every(p => p.off < 2), `the picture floats with the window (at most ${Math.max(...way.map(p => p.off)).toFixed(1)} px apart)`);
    console.log('  glide places', steps, 'picture trails at most', Math.max(...way.map(p => p.off)).toFixed(1), 'px');
    ok(await win(page).evaluate(e => !e.hasAttribute('data-gliding')), 'the float ends');
    // caught on the way: it stays under the pointer
    await drag(900, 300);
    await page.mouse.up();
    await sleep(120);
    const mid = await rect(page, '.mapp-mini-bar');
    await page.mouse.move(mid.x + 60, mid.y + mid.h / 2); await page.mouse.down();
    await page.mouse.move(mid.x + 60, mid.y + mid.h / 2 + 40, { steps: 4 });
    await sleep(100);
    const now = await rect(page, '.mapp-mini-bar');
    ok(mid.x + 60 >= now.x && mid.x + 60 <= now.r && mid.y + mid.h / 2 + 40 >= now.y - 2 && mid.y + mid.h / 2 + 40 <= now.b + 2,
        `caught mid-way, it stays under the pointer ${JSON.stringify({ mid, now })}`);
    await page.mouse.up();
    await sleep(600);
    await sits(page, 'after the catch'); await inside(page, 'after the catch');
    await context.close();
    const calm = await start('', { reduced: true });
    await enter(calm.page);
    await calm.page.click('[data-testid="rail-dm"]');
    await win(calm.page).waitFor();
    await win(calm.page).locator('.mapp-mini-picture').focus();
    await calm.page.keyboard.press('ArrowUp');
    ok(await win(calm.page).evaluate(e => getComputedStyle(e).transitionDuration === '0s'), 'reduced motion: no float');
    await calm.context.close();
});

/** The X: each choice, as the one who runs the room and as a guest, alone and with others. */
scene('choices', async () => {
    const cases = [
        { id: 'owner-alone', q: '', buttons: ['Close', 'Keep'], press: 'Close', call: 'end Table Flip' },
        { id: 'owner-others', q: 'members=3', buttons: ['Leave', 'Close for everybody', 'Keep'], press: 'Leave', call: 'leave Table Flip' },
        { id: 'owner-others-end', q: 'members=3', buttons: ['Leave', 'Close for everybody', 'Keep'], press: 'Close for everybody', call: 'end Table Flip' },
        { id: 'guest', q: 'owner=0&members=2', buttons: ['Leave', 'Keep'], press: 'Leave', call: 'leave Table Flip' },
    ];
    for (const c of cases) {
        const { page, context } = await start(c.q);
        const a = await enter(page);
        await openRow(page, APP);
        await win(page).waitFor();
        await page.click('.mapp-mini-x');
        const ask = page.locator('.mapp-mini-ask');
        await ask.locator('button').first().waitFor();
        const names = await ask.locator('button').allTextContents();
        ok(JSON.stringify(names) === JSON.stringify(c.buttons), `${c.id}: offers ${names}`);
        ok(await page.evaluate(() => document.activeElement?.textContent === 'Keep'), `${c.id}: Keep has the keyboard`);
        await askInside(page, c.id);
        ok(!overlaps(await rect(page, '.mapp-mini-ask'), await rect(page, '.mapp-mini-picture')), `${c.id}: the choice does not cover the picture`);
        await shot(page, `choice-${c.id}`);
        await page.keyboard.press('Escape'); await sleep(150);
        ok(await ask.count() === 0 && (await T(page))?.boot === a.boot, `${c.id}: Escape keeps everything`);
        await page.click('.mapp-mini-x'); await ask.getByRole('button', { name: 'Keep', exact: true }).click();
        ok(await ask.count() === 0 && await win(page).count() === 1, `${c.id}: Keep`);
        await page.click('.mapp-mini-x');
        await page.evaluate(() => { window.__server.fail = true; });
        await ask.getByRole('button', { name: c.press, exact: true }).click();
        await sleep(100);
        ok(await ask.getByText('One moment…').count() === 1, `${c.id}: looks busy`);
        await ask.locator('[role="alert"]').waitFor({ timeout: 4000 }).catch(() => ok(false, `${c.id}: no failure message`));
        ok(await win(page).count() === 1, `${c.id}: stays after a failure`);
        await shot(page, `choice-${c.id}-failed`);
        await page.evaluate(() => { window.__server.fail = false; });
        await ask.getByRole('button', { name: c.press, exact: true }).click();
        await sleep(900);
        const s = await store(page), calls = await page.evaluate(() => window.__server.calls);
        ok(JSON.stringify(calls) === JSON.stringify([c.call]), `${c.id}: the server was told ${calls}`);
        ok(await win(page).count() === 0 && s.views.length === 0 && !s.float && await page.locator('iframe').count() === 0, `${c.id}: nothing left ${JSON.stringify(s)}`);
        ok(!(await page.textContent('body')).includes('no longer in'), `${c.id}: no "you are no longer in" notice`);
        await context.close();
    }
});

/** Lobby: the X closes as ever, and no window follows. */
scene('lobby', async () => {
    const { page, context } = await start();
    await ready(page);
    await page.click('[data-testid="rail-dm"]'); await sleep(300);
    ok(await win(page).count() === 0, 'lobby: no window elsewhere');
    await page.click('[data-testid="rail-a"]'); await ready(page);
    await openRow(page, APP); await sleep(300);
    ok(await win(page).count() === 0 && (await store(page)).views.length === 0, 'lobby: closing closes');
    await context.close();
});

/** Two rooms: which one to keep. */
scene('keep-one', async () => {
    for (const [press, stays] of [['Leave Table Flip and keep Watch Party', APP2], ['Leave Watch Party and keep Table Flip', APP]]) {
        const { page, context } = await start();
        const a = await enter(page);
        await openRow(page, APP2);
        const b = await enter(page, APP2, PARTY);
        await win(page).waitFor();
        ok((await store(page)).small === APP, 'two apps: the first floats while the second is open');
        if (stays === APP2) await shot(page, 'two-apps-one-floating');
        await openRow(page, APP2);
        const dialog = page.getByRole('dialog', { name: 'Which one do you want to keep?' });
        await dialog.waitFor({ timeout: 4000 });
        await sleep(400);
        await shot(page, `keep-one-${stays === APP2 ? 'party' : 'table'}`);
        if (stays === APP2) {
            // The last button of a dialog keeps its whole edge, and both answers weigh the same (owner, 2026-12-24).
            const cut = await dialog.locator('.dlg-body').evaluate(b => { const r = b.getBoundingClientRect(), l = b.querySelector('.mapp-keep').getBoundingClientRect(); return r.bottom - l.bottom; });
            ok(cut >= 4 && await dialog.locator('.dlg-body').evaluate(b => b.scrollHeight <= b.clientHeight), `keep one: room under the last answer (${cut})`);
            const names = dialog.locator('.mapp-keep-name'), was = await names.first().textContent();
            await names.first().evaluate(n => { n.textContent = 'The Extraordinarily Long Saturday Evening Tournament Of Champions'; });
            for (const [width, height] of [[1000, 720], [1920, 1080], [1366, 768]]) {
                await page.setViewportSize({ width, height }); await sleep(150);
                const bad = await dialog.evaluate(d => { const c = d.getBoundingClientRect(); return [...d.querySelectorAll('button, .mapp-keep-do')].filter(b => { const r = b.getBoundingClientRect(); return r.left < c.left || r.right > c.right || r.bottom > c.bottom || b.scrollWidth > b.clientWidth + 1; }).length + (c.top < 0 || c.bottom > innerHeight ? 1 : 0); });
                ok(bad === 0, `keep one: fits at ${width}x${height} with a long name (${bad})`);
            }
            await shot(page, 'keep-one-long-name');
            await names.first().evaluate((n, t) => { n.textContent = t; }, was);
            await dialog.locator('.mapp-keep-row').first().hover();
            await page.evaluate(() => { document.documentElement.dataset.theme = 'light'; }); await sleep(300);
            await shot(page, 'keep-one-light');
            await page.evaluate(() => { delete document.documentElement.dataset.theme; });
        }
        if (stays === APP2) {
            await dialog.getByRole('button', { name: 'Go back to Watch Party' }).click(); await sleep(400);
            ok((await store(page)).stage === APP2 && (await T(page, APP2))?.boot === b.boot, 'two apps: going back answers it');
            await openRow(page, APP2); await dialog.waitFor();
        }
        await dialog.getByRole('button', { name: press }).click();
        await sleep(1200);
        const s = await store(page);
        ok(s.small === stays && s.views.length === 1 && await dialog.count() === 0, `two apps: ${press} ${JSON.stringify(s)}`);
        ok((await T(page, stays))?.boot === (stays === APP ? a.boot : b.boot), 'two apps: the kept one was not reloaded');
        await context.close();
    }
});

/** The video goes on in the small window: the host's own player, big enough, uncovered, never loaded again. */
scene('video', async () => {
    for (const size of [{ width: 1000, height: 720 }, { width: 1920, height: 1080 }]) {
        const { page, context } = await start('', size);
        await ready(page);
        await openRow(page, APP2);
        const a = await enter(page, APP2, PARTY);
        await page.getByRole('button', { name: 'Play videos' }).click();
        const player = async () => (await (await page.$('iframe.cl-media-slot__player'))?.contentFrame())?.evaluate(() => ({ boot: window.__p.boot, s: window.__p.s, clicks: window.__p.clicks }));
        await sleep(1500);
        const p1 = await player();
        await shot(page, `video-1-big-${size.width}`);
        await page.click('[data-testid="rail-dm"]');
        await win(page).waitFor(); await sleep(900);
        const pl = await rect(page, 'iframe.cl-media-slot__player');
        ok(pl && pl.w >= 356 && pl.h >= 200, `video ${size.width}: player ${pl?.w}x${pl?.h}`);
        const covered = await page.evaluate(() => {
            const el = document.querySelector('iframe.cl-media-slot__player'), r = el.getBoundingClientRect();
            const bad = [];
            for (const fx of [0.02, 0.25, 0.5, 0.75, 0.98]) for (const fy of [0.02, 0.5, 0.98]) { const hit = document.elementFromPoint(r.x + r.width * fx, r.y + r.height * fy); if (hit !== el) bad.push(`${fx},${fy}:${hit?.className}`); }
            return bad;
        });
        ok(covered.length === 0, `video ${size.width}: nothing covers the player ${covered}`);
        await inside(page, `video ${size.width}`);
        ok(!overlaps(await rect(page, '.mapp-mini'), await rect(page, '[data-testid="composer"]')), `video ${size.width}: message box clear`);
        await shot(page, `video-2-small-${size.width}`);
        const p2 = await player();
        ok(p2?.boot === p1?.boot && p2.s > p1.s, `video ${size.width}: same player, further on (${p1?.s} → ${p2?.s})`);
        ok((await T(page, APP2))?.boot === a.boot, `video ${size.width}: same app frame`);
        await page.click('.mapp-mini-x'); await page.locator('.mapp-mini-ask button').first().waitFor();
        ok((await page.locator('.mapp-mini-ask strong').textContent()) === 'Close this party?', 'video: calls it a party');
        ok(!overlaps(await rect(page, '.mapp-mini-ask'), await rect(page, 'iframe.cl-media-slot__player')), 'video: the choice is beside the player');
        await shot(page, `video-3-choice-${size.width}`);
        await page.keyboard.press('Escape');
        await page.locator('.mapp-mini-back').click(); await sleep(700);
        const p3 = await player();
        ok(p3?.boot === p1?.boot && (await T(page, APP2))?.boot === a.boot, `video ${size.width}: back, same player and frame`);
        ok((await rect(page, 'iframe.cl-media-slot__player')).w > 360, `video ${size.width}: big again`);
        await shot(page, `video-4-back-${size.width}`);
        await context.close();
    }
});

/** A turn arrives while small: label, ring, a few pulses, said once. */
scene('turn', async () => {
    for (const reduced of [false, true]) {
        const { page, context } = await start('', { reduced });
        await enter(page);
        await page.click('[data-testid="rail-dm"]');
        await win(page).waitFor(); await sleep(300);
        const mini = (need) => page.evaluate(([a, t, n]) => window.__store.setMini(a, t, { on: true, need: n ?? undefined }), [APP, TABLE, need]);
        await mini(null);
        await mini('turn');
        const tag = reduced ? 'reduced' : 'pulse';
        for (let i = 0; i < 6; i++) { await sleep(i ? 330 : 60); const r = await rect(page, '.mapp-mini'); await page.screenshot({ path: path.join(out, `${tag}-${i}.png`), clip: { x: r.x - 14, y: r.y - 14, width: r.w + 26, height: r.h + 26 } }); }
        ok((await page.locator('.mapp-mini-need').textContent()) === 'Your turn', `${tag}: says Your turn`);
        ok((await page.locator('.mapp-mini-said').textContent()) === 'Your turn in Table Flip', `${tag}: announced: ${await page.locator('.mapp-mini-said').textContent()}`);
        const anim = await page.evaluate(() => [...document.querySelectorAll('.mapp-mini-ring')].map(e => { const c = getComputedStyle(e); return `${c.animationName} ${c.animationDuration} x${c.animationIterationCount}`; }));
        ok(reduced ? anim.every(a => a.startsWith('none')) : anim.some(a => a.includes('x4')), `${tag}: ${anim}`);
        await sits(page, tag);
        if (!reduced) {
            await sleep(20500);
            ok(await page.locator('.mapp-mini-ring--again').count() === 1, 'a second calm pulse after 20 s');
        }
        await mini('ready'); ok((await page.locator('.mapp-mini-need').textContent()) === 'Ready to start', 'ready label');
        await mini('again'); ok((await page.locator('.mapp-mini-need').textContent()) === 'Wants to play again', 'again label');
        await sits(page, 'again'); await shot(page, `need-again-${tag}`);
        await context.close();
    }
});

/** The room closes while small: the lobby, said once, and the window goes. */
scene('closed-while-small', async () => {
    for (const how of ['away', 'x']) {
        const { page, context } = await start();
        await enter(page);
        if (how === 'away') await page.click('[data-testid="rail-dm"]'); else await openRow(page, APP);
        await win(page).waitFor(); await sleep(400);
        await page.evaluate((s) => { window.__server.over = true; window.__ws('miniapp:room', { session_id: s, install_id: 'a0000000-0000-4000-8000-00000000000b', ended: true }); }, TABLE);
        await sleep(1000);
        ok(await win(page).count() === 1, `${how}: the window stays a moment`);
        const said = await page.evaluate(() => [...document.querySelectorAll('[data-mini-avoid] > *')].map(e => e.textContent));
        ok(said.length === 1, `${how}: said once ${JSON.stringify(said)}`);
        await sleep(4200);
        const s = await store(page);
        ok(await win(page).count() === 0, `${how}: then goes`);
        ok(how === 'x' ? s.views.length === 0 : true, `${how}: nothing left ${JSON.stringify(s)}`);
        if (how === 'away') { await page.click('[data-testid="rail-a"]'); const t = await ready(page); ok(t.ready === APP, 'back in the lobby'); }
        await context.close();
    }
});

/** Full screen before leaving, a call, a menu, a shrinking window. */
scene('around', async () => {
    const { page, context } = await start('', { width: 1920, height: 1080 });
    const a = await enter(page);
    await page.evaluate((x) => window.__store.setFullscreen(x), APP); await sleep(300);
    await page.evaluate(() => window.__tab('dm'));
    await win(page).waitFor(); await sits(page, 'from full screen'); await shot(page, 'from-full-screen');
    ok((await rect(page, '.mapp-mini')).w < 300, 'from full screen: small');
    await page.evaluate(() => window.__call(true)); await sleep(600);
    ok(!overlaps(await rect(page, '.mapp-mini'), await rect(page, '[data-testid="call-controls"]')), 'call: controls clear');
    ok(!overlaps(await rect(page, '.mapp-mini'), await rect(page, '[data-testid="composer"]')), 'call: message box clear');
    await shot(page, 'during-a-call-1920');
    for (const [w, h] of [[1366, 768], [1000, 720]]) {
        await page.setViewportSize({ width: w, height: h }); await sleep(700);
        await inside(page, `${w}x${h}`); await sits(page, `${w}x${h}`);
        for (const sel of ['[data-testid="composer"]', '[data-testid="send"]', '[data-testid="call-controls"]']) ok(!overlaps(await rect(page, '.mapp-mini'), await rect(page, sel)), `${w}x${h}: clear of ${sel}`);
        await shot(page, `during-a-call-${w}`);
    }
    await page.evaluate(() => { window.__call(false); window.__menu(true); }); await sleep(700);
    const under = await page.evaluate(() => { const m = document.querySelector('[data-testid="menu"]').getBoundingClientRect(), w = document.querySelector('.mapp-mini'); const r = w.getBoundingClientRect(); const meets = r.right > m.left && r.left < m.right && r.bottom > m.top && r.top < m.bottom; return { meets, shown: getComputedStyle(w).visibility !== 'hidden' && getComputedStyle(w).opacity !== '0' }; });
    ok(!under.meets || !under.shown, `menu: stands behind ${JSON.stringify(under)}`);
    await shot(page, 'menu-over-it');
    await page.evaluate(() => window.__menu(false)); await sleep(500);
    await page.evaluate(() => window.__tab('a')); await sleep(400);
    ok(await page.evaluate(() => !!window.__store.get().fullscreen) && (await T(page))?.boot === a.boot, 'back: full screen again, same frame');
    await context.close();
});

/** Themes, right to left, HiDPI, another developer's app. */
scene('looks', async () => {
    for (const theme of ['dark', 'light', 'midnight', 'hc-dark', 'hc-light']) {
        for (const extra of ['', '&rtl=1']) {
            if (extra && !['dark', 'light'].includes(theme)) continue;
            const { page, context } = await start(`theme=${theme}${extra}`, { width: 1000, height: 720, dsf: 1.5 });
            await enter(page);
            await page.evaluate(() => window.__tab('dm'));
            await win(page).waitFor(); await sleep(300);
            await page.evaluate(([a, t]) => window.__store.setMini(a, t, { on: true, need: 'turn' }), [APP, TABLE]);
            await sleep(4400);
            await sits(page, theme + extra); await inside(page, theme + extra);
            ok(!overlaps(await rect(page, '.mapp-mini'), await rect(page, '[data-testid="composer"]')), `${theme}${extra}: message box clear`);
            await shot(page, `look-${theme}${extra ? '-rtl' : ''}`);
            await page.click('.mapp-mini-x'); await page.locator('.mapp-mini-ask button').first().waitFor();
            await askInside(page, theme + extra);
            await shot(page, `look-${theme}${extra ? '-rtl' : ''}-choice`);
            await context.close();
        }
    }
    const { page, context } = await start('trust=reviewed');
    await enter(page);
    await page.click('[data-testid="rail-dm"]'); await sleep(500);
    ok(await win(page).count() === 0, "another developer's app does not float");
    await context.close();
});

for (const [name, fn] of Object.entries(scenes)) {
    if (only.length && !only.includes(name)) continue;
    console.log(name);
    try { await fn(); } catch (e) { fails++; console.log('  FAIL', name, e.message.split('\n').slice(0, 4).join(' | ')); for (const c of browser.contexts()) await c.close(); }
}
await browser.close();
console.log(`${checks} checks, ${fails} failed`);
process.exit(fails ? 1 : 0);
