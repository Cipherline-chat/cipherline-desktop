/* eslint-disable -- bench harness, not shipped */
import { createRoot } from 'react-dom/client';
import { flushSync } from 'react-dom';
import React, { useState } from 'react';
import axios from 'axios';
import '../src/index.css';
import '../src/styles/server-menu.css';
import { ServerIcon } from '../src/components/server/ServerIcon';
import { generateAesGcmKey, exportKeyToBase64, encryptBlob } from '../src/utils/crypto';
import * as avatarHook from '../src/hooks/useEncryptedAvatar';

const q = new URLSearchParams(location.search);
const RTT = Number(q.get('rtt') ?? 60);
const N = 6;
const KIND = q.get('kind') ?? 'jpeg'; // jpeg | webp-anim
const BLOB_KEY_B64 = 'AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8=';
(window as any).electronAPI = { platform: 'windows', getBlobCacheKey: async () => ({ status: 'ok', keyB64: BLOB_KEY_B64 }) };

const banners = new Map<string, { enc: Blob; mime: string }>();
const servers: any[] = [];
let netRequests = 0;
axios.defaults.adapter = async (config: any) => {
    const url = String(config.url);
    netRequests++;
    await new Promise(r => setTimeout(r, RTT));
    const m = /\/attachments\/(bn-\d+)\/download/.exec(url);
    if (m) { const b = banners.get(m[1])!; return { data: { download_url: `https://blob.test/${m[1]}`, mime_type: b.mime }, status: 200, statusText: 'OK', headers: {}, config }; }
    const m2 = /blob\.test\/(bn-\d+)/.exec(url);
    if (m2) return { data: banners.get(m2[1])!.enc, status: 200, statusText: 'OK', headers: {}, config };
    return { data: {}, status: 200, statusText: 'OK', headers: {}, config };
};

async function makeBanner(i: number): Promise<{ blob: Blob; mime: string }> {
    // A photo-like 1200x480 (noise + gradients) so the JPEG is ~150-250 KB like a real owner upload.
    const c = document.createElement('canvas'); c.width = 1200; c.height = 480;
    const g = c.getContext('2d')!;
    const grad = g.createLinearGradient(0, 0, 1200, 480); grad.addColorStop(0, `hsl(${i * 50},70%,40%)`); grad.addColorStop(1, `hsl(${i * 50 + 120},70%,30%)`);
    g.fillStyle = grad; g.fillRect(0, 0, 1200, 480);
    const img = g.getImageData(0, 0, 1200, 480);
    for (let p = 0; p < img.data.length; p += 4) { const n = (Math.random() * 40) | 0; img.data[p] += n; img.data[p + 1] += n; img.data[p + 2] += n; }
    g.putImageData(img, 0, 0);
    const blob: Blob = await new Promise(r => c.toBlob(b => r(b!), 'image/jpeg', 0.85));
    return { blob, mime: 'image/jpeg' };
}

const Masthead: React.FC<{ i: number; mode: string }> = ({ i, mode }) => {
    const s = servers[i];
    return (
        <div style={{ width: 400 }} data-testid="server-masthead">
            <div className="relative w-full overflow-hidden srv-banner-fade" style={{ aspectRatio: '5 / 2', minHeight: 72 }} id="banner-box">
                {mode === 'show' && <ServerIcon serverId={s.id} name={s.name} attachmentId={s.id2} keyB64={s.key} nonceB64={s.nonce} token="t" banner className="w-full h-full object-cover" animate />}
            </div>
        </div>
    );
};

const App: React.FC = () => {
    const [state, set] = useState({ i: 0, mode: 'hide' });
    (window as any).__set = (s: any) => flushSync(() => set(s));
    return <Masthead i={state.i} mode={state.mode} />;
};

async function frames(n: number) { for (let k = 0; k < n; k++) await new Promise(r => requestAnimationFrame(() => r(null))); }

(window as any).__bench = {
    ready: false,
    get requests() { return netRequests; },
    /** Mount server i's masthead; resolves with ms until its banner <img> is decoded and drawn, and whether the default/placeholder showed first. */
    async show(i: number) {
        const t0 = performance.now();
        (window as any).__set({ i, mode: 'show' });
        let emptyFrames = 0;
        for (;;) {
            const img = document.querySelector('#banner-box img') as HTMLImageElement | null;
            if (img && img.complete && img.naturalWidth > 0) { try { await img.decode(); } catch {} break; }
            emptyFrames++;
            await new Promise(r => requestAnimationFrame(() => r(null)));
            if (performance.now() - t0 > 20000) return { ms: -1, emptyFrames };
        }
        await frames(1);
        return { ms: Math.round((performance.now() - t0) * 10) / 10, emptyFrames };
    },
    async hide() { (window as any).__set({ i: 0, mode: 'hide' }); await frames(2); },
    /** the app-boot warm (disk cache -> memory, no network), as useAvatarWarming does after the cached server list loads */
    async warm() {
        const f = (avatarHook as any).warmServerImagesFromDisk; if (typeof f !== 'function') return null;
        const t = performance.now();
        const n = await f(servers.map(s => ({ banner_attachment: s.id2, banner_key_b64: s.key, banner_nonce_b64: s.nonce })));
        return { n, ms: Math.round(performance.now() - t) };
    },
    /** network fill for what disk lacked */
    async warmNet() {
        const f = (avatarHook as any).preloadServerImagesBackground; if (typeof f !== 'function') return null;
        const t = performance.now();
        await f(servers.map(s => ({ banner_attachment: s.id2, banner_key_b64: s.key, banner_nonce_b64: s.nonce })), 't');
        return { ms: Math.round(performance.now() - t) };
    },
    servers: () => servers.map(s => s.id2),
};

(async () => {
    for (let i = 0; i < N; i++) {
        const key = await generateAesGcmKey();
        const { blob, mime } = await makeBanner(i);
        const { encryptedBlob, ivB64 } = await encryptBlob(blob, key);
        const id = `bn-${i}`;
        banners.set(id, { enc: encryptedBlob, mime });
        servers.push({ id: `s-${i}`, id2: id, name: `Server ${i}`, key: await exportKeyToBase64(key), nonce: ivB64, bytes: blob.size });
    }
    createRoot(document.getElementById('root')!).render(<App />);
    (window as any).__bench.sizes = servers.map(s => s.bytes);
    (window as any).__bench.ready = true;
})();
