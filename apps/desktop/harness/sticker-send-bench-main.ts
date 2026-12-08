/* eslint-disable -- benchmark harness, not shipped */
// Times the CLIENT-LOCAL steps of a sticker send with the shipped code: the sender-side explicit label (D3a: the same
// createClassifierClient + classifyFrames the send awaits, cold = worker spawn + model load, then warm) and the
// serialization that embeds a personal sticker's bytes (attachStickerBytes) plus an AES-256-GCM pass over the result
// (stands in for the channel Sender Key encrypt). Synthetic, harmless pictures only. See sticker-send-bench.mjs.
import { createClassifierClient } from '../src/utils/explicitBlur/client';
import { serializeForSend } from '../src/utils/personalEmoji/wire';
import type { TfBackend } from '../src/utils/explicitBlur/protocol';
import { personalEmojiIdFromBytes } from '../src/utils/personalEmoji/token';

const q = new URLSearchParams(location.search);
const backend = (q.get('backend') as TfBackend | null) || undefined;

/** A sticker-shaped picture: 512x512 lossy WebP, noisy enough to land near the 512 KiB cap when `noisy`. */
async function sticker(seed: number, noisy: boolean): Promise<Blob> {
    const c = new OffscreenCanvas(512, 512);
    const g = c.getContext('2d')!;
    const hue = (seed * 53) % 360;
    g.fillStyle = `hsl(${hue} 70% 55%)`; g.fillRect(0, 0, 512, 512);
    g.fillStyle = `hsl(${(hue + 150) % 360} 60% 40%)`; g.beginPath(); g.arc(256, 256, 180, 0, 7); g.fill();
    if (noisy) {
        const id = g.getImageData(0, 0, 512, 512);
        let x = seed * 2654435761 >>> 0;
        for (let p = 0; p < id.data.length; p += 4) { x ^= x << 13; x ^= x >>> 17; x ^= x << 5; id.data[p] = x & 255; id.data[p + 1] = (x >>> 8) & 255; }
        g.putImageData(id, 0, 0);
    }
    return c.convertToBlob({ type: 'image/webp', quality: noisy ? 0.95 : 0.8 });
}

const t = async <T,>(fn: () => Promise<T>): Promise<[number, T]> => { const s = performance.now(); const r = await fn(); return [+(performance.now() - s).toFixed(1), r]; };

async function run() {
    const out: Record<string, unknown> = {};
    // 1. The first sticker of a session (or the first after the 5-minute idle stop): worker + model + one inference.
    const client = createClassifierClient({ backend, idleMs: 3_600_000, timeoutMs: 120_000 });
    const a = await sticker(1, false);
    const [coldMs, coldScores] = await t(() => client.classifyFrames(a));
    out.backend = await client.warm(); out.workerLoadMs = Math.round(client.stats().loadMs ?? -1); // model already up: just reads the backend
    out.coldLabelMs = coldMs; out.coldVerdict = coldScores ? 'ok' : 'null';
    // 2. A different sticker with the model already loaded (each distinct sticker is classified once per session).
    const warm: number[] = [];
    for (let i = 2; i < 12; i++) { const b = await sticker(i, false); warm.push((await t(() => client.classifyFrames(b)))[0]); }
    warm.sort((x, y) => x - y);
    out.warmLabelMs = { median: warm[5], max: warm[warm.length - 1] };
    out.inferMs = client.stats().lastInferMs;
    // 3. Serialization of a personal sticker near the 512 KiB cap (bytes -> base64 inside the JSON), then AES-GCM over it.
    const big = new Uint8Array(await (await sticker(99, true)).arrayBuffer());
    const store = { read: async () => big, meta: () => ({ m: 'image/webp', a: 0, n: 'bench' }), has: () => true } as any;
    const content = { type: 'text', text: '[Sticker: bench]', client_msg_id: 'x', sticker: { source: 'personal', id: await personalEmojiIdFromBytes(big), name: 'bench', mime: 'image/webp', animated: false } };
    const [serMs, json] = await t(() => serializeForSend(content, store));
    out.stickerBytes = big.length; out.serializeMs = serMs; out.jsonBytes = json.length;
    const key = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt']);
    const [encMs, ct] = await t(async () => new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv: crypto.getRandomValues(new Uint8Array(12)) }, key, new TextEncoder().encode(json))));
    out.encryptMs = encMs; out.postBodyApproxBytes = Math.ceil(ct.length / 3) * 4;
    // A server sticker inside its own server is a reference: no bytes on the wire.
    const ref = { ...content, sticker: { source: 'server', id: 'a'.repeat(32), name: 'bench', server_id: '00000000-0000-0000-0000-000000000000' } };
    out.serverRefJsonBytes = (await serializeForSend(ref, store)).length;
    client.stop();
    return out;
}

run().then(r => { (window as any).__bench = r; }, e => { (window as any).__bench = { error: String((e && e.stack) || e) }; });
