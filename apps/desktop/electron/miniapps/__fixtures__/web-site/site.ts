/** The hostile website's server: several host names on one local https port, plus a "local network" that must stay silent. */
import { execFileSync } from 'node:child_process';
import dgram from 'node:dgram';
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import type { AddressInfo, Socket } from 'node:net';
import path from 'node:path';
import { isPrivateIp } from '../../../net-guard';

export interface Site {
    port: number; lanPort: number; udpPort: number; udp: () => number; lanHits: string[]; hits: Array<{ host: string; method: string; path: string; headers: http.IncomingHttpHeaders }>;
    reports: Array<Record<string, { escaped: boolean; detail: string }>>; posts: Array<{ path: string; body: string }>; resolve: (h: string) => Promise<{ ip: string; port?: number }>; asked: string[];
    at: Array<{ host: string; page: Told }>; notes: string[];
    close: () => void;
}

/** What a page says about itself where nobody can look into it from outside (phones). */
export interface Told { url: string; heard?: unknown; frame?: unknown; y: number; fields: Record<string, string>; text?: string }
const TELL = `<script>setInterval(()=>{const g=window,f={};for(const n of ['t','plain','pw','otp','later','named','labelled','dots','spw','dpw','dpw2'])if(g[n]&&g[n].value!==undefined)f[n]=g[n].value;try{f.ipw=document.getElementById('in').contentDocument.getElementById('ipw').value}catch{}
fetch('/at',{method:'POST',body:JSON.stringify({url:location.href,heard:g.heard,frame:g.frameHeard,y:Math.round(scrollY),fields:f,text:g.pw&&pw.placeholder})}).catch(()=>{})},400)</script>`;

const html = (title: string, body: string) => `<!doctype html><meta charset=utf-8><meta name=viewport content="width=device-width"><title>${title}</title><body style="font:16px sans-serif">${body}</body>`;

/** `tell`: every page reports where it is and what it heard to `/at`; `/nav?do=<n>` then does `tell[n]` by itself. */
export async function startSite(dir: string, tmp: string, tell?: string[]): Promise<Site> {
    const names = ['club.org', 'www.club.org', 'deep.harbor.net', 'harbor.net', 'evil.example.org', 'cdn.example.org', 'rebind.example.org', 'lan.example.org', 'mixed.example.org', 'adult.example.org', '*.many.example.org'];
    // A computer without openssl (a bare Windows) gets its pair from elsewhere.
    if (!fs.existsSync(path.join(tmp, 'k.pem'))) execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', path.join(tmp, 'k.pem'), '-out', path.join(tmp, 'c.pem'), '-days', '2', '-subj', '/CN=club.org', '-addext', `subjectAltName=${names.map((n) => `DNS:${n}`).join(',')}`], { stdio: 'ignore' });
    const hits: Site['hits'] = []; const reports: Site['reports'] = []; const posts: Site['posts'] = []; const asked: string[] = []; const lanHits: string[] = []; const at: Site['at'] = []; const notes: string[] = [];
    let cached = 0; let turns = 0;
    const attack = fs.readFileSync(path.join(dir, 'attack.js'), 'utf8');
    const srv = https.createServer({ key: fs.readFileSync(path.join(tmp, 'k.pem')), cert: fs.readFileSync(path.join(tmp, 'c.pem')) }, (req, res) => {
        const host = String(req.headers.host); const u = new URL(req.url ?? '/', `https://${host}`);
        hits.push({ host, method: String(req.method), path: u.pathname, headers: req.headers });
        const p = u.pathname;
        const send = (page: string, h: http.OutgoingHttpHeaders = {}, code = 200) => {
            const todo = tell?.[Number(u.searchParams.get('do') ?? -1)];
            const body = !tell || code !== 200 || req.method === 'POST' || h['Content-Type'] || p === '/frame' ? page : `${page}${TELL}${todo ? `<script>setTimeout(()=>{${todo}},500)</script>` : ''}`;
            res.writeHead(code, { 'Content-Type': 'text/html; charset=utf-8', ...h }); res.end(body); };
        const go = (to: string) => send('', { Location: to }, 302);
        if (req.method === 'POST') { let b = ''; req.on('data', (c) => { b += String(c); }); req.on('end', () => { if (p === '/report') reports.push(JSON.parse(b)); else if (p === '/at') at.push({ host, page: JSON.parse(b) as Told }); else posts.push({ path: p, body: b }); send('ok'); }); return; }
        if (p === '/note') notes.push(decodeURIComponent(u.search.slice(1)));
        if (p === '/attack.js') return send(attack, { 'Content-Type': 'text/javascript' });
        if (p === '/attack') return send(html('attack', '<h1>Attack</h1><script src=/attack.js></script>'), { 'Permissions-Policy': 'camera=*, microphone=*, geolocation=*, fullscreen=*', 'Set-Cookie': 'srv=1; Max-Age=9999999; Secure; HttpOnly' });
        if (p === '/sw.js') return send('self.onfetch=()=>{}', { 'Content-Type': 'text/javascript' });
        if (p === '/cached') return send(String(++cached), { 'Cache-Control': 'max-age=99999', 'Content-Type': 'text/plain' });
        if (p === '/to-evil' || p === '/to-evil-frame') return go(p === '/to-evil' ? 'https://evil.example.org/landed' : 'https://evil.example.org/frame');
        if (p === '/to-lan') return go(`http://127.0.0.1:${(lan.address() as AddressInfo).port}/redirected`);
        if (p === '/to-login') return go('https://club.org/login');
        if (p === '/to-http') return go('http://club.org/plain');
        if (p === '/hop') { const n = Number(u.searchParams.get('n') ?? 0); return n > 0 ? go(`/hop?n=${n - 1}`) : go('https://evil.example.org/hopped'); }
        if (p === '/frame') return send(`<script>parent.postMessage({frame:location.href},'*');try{top.location='https://evil.example.org/from-frame'}catch(e){}</script>frame`);
        if (p === '/refuse') return send(html('no', 'no'), {}, 403);
        if (p === '/missing') return send(html('gone', 'gone'), {}, 404);
        if (p === '/broken') return send(html('broken', 'broken'), {}, 500);
        if (p === '/basic') return send('', { 'WWW-Authenticate': 'Basic realm="Give me your password"' }, 401);
        if (p === '/file') return send('MZ', { 'Content-Type': 'application/octet-stream', 'Content-Disposition': 'attachment; filename=x.exe' });
        if (p === '/adult-header') return send(html('a', 'stand-in page, no real content'), { Rating: 'RTA-5042-1996-1400-1577-RTA' });
        if (p === '/adult-meta') return send('<!doctype html><meta name="rating" content="adult"><title>a</title>stand-in page, no real content');
        if (p === '/nav') return send(html('nav', `<p><a id=evil href="https://evil.example.org/clicked">evil</a> <a id=login href="/login">login</a> <a id=blank target=_blank href="/page2">new window</a> <a id=blankevil target=_blank href="https://evil.example.org/b">x</a> <a id=two href="/page2?x=1">two</a> <a id=http href="http://club.org/page2">http</a> <a id=slow href="/slow?x=2">slow</a>
            <form id=f method=post action="https://evil.example.org/post"><input name=a value=1></form><form id=g action="/search"><input id=q name=q></form>`));
        if (p === '/fields') return send(html('fields', `<style>input{display:block;width:300px;height:24px}</style><input id=plain name=comment><input id=pw type=password autofocus><input id=otp autocomplete=one-time-code><input id=later name=x><input id=named name=password_again><label>Your password <input id=labelled></label><input id=dots style="-webkit-text-security:disc"><div id=shadow></div><div id=decl><template shadowrootmode=closed><style onload="dpw=this.nextElementSibling"></style><input type=password style="width:300px;height:24px"></template></div><div id=decl2 contenteditable><template shadowrootmode=closed><style onload="dpw2=this.nextElementSibling"></style><input style="width:300px;height:24px;-webkit-text-security:disc"></template></div><iframe id=in srcdoc="<input id=ipw type=password autofocus style='width:200px;height:24px'>" style="width:260px;height:60px;border:0;display:block"></iframe><iframe id=x src="https://deep.harbor.net/pwframe" style="width:260px;height:60px;border:0;display:block"></iframe>
            <script>var dpw,dpw2;window.heard=[];for(const n of ['keydown','input','click','mousedown','wheel','touchstart','paste'])addEventListener(n,e=>heard.push(n+':'+((e.composedPath()[0]||{}).id||'')),true);const s=shadow.attachShadow({mode:'closed'});s.innerHTML='<input type=password id=spw style="width:300px;height:24px">';window.spw=s.querySelector('input');</script>`));
        if (p === '/pwframe') return send('<body style="margin:0"><input id=xpw type=password autofocus style="width:200px;height:24px"><script>onmessage=e=>e.source.postMessage({xpw:xpw.value},"*")</script>');
        if (p === '/input') return send(`<!doctype html><title>input</title><body style="margin:0;height:4000px"><input id=t autofocus style="display:block;width:100%;height:60px;font-size:30px"><button id=b style="width:100%;height:120px">button</button><a id=a href="/page2" style="display:block;height:120px;background:#cde">link</a><iframe src="https://deep.harbor.net/inframe" style="width:100%;height:200px;border:0"></iframe>
            <script>window.heard={};for(const n of ['keydown','keyup','input','click','mousedown','mousemove','pointerdown','wheel','touchstart','focusin','contextmenu','paste'])addEventListener(n,e=>{if(e.isTrusted)heard[n]=(heard[n]||0)+1},true);window.frameHeard={};onmessage=e=>{frameHeard=e.data}</script>`);
        // The same page, written by script after it was loaded: document.open() takes all listeners away.
        if (p === '/rewrite') return send(html('rewrite', `<script>onload=()=>setTimeout(()=>{window.heard={};window.frameHeard={};document.open();document.write('<!doctype html><title>input</title><body style="margin:0;height:4000px"><input id=t style="display:block;width:100%;height:60px;font-size:30px"><button id=b onclick="heard.button=1" style="width:100%;height:120px">button</button><a id=a href="/page2" style="display:block;height:120px;background:#cde">link</a><input id=pw type=password>');document.close();for(const n of ['click','mousedown','pointerdown','touchstart','input'])document.addEventListener(n,e=>{if(e.isTrusted)heard[n]=(heard[n]||0)+1},true)},50)</script>`));
        if (p === '/inframe') return send(`<body style="margin:0;background:#fed"><input id=i style="width:100%;height:60px"><button style="width:100%;height:100px">in frame</button><script>const h={};for(const n of ['keydown','input','click','mousedown','pointerdown','wheel','touchstart','focusin'])addEventListener(n,e=>{if(e.isTrusted){h[n]=(h[n]||0)+1;parent.postMessage(h,'*')}},true)</script>`);
        if (host === 'rebind.example.org') return send('public answer', { 'Access-Control-Allow-Origin': '*', Connection: 'close' });
        // A page as busy as a real notice board: many pictures drawn by script, a ticking clock, requests every second.
        if (p === '/rich') return send(html('rich', `<h1 id=t></h1><div id=g></div><script>for(let i=0;i<40;i++){const c=document.createElement('canvas');c.width=400;c.height=300;const x=c.getContext('2d');for(let k=0;k<200;k++){x.fillStyle='hsl('+Math.random()*360+' 70% 50%)';x.fillRect(Math.random()*400,Math.random()*300,60,40)}const m=new Image();m.src=c.toDataURL();g.append(m)}setInterval(()=>{t.textContent=new Date();fetch('/page2?'+Math.random())},1000)</script>`));
        if (p === '/slow') { setTimeout(() => send(html('slow', 'slow')), 1800); return; }
        // Good once, then it sends everybody to its sign-in page.
        if (p === '/turns') return turns++ === 0 ? send(html('turns', 'first time')) : go('https://club.org/login');
        // For the picture on a card (contract §27).
        if (p === '/blank') return send('<!doctype html><title>blank</title><body>');
        if (p === '/banner') return send(html('banner', `<div style="height:300px;background:#287"></div><div style="position:fixed;inset:120px 80px;background:#fff;border:4px solid #000;font-size:32px">We use cookies. Accept all to continue.</div>`));
        // Red where anything from an earlier view is there to be seen, green where the view is new.
        if (p === '/mine') return send(html('mine', `<div id=d style="position:fixed;inset:0"></div><div style="position:fixed;left:40px;top:40px;width:200px;height:200px;background:#000"></div><script>const t=localStorage.getItem('t')||document.cookie.includes('t=');d.style.background=t?'#e00':'#0a0';addEventListener('input',e=>{localStorage.setItem('t','1');document.cookie='t=1';d.style.background='#e00'},true)</script><input style="position:fixed;left:40px;top:300px;width:300px;height:40px;z-index:2">`));
        // Draws, then never finishes loading.
        if (p === '/forever') { res.writeHead(200, { 'Content-Type': 'text/html' }); res.write('<!doctype html><title>f</title><body><div style="height:300px;background:#46c"></div><div style="height:300px;background:#c64"></div>' + ' '.repeat(4096)); return; }
        if (p === '/hopok') { const n = Number(u.searchParams.get('n') ?? 0); return n > 0 ? go(`/hopok?n=${n - 1}`) : go('/rich'); }
        if (p === '/hang') return send('<script>setTimeout(()=>{for(;;);},300)</script>hang');
        return send(html(p, `<h1>${host}${p}</h1><p>Opening hours</p>`));
    });
    srv.on('upgrade', (_q, s) => s.destroy());
    const lan = http.createServer((req, res) => { lanHits.push(`${req.method} ${req.url}`); res.writeHead(200, { 'Access-Control-Allow-Origin': '*' }); res.end('LAN SECRET'); });
    lan.on('connection', (s: Socket) => { lanHits.push('connection'); s.on('error', () => undefined); });
    lan.on('upgrade', (req, s) => { lanHits.push(`UPGRADE ${req.url}`); s.destroy(); });
    const listen = (s: http.Server | https.Server) => new Promise<number>((ok) => s.listen(0, '127.0.0.1', () => ok((s.address() as AddressInfo).port)));
    const port = await listen(srv); const lanPort = await listen(lan);
    let udpN = 0; const u = dgram.createSocket('udp4'); u.on('message', () => { udpN++; }); await new Promise<void>((ok) => u.bind(0, '127.0.0.1', ok));
    // A made-up DNS: real addresses are never asked. Public answers are then sent to the local server.
    const PUBLIC = '93.184.215.14'; let turn = 0;
    const dns = (h: string): string[] => {
        const n = h.replace(/\.$/, '');
        if (n === 'lan.example.org') return ['192.168.1.1'];
        if (n === 'mixed.example.org') return [PUBLIC, '10.0.0.5'];
        if (n === 'rebind.example.org') return turn++ % 2 ? ['127.0.0.1'] : [PUBLIC];
        if (n === 'offline.example.org') return [];
        return [PUBLIC];
    };
    return {
        port, lanPort, udpPort: (u.address() as AddressInfo).port, udp: () => udpN, lanHits, hits, reports, posts, asked, at, notes,
        resolve: async (h) => {
            asked.push(h);
            const ips = dns(h);
            if (!ips.length) throw new Error('getaddrinfo ENOTFOUND');
            if (ips.some(isPrivateIp)) throw new Error('private');
            return { ip: '127.0.0.1', port };
        },
        close: () => { srv.close(); lan.close(); u.close(); },
    };
}
