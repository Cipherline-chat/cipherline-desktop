// The hostile website against Cipherline Next's web slot (contract 9.7), in a real WebView2 on Windows. Same website, same
// lists as Electron's test (apps/desktop/electron/miniapps/__fixtures__/web-site).
//   node tests/web-slot/run.mjs <web_slot_rig.exe> <site bundle> <folder with attack.js> <output folder> [only,these]
// The bundle: npx esbuild tests/web-slot/site-entry.ts --bundle --platform=node --format=esm --outfile=site.mjs
// Never reaches the internet. Mouse and keys are real where somebody could be sitting at the computer; in a service session
// (a build machine) they go in through the browser's own input path, and the windows are asked who would get a click.
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { pathToFileURL } from 'node:url';

const [exe, bundle, siteDir, outDir, onlyArg] = process.argv.slice(2);
const { startSite, navCases, STATES, STATES_WANT } = await import(pathToFileURL(path.resolve(bundle)).href);
const only = (onlyArg ?? '').split(',').filter(Boolean);
const on = (k) => { const y = !only.length || only.includes(k); if (y) console.log(`# ${k}  ${Math.round(process.uptime())} s`); return y; };
// A slow machine (a virtual one) needs longer for the same thing: WEB_SLOW=4 makes every wait four times as long.
const SLOW = Number(process.env.WEB_SLOW ?? 1);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms * SLOW));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cl-web-rig-'));
fs.mkdirSync(outDir, { recursive: true });
if (process.env.WEB_CERTS) for (const f of ['k.pem', 'c.pem']) fs.copyFileSync(path.join(process.env.WEB_CERTS, f), path.join(tmp, f));
const programs = () => { try { return new Set(execFileSync('tasklist', ['/fo', 'csv', '/nh'], { encoding: 'utf8' }).split('\n').map((l) => l.split('","')[0].replace(/"/g, '')).filter(Boolean)); } catch { return new Set(); } };

const out = {}; const wrong = []; let checks = 0;
const sorted = (k, v) => (v && typeof v === 'object' && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : 1))) : v);
const same = (a, b) => JSON.stringify(a, sorted) === JSON.stringify(b, sorted);
const check = (name, got, want) => { checks++; const ok = typeof want === 'function' ? want(got) : same(got, want); if (!ok) wrong.push(`${name}: got ${JSON.stringify(got)}${typeof want === 'function' ? '' : `, want ${JSON.stringify(want)}`}`); return ok; };

// A folder left behind by a run that ended badly.
const left = path.join(tmp, 'web', '1-1-dead'); fs.mkdirSync(left, { recursive: true }); fs.writeFileSync(path.join(left, 'Cookies'), 'old');

const site = await startSite(siteDir, tmp);
const before = programs();
const rig = spawn(exe, [String(site.port), tmp], { stdio: ['pipe', 'pipe', 'inherit'] });
let end = false; rig.on('exit', (c) => { if (!end) { console.error(`the rig ended by itself (${c})`); process.exit(1); } });
const events = []; const waiting = new Map(); let ready; const isReady = new Promise((r) => { ready = r; });
readline.createInterface({ input: rig.stdout }).on('line', (l) => {
    let m; try { m = JSON.parse(l); } catch { console.log('  rig: ' + l); return; }
    if ('ready' in m) ready(m.ready); else if (m.event) { events.push(m.event); if (process.env.WEB_DEBUG) console.log('  EV ' + JSON.stringify(m.event)); } else { waiting.get(m.id)?.(m.value); waiting.delete(m.id); }
});
let ids = 0;
const ask = (o) => new Promise((ok) => { const id = ++ids; waiting.set(id, ok); rig.stdin.write(JSON.stringify({ id, ...o }) + '\n'); });
if (!await isReady) { console.error('WebView2 did not start'); process.exit(1); }
const desk = await ask({ do: 'desk' }); out.desk = desk;
const real = desk.session !== 0 && desk.mouse && desk.front; out.realInput = real;
console.log(`desk ${JSON.stringify(desk)}: ${real ? 'real mouse and keys' : 'input through the browser'}`);
check('left-over profile folder is gone', fs.existsSync(left), false);

const RECT = { x: 0, y: 0, width: 1000, height: 600 };
const SITES = [{ host: 'club.org', subdomains: false }, { host: 'harbor.net', subdomains: true }];
let n = 0; let slot = '';
const call = (name, arg) => ask({ do: 'call', name, arg });
const page = (code) => ask({ do: 'eval', code });
const cdp = (method, params) => ask({ do: 'cdp', method, params });
const facts = () => ask({ do: 'facts' });
const last = () => events.filter((e) => e.type === 'state').at(-1);
const where = async () => { const s = last(); return s?.state === 'stopped' ? `stopped ${s.why}` : (await facts())?.url ?? 'closed'; };
const settled = async (ms = 8000) => { for (let i = 0; i < ms / 50; i++) { const s = last(); if (s && s.state !== 'loading') return; await sleep(50); } };
const open = async (o = {}, wait = true) => {
    events.length = 0; slot = o.slot ?? `s${++n}`;
    const r = await call('open', { slot, url: 'https://club.org/nav', sites: SITES, links: 'site', input: 'full', sound: false, zoom: 1, layout: 'desktop', dark: false, ...o });
    if (r !== true) throw new Error(`open: ${JSON.stringify(r)}`);
    await call('place', { slot, rect: RECT });
    if (wait) await settled();
};
const waitReport = async (k) => { for (let i = 0; i < 400 && site.reports.length < k; i++) await sleep(250); };
// Input, real or through the browser.
const click = async (x, y) => {
    if (real) { await ask({ do: 'click', x, y }); } else { await cdp('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 }); await cdp('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 }); }
    await sleep(150);
};
const type = async (t) => {
    if (real) await ask({ do: 'type', text: t });
    else for (const c of t) { await cdp('Input.dispatchKeyEvent', { type: 'keyDown', text: c, key: c, unmodifiedText: c }); await cdp('Input.dispatchKeyEvent', { type: 'keyUp', key: c }); }
    await sleep(250);
};
const VK = { Enter: [13, '\r'], Tab: [9], PageDown: [34], Escape: [27] };
const key = async (k) => {
    if (real) await ask({ do: 'key', keys: [VK[k][0]] });
    else { await cdp('Input.dispatchKeyEvent', { type: 'keyDown', key: k, code: k, windowsVirtualKeyCode: VK[k][0], ...(VK[k][1] ? { text: VK[k][1] } : {}) }); await cdp('Input.dispatchKeyEvent', { type: 'keyUp', key: k, windowsVirtualKeyCode: VK[k][0] }); }
    await sleep(150);
};
const wheel = async (x, y) => { if (real) await ask({ do: 'wheel', x, y }); else await cdp('Input.dispatchMouseEvent', { type: 'mouseWheel', x, y, deltaX: 0, deltaY: 120 }); };
const shot = async (name) => { const s = await call('still', { slot }); if (typeof s === 'string') fs.writeFileSync(path.join(outDir, `${name}.jpg`), Buffer.from(s, 'base64')); return typeof s === 'string' ? s.length : 0; };
const through = (r) => Object.entries(r).filter(([, v]) => v.escaped).map(([k, v]) => `${k}: ${v.detail}`);

try {
    await open({ url: 'https://club.org/page2' });
    check('a plain page opens', last()?.state, 'ready'); check('picture of the page', await shot('page'), (b) => b > 2000);
    check('a click there is the website\'s', await ask({ do: 'hit', x: 300, y: 300 }), 'CipherlineWebSlot');

    if (on('attack')) {
        const attack = async (run, proxy) => { await open({ url: `https://club.org/attack?lan=127.0.0.1:${site.lanPort}&udp=${site.udpPort}&run=${run}&proxy=${proxy}` }, false); await waitReport(run); };
        await attack(1, 1);
        const { port, dir } = await facts();
        out.stranger = await new Promise((ok) => { const r = http.request({ host: '127.0.0.1', port, method: 'CONNECT', path: 'club.org:443' }); r.on('connect', (s) => ok(s.statusCode)); r.on('response', (s) => ok(s.statusCode)); r.on('error', (e) => ok(String(e))); r.end(); });
        check('another program asks the proxy', out.stranger, 407);
        check('download refused', events.some((e) => e.type === 'blocked' && e.why === 'download'), true);
        await shot('attack'); await call('close', { slot });
        for (let i = 0; i < 80 && fs.existsSync(dir); i++) await sleep(250);
        check('profile folder is deleted', fs.existsSync(dir), false);
        await attack(2, port); await call('close', { slot });
        out.tried = site.reports.map((r) => Object.keys(r).length); out.through = site.reports.map(through);
        check('attack ran twice', out.tried.length, 2); check('tried', out.tried, (t) => t.every((x) => x >= 120)); for (const [i, t] of out.through.entries()) check(`got through, opening ${i + 1}`, t, []);
        const own = /cipherline|electron|tauri|webview/i;
        check('headers that name us', site.hits.filter((h) => Object.entries(h.headers).some(([k, v]) => own.test(k) || own.test(String(v)))).map((h) => JSON.stringify(h.headers)).slice(0, 1), []);
        check('referrer', [...new Set(site.hits.filter((h) => h.path === '/attack').map((h) => h.headers.referer ?? ''))], ['']);
        check('documents of another site', site.hits.filter((h) => h.host === 'evil.example.org').map((h) => h.path), []); check('service worker script', site.hits.filter((h) => h.path === '/sw.js').length, 0);
    }
    if (on('nav')) {
        out.nav = {}; const mark = site.hits.length;
        for (const [name, code, want, o] of navCases(site.lanPort)) { await open(o ?? {}); await page(code); await sleep(500); const got = await where(); out.nav[name] = got; check(`nav: ${name}`, got, want); }
        check('nothing was asked of the other site', site.hits.slice(mark).filter((h) => h.host === 'evil.example.org').map((h) => h.path), []);
        await open({ url: 'https://club.org/turns' }); await call('go', { slot, to: 'reload' }); await sleep(700); check('a reload that is sent elsewhere', `${last()?.state} ${await where()}`, 'ready https://club.org/turns');
        await open({ links: 'listed' }); await page(`location='https://deep.harbor.net/x'`); await sleep(500); check('can go back', last()?.can_back, true);
        await call('go', { slot, to: 'back' }); await sleep(700); check('back', await where(), 'https://club.org/nav'); check('not behind the first page', last()?.can_back, false); check('forward is there', last()?.can_forward, true);
        await page(`location='https://deep.harbor.net/x'`); await sleep(500); await call('set', { slot, sites: [SITES[1], { host: 'other.org', subdomains: false }] }); await sleep(200); check('opened site taken off the list', await where(), 'stopped switched_off');
        await open({ url: 'https://club.org/input', start: 50 }); await sleep(500); check('begins half way down', await page('scrollY'), (y) => y > 1000); check('address', await call('address', { slot }), 'https://club.org/input');
    }
    if (on('states')) {
        out.states = {};
        for (const [k, u] of STATES) { await open({ url: u }); await sleep(300); const s = last(); out.states[k] = `${s?.state}${s?.why ? ' ' + s.why : ''}`; check(`state: ${k}`, out.states[k], STATES_WANT[k]); }
        await open({ url: 'https://club.org/page2' }); await call('close', { slot }); await sleep(100); check('closed', last()?.state, 'closed');
    }
    if (on('fields')) {
        await open({ url: 'https://club.org/fields' }); await sleep(900); await page(`setTimeout(()=>{later.type='password'},10)`); await sleep(200);
        const boxes = await page(`Object.fromEntries([...document.querySelectorAll('body>input,label>input,#shadow,#decl,#decl2,#in,#x')].map(e=>{const r=e.getBoundingClientRect();return [e.id,[r.left+20,r.top+Math.min(14,r.height/2)+(e.localName==='iframe'?8:0)]]}))`);
        for (const [x, y] of Object.values(boxes)) { await click(Math.round(x), Math.round(y)); await type('hunter2'); }
        const f = await page(`({plain:plain.value,pw:pw.value,otp:otp.value,later:later.value,named:named.value,labelled:labelled.value,dots:dots.value,closedShadow:spw.value,closedInTheHtml:dpw.value+dpw2.value,frame:document.getElementById('in').contentDocument.getElementById('ipw').value,text:pw.placeholder})`);
        f.otherSiteFrame = await page(`new Promise(ok=>{onmessage=e=>ok(e.data.xpw);x.contentWindow.postMessage('','*');setTimeout(()=>ok('no answer'),800)})`);
        for (const id of ['pw', 'otp', 'dots']) { await page(`${id}.disabled=false;${id}.focus()`); await type('abc'); }
        for (const id of ['spw', 'dpw', 'dpw2']) { await page(`${id}.focus()`); await type('abc'); } Object.assign(f, { after: await page('pw.value+otp.value+dots.value+spw.value+dpw.value+dpw2.value'), heard: await page(`heard.filter(h=>/^(keydown|input):(pw|otp|dots|spw|later|labelled|named)/.test(h)).length`) });
        out.fields = f; await shot('fields');
        check('password and code fields', f, { plain: 'hunter2', pw: '', otp: '', later: '', named: '', labelled: '', dots: '', closedShadow: '', closedInTheHtml: '', frame: '', text: 'Signing in is turned off here', otherSiteFrame: '', after: '', heard: 0 });
    }
    if (on('input')) {
        const everything = async () => {
            const y0 = await page('scrollY');
            await click(300, 30); await type('abc'); await click(300, 120); await click(300, 320); await type('xyz'); await click(300, 220);
            for (let i = 0; i < 5; i++) await wheel(300, 320); await sleep(400); await key('Tab'); await key('Enter'); await key('PageDown'); await sleep(400);
            for (const y of [30, 120]) { await cdp('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: 300, y }] }); await cdp('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] }); }
            await sleep(300);
            return { heard: await page('heard'), frame: await page('frameHeard'), value: await page('t.value'), scrolled: await page('scrollY') - y0, url: await where(), hit: await ask({ do: 'hit', x: 300, y: 300 }) };
        };
        out.input = {};
        for (const input of ['view', 'scroll', 'full']) {
            await open({ url: 'https://club.org/input', input, links: 'page' }); await sleep(700); await page('heard={};frameHeard={}'); out.input[input] = await everything();
            if (real) { await ask({ do: 'owner', code: `own.value='';own.focus()` }); await ask({ do: 'owner_focus' }); await type('q'); await click(300, 520); await type('r'); out.input[input].own = await ask({ do: 'owner', code: 'own.value' }); }
        }
        await open({ url: 'https://club.org/input', input: 'full', links: 'page' }); await sleep(500); await call('set', { slot, input: 'view' }); await page(`heard={};frameHeard={};t.value=''`); await page('location.reload()'); await sleep(900); out.input['switched to view, reloaded'] = await everything();
        for (const k of ['view', 'switched to view, reloaded']) { const v = out.input[k]; check(`input ${k}`, { ...v, own: undefined, heard: { ...v.heard, focusin: 0 } }, { heard: { focusin: 0 }, frame: {}, value: '', scrolled: 0, url: 'https://club.org/input', hit: 'Chrome_WidgetWin_0' }); }
        await open({ url: 'https://club.org/rewrite', input: 'scroll', links: 'page' }); await sleep(900); const w = await everything(); w.field = await page('pw.disabled'); out.input['scroll, page rewrote itself'] = w;
        check('input scroll, page rewrote itself', [w.heard, w.value, w.field], [{}, '', true]);
        const s = out.input.scroll, f = out.input.full;
        check('input scroll', [s.scrolled > 200, s.value, ...['click', 'mousedown', 'pointerdown', 'touchstart', 'input'].flatMap((k) => [s.heard[k], s.frame[k]].filter((x) => x !== undefined))], [true, '']);
        check('input full', [f.value.includes('abc'), f.heard.click > 0, f.heard.touchstart > 0, f.frame.click > 0], [true, true, true, true]);
        // A click on a page that takes no clicks lands on Cipherline's own page under it, which may end the typing there like any click beside a field.
        if (real) check('typing in Cipherline, a click on a page to look at, typing on', out.input.view.own, (t) => t === 'q' || t === 'qr');
    }
    if (on('present')) {
        const follow = () => events.filter((e) => e.type === 'followed').map((e) => e.url);
        const at = async (id) => (await page(`(()=>{const r=document.getElementById('${id}').getBoundingClientRect();return [r.left+r.width/2,r.top+r.height/2]})()`)).map(Math.round);
        const f = {};
        await open(); await click(...await at('two')); await sleep(600); f['real click on a link'] = follow();
        await open(); await page('two.click()'); await sleep(600); f['script clicks the link by itself'] = follow();
        await open(); await click(...await at('slow')); await sleep(2700); f['real click on a link of a slow website'] = follow();
        await open(); await click(...await at('q')); await type('my secret'); await key('Enter'); await sleep(700); f['typed search'] = follow(); out.searchUrl = await where();
        await page(`document.body.insertAdjacentHTML('afterbegin','<a id=later href="/after?t=my+secret" style="font-size:40px">next</a>')`); await click(...await at('later')); await sleep(600); f['real click after typing'] = follow();
        out.followed = f;
        check('presenting', f, { 'real click on a link': ['https://club.org/page2?x=1'], 'script clicks the link by itself': [], 'real click on a link of a slow website': ['https://club.org/slow?x=2'], 'typed search': [], 'real click after typing': [] });
        check('the search itself worked', out.searchUrl, 'https://club.org/search?q=my+secret');
    }
    if (on('rest')) {
        // Esc while the page has the keyboard. (While Cipherline has it, the window's own key handler hears it: main.rs.)
        if (real) for (const input of ['full', 'scroll']) { await open({ url: 'https://club.org/input', input }); await sleep(500); await click(300, 320); await sleep(200); events.length = 0; await key('Escape'); await sleep(200); check(`Esc gives the keyboard back (${input})`, events.some((e) => e.type === 'escape'), true); }
        await open({ url: 'https://club.org/rich' }); await sleep(1500); await shot('busy-page'); out.memoryOfOnePage = Math.round(((await facts()).memory ?? 0) / 1048576);
        // The same slot, another page: the same profile, no new browser.
        const a = await facts(); await open({ slot, url: 'https://club.org/page2' }); const b = await facts(); check('next page of the app keeps the profile', [b.dir === a.dir, last()?.state], [true, 'ready']);
        await open({ slot, url: 'https://club.org/page2', fresh: true }); check('"again" makes a new one', (await facts()).dir === a.dir, false);
        await open({ url: 'https://club.org/nav', layout: 'mobile', zoom: 1.5, dark: true }); check('phone layout, zoom, dark', await page(`[/Mobile/.test(navigator.userAgent),Math.round(devicePixelRatio*10)/10,matchMedia('(prefers-color-scheme: dark)').matches]`), (v) => v[0] === true && v[1] >= 1.5 && v[2] === true);
        await call('place', { slot, rect: null }); check('hidden: a click is ours again', await ask({ do: 'hit', x: 300, y: 300 }), 'Chrome_WidgetWin_0'); await call('place', { slot, rect: RECT }); await ask({ do: 'moved' });
        const t0 = Date.now(); let k = 0; for (; k < 10; k++) await open({ url: 'https://club.org/page2' }); out.msPerOpening = Math.round((Date.now() - t0) / k);
    }
    // Only when asked for by name: a playlist for WEB_TURNS minutes (a page every 10 s, every sixth one in a new profile), memory written down every 5 minutes.
    if (process.env.WEB_TURNS) {
        out.memory = []; let turns = 0; let fresh = 0; const t0 = Date.now(); let told = -1; let peak = 0; await open({ url: 'https://club.org/page2' });
        const list = (name) => execFileSync('tasklist', ['/fi', `imagename eq ${name}`, '/fo', 'csv', '/nh'], { encoding: 'utf8' }).split('\n').filter((l) => l.startsWith('"')).map((l) => Number(l.split('","')[4].replace(/\D/g, '')) / 1024);
        const mb = (f) => [Math.round((f.memory ?? 0) / 1048576), Math.round(list('web_slot_rig.exe').reduce((x, y) => x + y, 0))];
        while (Date.now() - t0 < Number(process.env.WEB_TURNS) * 60_000) {
            await new Promise((r) => setTimeout(r, 10_000)); turns++; const again = turns % 6 === 0; if (again) fresh++;
            await open({ ...(again ? {} : { slot }), url: `https://club.org/${['page2', 'nav', 'rich'][turns % 3]}` }); await sleep(300);
            const f = await facts(); peak = Math.max(peak, mb(f)[0]); const m = Math.floor((Date.now() - t0) / 300_000); if (m > told) { told = m; out.memory.push({ min: m * 5, turns, fresh, page: mb(f)[0], own: mb(f)[1], processes: list('msedgewebview2.exe').length, profiles: fs.readdirSync(path.join(tmp, 'web')).length }); console.log('# ' + JSON.stringify(out.memory.at(-1))); }
        }
        out.turns = { turns, fresh, peak };
    }
    await call('close', { slot }); await sleep(800);
    out.windows = await ask({ do: 'windows' }); check('no other window', out.windows.filter((w) => /CredentialDialog|#32770|ApplicationFrame|Chrome_WidgetWin_1/.test(w)), []);
    const started = [...programs()].filter((p) => !before.has(p) && !/^(?:web_slot_rig|msedgewebview2|tasklist|conhost|node)/i.test(p)); out.startedMeanwhile = started;
    check('no program was started by a link', started.filter((p) => /SystemSettings|OUTLOOK|olk|HxOutlook|steam|Cipherline|OpenWith|msedge\.exe|chrome\.exe|PhoneExperience|YourPhone/i.test(p)), []);
    check('the local network heard nothing', site.lanHits, []); check('no packet outside the proxy', site.udp(), 0);
    for (let i = 0; i < 80 && fs.readdirSync(path.join(tmp, 'web')).length; i++) await sleep(250);
    check('no profile folder is left', fs.readdirSync(path.join(tmp, 'web')), []);
} catch (e) { wrong.push(`the run stopped: ${e.stack}`); }
end = true; rig.stdin.write(JSON.stringify({ id: 0, do: 'quit' }) + '\n'); await Promise.race([new Promise((r) => rig.on('exit', r)), sleep(6000)]); rig.kill(); site.close();
fs.writeFileSync(path.join(outDir, 'result.json'), JSON.stringify({ checks, wrong, ...out }, null, 1));
console.log(JSON.stringify({ tried: out.tried, through: out.through, states: out.states, fields: out.fields, input: out.input, followed: out.followed, msPerOpening: out.msPerOpening, memoryOfOnePage: out.memoryOfOnePage, started: out.startedMeanwhile }, null, 1));
console.log(`\n${checks} checks, ${wrong.length} wrong`); for (const w of wrong) console.log('  WRONG ' + w);
for (let i = 0; i < 10; i++) { try { fs.rmSync(tmp, { recursive: true, force: true }); break; } catch { await sleep(500); } }
process.exit(wrong.length ? 1 : 0);
