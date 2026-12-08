/**
 * Voice notes (recorded voice messages), 2026-12-06. Plan: docs/plans/voice-notes.md.
 *
 * A voice note is an ORDINARY encrypted attachment (`ClientContent` type 'attachment': the same upload, the
 * same per-file AES-256-GCM key inside the E2EE envelope) carrying one additive field inside the encrypted
 * content:
 *
 *   { type: 'attachment', mime: 'audio/webm', filename: 'voice-message-….webm', …,
 *     voice: { duration_ms: 12480, waveform_b64: '<64 bytes, base64>' } }
 *
 * - Audio: Opus, mono, 48 kHz, ~32 kbps, in WebM (`audio/webm`). A device that cannot encode Opus (Android
 *   8-9) sends AAC in MP4 (`audio/mp4`). Every reader plays both.
 * - `duration_ms` and the waveform are computed on the SENDER's device from the audio it actually encoded,
 *   and travel only inside the encrypted content. The server sees one more attachment and nothing else.
 * - The field is sender-controlled and therefore untrusted: a reader runs `parseVoiceNote` and, when it
 *   returns null, shows the ordinary audio attachment card instead. It never trusts the values for anything
 *   but drawing (the real length comes from decoding the audio).
 * - Retention: the row is `type: 'attachment'`, so every attachment retention rule (client sweeps and the
 *   server's blob sweep) covers voice notes with no special case.
 * - Backward compatible: a client that predates the field ignores it and shows a normal audio file.
 *
 * The waveform algorithm below is mirrored byte-for-byte by the phone core (cipherline-native
 * `cl-sync/src/voice_note.rs`); `voice-note-vectors.json` holds shared vectors. Float rounding in
 * log10 may differ by one step between languages, so vector checks allow +-1 per byte.
 */

/** The encrypted-content field. */
export interface VoiceNoteMeta {
    /** Length of the recording in milliseconds (integer). */
    duration_ms: number;
    /** VOICE_NOTE_WAVEFORM_BARS bytes (0-255, loudness per slice), standard base64 with padding. */
    waveform_b64: string;
}

/** What a reader gets back from a valid field. */
export interface ParsedVoiceNote {
    durationMs: number;
    /** 16-128 loudness values, 0-255. */
    waveform: Uint8Array;
}

/** Longest recording a sender makes. */
export const VOICE_NOTE_MAX_MS = 10 * 60 * 1000;
/** When the recorder warns that the cap is near. */
export const VOICE_NOTE_WARN_MS = 9.5 * 60 * 1000;
/** Senders discard anything shorter (a slipped click / a tap on the mic). */
export const VOICE_NOTE_MIN_MS = 500;
/** Readers accept up to the cap plus this (encoder frame rounding). */
export const VOICE_NOTE_MAX_TOLERANCE_MS = 1000;

/** Bars a sender computes. */
export const VOICE_NOTE_WAVEFORM_BARS = 64;
/** Range a reader accepts (another client may choose a different count). */
export const VOICE_NOTE_WAVEFORM_MIN = 16;
export const VOICE_NOTE_WAVEFORM_MAX = 128;

/** The only mimes a voice note may carry (base type, before any `;codecs=` parameter). */
export const VOICE_NOTE_MIMES = ['audio/webm', 'audio/mp4'] as const;
export type VoiceNoteMime = typeof VOICE_NOTE_MIMES[number];

/** Encoder settings senders use. */
export const VOICE_NOTE_SAMPLE_RATE = 48_000;
export const VOICE_NOTE_OPUS_BITRATE = 32_000;

/** Waveform mapping: peaks at or below this many dBFS draw as 0. */
export const VOICE_NOTE_WAVEFORM_FLOOR_DB = -48;
/** Waveform mapping: recordings whose loudest slice maps above this are stretched so it reaches 255. */
export const VOICE_NOTE_WAVEFORM_NORMALISE_ABOVE = 0.25;

const B64_RE = /^[A-Za-z0-9+/]*={0,2}$/;

function baseMime(mime: unknown): string | null {
    if (typeof mime !== 'string') return null;
    return mime.split(';')[0].trim().toLowerCase();
}

/** True when `mime` (with or without parameters) is a voice-note mime. */
export function isVoiceNoteMime(mime: unknown): mime is string {
    const b = baseMime(mime);
    return b !== null && (VOICE_NOTE_MIMES as readonly string[]).includes(b);
}

/** Standard base64 → bytes; null when malformed. No Buffer, so it runs in browsers and Node 16+. */
export function decodeWaveformB64(b64: unknown): Uint8Array | null {
    if (typeof b64 !== 'string' || b64.length === 0 || b64.length > 256 || b64.length % 4 !== 0 || !B64_RE.test(b64)) return null;
    try {
        const bin = atob(b64);
        const out = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
        return out;
    } catch {
        return null;
    }
}

export function encodeWaveformB64(bytes: Uint8Array): string {
    let bin = '';
    for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
    return btoa(bin);
}

/**
 * Why an attachment content's `voice` field is NOT a valid voice note, or null when it is. A reader that
 * gets a reason shows the ordinary audio attachment card. `content` is the decrypted attachment content.
 */
export function voiceNoteProblem(content: { mime?: unknown; voice?: unknown } | null | undefined): string | null {
    if (!content || typeof content !== 'object') return 'no content';
    const v = content.voice as Record<string, unknown> | undefined;
    if (v === undefined || v === null) return 'no voice field';
    if (typeof v !== 'object' || Array.isArray(v)) return 'voice is not an object';
    if (!isVoiceNoteMime(content.mime)) return 'mime is not a voice-note mime';
    const d = v.duration_ms;
    if (typeof d !== 'number' || !Number.isInteger(d) || d < 1 || d > VOICE_NOTE_MAX_MS + VOICE_NOTE_MAX_TOLERANCE_MS) return 'bad duration_ms';
    const wave = decodeWaveformB64(v.waveform_b64);
    if (!wave) return 'bad waveform_b64';
    if (wave.length < VOICE_NOTE_WAVEFORM_MIN || wave.length > VOICE_NOTE_WAVEFORM_MAX) return 'waveform length out of range';
    return null;
}

/** The validated voice note, or null (then: show the normal audio card). */
export function parseVoiceNote(content: { mime?: unknown; voice?: unknown } | null | undefined): ParsedVoiceNote | null {
    if (voiceNoteProblem(content) !== null) return null;
    const v = content!.voice as VoiceNoteMeta;
    return { durationMs: v.duration_ms, waveform: decodeWaveformB64(v.waveform_b64)! };
}

/** True for a decrypted message content that is a valid voice note. */
export function isVoiceNoteContent(content: unknown): boolean {
    const c = content as { type?: unknown; mime?: unknown; voice?: unknown } | null;
    return !!c && c.type === 'attachment' && parseVoiceNote(c) !== null;
}

/**
 * The sender's waveform. `levels` = the peak ABSOLUTE sample value (linear, 0..1) of each consecutive
 * fixed-size frame of the encoded audio (any frame size; desktop and phones use 20 ms). Returns `bars`
 * bytes:
 *   1. bucket i covers levels[floor(i*n/bars) .. max(start+1, floor((i+1)*n/bars))), clamped to n; value =
 *      the max in it (with n < bars a level is repeated);
 *   2. dB = 20*log10(max(peak, 1e-9)); v = clamp((dB - FLOOR) / -FLOOR, 0, 1) with FLOOR = -48;
 *   3. m = max(v); when m > 0.25 every v is divided by m (the loudest bar reaches full height);
 *   4. byte = round(v * 255).
 * Empty `levels` → all zeros.
 */
export function computeVoiceWaveform(levels: ArrayLike<number>, bars: number = VOICE_NOTE_WAVEFORM_BARS): Uint8Array {
    const out = new Uint8Array(bars);
    const n = levels.length;
    if (n === 0 || bars <= 0) return out;
    const v = new Array<number>(bars);
    for (let i = 0; i < bars; i++) {
        const start = Math.min(n - 1, Math.floor((i * n) / bars));
        const end = Math.min(n, Math.max(start + 1, Math.floor(((i + 1) * n) / bars)));
        let peak = 0;
        for (let j = start; j < end; j++) {
            const x = Math.abs(Number(levels[j]) || 0);
            if (x > peak) peak = x;
        }
        const db = 20 * Math.log10(Math.max(peak, 1e-9));
        v[i] = Math.min(1, Math.max(0, (db - VOICE_NOTE_WAVEFORM_FLOOR_DB) / -VOICE_NOTE_WAVEFORM_FLOOR_DB));
    }
    let m = 0;
    for (const x of v) if (x > m) m = x;
    const scale = m > VOICE_NOTE_WAVEFORM_NORMALISE_ABOVE ? 1 / m : 1;
    for (let i = 0; i < bars; i++) out[i] = Math.round(Math.min(1, v[i] * scale) * 255);
    return out;
}

/**
 * A stored waveform resized to the bars a reader has room for, as 0..1 heights. Fewer bars: each takes the
 * max of its slice (a short loud word never vanishes). More bars: linear interpolation.
 */
export function resampleVoiceWaveform(wave: ArrayLike<number>, bars: number): number[] {
    const n = wave.length;
    if (bars <= 0) return [];
    if (n === 0) return new Array(bars).fill(0);
    const out = new Array<number>(bars);
    if (bars <= n) {
        for (let i = 0; i < bars; i++) {
            const start = Math.floor((i * n) / bars);
            const end = Math.max(start + 1, Math.floor(((i + 1) * n) / bars));
            let m = 0;
            for (let j = start; j < end && j < n; j++) if (wave[j] > m) m = wave[j];
            out[i] = m / 255;
        }
    } else {
        for (let i = 0; i < bars; i++) {
            const pos = bars === 1 ? 0 : (i * (n - 1)) / (bars - 1);
            const lo = Math.floor(pos);
            const hi = Math.min(n - 1, lo + 1);
            const t = pos - lo;
            out[i] = (wave[lo] * (1 - t) + wave[hi] * t) / 255;
        }
    }
    return out;
}

/** `m:ss` (`10:00` at the cap). Rounds to the nearest second; never negative. */
export function formatVoiceDuration(ms: number): string {
    const total = Math.max(0, Math.round((Number.isFinite(ms) ? ms : 0) / 1000));
    const m = Math.floor(total / 60);
    const s = total % 60;
    return `${m}:${s < 10 ? '0' : ''}${s}`;
}

/** The text every surface shows for a voice note: previews, notifications, reply quotes, pins, search. */
export function voiceNoteLabel(durationMs?: number | null): string {
    return typeof durationMs === 'number' && durationMs > 0
        ? `Voice message (${formatVoiceDuration(durationMs)})`
        : 'Voice message';
}

/** The filename a sender gives the recording (local time): `voice-message-2026-12-06-153012.webm`. */
export function voiceNoteFilename(at: Date, mime: VoiceNoteMime | string = 'audio/webm'): string {
    const p = (x: number) => (x < 10 ? '0' : '') + x;
    const stamp = `${at.getFullYear()}-${p(at.getMonth() + 1)}-${p(at.getDate())}-${p(at.getHours())}${p(at.getMinutes())}${p(at.getSeconds())}`;
    return `voice-message-${stamp}.${baseMime(mime) === 'audio/mp4' ? 'm4a' : 'webm'}`;
}
