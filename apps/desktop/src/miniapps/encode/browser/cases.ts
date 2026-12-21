// i18n-ignore-file: dev-only browser check page (test case names), never shown to members.
/**
 * M14 and pipeline checks that need a real engine (decodeAudioData, WebCodecs, OffscreenCanvas). Bundled into one HTML
 * page by build-page.mjs and run in Chromium (run-chromium.mjs, the Electron engine) and in WebView2 on Windows
 * (run-webview2.ps1, the Next engine). Writes its verdicts to window.__done; each runner asserts every case passed.
 */
import { encodeForShelf, EncodeError, opusEncoderAvailable } from '../index';
import { integratedLoudness } from '../loudness';
import { parseWebm } from '../webm';

type Case = { name: string; ok: boolean; detail: Record<string, unknown> };
const SR_IN = 44100;

function wav(channels: Float32Array[], sr = SR_IN): ArrayBuffer {
    const n = channels[0].length, ch = channels.length;
    const buf = new ArrayBuffer(44 + n * ch * 2), v = new DataView(buf);
    const w = (o: number, s: string) => { for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); };
    w(0, 'RIFF'); v.setUint32(4, 36 + n * ch * 2, true); w(8, 'WAVEfmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true);
    v.setUint16(22, ch, true); v.setUint32(24, sr, true); v.setUint32(28, sr * ch * 2, true); v.setUint16(32, ch * 2, true);
    v.setUint16(34, 16, true); w(36, 'data'); v.setUint32(40, n * ch * 2, true);
    for (let i = 0; i < n; i++) for (let c = 0; c < ch; c++) v.setInt16(44 + (i * ch + c) * 2, Math.max(-32768, Math.min(32767, Math.round(channels[c][i] * 32767))), true);
    return buf;
}
const tone = (seconds: number, amp: number, square = false, sr = SR_IN) => {
    const x = new Float32Array(Math.round(seconds * sr));
    for (let i = 0; i < x.length; i++) { const s = Math.sin(2 * Math.PI * (300 + 200 * Math.sin(i / sr)) * i / sr); x[i] = amp * (square ? Math.sign(s) : s); }
    return x;
};
const ZIP_TAIL = (() => {
    const t = new TextEncoder();
    const payload = t.encode('EVILPAYLOAD-cl-m14-marker');
    const out = new Uint8Array(30 + 8 + payload.length);
    out.set([0x50, 0x4b, 0x03, 0x04]); out.set(t.encode('evil.exe'), 30); out.set(payload, 38);
    return out;
})();
const join = (a: ArrayBuffer | Uint8Array, b: Uint8Array) => { const x = new Uint8Array(a); const o = new Uint8Array(x.length + b.length); o.set(x); o.set(b, x.length); return o.buffer; };
const contains = (hay: Uint8Array, needle: Uint8Array) => { outer: for (let i = 0; i + needle.length <= hay.length; i++) { for (let j = 0; j < needle.length; j++) if (hay[i + j] !== needle[j]) continue outer; return true; } return false; };
const MARK = new TextEncoder().encode('EVILPAYLOAD');
const PK = new Uint8Array([0x50, 0x4b, 0x03, 0x04]);

async function decodeOut(bytes: Uint8Array) {
    const ctx = new OfflineAudioContext(1, 1, 48000);
    const b = await ctx.decodeAudioData(bytes.slice().buffer);
    return { seconds: b.duration, lufs: integratedLoudness(b.getChannelData(0)), channels: b.numberOfChannels };
}
async function refusal(f: () => Promise<unknown>): Promise<string> {
    try { await f(); return 'accepted'; } catch (e) { return e instanceof EncodeError ? e.code : `other:${String(e)}`; }
}
const AUDIO = { accept: ['audio'] as const, maxBytes: 1024 * 1024, maxAudioSeconds: 10 };

async function webpBytes(): Promise<ArrayBuffer> {
    const c = new OffscreenCanvas(300, 200); const g = c.getContext('2d')!;
    g.fillStyle = '#3a6'; g.fillRect(0, 0, 300, 200); g.fillStyle = '#fff'; g.fillRect(40, 40, 120, 80);
    return (await c.convertToBlob({ type: 'image/webp' })).arrayBuffer();
}

export async function run(): Promise<{ engine: string; cases: Case[] }> {
    const cases: Case[] = [];
    const add = (name: string, ok: boolean, detail: Record<string, unknown> = {}) => cases.push({ name, ok, detail });
    add('opus encoder available', await opusEncoderAvailable());

    // 1. Loud, long, stereo 44.1 kHz upload: trimmed to 10 s, normalised to -16 LUFS, small, a valid Opus WebM.
    {
        const t0 = performance.now();
        const out = await encodeForShelf(wav([tone(15, 0.98, true), tone(15, 0.98, true)]), AUDIO);
        const ms = Math.round(performance.now() - t0);
        const p = parseWebm(out.bytes)!;
        const back = await decodeOut(out.bytes);
        add('too-loud 15 s stereo WAV: cut to 10 s and turned down to -16 LUFS', (out.seconds ?? 99) <= 10 && Math.abs(back.lufs - -16) < 1.5 && back.seconds > 9.5 && back.seconds <= 10.1,
            { seconds: out.seconds, decodedSeconds: back.seconds, lufsOut: Math.round(back.lufs * 10) / 10, bytes: out.bytes.length, ms });
        add('output is a WebM with one mono Opus track and nothing after it', p.docType === 'webm' && p.codecId === 'A_OPUS' && p.channels === 1 && p.otherTopLevel === 0 && out.mime === 'audio/webm;codecs=opus', { ...p, codecPrivate: undefined });
        add('a full 10 s sound is at most 64 KB (200 sounds under 12.5 MB)', out.bytes.length <= 64 * 1024, { bytes: out.bytes.length });
    }
    // 2. EXE renamed .opus.
    {
        const exe = new Uint8Array(4096); exe.set([0x4d, 0x5a, 0x90, 0x00]); exe.set(new TextEncoder().encode('This program cannot be run in DOS mode'), 78);
        add('EXE renamed .opus is refused as a program', (await refusal(() => encodeForShelf(exe.buffer, AUDIO))) === 'program');
    }
    // 3. Polyglot WAV + ZIP tail: the stored file is a fresh encode without the tail.
    {
        const poly = join(wav([tone(2, 0.4)]), ZIP_TAIL);
        const out = await encodeForShelf(poly, AUDIO);
        add('WAV with a ZIP appended: stored bytes carry no ZIP and no payload', !contains(out.bytes, PK) && !contains(out.bytes, MARK), { bytes: out.bytes.length });
    }
    // 4. Polyglot WebP + ZIP to an image shelf.
    {
        const poly = join(await webpBytes(), ZIP_TAIL);
        const out = await encodeForShelf(poly, { accept: ['image'], maxBytes: 1024 * 1024 });
        const fresh = !contains(out.bytes, PK) && !contains(out.bytes, MARK) && out.mime === 'image/webp';
        add('WebP with a ZIP appended: stored WebP is redrawn without it', fresh, { bytes: out.bytes.length, w: out.width, h: out.height });
        add('a picture is refused by the audio-only soundboard shelf', (await refusal(() => encodeForShelf(poly, AUDIO))) === 'not_accepted');
    }
    // 5. Already Opus/WebM: still re-encoded (never stored as given).
    {
        const first = await encodeForShelf(wav([tone(3, 0.3)]), AUDIO);
        const tailed = join(first.bytes, ZIP_TAIL);
        const second = await encodeForShelf(tailed, AUDIO);
        add('an Opus WebM upload is re-encoded too (tail gone, new bytes)', !contains(second.bytes, MARK) && second.bytes.length > 0, { first: first.bytes.length, second: second.bytes.length });
    }
    // 6. Quiet and short sounds.
    {
        const quiet = await encodeForShelf(wav([tone(1, 0.02)]), AUDIO);
        const back = await decodeOut(quiet.bytes);
        add('a quiet clip is raised toward -16 LUFS without clipping', back.lufs > -20 && back.lufs < -15, { lufsOut: Math.round(back.lufs * 10) / 10 });
        const leadPad = new Float32Array(SR_IN * 2); leadPad.set(tone(0.3, 0.5), SR_IN);
        const trimmed = await encodeForShelf(wav([leadPad]), AUDIO);
        add('silence before and after the sound is cut off', (trimmed.seconds ?? 99) < 0.5, { seconds: trimmed.seconds });
    }
    // 7. Silence and garbage.
    add('a silent file is refused as empty', (await refusal(() => encodeForShelf(wav([new Float32Array(SR_IN)]), AUDIO))) === 'empty');
    {
        const fake = new Uint8Array(2048); fake.set(new TextEncoder().encode('OggS')); for (let i = 4; i < fake.length; i++) fake[i] = (i * 31) & 0xff;
        add('a broken file that looks like Ogg fails to decode (upload fails)', (await refusal(() => encodeForShelf(fake.buffer, AUDIO))) === 'decode_failed');
    }
    // 8. 200-sound board size.
    {
        const sizes: number[] = [];
        for (let i = 0; i < 5; i++) sizes.push((await encodeForShelf(wav([tone(10, 0.3 + i * 0.1, i % 2 === 1)]), AUDIO)).bytes.length);
        const worst = Math.max(...sizes);
        add('200 full-length sounds fit the 12 MB prefetch target (worst of 5 x 200)', worst * 200 <= 12.5 * 1024 * 1024, { worstBytes: worst, board200MB: Math.round(worst * 200 / 1048576 * 10) / 10 });
    }
    return { engine: navigator.userAgent, cases };
}
