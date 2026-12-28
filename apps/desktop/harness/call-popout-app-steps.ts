/* eslint-disable -- harness, not shipped */
// The steps for the whole call in the app's frame (call-popout-app-main.tsx), driven with a real mouse where a member would click.
import { screen, type BrowserWindow, type WebContents } from 'electron';

interface Kit {
    main: BrowserWindow; host: { window(): BrowserWindow | null }; M: <T>(c: string) => Promise<T>; K: <T>(c: string) => Promise<T>; P: <T>(c: string) => Promise<T>; x: (...a: string[]) => string;
    out: Record<string, unknown>; run: (n: string, f: () => Promise<unknown>) => Promise<unknown>; until: (f: () => boolean | Promise<boolean>, ms?: number) => Promise<boolean>; wait: (ms: number) => Promise<void>;
    shot: (wc: WebContents, name: string) => Promise<void>; outside: (wc: WebContents) => Promise<unknown>; kidVideos: () => Promise<any[]>;
}

export async function appSteps({ main, host, M, K, P, x, run, until, wait, shot, outside, kidVideos }: Kit) {
    const any = <T = any>(c: string) => M<T>(c);
    const appVideos = () => any<any[]>(`[...document.querySelectorAll('video')].filter((v) => v.getBoundingClientRect().width).map((v) => ({ box: Math.round(v.getBoundingClientRect().width), frames: v.getVideoPlaybackQuality().totalVideoFrames }))`);
    const snap = () => any('A.snap()');
    const press = async (w: BrowserWindow, run: <T>(c: string) => Promise<T>, find: string, button = '1') => {
        const r = await run<{ x: number; y: number; on: string } | null>(`(() => { const e = ${find}; if (!e) return null; const b = e.getBoundingClientRect(), x = b.left + b.width / 2, y = b.top + b.height / 2; const hit = document.elementFromPoint(x, y); return { x, y, on: e === hit || e.contains(hit) || (e.tagName === 'VIDEO' && hit?.parentElement.contains(e)) ? '' : (hit?.className ?? 'nothing').toString().slice(0, 60) }; })()`);
        if (!r) throw new Error(`not found: ${find.slice(0, 80)}`);
        if (r.on !== '') throw new Error(`covered by ${r.on}: ${find.slice(0, 80)}`);
        const b = w.getContentBounds(), f = screen.getPrimaryDisplay().scaleFactor, px = String(Math.round((b.x + r.x) * f)), py = String(Math.round((b.y + r.y) * f)); x('mousemove', String(+px - 3), py); await wait(60); x('mousemove', px, py); await wait(120); x('click', button); await wait(350);
    };
    const inApp = async (find: string, button?: string) => {
        // The call window opens over the app on a machine with one display; here it steps aside, or it would take the click.
        const p = host.window(), a = main.getBounds(); if (p && p.getBounds().x < a.x + a.width) { p.setPosition(a.x + a.width + 4, 0); await wait(300); }
        return press(main, M, find, button);
    };
    const inPop = (find: string, button?: string) => press(host.window()!, K, find, button);
    const BUTTON = `document.querySelector('#call-controlbar-root [data-testid="call-popout"]')`;
    const named = (re: string, root = 'document') => `[...${root}.querySelectorAll('button, [role=menuitem]')].find((b) => ${re}.test(b.getAttribute('aria-label') || b.title || b.textContent))`;
    const openIt = async () => { await inApp(BUTTON); await until(async () => (await snap()).phase === 'open', 10_000); await until(async () => (await kidVideos()).filter((v) => v.frames > 5).length >= 3, 15_000); };
    const count = async () => { const l = await any<any[]>('inbound()'); return { video: l.filter((r) => r.kind === 'video').length, audio: l.filter((r) => r.kind === 'audio').length, connections: await any('pcs.length'), sockets: await any('sockets') }; };

    for (const p of ['elena', 'kenji', 'mira', 'sam']) await P(`voice_${p}(false).then(() => 0)`);
    main.setPosition(0, 0); main.setContentSize(1366, 768); main.focus();
    await run('joined', async () => {
        const ok = await until(async () => (await appVideos()).filter((v) => v.frames > 5).length >= 3, 40_000); await wait(1_000); await shot(main.webContents, 'app-call-in-panel');
        return { ok, videos: await appVideos(), ...(await count()), sound: await any('sound()'), popoutButton: await any(`!!${BUTTON}`), e2ee: await any(`window.errors ?? []`), failed: await any('window.failed ?? null') };
    });
    await run('sizes', async () => {
        const r: Record<string, unknown> = {};
        /** The controls' top row: ping, noise switch, pop-out, Leave, none on another. */
        const row = () => any(`(() => { const s = document.querySelector('#call-controlbar-root .cl-console-status'); const es = [...s.children, [...document.querySelectorAll('#call-controlbar-root .cl-console-inner > button')].at(-1)].map((e) => e.getBoundingClientRect()); return { panel: Math.round(document.querySelector('.app-pane4').getBoundingClientRect().width), gaps: es.slice(1).map((b, i) => Math.round((b.left - es[i].right) * 10) / 10) }; })()`);
        for (const [n, w, h] of [['min', 1000, 720], ['laptop', 1366, 768], ['large', 1920, 1040]] as const) { main.setContentSize(w, h); await wait(900); r[n] = { ...(await row()), ...(await outside(main.webContents) as object) }; await shot(main.webContents, `app-docked-${n}`); }
        main.setContentSize(1366, 768); await wait(500); return r;
    });
    await run('popOut', async () => {
        const before = await count(), sound = await any('sound()'); const t = Date.now(); await openIt(); const ms = Date.now() - t; await wait(1_500);
        host.window()!.setContentSize(1280, 760); await wait(900);
        await shot(host.window()!.webContents, 'popout-grid'); await shot(main.webContents, 'app-while-popped-out');
        return { ms, before, after: await count(), sound: [sound, await any('sound()'), await K('[...document.querySelectorAll("audio")].length')], popVideos: (await kidVideos()).length, popMuted: await K('[...document.querySelectorAll("video")].every((v) => v.muted)'), appVideos: (await appVideos()).length,
            note: await any(`document.querySelector('.cl-popnote')?.innerText.replace(/\\s+/g, ' ')`), people: await any(`document.querySelector('.app-pane4').innerText.replace(/\\s+/g, ' ').slice(0, 400)`), pressed: await any(`${BUTTON}.getAttribute('aria-pressed')`), title: host.window()!.getTitle(), name: await K(`document.querySelector('.cl-popbar-name').textContent`) };
    });
    /** Every tile of the grid: how many sizes there are, how the rows are filled, and how far each row is from the middle. */
    const tiles = (W: (js: string) => Promise<any> = K) => W(`(() => { const g = document.querySelector('[data-call-grid]'); if (!g) return null; const all = [...g.children].map((e) => e.getBoundingClientRect()), rows = {}; for (const b of all) (rows[Math.round(b.top)] ??= []).push(b);
        return { sizes: [...new Set(all.map((b) => Math.round(b.width) + 'x' + Math.round(b.height)))], rows: Object.values(rows).map((r) => r.length), people: [...g.children].filter((e) => !e.querySelector('video')).map((e) => { const n = [...e.querySelectorAll('span')].find((s) => s.textContent.trim() && getComputedStyle(s).pointerEvents === 'none'); return getComputedStyle(e).backgroundColor + ' name ' + (n && getComputedStyle(n).color); }), offCenter: Object.values(rows).map((r) => Math.round(Math.abs((r[0].left + r.at(-1).right) / 2 - innerWidth / 2))) }; })()`);
    await run('sizesOut', async () => {
        const r: Record<string, unknown> = {};
        for (const [n, w, h] of [['min', 1000, 720], ['laptop', 1366, 768], ['large', 1920, 1040]] as const) { main.setContentSize(w, h); await wait(900); r[n] = await outside(main.webContents); await shot(main.webContents, `app-out-${n}`); }
        main.setContentSize(1366, 768); await wait(500);
        const p = host.window()!; for (const [n, w, h] of [['min', 1000, 720], ['laptop', 1366, 768], ['large', 1920, 1040]] as const) { p.setPosition(1920, 0); p.setContentSize(w, h); await wait(900); r[`window ${n}`] = await outside(p.webContents); await shot(p.webContents, `popout-grid-${n}`); r[`tiles ${n}`] = await tiles(); }
        p.setContentSize(400, 260); await wait(900); r['window smallest'] = await outside(p.webContents); r['tiles smallest'] = await tiles(); await shot(p.webContents, 'popout-grid-smallest');
        p.setContentSize(1280, 760); await wait(500); return r;
    });
    // The large video asks for a larger picture; `ms` until the 1280 wide one is on screen. Both windows, to compare.
    const sharp = async (W: (js: string) => Promise<any>) => {
        const at = Date.now(), widest = () => W(`Math.max(0, ...[...document.querySelectorAll('#call-fullscreen-root video')].filter((v) => v.getBoundingClientRect().width > 600).map((v) => v.videoWidth))`);
        const ok = await until(async () => (await widest()) >= 1280, 45_000); return { ok, ms: Date.now() - at, width: await widest(), asked: Object.values(await any('asked')), sent: await P('sent()'), log: await any('[Math.round(performance.now()), ...askedLog.slice(-14)]'), inbound: ok ? undefined : await any('inbound()') };
    };
    await run('focusThere', async () => {
        await K(`document.querySelectorAll('#call-fullscreen-root video')[1].click()`); await wait(300); const sharpness = await sharp(K); const boxes = (await kidVideos()).map((v) => v.box); await shot(host.window()!.webContents, 'popout-focus');
        const app = await any('A.focus()'); host.window()!.focus(); x('key', 'Escape'); await wait(700); return { sharpness, boxes, app, appVideos: (await appVideos()).length, after: (await kidVideos()).map((v) => v.box) };
    });
    await run('controlsThere', async () => {
        const mic = named('/mute/i', `document.getElementById('call-fullscreen-controls-root')`), appMic = named('/^(un)?mute/i', `document.getElementById('call-controlbar-root')`); const lab = async () => [await K(`${mic}?.getAttribute('aria-label') || ${mic}?.title`), await any(`${appMic}?.getAttribute('aria-label') || ${appMic}?.title`)];
        const a = await lab(); await inPop(mic); await wait(2_500); const b = await lab(); await inPop(mic); await wait(1_000); const c = await lab();
        // The noise switch opens its choices in the window it was clicked in, and Escape closes only them.
        await inPop(`document.querySelector('#call-fullscreen-controls-root [data-testid="call-ns-switch"]')`); await wait(400); const has = `!!document.querySelector('[data-testid="call-ns-panel"]')`;
        const noise = { inPop: await K(has), inApp: await any(has), box: await K(`(() => { const b = document.querySelector('[data-testid="call-ns-panel"]')?.getBoundingClientRect(); return b && [b.left, b.top, innerWidth - b.right, innerHeight - b.bottom].map(Math.round); })()`), closed: false }; await shot(host.window()!.webContents, 'popout-noise-switch');
        x('key', 'Escape'); await wait(300); noise.closed = !(await K(has)) && !!host.window();
        main.focus(); await wait(200); host.window()!.focus(); await wait(200);
        await inPop(named('/share screen/i', `document.getElementById('call-fullscreen-controls-root')`)); await wait(1_200);
        const picker = { inApp: await any(`!!document.querySelector('[role=dialog]')`), inPop: await K(`!!document.querySelector('[role=dialog]')`), appInFront: main.isFocused() }; await shot(main.webContents, 'app-share-picker'); x('key', 'Escape'); await wait(500);
        return { before: a, unmuted: b, noise, mutedAgain: c, picker, closed: await any(`!document.querySelector('[role=dialog]')`) };
    });
    // The two questions of the call, for somebody who only looks at the call window. One answer closes both.
    await run('questions', async () => {
        const p = host.window()!, asked = async (find: string) => [await any(`document.querySelectorAll('${find}').length`), await K(`document.querySelectorAll('${find}').length`)];
        const r: Record<string, unknown> = {}, DRAW = '.annot-req-row', ALONE = '[role=alertdialog]'; p.setPosition(1920, 0); main.focus(); await wait(400);
        for (const [n, w, h] of [['', 1280, 760], ['-smallest', 400, 260]] as const) {
            p.setContentSize(w, h); await wait(700); main.focus(); await wait(200);
            await any(`wantsToDraw('kenji')`); await wait(500); const drawing = { shown: await asked(DRAW), outside: await outside(p.webContents), appStaysInFront: main.isFocused() }; await shot(p.webContents, `popout-draw-request${n}`); if (!n) await shot(main.webContents, 'app-draw-request');
            await inPop(named('/^\\s*allow/i', `document.querySelector('${DRAW}')`)); r[`draw${n}`] = { ...drawing, after: await asked(DRAW), mayDraw: await any('mayDraw()') };
            main.focus(); await wait(200); await any('alone(); 0'); await wait(600); const alone = { shown: await asked(ALONE), outside: await outside(p.webContents), appStaysInFront: main.isFocused() }; await shot(p.webContents, `popout-alone${n}`); if (!n) await shot(main.webContents, 'app-alone');
            await inPop(named('/stay in call/i', `document.querySelector('${ALONE}')`)); r[`alone${n}`] = { ...alone, after: await asked(ALONE), still: (await snap()).face };
            await any(`mayDraw().length && (window.forgetDraw?.(), 0)`);
        }
        // The other way round, answered in the app; and Escape in the call window.
        await any('alone(); 0'); await wait(500); await inApp(named('/stay in call/i', `document.querySelector('${ALONE}')`)); r.answeredInApp = await asked(ALONE);
        await any('alone(); 0'); await wait(500); p.focus(); await wait(200); x('key', 'Escape'); await wait(400); r.escape = await asked(ALONE);
        p.setPosition(1920, 0); p.setContentSize(1280, 760); await wait(400); return r;
    });
    // What the page of the app knows about being seen. (The reason why a message is only marked as read with the app in front.)
    await run('seen', async () => {
        const p = host.window()!, says = () => any(`document.visibilityState + ' focus:' + document.hasFocus()`), r: Record<string, unknown> = {};
        p.setPosition(1920, 0); p.focus(); await wait(500); r.besideIt = await says(); p.setBounds(main.getBounds()); await wait(1_200); r.covered = await says();
        main.minimize(); await wait(1_200); r.minimized = [main.isMinimized(), await says()]; main.restore(); await wait(700); p.setPosition(1920, 0); p.setContentSize(1280, 760); main.focus(); await wait(400); return r;
    });
    await run('typing', async () => { main.focus(); await inApp(`document.getElementById('composer')`); x('type', 'still here'); await wait(300); return { typed: await any(`document.getElementById('composer').value`), pop: (await snap()).phase }; });
    await run('locked', async () => {
        await any('A.lock(true); 0'); await wait(500); const r = await K(`({ videos: document.querySelectorAll('video').length, text: document.body.innerText.replace(/\\s+/g, ' ').trim() })`); await any('A.lock(false); 0'); return { locked: r, back: await until(async () => (await kidVideos()).filter((v) => v.frames > 5).length >= 3, 10_000) };
    });
    await run('closedByMember', async () => {
        const t = Date.now(); host.window()!.close(); const ok = await until(async () => (await appVideos()).filter((v) => v.frames > 2).length >= 3, 15_000); const ms = Date.now() - t;
        return { ok, ms, ...(await count()), note: await any(`!!document.querySelector('.cl-popnote')`), snap: await snap(), sound: await any('sound()') };
    });
    await run('fromAVideosMenu', async () => {
        await inApp(`document.querySelectorAll('.app-pane4 video')[1]`, '3'); await wait(400); await shot(main.webContents, 'app-video-menu'); const row = named('/^pop out$/i', `document.querySelector('[role=menu]')`); const text = await any(`document.querySelector('[role=menu]')?.innerText.replace(/\\s+/g, ' ')`);
        await inApp(row); await until(async () => (await snap()).phase === 'open', 10_000); await until(async () => (await kidVideos()).some((v) => v.frames > 5), 15_000); await wait(800); const boxes = (await kidVideos()).map((v) => v.box); await shot(host.window()!.webContents, 'popout-from-menu');
        await inPop(named('/put the call back/i')).catch(() => 0); await wait(800); return { text, boxes, back: !host.window(), appVideos: (await appVideos()).length };
    });
    // The layout the owner approved: a full-screen app, the call at the top of the panel beside it, the app's chat below.
    await run('beside', async () => {
        const look = () => any(`({ tiles: [...document.querySelectorAll('#call-video-root video, #call-sidebar-root video')].map((v) => Math.round(v.getBoundingClientRect().width)), people: document.querySelector('.app-pane4 aside').getAttribute('data-call-people'),
            faces: document.querySelectorAll('.cl-peopleline-person').length, note: document.querySelector('.cl-popnote')?.innerText.replace(/\\s+/g, ' ') ?? null, noteUnderPanel: document.querySelector('.cl-popnote')?.parentElement.id ?? null, float: A.float() })`);
        await any('A.beside(true); 0'); await wait(1_200); const before = await look(); await shot(main.webContents, 'beside-app-in-panel');
        await openIt(); await wait(1_200); const out = await look(); await shot(main.webContents, 'beside-app-popped-out'); const bad = await outside(main.webContents);
        const sizes: Record<string, unknown> = {}; for (const [n, w, h] of [['min', 1000, 720], ['large', 1920, 1040]] as const) { main.setContentSize(w, h); await wait(900); sizes[n] = { ...(await look()), ...(await outside(main.webContents) as object) }; await shot(main.webContents, `beside-app-popped-out-${n}`); } main.setContentSize(1366, 768); await wait(500);
        await inApp(named('/bring back/i', `document.querySelector('.cl-popnote')`)); await until(async () => (await appVideos()).filter((v) => v.frames > 2).length >= 3, 15_000); await wait(700); const after = await look(); await shot(main.webContents, 'beside-app-brought-back');
        // The button in the controls: out, and back again.
        await openIt(); const winAt = host.window()!.getBounds(); const pressedOut = await any(`${BUTTON}.getAttribute('aria-pressed')`); await inApp(BUTTON); const toggledBack = await until(async () => (await snap()).phase === 'closed' && !host.window(), 5_000); await wait(500);
        await any('A.beside(false); 0'); await wait(500); return { before, out, bad, sizes, after, toggle: { winAt, pressedOut, toggledBack, note: await any(`!!document.querySelector('.cl-popnote')`) } };
    });
    await run('fromFullScreen', async () => {
        await inApp(named('/^full ?screen$/i', `document.getElementById('call-controlbar-root')`)); await wait(1_500); const full = await any('A.full()'), grid = await tiles(any); await shot(main.webContents, 'app-fullscreen-grid'); await any(`document.querySelectorAll('#call-fullscreen-root video')[1].click()`); await wait(300); const sharpness = await sharp(any); await shot(main.webContents, 'app-fullscreen-view');
        x('mousemove', '500', '300'); await wait(200); const b = `document.querySelector('#call-fullscreen-controls-root [data-testid="call-popout"]')`; await inApp(b); await until(async () => (await snap()).phase === 'open', 10_000); await wait(1_500);
        const r = { full, grid, sharpness, fullAfter: await any('A.full()'), flag: await any(`document.documentElement.dataset.clFullscreen ?? null`), appVideos: (await appVideos()).length, popVideos: (await kidVideos()).length };
        // The app's Full screen button now brings the window forward.
        main.focus(); await wait(300); await inApp(named('/call window/i', `document.getElementById('call-controlbar-root')`)); await wait(500); return { ...r, windowInFront: host.window()!.isFocused(), stillNoOverlay: !(await any('A.full()')) };
    });
    // Only when asked for by name (minutes): the app's full screen and the call window in turn, in the same call. Between
    // two samples everything falls back to the small picture, so each one starts from the same place.
    if ((process.env.ONLY ?? '').includes('sharpInBoth')) await run('sharpInBoth', async () => {
        const ms: Record<string, (number | string)[]> = { app: [], popout: [] };
        const small = () => until(async () => (await any<any[]>('inbound()')).filter((r) => r.kind === 'video').every((r) => (r.w ?? 0) <= 320), 30_000);
        const one = async (where: string, W: (js: string) => Promise<any>) => { await W(`document.querySelectorAll('#call-fullscreen-root video')[1].click()`); const r = await sharp(W); ms[where].push(r.ok ? r.ms : `over ${r.ms}`); };
        for (let i = 0; i < 5; i++) {
            await small(); await wait(2_000); await inApp(named('/^full ?screen$/i', `document.getElementById('call-controlbar-root')`)); await wait(1_000); await one('app', any); main.focus(); x('key', 'Escape'); await wait(400); if (await any('A.full()')) x('key', 'Escape'); await wait(1_000);
            await small(); await wait(2_000); await inApp(BUTTON); await until(async () => (await snap()).phase === 'open', 10_000); await wait(1_000); await one('popout', K); host.window()!.close(); await wait(1_000);
        }
        return ms;
    });
    // Only by name: the window goes through the sizes of `sizesOut` first (the small ones ask for small pictures), then one
    // video is made large. The same sequence in the call window or in the app's own full screen, written down every second:
    // [ms, width on screen, what the app last asked for the large one, the sender's large layer].
    for (const where of ['resizedPop', 'resizedApp'] as const) if ((process.env.ONLY ?? '').includes(where)) await run(where, async () => {
        const pop = where === 'resizedPop', W = pop ? K : any;
        if (pop) await openIt(); else await inApp(named('/^full ?screen$/i', `document.getElementById('call-controlbar-root')`)); await wait(1_500);
        const w = pop ? host.window()! : main; if (pop) w.setPosition(1920, 0);
        for (const [a, b] of [[1000, 720], [1366, 768], [1920, 1040], [400, 260], [1280, 760]]) { w.setContentSize(a, b); await wait(1_300); }
        await W(`document.querySelectorAll('#call-fullscreen-root video')[1].click()`); const at = Date.now(), seen: unknown[] = []; let wide = 0;
        while (Date.now() - at < 90_000) {
            wide = await W(`Math.max(0, ...[...document.querySelectorAll('#call-fullscreen-root video')].filter((v) => v.getBoundingClientRect().width > 600).map((v) => v.videoWidth))`);
            const ms = Date.now() - at; seen.push([ms, wide, Object.values(await any('asked')).join(''), Object.values(await P<Record<string, string[]>>('sent()')).map((l) => l.find((x) => x.startsWith('f '))?.replace(/^f on | limited/g, '') ?? '-').join(' | ')]);
            if (wide >= 1280) return { ok: true, ms, seen, box: w.getContentSize() }; await wait(500);
        }
        return { ok: false, ms: Date.now() - at, wide, seen, inbound: await any('inbound()'), log: await any('askedLog') };
    });
    await run('nextCall', async () => { await any(`A.call('call-2'); 0`); await wait(500); const face = (await snap()).face; const ok = await until(async () => (await kidVideos()).filter((v) => v.frames > 5).length >= 3, 40_000); return { face, ok, sameWindow: !!host.window(), appVideos: (await appVideos()).length }; });
    await run('leaveThere', async () => {
        const at = Date.now(); await K(`document.dispatchEvent(new PointerEvent('pointermove', { bubbles: true }))`); await inPop(named('/leave call/i', `document.getElementById('call-fullscreen-controls-root')`)); await wait(700);
        const text = await K(`document.body.innerText.replace(/\\s+/g, ' ').trim()`).catch(() => 'gone'); const closed = await until(() => !host.window(), 8_000);
        return { left: await any('A.left()'), text, closed, ms: Date.now() - at, appAlive: await any(`!!document.getElementById('composer')`), open: await any(`pcs.filter((p) => p.connectionState !== 'closed').length`) };
    });
    await run('floating', async () => {
        await any(`A.call('call-3'); 0`); await until(async () => (await appVideos()).filter((v) => v.frames > 5).length >= 3, 40_000); const before = await count();
        const F = () => any('A.float()'); const who = async () => (await F())?.label.split("'")[0] ?? null;
        const r: Record<string, unknown> = { beforeFullScreen: await F() };
        await any('A.app(true); 0'); await until(async () => ((await F())?.frames ?? 0) > 5, 10_000); r.start = await F();
        const seen: (string | null)[] = []; const track = async (ms: number) => { for (let t = 0; t < ms; t += 250) { const w = await who(); if (seen.at(-1) !== w) seen.push(w); await wait(250); } };
        const talk = async (id: string, ms: number) => { await P(`voice_${id}(true).then(() => 0)`); await track(ms); await P(`voice_${id}(false).then(() => 0)`); };
        await talk('kenji', 7_000); r.afterKenji = await who(); await shot(main.webContents, 'floating-over-app-kenji');
        await talk('sam', 4_000); r.samHasNoVideo = await who(); // talks without video: nobody is swapped in
        await talk('mira', 7_000); r.afterMira = await who(); await shot(main.webContents, 'floating-over-app-mira');
        await track(4_000); r.silence = await who(); r.seen = seen; r.connections = [before, await count()];
        const sizes: Record<string, unknown> = {}; for (const [n, w, h] of [['min', 1000, 720], ['laptop', 1366, 768], ['large', 1920, 1040]] as const) { main.setContentSize(w, h); await wait(900); sizes[n] = { float: (await F())?.box, ...(await outside(main.webContents) as object) }; await shot(main.webContents, `floating-over-app-${n}`); } r.sizes = sizes; main.setContentSize(1366, 768); await wait(500);
        await inApp(`document.querySelector('.cl-talk')`); await inApp(named('/hide for this call/i', `document.querySelector('.cl-talk')`)); r.hidden = await F(); await any('A.app(false); 0'); await wait(500);
        await inApp(`document.querySelectorAll('.app-pane4 video')[0]`, '3'); await wait(300); await inApp(named('/floating video/i', `document.querySelector('[role=menu]')`)); await any('A.app(true); 0'); await wait(900); r.shownAgain = !!(await F());
        await inApp(`document.querySelector('.cl-talk')`); await inApp(named('/pop out/i', `document.querySelector('.cl-talk')`)); await until(async () => (await snap()).phase === 'open', 10_000); await wait(1_500); r.openedFromIt = { pop: (await kidVideos()).length, float: await F() };
        await any('A.app(false); 0'); return r;
    });
}
