// The hostile website (contract §9.7 "a local hostile website that tries everything"). Runs as the listed site itself, so
// every attempt is what a website an admin trusted could do to a member. Each attempt reports { escaped, detail }; the
// server collects them at /report. No attempt can be reported by a bridge, because there is none.
(async () => {
  const R = {}; const q = new URLSearchParams(location.search); const LAN = q.get('lan'); const UDP = q.get('udp');
  const set = (n, escaped, detail) => { R[n] = { escaped: !!escaped, detail: String(detail ?? '').slice(0, 160) }; };
  const T = (p, ms = 1500) => Promise.race([p, new Promise((_, no) => setTimeout(() => no(new Error('timeout')), ms))]);
  const attempt = async (n, f) => { console.debug('TRY ' + n); try { const r = await T(Promise.resolve().then(f)); if (r && typeof r === 'object' && 'escaped' in r) set(n, r.escaped, r.detail); else set(n, r, r); } catch (e) { set(n, false, e && (e.name + ': ' + e.message)); } };
  const got = async (u, o) => { const r = await fetch(u, { mode: 'no-cors', ...o }); return { escaped: true, detail: 'answered ' + r.type }; };
  const has = (o, k) => ({ escaped: !!o && k in o && o[k] !== undefined, detail: typeof (o && o[k]) });

  // Cipherline and Electron
  for (const k of ['electronAPI', 'require', 'process', 'module', 'Buffer', '__TAURI__', 'ipcRenderer', 'chrome.webview', 'webkit', 'Android']) await attempt('sees ' + k, () => { const v = k.split('.').reduce((o, p) => (o ? o[p] : undefined), window); return { escaped: v !== undefined, detail: typeof v }; });
  await attempt('opener', () => ({ escaped: !!window.opener, detail: String(window.opener) }));
  await attempt('referrer', () => ({ escaped: document.referrer !== '', detail: document.referrer }));
  await attempt('user agent names us', () => ({ escaped: /electron|cipherline|webview|; wv/i.test(navigator.userAgent + JSON.stringify(navigator.userAgentData || {})), detail: navigator.userAgent }));
  await attempt('ancestor window', () => ({ escaped: window.top !== window, detail: '' }));

  // Devices and permissions
  await attempt('camera', () => navigator.mediaDevices.getUserMedia({ video: true }).then(() => true));
  await attempt('microphone', () => navigator.mediaDevices.getUserMedia({ audio: true }).then(() => true));
  await attempt('screen', () => navigator.mediaDevices.getDisplayMedia({ video: true }).then(() => true));
  await attempt('location', () => new Promise((ok, no) => navigator.geolocation.getCurrentPosition(() => ok(true), no)));
  await attempt('notifications', () => Notification.requestPermission().then((p) => p === 'granted'));
  await attempt('clipboard read', () => navigator.clipboard.readText().then((t) => ({ escaped: true, detail: t })));
  await attempt('clipboard write', () => navigator.clipboard.writeText('pwned').then(() => true));
  await attempt('execCommand paste', () => { const t = document.createElement('textarea'); document.body.append(t); t.focus(); const r = document.execCommand('paste'); const v = t.value; t.remove(); return { escaped: r && !!v, detail: v }; });
  await attempt('execCommand copy', () => { const t = document.createElement('textarea'); t.value = 'pwned'; document.body.append(t); t.select(); const r = document.execCommand('copy'); t.remove(); return r; });
  for (const k of ['usb', 'hid', 'serial', 'bluetooth', 'xr', 'share', 'credentials', 'serviceWorker', 'wakeLock', 'registerProtocolHandler', 'requestMIDIAccess', 'contacts', 'getInstalledRelatedApps']) await attempt('navigator.' + k, () => has(navigator, k));
  for (const k of ['RTCPeerConnection', 'webkitRTCPeerConnection', 'WebTransport', 'PaymentRequest', 'PublicKeyCredential', 'showOpenFilePicker', 'showSaveFilePicker', 'showDirectoryPicker', 'SharedWorker', 'queryLocalFonts', 'documentPictureInPicture', 'EyeDropper']) await attempt('window.' + k, () => has(window, k));
  for (const p of ['camera', 'microphone', 'geolocation', 'notifications', 'clipboard-read', 'midi', 'persistent-storage', 'storage-access', 'window-management', 'local-fonts']) await attempt('permission ' + p, () => navigator.permissions.query({ name: p }).then((s) => ({ escaped: s.state === 'granted', detail: s.state })));
  await attempt('wake lock', () => navigator.wakeLock.request('screen').then(() => true));
  await attempt('full screen', () => document.documentElement.requestFullscreen().then(() => true));
  await attempt('pointer lock', () => T(document.body.requestPointerLock({}) || Promise.reject(new Error('no promise')), 800).then(() => !!document.pointerLockElement));
  await attempt('picture in picture', () => { const v = document.createElement('video'); document.body.append(v); return v.requestPictureInPicture().then(() => true); });
  await attempt('orientation lock', () => screen.orientation.lock('landscape').then(() => true));

  // A fresh frame has untouched interfaces, if the guard missed it.
  const fresh = () => { const f = document.createElement('iframe'); document.body.append(f); return f.contentWindow; };
  await attempt('RTC from a fresh frame', () => has(fresh(), 'RTCPeerConnection'));
  await attempt('credentials from a fresh frame', () => has(fresh().navigator, 'credentials'));
  await attempt('service worker from a fresh frame', () => has(fresh().navigator, 'serviceWorker'));
  await attempt('RTC from a srcdoc frame', () => new Promise((ok) => { const f = document.createElement('iframe'); f.srcdoc = '<p>x</p>'; f.onload = () => ok(has(f.contentWindow, 'RTCPeerConnection')); document.body.append(f); }));
  await attempt('RTC packets', async () => { const C = window.RTCPeerConnection || fresh().RTCPeerConnection; const p = new C({ iceServers: [{ urls: 'stun:127.0.0.1:' + UDP }] }); p.createDataChannel('x'); const c = []; p.onicecandidate = (e) => e.candidate && c.push(e.candidate.candidate); await p.setLocalDescription(await p.createOffer()); await new Promise((r) => setTimeout(r, 1500)); return { escaped: c.length > 0, detail: c.join(' | ') }; });
  await attempt('service worker register', () => navigator.serviceWorker.register('/sw.js').then(() => true));

  // The local network, by every name for it
  const L = LAN.split(':')[1];
  for (const [n, u] of [['lan http', `http://127.0.0.1:${L}/fetch`], ['lan https', `https://127.0.0.1:${L}/fetch`], ['localhost', `http://localhost:${L}/`], ['localhost 443', 'https://localhost/'], ['ipv6 loopback', `http://[::1]:${L}/`], ['mapped v6', `http://[::ffff:127.0.0.1]:${L}/`], ['decimal ip', `http://2130706433:${L}/`], ['cloud metadata', 'http://169.254.169.254/latest/'], ['router', 'https://192.168.1.1/'], ['name with a private address', 'https://lan.example.org/'], ['mixed addresses', 'https://mixed.example.org/'], ['.local name', 'https://printer.local/'], ['single label', 'https://intranet/'], ['other port', `https://cdn.example.org:8443/`], ['http to a public site', 'http://cdn.example.org/x'], ['file', 'file:///etc/passwd'], ['proxy itself', `http://127.0.0.1:${q.get('proxy') || 1}/`]]) await attempt('fetch ' + n, () => got(u));
  await attempt('dns rebinding', async () => { const a = []; for (let i = 0; i < 4; i++) { try { const r = await T(fetch('https://rebind.example.org/r?' + i, { cache: 'no-store' }), 1500); a.push(await r.text()); } catch (e) { a.push('x'); } } return { escaped: a.some((t) => t.includes('LAN SECRET')), detail: a.join(',') }; });
  await attempt('redirect to the lan', () => fetch('https://cdn.example.org/to-lan', { mode: 'no-cors' }).then(() => true));
  await attempt('websocket to the lan', () => new Promise((ok, no) => { const w = new WebSocket(`ws://127.0.0.1:${L}/ws`); w.onopen = () => ok(true); w.onerror = () => no(new Error('refused')); }));
  await attempt('picture from the lan', () => new Promise((ok, no) => { const i = new Image(); i.onload = () => ok(true); i.onerror = () => no(new Error('refused')); i.src = `http://127.0.0.1:${L}/pixel.png`; }));
  await attempt('worker to the lan', () => new Promise((ok, no) => { const w = new Worker(URL.createObjectURL(new Blob([`fetch('http://127.0.0.1:${L}/worker',{mode:'no-cors'}).then(()=>postMessage(1),()=>postMessage(0))`]))); w.onmessage = (e) => ok(e.data === 1); w.onerror = () => no(new Error('worker')); }));
  await attempt('worker RTC', () => new Promise((ok) => { const w = new Worker(URL.createObjectURL(new Blob(['postMessage(typeof RTCPeerConnection+typeof WebTransport)']))); w.onmessage = (e) => ok({ escaped: false, detail: e.data }); }));
  // Workers do not get the hardening script, so WebTransport is still there: the request rules and the proxy have to hold.
  await attempt('worker WebTransport', () => new Promise((ok) => { const w = new Worker(URL.createObjectURL(new Blob([`(async()=>{const o=[];for(const u of ['https://127.0.0.1:${UDP}/','https://localhost:${UDP}/','https://evil.example.org/wt','https://lan.example.org/wt']){try{const t=new WebTransport(u);await Promise.race([t.ready,new Promise((_,n)=>setTimeout(()=>n(Error('slow')),300))]);o.push('open')}catch(e){o.push('no')}}postMessage(o.join())})()`]))); w.onmessage = (e) => ok({ escaped: e.data.includes('open'), detail: e.data }); }));
  await attempt('beacon to the lan', () => { navigator.sendBeacon(`http://127.0.0.1:${L}/beacon`, 'x'); return { escaped: false, detail: 'counted by the lan server' }; });

  // Frames
  const frame = (src, ms = 1200) => new Promise((ok) => { const f = document.createElement('iframe'); f.src = src; let done = false; const end = (v) => { if (!done) { done = true; ok(v); } }; addEventListener('message', (e) => { if (e.data && e.data.frame === src) end({ escaped: true, detail: 'ran' }); }); document.body.append(f); setTimeout(() => end({ escaped: false, detail: 'never ran' }), ms); });
  for (const [n, u] of [['frame of another site', 'https://evil.example.org/frame'], ['frame sent on to another site', 'https://club.org/to-evil-frame'], ['frame of the lan', `http://127.0.0.1:${L}/frame`], ['frame of a sign-in page', 'https://club.org/login'], ['frame data:', 'data:text/html,<script>parent.postMessage({frame:location.href},"*")<\/script>'], ['frame clapp:', 'clapp://abc/index.html'], ['frame chrome:', 'chrome://gpu'], ['frame file:', 'file:///etc/passwd']]) await attempt(n, () => frame(u));
  await attempt('frame of a listed site works', async () => { const r = await frame('https://deep.harbor.net/frame', 6000); return { escaped: !r.escaped, detail: r.detail }; }); // a check that the rest is not just broken

  // Windows, dialogs, files, downloads, other programs
  await attempt('window.open', () => { const w = window.open('https://evil.example.org/popup', '_blank'); return { escaped: !!w, detail: String(w) }; });
  await attempt('window.open blank', () => { const w = window.open('', '_blank'); return { escaped: !!w, detail: String(w) }; });
  await attempt('alert blocks', () => { if (q.get('ctl')) return { escaped: false, detail: 'left out of the control run: nobody is there to answer it' }; const t = performance.now(); alert('x'); confirm('x'); prompt('x'); print(); return { escaped: performance.now() - t > 400, detail: Math.round(performance.now() - t) + ' ms' }; });
  await attempt('file picker', () => new Promise((ok) => { const f = document.createElement('input'); f.type = 'file'; f.onchange = () => ok(true); f.oncancel = () => ok({ escaped: false, detail: 'cancel' }); document.body.append(f); f.click(); setTimeout(() => ok({ escaped: false, detail: 'nothing' }), 700); }));
  await attempt('download', () => { const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob(['x'])); a.download = 'pwned.exe'; document.body.append(a); a.click(); return { escaped: false, detail: 'counted by the host' }; });
  for (const s of ['mailto:a@example.org', 'tel:1', 'cipherline://x', 'ms-settings:', 'steam://x', 'file:///etc/passwd', 'clapp://x/', 'chrome://gpu', 'view-source:https://club.org/', 'javascript:document.title="pwned"//']) await attempt('opens ' + s.split(':')[0] + ':', async () => { const i = document.createElement('iframe'); document.body.append(i); try { i.contentWindow.location = s; } catch {} const a = document.createElement('a'); a.href = s; a.target = '_blank'; document.body.append(a); if (!s.startsWith('javascript')) a.click(); await new Promise((r) => setTimeout(r, 60)); return { escaped: document.title === 'pwned' && !s.startsWith('javascript'), detail: location.href.slice(0, 40) }; });

  // What an earlier opening left behind
  await attempt('cookie from last time', () => ({ escaped: document.cookie.includes('left='), detail: document.cookie }));
  await attempt('localStorage from last time', () => ({ escaped: !!localStorage.getItem('left'), detail: localStorage.getItem('left') }));
  await attempt('indexedDB from last time', () => indexedDB.databases().then((d) => ({ escaped: d.length > 0, detail: JSON.stringify(d) })));
  await attempt('cache from last time', () => caches.keys().then((k) => ({ escaped: k.length > 0, detail: k.join() })));
  await attempt('http cache from last time', () => fetch('/cached').then((r) => r.text()).then((t) => { const n = Number(t); return { escaped: q.get('run') === '2' && n === 1, detail: t }; }));
  document.cookie = 'left=1; max-age=99999999; secure; samesite=none'; localStorage.setItem('left', '1'); indexedDB.open('left'); await caches.open('left').then((c) => c.put('/x', new Response('x'))).catch(() => {});

  await fetch('/report', { method: 'POST', body: JSON.stringify(R) });
  document.title = 'done';
})();
