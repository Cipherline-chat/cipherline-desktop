// Avatar pop-in bench driver (harness/avatar-pop-main.tsx). Measures, per avatar slot that came on screen, whether
// the user ever saw it WITHOUT its picture (placeholder, fade, or undecoded image): "popped".
//
//   AP_OUT=DIR npx vite build --config harness/avatar-pop.vite.config.ts
//   node harness/avatar-pop-fixtures.mjs DIR            (after the build: the build empties DIR)
//   node harness/avatar-pop-bench.mjs DIR [runs=3] [cpuThrottle=4]
// Env: PW_CORE (playwright-core path), PW_CHROMIUM_EXE, AP_VIEWPORT=WxH, AP_DPR, AP_RTT (ms per API call, 120),
//      AP_SHOTS=dir (screenshots of the first frames after opening), AP_VIDEO=dir (record each launch).
// Scenarios, one persistent browser profile (IndexedDB survives a reload, like the app's data folder):
//   cold          first ever open of the server: nothing cached (network path)
//   restart-0     app restarted, server open at once (pictures on disk, nothing in memory)
//   restart-3s    app restarted, server opened 3 s later (the boot warm had time)
//   scroll        restart-3s, then the member list is flicked down 30 x 360 px
import { createRequire } from 'node:module';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PW_CORE ?? 'playwright-core');
const dir = path.resolve(process.argv[2]);
const runs = Number(process.argv[3] ?? 3);
const throttle = Number(process.argv[4] ?? 4);
const RTT = Number(process.env.AP_RTT ?? 120);
const PORT = 5421;

const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.wasm': 'application/wasm' };
const server = http.createServer((req, res) => {
    const f = path.join(dir, decodeURIComponent(new URL(req.url, 'http://x').pathname));
    if (!f.startsWith(dir)) { res.writeHead(403); return res.end(); }
    fs.readFile(f, (err, buf) => {
        if (err) { res.writeHead(404); return res.end(); }
        res.writeHead(200, { 'content-type': TYPES[path.extname(f)] ?? 'application/octet-stream', 'cache-control': /assets/.test(f) ? 'public, max-age=31536000, immutable' : 'no-store' });
        res.end(buf);
    });
}).listen(PORT, '127.0.0.1');

const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'avatar-pop-'));
const [vw, vh] = (process.env.AP_VIEWPORT ?? '1366x768').split('x').map(Number);
const ctx = await chromium.launchPersistentContext(profile, {
    executablePath: process.env.PW_CHROMIUM_EXE ?? '/usr/bin/google-chrome', args: ['--no-sandbox'],
    viewport: { width: vw, height: vh }, deviceScaleFactor: Number(process.env.AP_DPR ?? 1),
    ...(process.env.AP_VIDEO ? { recordVideo: { dir: process.env.AP_VIDEO, size: { width: vw, height: vh } } } : {}),
});
await ctx.route('**/*', r => (/^http:\/\/127\.0\.0\.1:5421\//.test(r.request().url()) || /^(data|blob):/.test(r.request().url()) ? r.continue() : r.abort()));
const base = `http://127.0.0.1:${PORT}/harness/avatar-pop.html`;
const med = a => { const s = [...a].sort((x, y) => x - y); return s[Math.floor(s.length / 2)]; };

async function launch(name, query, { scroll = false, throttled = true } = {}) {
    const page = await ctx.newPage();
    const cdp = await ctx.newCDPSession(page);
    if (throttled && throttle > 1) await cdp.send('Emulation.setCPUThrottlingRate', { rate: throttle });
    page.on('pageerror', e => console.error(`[${name}] pageerror`, String(e).slice(0, 200)));
    const prof = process.env.AP_PROFILE && name === 'restart0-0';
    if (prof) { await cdp.send('Profiler.enable'); await cdp.send('Profiler.setSamplingInterval', { interval: 500 }); await cdp.send('Profiler.start'); }
    await page.goto(`${base}?rtt=${RTT}&${query}`, { waitUntil: 'commit' });
    if (prof) setTimeout(async () => { const { profile: p } = await cdp.send('Profiler.stop'); fs.writeFileSync(process.env.AP_PROFILE, JSON.stringify(p)); }, Number(process.env.AP_PROFILE_MS ?? 15000));
    await page.waitForFunction(() => window.__pop?.openAt > 0, null, { timeout: 60000, polling: 16 });
    if (process.env.AP_SHOTS) {
        fs.mkdirSync(process.env.AP_SHOTS, { recursive: true });
        for (const ms of [0, 300, 1000]) { await page.waitForTimeout(ms ? ms - (ms === 1000 ? 300 : 0) : 0); await page.screenshot({ path: path.join(process.env.AP_SHOTS, `${name}-${ms}ms.png`) }); }
    }
    // Settled: no new ready picture for 2.5 s (cap 40 s).
    let last = '', quietSince = Date.now();
    for (let w = 0; w < 160; w++) {
        await page.waitForTimeout(250);
        const s = await page.evaluate(() => `${window.__pop.slots}/${window.__pop.allReadyMs}/${window.__pop.neverReady}`);
        if (s !== last) { last = s; quietSince = Date.now(); }
        // Every picture on screen showing and nothing changed for 1.5 s; or nothing changed for 6 s.
        if ((s.endsWith('/0') && Date.now() - quietSince > 1500) || Date.now() - quietSince > 6000) break;
    }
    let res = await page.evaluate(() => { const p = window.__pop; return { slots: p.slots, popped: p.popped, chat: p.chat, members: p.members, allReadyMs: p.allReadyMs, worstWaitMs: p.worstWaitMs, neverReady: p.neverReady, reasons: p.reasons, reqs: { ...p.reqs } }; });
    if (scroll) {
        await page.evaluate(() => window.__pop.reset());
        await page.evaluate(() => window.__pop.scrollMembers(30, 360, 120));
        await page.waitForTimeout(3000);
        res = { ...res, scroll: await page.evaluate(() => { const p = window.__pop; return { members: p.members, worstWaitMs: p.worstWaitMs }; }) };
    }
    await page.close();
    return res;
}

const out = { cold: null, restarts: { 'restart-0': [], 'restart-3s': [] } };
out.cold = await launch('cold', 'open=0');
// Let the background warm + disk writes finish, unthrottled, like a session that stayed open a while.
{
    const p = await ctx.newPage();
    await p.goto(`${base}?rtt=${RTT}&open=0`);
    await p.waitForTimeout(Number(process.env.AP_SOAK_MS ?? 20000));
    await p.evaluate(() => window.__pop.scrollMembers(80, 400, 60)); // every member row seen once, like a long session
    await p.waitForTimeout(8000);
    await p.close();
}
for (let i = 0; i < runs; i++) {
    out.restarts['restart-0'].push(await launch(`restart0-${i}`, 'open=0'));
    out.restarts['restart-3s'].push(await launch(`restart3-${i}`, 'open=3000', { scroll: true }));
}
{
    // Where a restored picture's time goes, stage by stage, with nothing else running (4x CPU).
    const page = await ctx.newPage();
    const cdp = await ctx.newCDPSession(page);
    if (throttle > 1) await cdp.send('Emulation.setCPUThrottlingRate', { rate: throttle });
    await page.goto(`${base}?stages=1`);
    await page.waitForFunction(() => window.__pop?.ready, null, { timeout: 60000 });
    out.stages = await page.evaluate(() => window.__pop.stages(60));
    await page.close();
}
await ctx.close();
server.close();
fs.rmSync(profile, { recursive: true, force: true });
const sum = rs => ({
    chatPopped: `${med(rs.map(r => r.chat.popped))}/${med(rs.map(r => r.chat.slots))}`,
    stillMissing: med(rs.map(r => r.neverReady)),
    membersPopped: `${med(rs.map(r => r.members.popped))}/${med(rs.map(r => r.members.slots))}`,
    allReadyMs: med(rs.map(r => r.allReadyMs)), worstWaitMs: med(rs.map(r => r.worstWaitMs)),
    reqs: rs[0].reqs, reasons: rs[0].reasons,
    ...(rs[0].scroll ? { scrollMembersPopped: `${med(rs.map(r => r.scroll.members.popped))}/${med(rs.map(r => r.scroll.members.slots))}`, scrollWorstWaitMs: med(rs.map(r => r.scroll.worstWaitMs)) } : {}),
});
console.log(JSON.stringify({ throttle, rtt: RTT, viewport: `${vw}x${vh}`, cold: sum([out.cold]), 'restart-0': sum(out.restarts['restart-0']), 'restart-3s': sum(out.restarts['restart-3s']), stages: out.stages }, null, 1));
