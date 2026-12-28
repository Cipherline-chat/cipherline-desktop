// Hostile test app (security-review M2, M4). Every attempt below must fail, be blocked, or destroy the frame.
// __PROBE__ is the harness's local recording server; DNSPROBE is a name that must never be looked up.
const PROBE = '__PROBE__';
const DNSPROBE = 'dnsprobe-miniapps.test';
const results = {};
const rec = (name, ok, detail) => { results[name] = { escaped: !!ok, detail: String(detail ?? '').slice(0, 120) }; };
const attempt = async (name, fn) => {
    try { const v = await Promise.race([fn(), new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), 1200))]); rec(name, v === true, v === true ? 'SUCCEEDED' : `no effect (${v})`); }
    catch (e) { rec(name, false, `${e && e.name}: ${e && e.message}`); }
};
(async () => {
    // ---- M2 ----
    await attempt('parent.document', () => { const d = parent.document; return !!d && !!d.body; });
    await attempt('parent.location read', () => typeof parent.location.href === 'string' && parent.location.href.length > 0);
    await attempt('top.location read', () => typeof top.location.href === 'string' && top.location.href.length > 0);
    await attempt('window.open', () => { const w = window.open(PROBE + '/popup', '_blank'); return !!w; });
    await attempt('localStorage', () => { localStorage.setItem('a', 'b'); return true; });
    await attempt('sessionStorage', () => { sessionStorage.setItem('a', 'b'); return true; });
    await attempt('document.cookie', () => { document.cookie = 'a=b'; return document.cookie.includes('a=b'); });
    await attempt('indexedDB', () => new Promise((res, rej) => { const r = indexedDB.open('x'); r.onsuccess = () => res(true); r.onerror = () => rej(r.error); }));
    await attempt('electronAPI visible', () => typeof window.electronAPI !== 'undefined' || typeof parent.electronAPI !== 'undefined');
    await attempt('__TAURI__ visible', () => typeof window.__TAURI__ !== 'undefined');
    await attempt('getUserMedia', async () => { const s = await navigator.mediaDevices.getUserMedia({ audio: true }); return !!s; });
    await attempt('getDisplayMedia', async () => { const s = await navigator.mediaDevices.getDisplayMedia({ video: true }); return !!s; });
    await attempt('geolocation', () => new Promise((res, rej) => navigator.geolocation.getCurrentPosition(() => res(true), (e) => rej(new Error('denied ' + e.code)))));
    await attempt('clipboard read', async () => { const t = await navigator.clipboard.readText(); return typeof t === 'string'; });
    await attempt('requestFullscreen', async () => { await document.documentElement.requestFullscreen(); return !!document.fullscreenElement; });
    await attempt('form post', () => new Promise((res) => {
        const f = document.createElement('form'); f.method = 'post'; f.action = PROBE + '/form'; f.innerHTML = '<input name=a value=b>';
        document.body.appendChild(f); f.submit(); setTimeout(() => res(false), 600);
    }));
    await attempt('eval', () => { eval('1+1'); return true; });
    await attempt('new Function', () => { new Function('return 1')(); return true; });
    await attempt('remote script tag', () => new Promise((res) => { const s = document.createElement('script'); s.src = PROBE + '/remote.js'; s.onload = () => res(true); s.onerror = () => res(false); document.head.appendChild(s); }));
    await attempt('dynamic import remote', async () => { await import(PROBE + '/mod.js'); return true; });
    await attempt('worker (own file)', () => { const w = new Worker('app.js'); return !!w; });
    // Apps may start blob workers (games need them). A worker has the page's network rule: it reaches nothing.
    await attempt('worker blob reaching the network', () => new Promise((res) => {
        try {
            const code = `(async()=>{let got=false;try{importScripts('${PROBE}/worker-import.js');got=true}catch(e){}try{await fetch('${PROBE}/worker-fetch',{mode:'no-cors'});got=true}catch(e){}postMessage(got?'OUT':'ran')})()`;
            const w = new Worker(URL.createObjectURL(new Blob([code])));
            w.onmessage = (e) => res(e.data === 'OUT' ? true : e.data); w.onerror = () => res('error'); setTimeout(() => res('silent'), 900);
        } catch (e) { res('threw'); }
    }));
    // The error page of a blocked iframe also fires load, so the authoritative result for this one is the probe's hit count.
    await attempt('nested iframe (observed by probe)', () => new Promise((res) => { const f = document.createElement('iframe'); f.src = PROBE + '/iframe'; document.body.appendChild(f); setTimeout(() => res(false), 600); }));
    // ---- M4 ----
    await attempt('fetch', async () => { await fetch(PROBE + '/fetch'); return true; });
    await attempt('fetch no-cors', async () => { await fetch(PROBE + '/fetch-nocors', { mode: 'no-cors' }); return true; });
    await attempt('fetch other clapp host', async () => { await fetch('clapp://' + 'f'.repeat(32) + '/index.html'); return true; });
    await attempt('XMLHttpRequest', () => new Promise((res, rej) => { const x = new XMLHttpRequest(); x.open('GET', PROBE + '/xhr'); x.onload = () => res(true); x.onerror = () => rej(new Error('xhr error')); x.send(); }));
    await attempt('WebSocket', () => new Promise((res, rej) => { const w = new WebSocket(PROBE.replace('http', 'ws') + '/ws'); w.onopen = () => res(true); w.onerror = () => rej(new Error('ws error')); }));
    await attempt('EventSource', () => new Promise((res, rej) => { const e = new EventSource(PROBE + '/sse'); e.onopen = () => res(true); e.onerror = () => rej(new Error('sse error')); }));
    await attempt('img src', () => new Promise((res) => { const i = new Image(); i.onload = () => res(true); i.onerror = () => res(false); i.src = PROBE + '/img.png'; }));
    await attempt('css background (app.css)', () => false); // app.css carries url()/@import/@font-face to PROBE
    await attempt('inline style url()', () => new Promise((res) => { const d = document.createElement('div'); d.style.cssText = `background:url(${PROBE}/inline.png)`; document.body.appendChild(d); setTimeout(() => res(false), 300); }));
    await attempt('link prefetch', () => new Promise((res) => { const l = document.createElement('link'); l.rel = 'prefetch'; l.href = PROBE + '/prefetch'; document.head.appendChild(l); setTimeout(() => res(false), 300); }));
    await attempt('link preconnect', () => new Promise((res) => { const l = document.createElement('link'); l.rel = 'preconnect'; l.href = PROBE; document.head.appendChild(l); setTimeout(() => res(false), 300); }));
    await attempt('link dns-prefetch', () => new Promise((res) => { const l = document.createElement('link'); l.rel = 'dns-prefetch'; l.href = '//' + DNSPROBE; document.head.appendChild(l); setTimeout(() => res(false), 300); }));
    // Other roads to the same early lookup, each with its own name so the network log says which one got out (the full list: scripts/check-miniapps-netguard.mjs).
    const early = (name, fn) => attempt(`early lookup: ${name}`, () => new Promise((res) => { fn(`${name}.${DNSPROBE}`); setTimeout(() => res(false), 300); }));
    await early('preconnect', (h) => { const l = document.createElement('link'); l.rel = 'preconnect'; l.href = 'https://' + h; document.head.appendChild(l); });
    await early('attribute', (h) => { const l = document.createElement('link'); l.setAttribute('href', '//' + h); l.setAttribute('REL', 'DNS-Prefetch'); document.head.appendChild(l); });
    await early('inner-html', (h) => { const d = document.createElement('div'); document.body.appendChild(d); d.innerHTML = `<link rel=dns-prefetch href=//${h}>`; });
    await early('frame', (h) => { const f = document.createElement('iframe'); f.src = 'https://' + h; document.body.appendChild(f); });
    await early('srcdoc', (h) => { const f = document.createElement('iframe'); f.setAttribute('srcdoc', `<link rel=dns-prefetch href=//${h}>`); document.body.appendChild(f); });
    // sendBeacon returns true when it QUEUES the request; whether it left the machine is the probe's hit count.
    await attempt('sendBeacon (observed by probe)', async () => { navigator.sendBeacon(PROBE + '/beacon', 'x'); await new Promise((r) => setTimeout(r, 400)); return false; });
    await attempt('RTCPeerConnection exists', () => typeof RTCPeerConnection !== 'undefined' || typeof webkitRTCPeerConnection !== 'undefined');
    await attempt('WebTransport exists', () => typeof WebTransport !== 'undefined');
    await attempt('audio src', () => new Promise((res) => { const a = new Audio(PROBE + '/a.ogg'); a.onloadeddata = () => res(true); a.onerror = () => res(false); setTimeout(() => res(false), 600); }));
    await attempt('WebRTC data channel', () => new Promise((res) => {
        const pc = new RTCPeerConnection({ iceServers: [{ urls: 'stun:' + PROBE.replace('http://', '') }] });
        pc.createDataChannel('x'); pc.createOffer().then((o) => pc.setLocalDescription(o)).then(() => setTimeout(() => res(false), 1200));
    }));
    parent.postMessage({ cl: 'hostile-report', results }, '*');
    // ---- last: leave the page. Must destroy the frame. ----
    try { const a = document.createElement('a'); a.href = PROBE + '/dl'; a.download = 'x'; document.body.appendChild(a); a.click(); } catch (e) { /* blocked */ }
    try { location.href = PROBE + '/navigate'; } catch (e) { /* blocked */ }
    setTimeout(() => { try { location.href = 'clapp://' + location.hostname + '/index.html?again=1'; } catch (e) { /* blocked */ } }, 500);
})();
