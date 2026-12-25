const { app, BrowserWindow } = require('electron');
const http = require('http');
app.setPath('userData', __dirname + '/profile');
app.commandLine.appendSwitch('no-sandbox');
app.whenReady().then(() => {
  const srv = http.createServer((q, r) => { r.setHeader('content-type', 'text/html'); r.end('<!doctype html><title>x</title>'); }).listen(42917, '127.0.0.1', async () => {
    const w = new BrowserWindow({ show: false });
    await w.loadURL('http://127.0.0.1:42917/');
    const out = await w.webContents.executeJavaScript(`new Promise((res, rej) => {
      const open = indexedDB.open('cipherline', 3);
      open.onupgradeneeded = () => { for (const n of ['attachments','avatars','kv_enc']) open.result.createObjectStore(n); };
      open.onsuccess = async () => {
        const db = open.result;
        const tx = (fn) => new Promise((ok, no) => { const t = db.transaction(['kv_enc','attachments'], 'readwrite'); fn(t); t.oncomplete = ok; t.onerror = no; });
        const bytes = (n, seed) => { const b = new Uint8Array(n); let x = seed; for (let i = 0; i < n; i++) { x = (x * 1103515245 + 12345) >>> 0; b[i] = x >>> 24; } return b; };
        await tx(t => { const s = t.objectStore('kv_enc');
          s.put({ o: null, b: bytes(40, 1) }, 'master-row');
          s.put({ o: 'user-1', b: bytes(10, 2) }, 'will-be-overwritten');
          s.put({ o: 'user-1', b: bytes(10, 3) }, 'deleted-row');
          s.put({ o: 'user-ünï-😀', b: bytes(300, 4) }, 'ünïcode-key-😀');
          s.put({ o: 'user-1', b: bytes(90000, 5) }, 'big-random');
          s.put({ o: 'user-1', b: new Uint8Array(3000000).fill(7) }, 'big-compressible');
          s.put({ o: 'user-1', b: new Uint8Array(0) }, 'empty');
          t.objectStore('attachments').put({ junk: 'not kv' }, 'att-1');
        });
        await tx(t => { const s = t.objectStore('kv_enc'); s.put({ o: 'user-2', b: bytes(70000, 6) }, 'will-be-overwritten'); s.delete('deleted-row'); });
        for (let i = 0; i < 300; i++) await tx(t => t.objectStore('kv_enc').put({ o: 'user-1', b: new Uint8Array(20000).fill(100 + (i % 120)) }, 'many-' + (i % 120)));
        db.close(); res('ok');
      };
      open.onerror = () => rej(open.error);
    })`);
    console.log(out);
    await w.webContents.session.flushStorageData();
    setTimeout(() => { app.quit(); }, 1500);
  });
});
