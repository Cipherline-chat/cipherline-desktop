// Home boot bench (home-instant): a RETURNING, SIGNED-IN launch of the real production renderer, measured until Home is
// on screen and then until it stops changing. Unlike boot-bench.mjs (signed-out entry only) this runs the Dashboard,
// the hydration gate, the cached-lists boot and the background refresh, against harness/home-boot-api.mjs.
//
//   VITE_API_HOST=127.0.0.1:5399 npx vite build --outDir DIR          (NEVER without VITE_API_HOST: default is prod)
//   node harness/home-boot-api.mjs DIR 5398 5399 300 &
//   node harness/home-boot-bench.mjs http://127.0.0.1:5398/index.html [runs=7] [cpuThrottle=4] [shotDir]
// Env: PW_CORE (path to playwright-core), PW_CHROMIUM_EXE, PNGJS; HB_VIEWPORT=WxH, HB_DPR, HB_MEASURE_VIEWPORT=WxH
// (restart at another size), HB_WARM_MS, HB_DEBUG=1 (store keys + console), HB_DETAIL=1, HB_PROFILE=file.cpuprofile.
//
// One persistent browser profile (IndexedDB survives "restarts", like the real app's data folder): launch 1 is a
// fresh profile (signed out), the bench writes a session into the store the way an unbridged (browser) build keeps
// it, launch 2 is a warm-up that lets the app write its own caches, launches 3.. are measured.
// Per launch: loadingMs (first React output), firstHomeMs (Home on screen: the painted copy, or the live app with the
// loader gone), liveTakesOverMs (the copy replaced by the live app), visualChangePct (pixels that change between
// first Home and settled Home), homeMs (Home pane mounted), gateGoneMs (loading screen fully gone),
// then, from the moment the loading screen is gone: popIns (Home DOM nodes added/removed or text changed),
// shift (layout-shift sum inside the window), settledMs (last Home change, quiet for 2.5 s), placeholders
// (initial-letter avatar placeholders still showing at gate-gone).
import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PW_CORE ?? 'playwright-core');
const url = process.argv[2];
const runs = Number(process.argv[3] ?? 7);
const throttle = Number(process.argv[4] ?? 4);
const shotDir = process.argv[5];
const { PNG } = require(process.env.PNGJS ?? 'pngjs');
/** Share of pixels that differ visibly between two screenshots (what the user sees change after Home first shows). */
function pixelDiff(a, b) {
    const A = PNG.sync.read(a), B = PNG.sync.read(b);
    if (A.width !== B.width || A.height !== B.height) return 1;
    let n = 0;
    for (let i = 0; i < A.data.length; i += 4) {
        const d = Math.abs(A.data[i] - B.data[i]) + Math.abs(A.data[i + 1] - B.data[i + 1]) + Math.abs(A.data[i + 2] - B.data[i + 2]);
        if (d > 48) n++;
    }
    return n / (A.width * A.height);
}
const med = a => { const s = [...a].sort((x, y) => x - y); return s[Math.floor(s.length / 2)]; };
const origin = new URL(url).origin;
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'home-boot-'));
const ctx = await chromium.launchPersistentContext(profile, {
    executablePath: process.env.PW_CHROMIUM_EXE, args: ['--no-sandbox'],
    // HB_VIEWPORT=1000x720, HB_DPR=1.5: the window-size check; HB_MEASURE_VIEWPORT: restart at another size.
    viewport: (([w, h]) => ({ width: w, height: h }))((process.env.HB_VIEWPORT ?? '1366x768').split('x').map(Number)),
    deviceScaleFactor: Number(process.env.HB_DPR ?? 1),
});
// Belt and braces: nothing but the two local servers is reachable.
await ctx.route('**/*', r => {
    const u = r.request().url();
    return /^(https?|wss?):\/\/127\.0\.0\.1:(5398|5399)\//.test(u) || u.startsWith('data:') || u.startsWith('blob:') ? r.continue() : r.abort();
});
const b64u = o => Buffer.from(JSON.stringify(o)).toString('base64url');
const jwt = `${b64u({ alg: 'HS256', typ: 'JWT' })}.${b64u({ sub: '00000000-0000-4000-8000-000000000001', exp: Math.floor(Date.now() / 1000) + 6 * 86400 })}.bench`;

async function launch(measure) {
    const page = await ctx.newPage();
    if (measure && process.env.HB_MEASURE_VIEWPORT) { const [w, h] = process.env.HB_MEASURE_VIEWPORT.split('x').map(Number); await page.setViewportSize({ width: w, height: h }); }
    const cdp = await ctx.newCDPSession(page);
    if (process.env.HB_ERRORS) { page.on('pageerror', e => console.error('pageerror:', String(e).slice(0, 300))); page.on('console', m => { if (m.type() === 'error') console.error('console.error:', m.text().slice(0, 300)); }); }
    if (process.env.HB_TRACE && measure) page.on('console', m => { if (/hydrate|homeSnapshot|startup|\[boot/i.test(m.text())) console.error('console:', m.text().slice(0, 200)); });
    if (process.env.HB_DEBUG && measure) page.on('console', m => { if (/homeSnapshot|snapshot/i.test(m.text())) console.error('console:', m.text()); });
    if (measure && throttle > 1) await cdp.send('Emulation.setCPUThrottlingRate', { rate: throttle });
    // HB_COMMITS=1: every React commit (via the devtools hook React calls when present): time, priority, how many
    // components rendered, and the highest components that rendered (where the update started).
    if (measure && process.env.HB_COMMITS) await page.addInitScript(() => {
        const commits = window.__hbCommits = [];
        const nameOf = f => { const t = f.type; return typeof t === 'function' ? (t.displayName || t.name || 'anon') : t && typeof t === 'object' ? (t.displayName || (t.render && (t.render.displayName || t.render.name)) || (t.type && (t.type.displayName || t.type.name)) || (t.$$typeof ? String(t.$$typeof.description || '').replace('react.', '') : 'obj')) : null; };
        window.__REACT_DEVTOOLS_GLOBAL_HOOK__ = {
            supportsFiber: true, renderers: new Map(), inject() { return 1; }, checkDCE() {}, onScheduleFiberRoot() {}, onCommitFiberUnmount() {}, onPostCommitFiberRoot() {},
            onCommitFiberRoot(_id, root, prio) {
                const t0 = performance.now(); let n = 0; const tops = [];
                // PerformedWork = 1: the component's function ran in this commit. A top = one whose parent did not.
                const walk = (f, parentWorked) => {
                    for (let c = f; c; c = c.sibling) {
                        const worked = typeof c.type === 'function' || (c.type && typeof c.type === 'object') ? (c.flags & 1) === 1 : parentWorked;
                        if (worked && (typeof c.type === 'function' || (c.type && typeof c.type === 'object'))) { n++; if (!parentWorked && tops.length < 12) tops.push(nameOf(c)); }
                        if (c.child) walk(c.child, worked);
                    }
                };
                try { walk(root.current.child, false); } catch { /* ignore */ }
                commits.push([Math.round(t0), prio, n, tops.join(',')]);
            },
        };
    });
    if (process.env.HB_AVATARS) await page.addInitScript(() => {
        const k = btoa(String.fromCharCode(...Array.from({ length: 32 }, (_, i) => (i * 37 + 11) & 255)));
        window.electronAPI = { getBlobCacheKey: async () => ({ status: 'ok', keyB64: k }) };
    });
    await page.addInitScript(() => {
        const b = window.__hb = { loading: 0, snap: 0, swap: 0, home: 0, surf: 0, gone: 0, last: 0, pops: 0, shift: 0, kinds: {}, placeholders: -1 };
        new PerformanceObserver(l => { for (const e of l.getEntries()) if (b.gone && !e.hadRecentInput) b.shift += e.value; }).observe({ type: 'layout-shift', buffered: true });
        b.long = []; b.longToSwap = [];
        new PerformanceObserver(l => { for (const e of l.getEntries()) {
            if (!b.gone && e.duration > 150) b.long.push([Math.round(e.startTime), Math.round(e.duration)]);
            // Main-thread blocks between the painted copy and the live app taking over (what delays clicks).
            if (b.snap && !b.swap && e.duration > 50) b.longToSwap.push([Math.round(e.startTime), Math.round(e.duration)]);
        } }).observe({ type: 'longtask', buffered: true });
        const mo = new MutationObserver(recs => {
            const t = performance.now();
            const root = document.getElementById('root');
            if (!b.loading && root && root.childElementCount) b.loading = t;
            const home = document.querySelector('[data-ob-anchor="home-pane"]');
            if (!b.home && home) b.home = t;
            if (!b.surf && document.querySelector('.is-surfacing')) b.surf = t;
            if (!b.snap && document.getElementById('cl-home-snapshot')) b.snap = t;
            if (b.snap && !b.swap && !document.getElementById('cl-home-snapshot')) b.swap = t;
            if (b.home && !b.gone && !document.querySelector('.lo-headline')) {
                b.gone = t; b.last = t;
                b.placeholders = home ? [...home.querySelectorAll('img')].filter(i => !i.complete).length : -1;
                b.shot = true;
                return;
            }
            if (!b.gone || !home) return;
            for (const r of recs) {
                if (!home.contains(r.target)) continue;
                // Ticking clocks and Keys' idle animation are not pop-in.
                const el = r.target.nodeType === 1 ? r.target : r.target.parentElement;
                if (el?.closest?.('[data-hb-ignore], .home-keys, [class*="keys"]')) continue;
                b.pops++; b.last = t;
                const k = (el?.className && typeof el.className === 'string' ? el.className.split(' ')[0] : el?.tagName) + ':' + r.type;
                b.kinds[k] = (b.kinds[k] ?? 0) + 1;
            }
        });
        // Avatar pop meter (HB_AVATARS): once the LIVE Home is on screen (the copy gone), every frame, every picture box
        // in the window: a profile picture / server icon that was ever drawn without its picture (placeholder, still
        // loading or fading in) and then showed it = a pop-in the user saw.
        b.av = new Map();
        const avTick = () => {
            if (b.gone && (!b.snap || b.swap)) {
                b.swapOrGone = b.swapOrGone || performance.now();
                const els = document.querySelectorAll('#root img, #root div.rounded-full:has(> .cl-user-glyph), #root div.font-bold[title][style*="background-color"]');
                for (const el of els) {
                    const r = el.getBoundingClientRect();
                    if (r.width < 8 || r.height < 8 || r.bottom < 0 || r.top > innerHeight || r.right < 0 || r.left > innerWidth) continue;
                    const k = `${Math.round(r.left / 6)}:${Math.round(r.top / 6)}:${Math.round(r.width)}`;
                    let e = b.av.get(k);
                    if (!e) { e = { bad: 0, ok: false }; b.av.set(k, e); }
                    const ready = el.tagName === 'IMG' && el.complete && el.naturalWidth > 0 && (el.style.opacity === '' || el.style.opacity === '1');
                    if (ready) { if (!e.ok) { e.ok = true; e.readyAt = Math.round(performance.now() - b.swapOrGone); } }
                    else if (!e.ok) { e.bad++; if (!e.sample) e.sample = `${Math.round(performance.now() - (b.swap || b.gone))}ms ` + el.outerHTML.slice(0, 160); }
                }
            }
            requestAnimationFrame(avTick);
        };
        requestAnimationFrame(avTick);
        document.addEventListener('DOMContentLoaded', () => mo.observe(document.documentElement, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ['src', 'style', 'class'] }));
    });
    // HB_TRACE_FILE: a Chrome trace of the first measured launch (compile, style, layout, tasks), for chrome://tracing.
    if (measure && process.env.HB_TRACE_FILE && !globalThis.__hbTraced) {
        globalThis.__hbTraced = true; globalThis.__hbTraceEvents = [];
        cdp.on('Tracing.dataCollected', e => globalThis.__hbTraceEvents.push(...e.value));
        globalThis.__hbTraceDone = new Promise(r => cdp.once('Tracing.tracingComplete', r));
        globalThis.__hbTraceCdp = cdp;
        await cdp.send('Tracing.start', { transferMode: 'ReportEvents', traceConfig: { includedCategories: ['devtools.timeline', 'v8', 'v8.execute', 'blink.user_timing', 'loading', 'disabled-by-default-devtools.timeline', 'disabled-by-default-v8.compile'] } });
    }
    if (measure && process.env.HB_PROFILE) { await cdp.send('Profiler.enable'); await cdp.send('Profiler.setSamplingInterval', { interval: 200 }); await cdp.send('Profiler.start'); }
    const t0 = Date.now();
    await page.goto(url, { waitUntil: 'commit' });
    return { page, t0, cdp };
}

// 1. Fresh profile: the app opens signed out and creates its database. Then write a session the way an unbridged
//    build stores it (TAG_RAW records in kv_enc), exactly what secureLocalStore reads at the next start.
{
    const { page } = await launch(false);
    await page.waitForFunction(() => window.__hb.loading > 0, null, { timeout: 60000 });
    await page.waitForTimeout(1500);
    await page.evaluate(async ({ jwt }) => {
        const db = await new Promise((res, rej) => { const r = indexedDB.open('cipherline'); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
        const raw = s => { const b = new TextEncoder().encode(s); const o = new Uint8Array(b.length + 1); o.set(b, 1); return o; };
        const tx = db.transaction('kv_enc', 'readwrite');
        const put = (k, v) => tx.objectStore('kv_enc').put({ o: null, b: raw(v) }, k);
        put('cipherline_user_id', '00000000-0000-4000-8000-000000000001');
        put('cipherline_device_id', '11111111-1111-4111-8111-111111111111');
        put('cipherline_token', jwt);
        put('cipherline_refresh_token', 'bench-refresh');
        await new Promise((res, rej) => { tx.oncomplete = res; tx.onerror = () => rej(tx.error); });
        db.close();
    }, { jwt });
    await page.close();
}
// 2. Warm-up: signed in, network answers, the app writes its own caches (lists, avatars, pins...). Then quit.
{
    const { page } = await launch(false);
    await page.waitForFunction(() => window.__hb.gone > 0, null, { timeout: 90000 }).catch(() => console.error('warm-up: Home never showed'));
    // First launch on a device asks how long to keep messages: answer it once, as a user would.
    await page.getByRole('button', { name: 'Use recommended' }).click({ timeout: 10000 }).catch(() => console.error('warm-up: no storage prompt'));
    await page.waitForTimeout(Number(process.env.HB_WARM_MS ?? 10000));
    if (process.env.HB_DEBUG) console.error('warm-up store keys:', await page.evaluate(async () => {
        const db = await new Promise((res, rej) => { const r = indexedDB.open('cipherline'); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
        const keys = await new Promise(res => { const q = db.transaction('kv_enc').objectStore('kv_enc').getAllKeys(); q.onsuccess = () => res(q.result); });
        db.close();
        return keys.filter(k => /snapshot|self_cache|conv_cache/.test(k));
    }), await page.evaluate(() => [...document.querySelectorAll('[role="dialog"],[role="alertdialog"],[role="menu"],[aria-modal="true"]')].map(e => e.outerHTML.slice(0, 160))));
    await page.close();
    await new Promise(r => setTimeout(r, 1000));
}
// 3. Measured restarts.
const out = [];
for (let i = 0; i < runs; i++) {
    const { page, cdp, t0 } = await launch(true);
    let m_heap = [];
    // HB_TIMELINE=<every ms>,<until ms>: a strip of screenshots from launch, for before/after pictures (run 0 only).
    if (process.env.HB_TIMELINE && shotDir && i === 0) {
        const [every, until] = process.env.HB_TIMELINE.split(',').map(Number);
        fs.mkdirSync(shotDir, { recursive: true });
        void (async () => { for (let at = every; at <= until; at += every) { const wait = t0 + at - Date.now(); if (wait > 0) await new Promise(r => setTimeout(r, wait)); await page.screenshot({ path: path.join(shotDir, `tl-${String(at).padStart(5, '0')}.jpg`), quality: 70 }).catch(() => {}); } })();
    }
    // The first moment Home is on screen: the painted copy (instant Home) or the live app with the loader gone.
    const ok = await page.waitForFunction(() => window.__hb.gone > 0 || window.__hb.snap > 0, null, { timeout: 90000, polling: 16 }).then(() => true, () => false);
    if (!ok) { console.error(`run ${i}: Home never showed`); await page.close(); continue; }
    const firstShot = await page.screenshot();
    if (process.env.HB_DEBUG && i === 0) console.error('big fixed layers at first Home:', await page.evaluate(() => [...document.querySelectorAll('body *')].filter(e => { const c = getComputedStyle(e); return (c.position === 'fixed' || c.position === 'absolute') && Number(c.zIndex) >= 100 && e.getBoundingClientRect().width > 600; }).slice(0, 12).map(e => `${e.tagName}#${e.id}.${String(e.className).slice(0, 60)} z=${getComputedStyle(e).zIndex} op=${getComputedStyle(e).opacity} filter=${getComputedStyle(e).filter}`)));
    await page.waitForFunction(() => window.__hb.gone > 0 && (!window.__hb.snap || window.__hb.swap > 0), null, { timeout: 90000 }).catch(() => {});
    if (globalThis.__hbTraceCdp && i === 0) { await globalThis.__hbTraceCdp.send('Tracing.end'); await globalThis.__hbTraceDone; fs.writeFileSync(process.env.HB_TRACE_FILE, JSON.stringify({ traceEvents: globalThis.__hbTraceEvents })); console.error('trace origin (performance.timeOrigin us):', await page.evaluate(() => performance.timeOrigin)); }
    if (process.env.HB_PROFILE && i === 0) { const { profile: prof } = await cdp.send('Profiler.stop'); fs.writeFileSync(process.env.HB_PROFILE, JSON.stringify(prof)); }
    if (shotDir && i === 0) { fs.mkdirSync(shotDir, { recursive: true }); await page.screenshot({ path: path.join(shotDir, 'at-gate-gone.png') }); }
    // Quiet for 2.5 s (real time) = settled; cap 20 s.
    for (let w = 0; w < 40; w++) {
        await page.waitForTimeout(500);
        const quiet = await page.evaluate(() => performance.now() - window.__hb.last);
        if (quiet > 2500) break;
    }
    if (process.env.HB_DOM && i === 0) console.error('dom:', JSON.stringify(await page.evaluate(() => {
        // Where the live DOM is: element counts per subtree, and how much of it is not visible at all.
        const all = document.querySelectorAll('#root *'); let hidden = 0;
        for (const e of all) if (!e.getClientRects().length) hidden++;
        const big = [];
        const walk = (e, d) => { for (const c of e.children) { const n = c.querySelectorAll('*').length; if (n > 150) { big.push([d, n, c.getClientRects().length ? 'vis' : 'HIDDEN', c.tagName + '.' + String(c.className).slice(0, 70) + (c.getAttribute('data-ob-anchor') ? '@' + c.getAttribute('data-ob-anchor') : '')]); if (d < 7) walk(c, d + 1); } } };
        walk(document.getElementById('root'), 0);
        return { total: all.length, hidden, big };
    }), null, 0));
    // HB_CAPTURE_DEBUG=1: what would stop the Home copy being captured now (utils/homeSnapshot.ts captureBlocker).
    if (process.env.HB_CAPTURE_DEBUG && i === 0) console.error('capture blockers:', JSON.stringify(await page.evaluate(() => {
        const big = el => { const r = el.getBoundingClientRect(); return r.width * r.height >= 0.5 * innerWidth * innerHeight; };
        const desc = el => `${el.tagName}#${el.id}.${String(el.className).slice(0, 60)}`;
        const anims = document.getAnimations().filter(a => a.playState === 'running' && a.effect?.getComputedTiming().endTime !== Infinity && a.effect?.target && big(a.effect.target)).map(a => desc(a.effect.target) + ' ' + a.effect.getComputedTiming().endTime);
        const root = document.getElementById('root');
        const layers = [];
        for (const top of document.body.children) { if (top === root) continue; for (const el of [top, ...top.children, ...top.querySelectorAll(':scope > * > *')]) { const cs = getComputedStyle(el); if (cs.position === 'fixed' && cs.display !== 'none' && cs.visibility !== 'hidden' && Number(cs.opacity) !== 0 && big(el)) layers.push(desc(el) + ' op=' + cs.opacity + ' bg=' + cs.backgroundColor); } }
        return { anims, layers, dialogs: document.querySelectorAll('[role="dialog"], [role="alertdialog"], [role="menu"], [aria-modal="true"]').length };
    })));
    // HB_HEAP=1: JS heap after settling (forced GC), and again after HB_HEAP_WAIT_MS more with a GC every 5 s (V8 drops
    // the bytecode of functions not run lately after a few GCs, so eagerly compiled code that is never used goes away).
    if (process.env.HB_HEAP) {
        await cdp.send('HeapProfiler.enable');
        await cdp.send('HeapProfiler.collectGarbage');
        m_heap = [(await cdp.send('Runtime.getHeapUsage')).usedSize];
        const wait = Number(process.env.HB_HEAP_WAIT_MS ?? 0);
        for (let w = 0; w < wait; w += 5000) { await page.waitForTimeout(5000); await cdp.send('HeapProfiler.collectGarbage'); }
        if (wait) m_heap.push((await cdp.send('Runtime.getHeapUsage')).usedSize);
    }
    const lastShot = await page.screenshot();
    if (shotDir && i === 0) { fs.writeFileSync(path.join(shotDir, 'first-home.png'), firstShot); fs.writeFileSync(path.join(shotDir, 'settled.png'), lastShot); }
    const visualDiff = pixelDiff(firstShot, lastShot);
    const m = await page.evaluate(() => ({ ...window.__hb, avSlots: [...window.__hb.av.values()].filter(e => e.ok).length, avPopped: [...window.__hb.av.values()].filter(e => e.ok && e.bad > 0).length, av: undefined, js: performance.getEntriesByType('resource').filter(r => /\.js$/.test(r.name) && r.responseEnd < window.__hb.gone).map(r => [r.name.split('/').pop(), Math.round(r.startTime), Math.round(r.responseEnd), Math.round(r.encodedBodySize / 1024)]) }));
    if (process.env.HB_DETAIL && i === 0) console.error(JSON.stringify({ long: m.long, js: m.js }));
    if (process.env.HB_AV_DETAIL) console.error('av:', JSON.stringify(await page.evaluate(() => [...window.__hb.av.entries()].filter(([, e]) => e.bad).map(([k, e]) => [k, e.bad, e.readyAt, e.sample]))));
    m.marks = await page.evaluate(() => Object.fromEntries(performance.getEntriesByType('mark').filter(e => e.name.startsWith('home:')).map(e => [e.name.slice(5), Math.round(e.startTime)])));
    if (process.env.HB_DETAIL) console.error(JSON.stringify({ run: i, snap: Math.round(m.snap), swap: Math.round(m.swap), marks: m.marks, longToSwap: m.longToSwap }));
    if (process.env.HB_COMMITS && i === 0) console.error('commits:', JSON.stringify(await page.evaluate(() => (window.__hbCommits || []).filter(c => c[0] < window.__hb.swap + 3000))));
    if (process.env.HB_DETAIL && i === 0) console.error('afterSnap:', JSON.stringify(await page.evaluate(() => performance.getEntriesByType('resource').filter(r => r.responseEnd > window.__hb.snap && r.startTime < window.__hb.swap).map(r => [r.name.replace(location.origin, '').replace(/^http:\/\/127\.0\.0\.1:5399/, 'API'), Math.round(r.startTime), Math.round(r.responseEnd), Math.round(r.encodedBodySize / 1024)]))));
    m.visualDiff = visualDiff;
    m.heapMB = m_heap.map(x => Math.round(x / 1048576 * 10) / 10);
    if (shotDir) fs.writeFileSync(path.join(shotDir || '.', `first-home-${i}.png`), firstShot);
    if (process.env.HB_DETAIL) console.error(`run ${i} visual change ${(visualDiff * 100).toFixed(2)} %`);
    out.push(m);
    await page.close();
    await new Promise(r => setTimeout(r, 500));
}
const unknown = await fetch('http://127.0.0.1:5399/__unknown').then(r => r.json()).catch(() => []);
await ctx.close();
fs.rmSync(profile, { recursive: true, force: true });
const pick = k => out.map(m => m[k]);
const kinds = {};
for (const m of out) for (const [k, v] of Object.entries(m.kinds)) kinds[k] = (kinds[k] ?? 0) + v;
console.log(JSON.stringify({
    url, runs: out.length, throttle,
    perRun: out.map(m => ({ first: Math.round(m.snap || m.gone), live: Math.round(m.swap || m.gone) })),
    medianLoadingMs: Math.round(med(pick('loading'))),
    medianFirstHomeMs: Math.round(med(out.map(m => m.snap || m.gone))), medianSnapshotMs: Math.round(med(pick('snap'))), medianLiveTakesOverMs: Math.round(med(pick('swap'))),
    medianCopyToLiveMs: Math.round(med(out.filter(m => m.snap && m.swap).map(m => m.swap - m.snap))),
    medianBlockedToSwapMs: Math.round(med(out.map(m => m.longToSwap.reduce((a, [, d]) => a + d, 0)))),
    medianVisualChangePct: Number((med(pick('visualDiff')) * 100).toFixed(2)), medianHomeMountMs: Math.round(med(pick('home'))),
    medianReadyMs: Math.round(med(pick('surf'))), medianGateGoneMs: Math.round(med(pick('gone'))),
    heapMB: out.map(m => m.heapMB),
    medianPopIns: med(pick('pops')), medianShift: Number(med(pick('shift')).toFixed(4)),
    medianSettledAfterGateMs: Math.round(med(out.map(m => m.last - m.gone))),
    medianUnloadedImgsAtGate: med(pick('placeholders')),
    homePicturesPopped: out.map(m => `${m.avPopped}/${m.avSlots}`),
    popKinds: Object.fromEntries(Object.entries(kinds).sort((a, b) => b[1] - a[1]).slice(0, 25)),
    unknownApi: unknown.slice(0, 60).map(([k, n]) => `${n} ${k}`),
}, null, 1));
