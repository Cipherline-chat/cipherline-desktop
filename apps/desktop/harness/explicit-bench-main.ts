/* eslint-disable -- benchmark harness, not shipped */
import { createClassifierClient } from '../src/utils/explicitBlur/client';
import type { TfBackend } from '../src/utils/explicitBlur/protocol';

const q = new URLSearchParams(location.search);
const backend = (q.get('backend') as TfBackend | null) || undefined;
const wasm = { ...(q.get('simd') === '0' ? { simd: false } : {}), ...(q.get('threads') === '0' ? { threads: false } : {}) };
const N = Number(q.get('n') ?? 50);
const out = document.getElementById('out')!;

/** Synthetic, harmless test images: gradients, shapes, noise, checkerboards, text; mixed sizes. */
async function makeImage(i: number): Promise<Blob> {
    const sizes: Array<[number, number]> = [[320, 240], [640, 480], [1024, 768], [1280, 720], [1920, 1080], [2560, 1440], [3000, 2000], [4000, 3000], [800, 800], [480, 1280]];
    const [w, h] = sizes[i % sizes.length];
    const c = new OffscreenCanvas(w, h);
    const g = c.getContext('2d')!;
    const hue = (i * 37) % 360;
    const lg = g.createLinearGradient(0, 0, w, h);
    lg.addColorStop(0, `hsl(${hue} 70% 55%)`); lg.addColorStop(1, `hsl(${(hue + 120) % 360} 60% 35%)`);
    g.fillStyle = lg; g.fillRect(0, 0, w, h);
    const kind = i % 5;
    if (kind === 1) { for (let k = 0; k < 40; k++) { g.fillStyle = `hsla(${(hue + k * 9) % 360} 80% 60% / .6)`; g.beginPath(); g.arc((k * 7919) % w, (k * 104729) % h, 20 + (k * 13) % Math.min(w, h) / 4, 0, 7); g.fill(); } }
    if (kind === 2) { const s = Math.max(8, w / 24); for (let y = 0; y < h; y += s) for (let x = 0; x < w; x += s) { if (((x / s) + (y / s)) % 2) { g.fillStyle = 'rgba(255,255,255,.35)'; g.fillRect(x, y, s, s); } } }
    if (kind === 3) { const id = g.getImageData(0, 0, Math.min(w, 512), Math.min(h, 512)); for (let p = 0; p < id.data.length; p += 4) { const n = (Math.sin(p * 12.9898 + i) * 43758.5453) % 1; id.data[p] = (id.data[p] + n * 90) & 255; } g.putImageData(id, 0, 0); }
    if (kind === 4) { g.fillStyle = '#fff'; g.font = `${Math.round(h / 6)}px sans-serif`; g.fillText(`sample ${i}`, w / 10, h / 2); }
    return c.convertToBlob({ type: i % 3 === 0 ? 'image/png' : 'image/jpeg', quality: 0.85 });
}

const pct = (a: number[], p: number) => { const s = [...a].sort((x, y) => x - y); return s[Math.min(s.length - 1, Math.floor(p * s.length))]; };

async function run() {
    const heap0 = (performance as any).memory?.usedJSHeapSize ?? null;
    const client = createClassifierClient({ backend, wasm, idleMs: 3_600_000 });
    const t0 = performance.now();
    const usedBackend = await client.warm();
    const warmMs = performance.now() - t0;
    const st = client.stats();
    const blobs: Blob[] = [];
    for (let i = 0; i < N + 3; i++) blobs.push(await makeImage(i));
    for (let i = 0; i < 3; i++) await client.classifyBlob(blobs[i]); // warm-up, excluded
    const total: number[] = []; const infer: number[] = []; const sizes: number[] = [];
    const results: number[] = [];
    for (let i = 3; i < blobs.length; i++) {
        const t = performance.now();
        const s = await client.classifyBlob(blobs[i]);
        total.push(performance.now() - t);
        infer.push(client.stats().lastInferMs ?? NaN);
        sizes.push(blobs[i].size);
        results.push(s ? s.Neutral + s.Drawing : -1);
    }
    const heap1 = (performance as any).memory?.usedJSHeapSize ?? null;
    return {
        backendRequested: backend ?? 'auto', lastError: client.stats().lastError, backendUsed: usedBackend, simd: st.simd, threads: st.threads, crossOriginIsolated: (self as any).crossOriginIsolated === true, warmWallMs: Math.round(warmMs), workerLoadMs: Math.round(st.loadMs ?? -1),
        images: total.length, nullVerdicts: results.filter(r => r < 0).length,
        totalMs: { median: +pct(total, 0.5).toFixed(1), p95: +pct(total, 0.95).toFixed(1), max: +Math.max(...total).toFixed(1), min: +Math.min(...total).toFixed(1) },
        inferMs: { median: +pct(infer, 0.5).toFixed(1), p95: +pct(infer, 0.95).toFixed(1) },
        meanBlobKB: Math.round(sizes.reduce((a, b) => a + b, 0) / sizes.length / 1024),
        mainHeapDeltaMB: heap0 != null && heap1 != null ? +((heap1 - heap0) / 1048576).toFixed(1) : null,
    };
}

run().then(r => { (window as any).__bench = r; out.textContent = JSON.stringify(r, null, 2); }, e => { (window as any).__bench = { error: String((e && e.stack) || e) }; out.textContent = 'ERROR ' + e; });
