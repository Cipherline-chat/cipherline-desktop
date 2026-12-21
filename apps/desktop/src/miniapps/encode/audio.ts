/**
 * Audio upload → fresh Opus-in-WebM (contract §8.2 step 3). Runs in the renderer of both hosts: Chromium (Electron)
 * and WebView2 (Next). Proven on WebView2 158 on Windows 11 (2026-12-12, see the work log).
 *
 *   bytes ──decodeAudioData (engine resamples to 48 kHz)──> channels ──mix──> mono
 *         ──trim silence, cap at maxSeconds, fade the cut──> ──loudness to -16 LUFS, peak ≤ -1 dBFS──>
 *         ──WebCodecs AudioEncoder 'opus' 48 kbps, 20 ms frames──> packets ──muxOpusWebm──> file
 *
 * Nothing from the input survives except the samples we chose to keep: tags, cover art, chapters, trailing bytes and
 * anything appended to the file are gone because the output is written from scratch (M14).
 */
import { EncodeError } from './errors';
import { applyGain, planGain, type GainPlan } from './loudness';
import { downmix, trimClip } from './pcm';
import { muxOpusWebm, type OpusPacket } from './webm';

export const SAMPLE_RATE = 48_000;
/** 48 kbps: a full 10 s sound is ~60 KB, so 200 of them fit the 12 MB prefetch target. */
export const OPUS_BITRATE = 48_000;
/** Largest picked file we will decode. */
export const MAX_INPUT_BYTES = 8 * 1024 * 1024;
/** Longest decoded input we accept before trimming (bounds memory: 10 min mono float = 115 MB worst case stereo). */
export const MAX_INPUT_SECONDS = 600;
/** Shorter than this after trimming = nothing to play. */
export const MIN_SECONDS = 0.05;

export const OPUS_WEBM_MIME = 'audio/webm;codecs=opus';

export interface EncodedAudio {
    bytes: Uint8Array;
    mime: typeof OPUS_WEBM_MIME;
    seconds: number;
    /** What the encoder did, for the work log / tests. Never sent anywhere. */
    report: { inputSeconds: number; cut: boolean; gain: GainPlan; packets: number };
}

export async function opusEncoderAvailable(): Promise<boolean> {
    try {
        if (typeof AudioEncoder === 'undefined') return false;
        const r = await AudioEncoder.isConfigSupported({ codec: 'opus', sampleRate: SAMPLE_RATE, numberOfChannels: 1, bitrate: OPUS_BITRATE });
        return !!r.supported;
    } catch { return false; }
}

async function decode(bytes: ArrayBuffer): Promise<AudioBuffer> {
    // The context only lends its sample rate: decodeAudioData resamples to it. Length 1 keeps it tiny.
    const ctx = new OfflineAudioContext(1, 1, SAMPLE_RATE);
    try {
        // decodeAudioData detaches its argument; hand it a copy so the caller's buffer survives.
        return await ctx.decodeAudioData(bytes.slice(0));
    } catch (e) {
        throw new EncodeError('decode_failed', e instanceof Error ? e.name : undefined);
    }
}

async function encodeOpus(samples: Float32Array): Promise<{ packets: OpusPacket[]; description?: Uint8Array }> {
    if (!(await opusEncoderAvailable())) throw new EncodeError('encoder_unavailable', 'opus');
    const packets: OpusPacket[] = [];
    let description: Uint8Array | undefined;
    let failure: unknown = null;
    const encoder = new AudioEncoder({
        output: (chunk, meta) => {
            const data = new Uint8Array(chunk.byteLength);
            chunk.copyTo(data);
            packets.push({ timestampUs: chunk.timestamp, data });
            const desc = meta?.decoderConfig?.description;
            if (desc && !description) {
                description = desc instanceof ArrayBuffer ? new Uint8Array(desc.slice(0)) : new Uint8Array((desc as ArrayBufferView).buffer.slice(0));
            }
        },
        error: e => { failure = e; },
    });
    encoder.configure({
        codec: 'opus', sampleRate: SAMPLE_RATE, numberOfChannels: 1, bitrate: OPUS_BITRATE,
        opus: { frameDuration: 20_000, application: 'audio' },
    } as AudioEncoderConfig);
    const CHUNK = SAMPLE_RATE / 10;
    for (let at = 0; at < samples.length; at += CHUNK) {
        const slice = samples.slice(at, Math.min(samples.length, at + CHUNK));
        const data = new AudioData({
            format: 'f32-planar', sampleRate: SAMPLE_RATE, numberOfFrames: slice.length, numberOfChannels: 1,
            timestamp: Math.round(at / SAMPLE_RATE * 1e6), data: slice,
        });
        encoder.encode(data);
        data.close();
    }
    try { await encoder.flush(); } finally { if (encoder.state !== 'closed') encoder.close(); }
    if (failure || packets.length === 0) throw new EncodeError('encoder_unavailable', failure instanceof Error ? failure.message : 'no output');
    return { packets, description };
}

export async function encodeAudio(bytes: ArrayBuffer, opts: { maxSeconds: number }): Promise<EncodedAudio> {
    if (bytes.byteLength > MAX_INPUT_BYTES) throw new EncodeError('input_too_big');
    const buf = await decode(bytes);
    if (buf.duration > MAX_INPUT_SECONDS) throw new EncodeError('too_long');
    const chans: Float32Array[] = [];
    for (let c = 0; c < buf.numberOfChannels; c++) chans.push(buf.getChannelData(c));
    const mono = downmix(chans);
    const trimmed = trimClip(mono, SAMPLE_RATE, opts.maxSeconds);
    const seconds = trimmed.samples.length / SAMPLE_RATE;
    if (seconds < MIN_SECONDS) throw new EncodeError('empty');
    const gain = planGain(trimmed.samples);
    if (!Number.isFinite(gain.lufsIn)) throw new EncodeError('empty');
    applyGain(trimmed.samples, gain.gain);
    const { packets, description } = await encodeOpus(trimmed.samples);
    const file = muxOpusWebm(packets, { codecPrivate: description, durationSeconds: seconds });
    return {
        bytes: file, mime: OPUS_WEBM_MIME, seconds: Math.round(seconds * 1000) / 1000,
        report: { inputSeconds: buf.duration, cut: trimmed.cut, gain, packets: packets.length },
    };
}
