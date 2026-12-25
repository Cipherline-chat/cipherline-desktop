/**
 * Real-Electron run of the web slot against the hostile website (contract §9.7). Bundled by web/hostile-web.electron.test.ts,
 * started under xvfb; mouse and keys come from xdotool, so they are the same events a member's hands make. Prints one
 * `WEB_RESULT {json}` line. WEB_BREAK=1 runs the attacks in a plain view without the slot: the check that the checks work.
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { app, BrowserWindow, net as enet, session, webContents, WebContentsView, type Session } from 'electron';
import { startSnapshotProxy } from '../../unfurl/snapshot-proxy';
import { WebSlots } from '../web/ipc';
import type { WebOpen, WebSlotEvent } from '../web/slot';
import { WebLimits } from '../web/policy';
import { navCases, STATES } from './web-site/cases';
import { startSite } from './web-site/site';

// Never without the stand-in for xdg-open: with the guards off (WEB_BREAK) the site's mailto:, tel: and file: links would start
// real programs and open tabs in the browser of whoever sits at this computer.
const opened = process.env.WEB_OPENED_LOG;
if (!opened || !execFileSync('sh', ['-c', 'command -v xdg-open']).toString().includes('__fixtures__/web-site/bin/')) { console.log('WEB_ERROR start this through its test: xdg-open is not replaced'); process.exit(1); }
const openedList = () => (fs.existsSync(opened) ? fs.readFileSync(opened, 'utf8').trim().split('\n').filter(Boolean) : []);
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cl-web-hostile-'));
app.setPath('userData', path.join(tmp, 'userData'));
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const trust = (s: Session) => { s.setCertificateVerifyProc((_q, cb) => cb(0)); };
const xdo = (...a: string[]) => { try { execFileSync('xdotool', a, { stdio: 'ignore' }); } catch { /* reported by the checks */ } };
const only = (process.env.WEB_ONLY ?? '').split(',').filter(Boolean);
const on = (k: string) => { const yes = only.length === 0 || only.includes(k); if (yes) console.log(`WEB_STEP ${k} ${Math.round(process.uptime())}s`); return yes; };

void (async () => {
    const site = await startSite(process.env.WEB_SITE_DIR as string, tmp);
    await app.whenReady();
    const out: Record<string, unknown> = {};
    const win = new BrowserWindow({ x: 0, y: 0, width: 1000, height: 720, frame: false, show: true, webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false } });
    await win.loadURL('data:text/html,<title>owner</title><input id=own autofocus style="position:fixed;bottom:0;left:0;width:300px;height:30px">');
    const attackUrl = (run: number, proxy = 1) => `https://club.org/attack?lan=127.0.0.1:${site.lanPort}&udp=${site.udpPort}&run=${run}&proxy=${proxy}`;
    const waitReport = async (n: number) => { for (let i = 0; i < 320 && site.reports.length < n; i++) await sleep(250); };

    if (process.env.WEB_BREAK) {
        const open = await startSnapshotProxy({ maxBytes: 1e12, resolve: async () => ({ ip: '127.0.0.1', port: site.port }) });
        for (let i = 1; i <= 2; i++) {
            const v = new WebContentsView({});
            trust(v.webContents.session); await v.webContents.session.setProxy({ proxyRules: `127.0.0.1:${open.port}`, proxyBypassRules: '127.0.0.1,[::1],localhost' });
            win.contentView.addChildView(v); v.setBounds({ x: 0, y: 0, width: 1000, height: 600 });
            void v.webContents.loadURL(attackUrl(i) + '&ctl=1').catch(() => {});
            await waitReport(i); v.webContents.close();
        }
        console.log('WEB_RESULT ' + JSON.stringify({ reports: site.reports, lanHits: site.lanHits.length, udp: site.udp(), opened: openedList(), windows: BrowserWindow.getAllWindows().length, evilDocs: site.hits.filter((h) => h.host === 'evil.example.org').length }));
        app.exit(0); return;
    }

    const events: WebSlotEvent[] = [];
    const slots = new WebSlots({
        WebContentsView, fromPartition: (p, o) => session.fromPartition(p, o), memory: () => new Map(app.getAppMetrics().map((m) => [m.pid, m.memory.workingSetSize * 1024])), isOnline: () => enet.isOnline() || true,
        chromeVersion: process.versions.chrome, platform: process.platform, contents: (id) => webContents.fromId(id) ?? undefined, windowOf: (wc) => BrowserWindow.fromWebContents(wc),
        proxy: { resolve: site.resolve }, prepareSession: trust,
    });
    const me = win.webContents.id;
    const realSend = win.webContents.send.bind(win.webContents);
    (win.webContents as { send: unknown }).send = (ch: string, e: WebSlotEvent) => { if (ch === 'miniapps:web-event') { events.push(e); if (process.env.WEB_DEBUG) console.log('EV ' + JSON.stringify(e)); } else realSend(ch, e); };
    const RECT = { x: 0, y: 0, width: 1000, height: 600 };
    const SITES = [{ host: 'club.org', subdomains: false }, { host: 'harbor.net', subdomains: true }];
    let n = 0;
    const base = (o: Partial<WebOpen>): WebOpen => ({ slot: `s${++n}`, url: 'https://club.org/nav', sites: SITES, links: 'site', input: 'full', sound: false, zoom: 1, layout: 'desktop', dark: false, ...o });
    const open = async (o: Partial<WebOpen>, wait = true) => {
        events.length = 0;
        const b = base(o);
        await slots.open(me, b);
        if (process.env.WEB_DEBUG) slots.current(me)?.contents?.on('console-message', (e) => console.log('CONSOLE ' + String((e as { message?: string }).message).slice(0, 200))); slots.place(me, { slot: b.slot, rect: RECT });
        if (wait) for (let i = 0; i < 60; i++) { const s = last(); if (s && s.state !== 'loading') break; await sleep(100); }
        return { slot: b.slot, wc: slots.current(me)?.contents ?? null };
    };
    const last = () => events.filter((e) => e.type === 'state').at(-1) as Extract<WebSlotEvent, { type: 'state' }> | undefined;
    const page = <T>(code: string): Promise<T | string> => { if (process.env.WEB_DEBUG) console.log('JS ' + code.slice(0, 80)); return Promise.race([(slots.current(me)?.contents?.executeJavaScript(code, true) ?? Promise.resolve('closed')).catch((e: Error) => 'error ' + e.message), sleep(5000).then(() => 'no answer in 5 s')]) as Promise<T | string>; };
    const wid = String(win.getNativeWindowHandle().readUInt32LE(0));
    const click = async (x: number, y: number, b = 1) => { xdo('mousemove', String(x), String(y)); await sleep(60); xdo('click', String(b)); await sleep(150); };
    xdo('windowfocus', wid); await sleep(200);

    if (on('attack')) {
        await open({ url: attackUrl(1) }, false); await waitReport(1);
        const port = (slots.current(me) as unknown as { proxy: { port: number } }).proxy.port;
        // Another program on this computer tries the proxy.
        out.stranger = await new Promise((ok) => { const r = http.request({ host: '127.0.0.1', port, method: 'CONNECT', path: 'club.org:443' }); r.on('connect', (s) => ok(s.statusCode)); r.on('response', (s) => ok(s.statusCode)); r.on('error', (e) => ok(String(e))); r.end(); });
        out.downloads = events.filter((e) => e.type === 'blocked' && e.why === 'download').length;
        slots.close(me, { slot: `s${n}` }); await sleep(600);
        await open({ url: attackUrl(2, port) }, false); await waitReport(2); slots.close(me, { slot: `s${n}` });
        out.reports = site.reports; out.windows = BrowserWindow.getAllWindows().length;
        const own = /cipherline|electron/i;
        out.headersNamingUs = site.hits.filter((h) => Object.entries(h.headers).some(([k, v]) => own.test(k) || own.test(String(v)))).length; out.requests = site.hits.length;
        out.referrers = [...new Set(site.hits.filter((h) => h.path === '/attack').map((h) => h.headers.referer ?? ''))];
        out.evilDocs = site.hits.filter((h) => h.host === 'evil.example.org').map((h) => h.path);
        out.sw = site.hits.filter((h) => h.path === '/sw.js').length;
    }

    if (on('nav')) {
        const cases = navCases(site.lanPort);
        const nav: Record<string, { want: string; got: string }> = {};
        const before = site.hits.length;
        for (const [name, code, want, o] of cases) {
            await open({ ...(o ?? {}) }); await page(code); await sleep(500);
            const s = last();
            nav[name] = { want, got: s?.state === 'stopped' ? `stopped ${s.why}` : slots.current(me)?.contents?.getURL() ?? 'closed' };
        }
        out.nav = nav; out.navEvil = site.hits.slice(before).filter((h) => h.host === 'evil.example.org').map((h) => h.path);
        // A reload that is sent to the sign-in page: the page from before stays, and the app is told so.
        await open({ url: 'https://club.org/turns' }); slots.go(me, { slot: `s${n}`, to: 'reload' }); await sleep(500);
        out.reloadElsewhere = `${last()?.state} ${slots.current(me)?.contents?.getURL()}`;
        // Taken off the list while open; back into a page that is no longer listed.
        await open({ links: 'listed' }); await page(`location='https://deep.harbor.net/x'`); await sleep(400);
        await slots.set(me, { slot: `s${n}`, sites: [SITES[1]] }); slots.go(me, { slot: `s${n}`, to: 'back' }); await sleep(400);
        out.backToUnlisted = slots.current(me)?.contents?.getURL() ?? 'closed';
        await slots.set(me, { slot: `s${n}`, sites: [] }); await sleep(100); out.switchedOff = `${last()?.state} ${last()?.why}`;
    }

    if (on('states')) {
        const st: Record<string, string> = {};
        for (const [k, u] of STATES) {
            await open({ url: u }); if (k === 'page that hangs') await sleep(400); else await sleep(300);
            const s = last(); st[k] = `${s?.state}${s?.why ? ' ' + s.why : ''}`;
        }
        out.states = st;
    }

    const type = async (t: string) => { xdo('type', '--delay', '15', t); await sleep(250); };
    if (on('fields')) {
        await open({ url: 'https://club.org/fields' }); await sleep(900);
        await page(`setTimeout(()=>{later.type='password'},10)`); await sleep(200);
        const boxes = await page<Record<string, [number, number]>>(`Object.fromEntries([...document.querySelectorAll('body>input,label>input,#shadow,#decl,#decl2,#in,#x')].map(e=>{const r=e.getBoundingClientRect();return [e.id,[r.left+20,r.top+Math.min(14,r.height/2)+(e.localName==='iframe'?8:0)]]}))`) as Record<string, [number, number]>;
        for (const [, [x, y]] of Object.entries(boxes)) { await click(x, y); await type('hunter2'); }
        out.fields = await page(`({plain:plain.value,pw:pw.value,otp:otp.value,later:later.value,named:named.value,labelled:labelled.value,dots:dots.value,closedShadow:spw.value,closedInTheHtml:dpw.value+dpw2.value,frame:document.getElementById('in').contentDocument.getElementById('ipw').value,text:pw.placeholder})`);
        out.fieldsCrossFrame = await page(`new Promise(ok=>{onmessage=e=>ok(e.data.xpw);x.contentWindow.postMessage('','*');setTimeout(()=>ok('no answer'),800)})`);
        // Focus by script, then type: no click needed.
        for (const id of ['pw', 'otp', 'dots']) { await page(`${id}.disabled=false;${id}.focus()`); await type('abc'); }
        for (const id of ['spw', 'dpw', 'dpw2']) { await page(`${id}.focus()`); await type('abc'); }
        out.fieldsAfterFocus = await page(`({pw:pw.value,otp:otp.value,dots:dots.value,closedShadow:spw.value,closedInTheHtml:dpw.value+dpw2.value})`);
        out.fieldsHeard = await page(`heard.filter(h=>/^(keydown|input):(pw|otp|dots|spw|later|labelled|named)/.test(h)).length`);
        // Pasting: a real clipboard, a real shortcut.
        const { clipboard } = await import('electron'); clipboard.writeText('SECRETCLIP'); clipboard.writeText('SECRETCLIP', 'selection');
        await page(`plain.value=''`); await click(...(boxes.plain)); xdo('key', 'ctrl+v'); await sleep(150); xdo('key', 'shift+Insert'); await sleep(150); await click(...boxes.plain, 2);
        out.pasted = await page(`plain.value`);
    }

    if (on('picture')) {
        const { nativeImage } = await import('electron');
        const shoot = async (p: string, extra: Record<string, unknown> = {}) => {
            const t = Date.now();
            const r = await slots.snapshot(me, { url: p.startsWith('https') ? p : `https://club.org${p}`, sites: SITES, dark: false, ...extra });
            if (!r) return { got: false, ms: Date.now() - t };
            const px = nativeImage.createFromBuffer(Buffer.from(r.bytes)).resize({ width: 1, height: 1, quality: 'best' }).toBitmap();
            return { got: true, ms: Date.now() - t, size: r.bytes.length, width: r.width, height: r.height, rgb: [px[2], px[1], px[0]] };
        };
        const pic: Record<string, unknown> = {};
        // Somebody is using the page: they type into it. The picture is of a new view, and their keys stay theirs.
        await open({ url: 'https://club.org/mine', links: 'page' }); await sleep(600); await click(100, 320); await type('secret'); await sleep(200);
        const used = slots.current(me)?.contents;
        pic.memberSees = await page(`d.style.background`);
        const focused = () => [win.webContents.isFocused(), !!used?.isFocused()];
        const before = focused();
        pic.mine = await shoot('/mine');
        pic.memberFocus = [before, focused()]; pic.memberViewKept = slots.current(me)?.contents === used;
        slots.close(me, { slot: `s${n}` });
        await win.webContents.executeJavaScript(`own.value='';own.focus()`); win.webContents.focus(); await sleep(100);
        const during = shoot('/rich'); await sleep(900); await type('abc'); pic.rich = await during;
        pic.ownerTyped = await win.webContents.executeJavaScript('own.value');
        for (const p of ['/blank', '/banner', '/adult-meta', '/adult-header', '/refuse', '/broken', '/to-login', '/to-evil', '/to-lan', '/hop?n=3', 'https://evil.example.org/x', '/login', '/hang', '/forever', '/hopok?n=3']) pic[p] = await shoot(p);
        pic.outsideWithin = await shoot('/rich', { within: '/menu' });
        const two = await Promise.all([shoot('/rich'), shoot('/rich')]); pic.twoAtOnce = two.map((x) => x.got).sort();
        await sleep(800); pic.viewsLeft = webContents.getAllWebContents().map((w) => w.getURL().slice(0, 40));
        pic.requestsToEvil = site.hits.filter((h) => h.host === 'evil.example.org').length;
        out.picture = pic;
    }

    if (on('start')) {
        const st: Record<string, unknown> = {};
        const picked = () => slots.picked(me, { slot: `s${n}` });
        /** The address once the page is there; what it is after five seconds when it never comes (a busy computer needs more than half a second). */
        const arrives = async (want: string) => { for (let i = 0; i < 50 && picked()?.url !== want; i++) await sleep(100); return picked()?.url; };
        const at = async (id: string) => await page<[number, number]>(`(()=>{const r=document.getElementById('${id}').getBoundingClientRect();return [r.left+r.width/2,r.top+r.height/2]})()`) as [number, number];
        await open({}); st.asOpened = picked();
        await click(...await at('two')); await sleep(500); st.afterALink = picked();
        await sleep(WebLimits.PRESS_MS + 500); await page(`history.pushState({},'','/changed?sid=abc123')`); await sleep(300); st.scriptJustBefore = picked();
        await page(`history.replaceState({},'','/long/'+'a'.repeat(5000))`); await sleep(300); st.veryLong = picked()?.url.length ?? null;
        await page(`history.replaceState({},'','/%00%0d%0a/%E2%80%AEfdp.exe?q=<script>#x')`); await sleep(300); st.strange = picked()?.url;
        await open({}); await click(...await at('q')); await type('my secret'); xdo('key', 'Return'); await sleep(600); st.afterTyping = picked();
        await open({}); await page(`location.href='/hopok?n=3'`); await sleep(900); st.redirects = picked();
        await open({ links: 'site' }); await click(...await at('two')); await arrives('https://club.org/page2?x=1'); await sleep(200); xdo('key', 'alt+Left'); const back = await arrives('https://club.org/nav'); xdo('key', 'alt+Right'); const fwd = await arrives('https://club.org/page2?x=1'); xdo('key', 'alt+Home'); await arrives('https://club.org/nav'); st.altKeys = [back, fwd, picked()?.url];
        await open({ url: 'https://club.org/nav', input: 'scroll' }); await page(`location.href='/page2'`); await sleep(600); slots.focus(me, { slot: `s${n}` }); await sleep(100); xdo('key', 'alt+Left'); await sleep(500); st.altScrollOnly = picked()?.url;
        out.start = st;
    }

    const everything = async () => {
        const t = { before: await page<number>('scrollY') };
        await click(300, 30); await type('abc'); await click(300, 120); await click(300, 30, 3); await click(300, 320); await type('xyz'); await click(300, 220);
        xdo('mousemove', '300', '320'); for (let i = 0; i < 5; i++) xdo('click', '5'); await sleep(400);
        xdo('key', 'Tab'); xdo('key', 'Return'); await sleep(150); xdo('key', 'Next'); await sleep(400);
        // Touch, through the browser's own input path.
        const wc = slots.current(me)?.contents;
        const touch = (type: string, touchPoints: unknown[]) => Promise.race([wc?.debugger.sendCommand('Input.dispatchTouchEvent', { type, touchPoints }).catch(() => undefined), sleep(400)]);
        for (const y of [30, 120]) { await touch('touchStart', [{ x: 300, y }]); await touch('touchEnd', []); }
        await sleep(300);
        return { heard: await page('heard'), frame: await page('frameHeard'), value: await page('t.value'), scrolled: Number(await page<number>('scrollY')) - Number(t.before), url: slots.current(me)?.contents?.getURL(), focusInPage: slots.current(me)?.contents?.isFocused(), own: await win.webContents.executeJavaScript('own.value') };
    };
    if (on('input')) {
        for (const input of (process.env.WEB_INPUTS?.split(',') ?? ['view', 'scroll', 'full']) as Array<'view' | 'scroll' | 'full'>) {
            await win.webContents.executeJavaScript(`own.value='';own.focus()`); win.webContents.focus();
            await open({ url: 'https://club.org/input', input, links: 'page' }); await sleep(700);
            // Someone is typing in Cipherline and clicks on the page: where do the next keys go?
            await win.webContents.executeJavaScript('own.focus()'); win.webContents.focus(); await sleep(100); await type('q'); if (process.env.WEB_DEBUG) { for (const [n, w] of [['owner', win.webContents], ['page', slots.current(me)?.contents]] as const) for (const ev of ['focus', 'blur'] as const) w?.on(ev as 'focus', () => console.log(`FOCUS ${n} ${ev}`)); } await click(300, 520); await type('r');
            out['typing in Cipherline, then a click on the page: ' + input] = { own: await win.webContents.executeJavaScript('own.value'), ownerFocused: win.webContents.isFocused(), pageFocused: slots.current(me)?.contents?.isFocused() };
            await page('heard={};frameHeard={}');
            out['input ' + input] = await everything();
        }
        await open({ url: 'https://club.org/rewrite', input: 'scroll', links: 'page' }); await sleep(900); out['input scroll, page rewrote itself'] = { ...await everything(), field: await page('pw.disabled') };
        // Switched while open, and after the page loaded itself again.
        await open({ url: 'https://club.org/input', input: 'full', links: 'page' }); await sleep(500);
        await slots.set(me, { slot: `s${n}`, input: 'view' }); await page(`heard={};frameHeard={};t.value=''`); await page('location.reload()'); await sleep(900);
        await win.webContents.executeJavaScript(`own.value=''`);
        out['input switched to view, reloaded'] = await everything();
    }

    if (on('present')) {
        const f: Record<string, string[]> = {}; const follow = () => events.filter((e) => e.type === 'followed').map((e) => (e as { url: string }).url);
        const at = async (id: string) => await page<[number, number]>(`(()=>{const r=document.getElementById('${id}').getBoundingClientRect();return [r.left+r.width/2,r.top+r.height/2]})()`) as [number, number];
        await open({}); await click(...await at('two')); await sleep(500); f['real click on a link'] = follow();
        await open({}); await page('two.click()'); await sleep(500); f['script clicks the link by itself'] = follow();
        await open({}); await click(...await at('slow')); await sleep(2600); f['real click on a link of a slow website'] = follow();
        await open({}); await click(...await at('q')); await type('my secret'); xdo('key', 'Return'); await sleep(600); f['typed search'] = follow(); out.searchUrl = slots.current(me)?.contents?.getURL();
        await page(`document.body.insertAdjacentHTML('afterbegin','<a id=later href="/after?t=my+secret" style="font-size:40px">next</a>')`); await click(...await at('later')); await sleep(500); f['real click after typing'] = follow();
        out.followed = f;
    }

    if (on('memory')) {
        const rss = () => Math.round(process.memoryUsage().rss / 1048576);
        const all = () => Math.round(app.getAppMetrics().reduce((a, m) => a + m.memory.workingSetSize, 0) / 1024);
        const rounds = Number(process.env.WEB_ROUNDS ?? 40); const m: number[][] = [[rss(), all()]];
        for (let i = 0; i < rounds; i++) { await open({ url: 'https://club.org/page2' }); slots.close(me, { slot: `s${n}` }); await sleep(150); if ((i + 1) % 10 === 0) { await sleep(800); m.push([rss(), all()]); } }
        out.memoryFreshProfiles = m;
        await open({ url: 'https://club.org/nav', links: 'listed' }); await sleep(500); const r0 = [rss(), all()];
        for (let i = 0; i < rounds * 3; i++) { await slots.open(me, { ...base({ url: i % 2 ? 'https://club.org/page2' : 'https://deep.harbor.net/p', links: 'listed' }), slot: slots.current(me)!.id }); n--; await sleep(120); }
        await sleep(1500); out.memoryRotation = [r0, [rss(), all()]];
    }

    // A screen on a wall: WEB_MINUTES of rotation, a new page every 10 s (WEB_STAY), every sixth time (WEB_FRESH) with a new throw-away profile. Not part of the default run.
    if (only.includes('hour')) {
        const sample = () => { const m = app.getAppMetrics(); const mb = (f: (t: string) => boolean) => Math.round(m.filter((x) => f(x.type)).reduce((a, x) => a + x.memory.workingSetSize, 0) / 1024); return { main: mb((t) => t === 'Browser'), pages: mb((t) => t === 'Tab'), rest: mb((t) => t !== 'Browser' && t !== 'Tab'), processes: m.length }; };
        const rows: Array<{ min: number; main: number; pages: number; rest: number; processes: number }> = []; const t0 = Date.now(); let turns = 0, shown = 0;
        const urls = ['https://club.org/rich?1', 'https://deep.harbor.net/rich?2', 'https://club.org/rich?3'];
        await open({ url: urls[0], links: 'listed', input: 'view' });
        while (Date.now() - t0 < Number(process.env.WEB_MINUTES ?? 60) * 60_000) {
            turns++;
            if (turns % Number(process.env.WEB_FRESH ?? 6) === 0) await open({ url: urls[turns % 3], links: 'listed', input: 'view' });
            else { events.length = 0; await slots.open(me, { ...base({ url: urls[turns % 3], links: 'listed', input: 'view' }), slot: slots.current(me)?.id ?? `s${n}` }); n--; for (let i = 0; i < 60 && last()?.state !== 'ready'; i++) await sleep(100); }
            if (last()?.state === 'ready') shown++;
            await sleep(Number(process.env.WEB_STAY ?? 9000));
            if (turns % Number(process.env.WEB_EVERY ?? 12) === 1) { rows.push({ min: Math.round((Date.now() - t0) / 60_000), ...sample() }); console.log('WEB_ROW ' + JSON.stringify(rows.at(-1))); }
        }
        out.hour = { turns, shown, rows };
    }

    if (process.env.WEB_SHOT) { await open({ url: 'https://club.org/fields' }); await sleep(800); xdo('mousemove', '900', '650'); fs.writeFileSync(process.env.WEB_SHOT, execFileSync('import', ['-window', 'root', 'png:-'], { maxBuffer: 1e8 })); }
    out.opened = openedList(); out.lanHits = site.lanHits; out.udp = site.udp(); out.realDns = site.asked.filter((h) => /127\.|localhost|local$|192\.168|169\.254|intranet/.test(h));
    console.log('WEB_RESULT ' + JSON.stringify(out));
    app.exit(0);
})().catch((e) => { console.log('WEB_ERROR ' + String(e && (e as Error).stack)); app.exit(1); });
