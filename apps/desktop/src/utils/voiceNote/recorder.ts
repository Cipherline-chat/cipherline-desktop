/**
 * Voice notes: the browser half of the recorder (mic → levels → Opus → WebM).
 * Everything with logic that can run in node lives in ./levels.ts and
 * ./take.ts; this file is the glue to getUserMedia / Web Audio / WebCodecs and
 * is verified in a real Chromium (see the worklog entry for the harness).
 *
 *   mic: the input picked in Voice & Video, opened with the CALL's constraints
 *   (micCaptureConstraints: browser AGC and noise suppression OFF, echo
 *   cancellation per the user's setting; agcWiring/echoCancellation tests)
 *     → AudioContext @ 48 kHz, sink "none" (renders, plays nothing)
 *       → CipherlineVoiceProcessor with the user's own voice settings (noise
 *         suppression, gate, EQ, auto gain, mic volume): a voice note sounds
 *         like you do in a call. If the chain cannot come up, the raw mic is
 *         recorded instead (logged), never nothing.
 *       → AudioWorklet tap: 20 ms frames of mono PCM + each frame's peak
 *         → live levels (the recording bar) + the stored waveform's input
 *         → WebCodecs AudioEncoder (Opus, mono, 48 kHz, VOICE_NOTE_OPUS_BITRATE)
 *           → our WebM muxer (customEntranceSound/webm.ts, 5 s Clusters + Cues)
 *
 * FALLBACK when AudioEncoder is missing or refuses the config: MediaRecorder
 * `audio/webm;codecs=opus` on the processed track (levels and duration still
 * come from the tap).
 *
 * Every mic track is stopped the moment recording ends or is cancelled, so
 * the OS microphone indicator goes off with it.
 */
import {
    VOICE_NOTE_MAX_MS, VOICE_NOTE_OPUS_BITRATE, VOICE_NOTE_SAMPLE_RATE, VOICE_NOTE_WARN_MS,
} from '@cipherline/shared';
import { loadVoiceSettings } from '../../hooks/useVoiceSettings';
import { micCaptureConstraints, micDeviceConstraint, pickMicDeviceId, resolveEchoCancellation } from '../audioInput';
import type { CipherlineVoiceProcessor } from '../voiceProcessor';
import { muxOpusWebm, type OpusPacket } from '../customEntranceSound/webm';
import { workletModuleUrl, forgetWorkletModuleUrl } from '../workletModuleUrl';
import { FRAME_SAMPLES, samplesToMs } from './levels';
import { buildTake, type VoiceTake } from './take';
import * as i18n from '../../i18n';

export type VoiceRecorderErrorKind = 'permission' | 'no_device' | 'busy' | 'unsupported' | 'failed';

export class VoiceRecorderError extends Error {
    readonly kind: VoiceRecorderErrorKind;
    constructor(kind: VoiceRecorderErrorKind, message?: string) {
        super(message ?? kind);
        this.kind = kind;
        this.name = 'VoiceRecorderError';
    }
}

/** A getUserMedia / start failure → what to tell the user (and how to fix it). */
export function recorderErrorKind(err: unknown): VoiceRecorderErrorKind {
    if (err instanceof VoiceRecorderError) return err.kind;
    const name = (err as { name?: unknown } | null)?.name;
    switch (name) {
        case 'NotAllowedError': case 'PermissionDeniedError': case 'SecurityError': return 'permission';
        case 'NotFoundError': case 'DevicesNotFoundError': case 'OverconstrainedError': return 'no_device';
        case 'NotReadableError': case 'TrackStartError': case 'AbortError': return 'busy';
        default: return 'failed';
    }
}

/** Plain words for each failure, with the fix. */
export function recorderErrorText(kind: VoiceRecorderErrorKind): string {
    switch (kind) {
        case 'permission': return 'Cipherline isn’t allowed to use your microphone. Allow it in your system’s privacy settings (Microphone), then try again.';
        case 'no_device': return 'No microphone found. Plug one in or pick another in Settings → Voice & Video, then try again.';
        case 'busy': return 'Your microphone is busy in another app. Close that app or pick another mic in Settings → Voice & Video.';
        case 'unsupported': return 'This version of Cipherline can’t record audio. Update the app and try again.';
        default: return i18n.t('Couldn’t start recording. Check your microphone in Settings → Voice & Video and try again.');
    }
}

/** What a running recording reports while it runs. */
export interface RecorderCallbacks {
    /** One per 20 ms frame: its peak (0..1) and the ms recorded so far. */
    onFrame?: (peak: number, elapsedMs: number) => void;
    /** Once, at VOICE_NOTE_WARN_MS. */
    onWarn?: () => void;
    /** At VOICE_NOTE_MAX_MS: the recorder has stopped capturing; call stop() to get the take. */
    onCap?: () => void;
    /** The mic went away mid-recording (unplugged); the take so far is kept: call stop(). */
    onTrackEnded?: () => void;
}

export interface VoiceRecording {
    /** Ms of audio captured so far (from samples, not the wall clock). */
    elapsedMs(): number;
    /** End the recording and build the take; null when shorter than VOICE_NOTE_MIN_MS (discarded). */
    stop(): Promise<VoiceTake | null>;
    /** Throw it away. */
    cancel(): void;
    readonly encoder: 'webcodecs' | 'mediarecorder';
}

// ── The AudioWorklet tap ─────────────────────────────────────────────────────
// Collects render quanta (128 samples) into FRAME_SAMPLES frames; posts each
// with its peak, the buffer transferred. Writes no output (silence).
const TAP_NAME = 'cl-voice-note-tap';
const TAP_SOURCE = `
class ClVoiceNoteTap extends AudioWorkletProcessor {
  constructor() {
    super();
    this.n = ${FRAME_SAMPLES};
    this.buf = new Float32Array(this.n);
    this.fill = 0;
    this.peak = 0;
    this.on = true;
    this.port.onmessage = (e) => { if (e.data === 'stop') this.on = false; };
  }
  process(inputs) {
    if (!this.on) return false;
    const ch = inputs[0] && inputs[0][0];
    if (!ch) return true;
    for (let i = 0; i < ch.length; i++) {
      const v = ch[i];
      this.buf[this.fill++] = v;
      const a = v < 0 ? -v : v;
      if (a > this.peak) this.peak = a;
      if (this.fill === this.n) {
        this.port.postMessage({ pcm: this.buf, peak: this.peak }, [this.buf.buffer]);
        this.buf = new Float32Array(this.n);
        this.fill = 0;
        this.peak = 0;
      }
    }
    return true;
  }
}
registerProcessor('${TAP_NAME}', ClVoiceNoteTap);
`;

// ── WebCodecs (typed loosely: lib.dom's types lag Electron's Chromium) ──────
type EncodedChunk = { byteLength: number; timestamp: number; copyTo(dst: Uint8Array): void };
type AudioEncoderLike = {
    configure(c: Record<string, unknown>): void;
    encode(d: unknown): void;
    flush(): Promise<void>;
    close(): void;
    readonly state?: string;
};
type AudioEncoderCtor = {
    new (init: { output: (chunk: EncodedChunk, meta?: { decoderConfig?: { description?: BufferSource } }) => void; error: (e: Error) => void }): AudioEncoderLike;
    isConfigSupported(c: Record<string, unknown>): Promise<{ supported?: boolean }>;
};
type AudioDataCtor = new (init: Record<string, unknown>) => { close(): void };

const OPUS_CONFIG = {
    codec: 'opus', sampleRate: VOICE_NOTE_SAMPLE_RATE, numberOfChannels: 1, bitrate: VOICE_NOTE_OPUS_BITRATE,
    bitrateMode: 'variable',
    opus: { frameDuration: 20_000, complexity: 10, application: 'voip' },
};

/** Cluster length for long notes (seek granularity; well under the 32.767 s int16 limit). */
export const VOICE_NOTE_CLUSTER_MS = 5000;

async function webCodecsAvailable(): Promise<AudioEncoderCtor | null> {
    const g = globalThis as unknown as { AudioEncoder?: AudioEncoderCtor; AudioData?: AudioDataCtor };
    if (!g.AudioEncoder || !g.AudioData) return null;
    try {
        const ok = await g.AudioEncoder.isConfigSupported(OPUS_CONFIG);
        return ok.supported ? g.AudioEncoder : null;
    } catch { return null; }
}

/** The mic the user picked in Voice & Video (followed to its new id if it moved), or the system default. */
async function pickedMicConstraint(): Promise<ConstrainDOMString> {
    const s = loadVoiceSettings();
    let inputs: MediaDeviceInfo[] = [];
    try { inputs = (await navigator.mediaDevices.enumerateDevices()).filter(d => d.kind === 'audioinput'); } catch { /* no list: default */ }
    return micDeviceConstraint(pickMicDeviceId(s.micDeviceId, inputs, { label: s.micDeviceLabel, groupId: s.micDeviceGroupId }));
}

async function openMic(): Promise<MediaStream> {
    if (!navigator.mediaDevices?.getUserMedia) throw new VoiceRecorderError('unsupported');
    const deviceId = await pickedMicConstraint();
    // The call's own capture constraints (one place decides them: audioInput.ts).
    const capture = micCaptureConstraints(resolveEchoCancellation(loadVoiceSettings().echoCancellation));
    try {
        return await navigator.mediaDevices.getUserMedia({ audio: { ...capture, deviceId } });
    } catch (err) {
        // The picked mic is gone or refused: the default is better than nothing.
        const kind = recorderErrorKind(err);
        if (deviceId !== 'default' && (kind === 'no_device' || kind === 'busy')) {
            return navigator.mediaDevices.getUserMedia({ audio: { ...capture, deviceId: 'default' } });
        }
        throw err;
    }
}

/**
 * The user's voice chain on this recording's context, or null when it cannot
 * come up (then the raw mic is recorded). Loaded on demand: the processor is
 * large and only needed once the mic button is pressed.
 */
async function processMic(stream: MediaStream, ctx: AudioContext): Promise<CipherlineVoiceProcessor | null> {
    const track = stream.getAudioTracks()[0];
    if (!track) return null;
    let p: CipherlineVoiceProcessor | null = null;
    try {
        const { CipherlineVoiceProcessor: Processor } = await import('../voiceProcessor');
        p = new Processor(loadVoiceSettings(), {}, { levelPollMs: 1000 });
        await p.init({ track, audioContext: ctx });
        if (p.outputNode) return p;
        console.warn('[voice-note] voice processing has no output; recording the raw mic');
    } catch (err) {
        console.warn('[voice-note] voice processing unavailable; recording the raw mic:', err instanceof Error ? err.message : err);
    }
    if (p) await p.destroy().catch(() => { /* best effort */ });
    return null;
}

function makeContext(): AudioContext {
    // Sink "none": the context renders on a timer and never opens an output
    // device. The tap writes silence anyway; this just keeps the speakers out of it.
    try {
        return new AudioContext({ sampleRate: VOICE_NOTE_SAMPLE_RATE, latencyHint: 'interactive', sinkId: { type: 'none' } } as AudioContextOptions);
    } catch {
        return new AudioContext({ sampleRate: VOICE_NOTE_SAMPLE_RATE, latencyHint: 'interactive' });
    }
}

/**
 * Open the mic and start recording. Throws a VoiceRecorderError (or a
 * DOMException `recorderErrorKind` maps) when it cannot start; nothing is left
 * open in that case.
 */
export async function startVoiceRecording(cb: RecorderCallbacks = {}): Promise<VoiceRecording> {
    const stream = await openMic();
    const stopTracks = () => { for (const t of stream.getTracks()) { try { t.stop(); } catch { /* already */ } } };
    let ctx: AudioContext | null = null;
    let processor: CipherlineVoiceProcessor | null = null;
    try {
        ctx = makeContext();
        try {
            await ctx.audioWorklet.addModule(workletModuleUrl(TAP_NAME, TAP_SOURCE));
        } catch (err) {
            forgetWorkletModuleUrl(TAP_NAME);
            throw err;
        }
        await ctx.resume().catch(() => { /* started from a click: resumes */ });
        processor = await processMic(stream, ctx);
        const Encoder = ctx.sampleRate === VOICE_NOTE_SAMPLE_RATE ? await webCodecsAvailable() : null;
        return runRecording({ stream, ctx, Encoder, stopTracks, cb, processor });
    } catch (err) {
        stopTracks();
        if (processor) void processor.destroy().catch(() => { /* ignore */ });
        if (ctx) void ctx.close().catch(() => { /* ignore */ });
        throw err instanceof VoiceRecorderError ? err : new VoiceRecorderError(recorderErrorKind(err), err instanceof Error ? err.message : undefined);
    }
}

function runRecording(o: {
    stream: MediaStream; ctx: AudioContext; Encoder: AudioEncoderCtor | null; stopTracks: () => void; cb: RecorderCallbacks;
    processor: CipherlineVoiceProcessor | null;
}): VoiceRecording {
    const { stream, ctx, Encoder, stopTracks, cb, processor } = o;
    const rate = ctx.sampleRate;
    const capSamples = Math.floor((VOICE_NOTE_MAX_MS * rate) / 1000);
    const warnSamples = Math.floor((VOICE_NOTE_WARN_MS * rate) / 1000);
    const levels: number[] = [];
    let samples = 0;
    let capturing = true;
    let warned = false;
    let ended = false;

    // ── Encoder (primary) ────────────────────────────────────────────────
    const packets: OpusPacket[] = [];
    let opusHead: Uint8Array | null = null;
    let encodeError: Error | null = null;
    let encoder: AudioEncoderLike | null = null;
    const AudioDataC = (globalThis as unknown as { AudioData?: AudioDataCtor }).AudioData;
    if (Encoder && AudioDataC) {
        try {
            encoder = new Encoder({
                output: (chunk, meta) => {
                    const data = new Uint8Array(chunk.byteLength);
                    chunk.copyTo(data);
                    packets.push({ data, timestampUs: chunk.timestamp });
                    const d = meta?.decoderConfig?.description;
                    if (d && !opusHead) opusHead = d instanceof ArrayBuffer ? new Uint8Array(d.slice(0)) : new Uint8Array((d as ArrayBufferView).buffer.slice(0));
                },
                error: e => { encodeError = e; },
            });
            encoder.configure(OPUS_CONFIG);
        } catch {
            encoder = null;
        }
    }

    // ── MediaRecorder (fallback) ─────────────────────────────────────────
    let rec: MediaRecorder | null = null;
    const recParts: Blob[] = [];
    let recStopped: Promise<void> | null = null;
    if (!encoder) {
        const mime = 'audio/webm;codecs=opus';
        if (typeof MediaRecorder === 'undefined' || !MediaRecorder.isTypeSupported(mime)) {
            throw new VoiceRecorderError('unsupported');
        }
        const recorded = processor?.processedTrack ? new MediaStream([processor.processedTrack]) : stream;
        rec = new MediaRecorder(recorded, { mimeType: mime, audioBitsPerSecond: VOICE_NOTE_OPUS_BITRATE });
        rec.ondataavailable = e => { if (e.data.size) recParts.push(e.data); };
        const r = rec;
        recStopped = new Promise<void>(resolve => { r.onstop = () => resolve(); });
        rec.start(1000);
    }

    // ── The tap ──────────────────────────────────────────────────────────
    const source: AudioNode = processor?.outputNode ?? ctx.createMediaStreamSource(stream);
    const tap = new AudioWorkletNode(ctx, TAP_NAME, {
        numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [1],
        channelCount: 1, channelCountMode: 'explicit', channelInterpretation: 'speakers',
    });
    // Connected through to the (sink-less) destination so the graph pulls the
    // tap every quantum; it writes no samples, so this is silence either way.
    source.connect(tap);
    tap.connect(ctx.destination);

    const endCapture = () => {
        if (!capturing) return;
        capturing = false;
        try { tap.port.postMessage('stop'); } catch { /* closed */ }
        try { source.disconnect(); } catch { /* already */ }
        try { tap.disconnect(); } catch { /* already */ }
        // Mic off NOW: the OS indicator goes out with the recording.
        stopTracks();
        if (rec && rec.state !== 'inactive') { try { rec.stop(); } catch { /* already */ } }
        // The chain first (its worker and worklets), then the context it ran on.
        void (processor ? processor.destroy().catch(() => { /* ignore */ }) : Promise.resolve())
            .then(() => ctx.close())
            .catch(() => { /* ignore */ });
    };

    tap.port.onmessage = (e: MessageEvent<{ pcm: Float32Array; peak: number }>) => {
        if (!capturing) return;
        const { pcm, peak } = e.data;
        const ts = Math.round((samples * 1e6) / rate);
        samples += pcm.length;
        levels.push(peak);
        if (encoder && AudioDataC && !encodeError) {
            try {
                const frame = new AudioDataC({ format: 'f32-planar', sampleRate: rate, numberOfFrames: pcm.length, numberOfChannels: 1, timestamp: ts, data: pcm });
                encoder.encode(frame);
                frame.close();
            } catch (err) {
                encodeError = err instanceof Error ? err : new Error(String(err));
            }
        }
        cb.onFrame?.(peak, samplesToMs(samples, rate));
        if (!warned && samples >= warnSamples) { warned = true; cb.onWarn?.(); }
        if (samples >= capSamples) { endCapture(); cb.onCap?.(); }
    };

    for (const t of stream.getAudioTracks()) {
        t.addEventListener('ended', () => { if (capturing) { endCapture(); cb.onTrackEnded?.(); } }, { once: true });
    }

    return {
        encoder: encoder ? 'webcodecs' : 'mediarecorder',
        elapsedMs: () => samplesToMs(samples, rate),
        cancel: () => {
            ended = true;
            endCapture();
            if (encoder) { try { encoder.close(); } catch { /* closed */ } }
        },
        stop: async () => {
            if (ended) return null;
            ended = true;
            endCapture();
            const durationMs = samplesToMs(samples, rate);
            let bytes: Uint8Array | null = null;
            if (encoder) {
                try { await encoder.flush(); } catch (err) { encodeError ??= err instanceof Error ? err : new Error(String(err)); }
                try { encoder.close(); } catch { /* closed */ }
                if (encodeError) throw new VoiceRecorderError('failed', `encode: ${(encodeError as Error).message}`);
                if (packets.length === 0) return buildTake({ bytes: null, durationMs, levels, encoder: 'webcodecs' });
                packets.sort((a, b) => a.timestampUs - b.timestampUs);
                bytes = muxOpusWebm({ packets, opusHead, durationMs, clusterMs: VOICE_NOTE_CLUSTER_MS });
            } else if (recStopped) {
                await recStopped;
                bytes = new Uint8Array(await new Blob(recParts).arrayBuffer());
            }
            return buildTake({ bytes, durationMs, levels, encoder: encoder ? 'webcodecs' : 'mediarecorder' });
        },
    };
}

export type { VoiceTake };
