/**
 * Voice notes: a finished recording ("take") and the content field it sends.
 * Pure (tested in node). The contract — limits, waveform algorithm, filename,
 * base64 — is packages/shared/voice-note.ts; this only wires it together.
 */
import {
    VOICE_NOTE_MAX_MS, VOICE_NOTE_MAX_TOLERANCE_MS, VOICE_NOTE_MIN_MS, computeVoiceWaveform, encodeWaveformB64,
    voiceNoteFilename, type VoiceNoteMeta,
} from '@cipherline/shared';
import { hasEbmlMagic } from '../customEntranceSound/constants';

/** The mime every desktop voice note is sent with. */
export const VOICE_NOTE_SEND_MIME = 'audio/webm';

/** A take quieter than this everywhere (about -50 dBFS) most likely recorded a muted / wrong mic. */
export const SILENT_TAKE_PEAK = 0.003;

export interface VoiceTake {
    /** Opus-in-WebM bytes. */
    blob: Blob;
    mime: typeof VOICE_NOTE_SEND_MIME;
    /** From the samples captured (integer ms). */
    durationMs: number;
    /** 64 bytes, the stored waveform (computeVoiceWaveform). */
    waveform: Uint8Array;
    encoder: 'webcodecs' | 'mediarecorder';
    /** Nothing above SILENT_TAKE_PEAK: worth a "we didn't hear anything" hint. */
    silent: boolean;
}

/**
 * Build the take from what the recorder captured. null = shorter than
 * VOICE_NOTE_MIN_MS (a slipped click: discarded, not an error). Throws when
 * there are no playable bytes for a take that is long enough.
 */
export function buildTake(o: {
    bytes: Uint8Array | null;
    durationMs: number;
    levels: ArrayLike<number>;
    encoder: VoiceTake['encoder'];
}): VoiceTake | null {
    const durationMs = Math.max(0, Math.floor(o.durationMs));
    if (durationMs < VOICE_NOTE_MIN_MS) return null;
    if (!o.bytes || o.bytes.length === 0 || !hasEbmlMagic(o.bytes)) throw new Error('voice note: no playable audio');
    let peak = 0;
    for (let i = 0; i < o.levels.length; i++) if (o.levels[i] > peak) peak = o.levels[i];
    return {
        blob: new Blob([o.bytes as Uint8Array<ArrayBuffer>], { type: VOICE_NOTE_SEND_MIME }),
        mime: VOICE_NOTE_SEND_MIME,
        durationMs: Math.min(durationMs, VOICE_NOTE_MAX_MS + VOICE_NOTE_MAX_TOLERANCE_MS),
        waveform: computeVoiceWaveform(o.levels),
        encoder: o.encoder,
        silent: peak < SILENT_TAKE_PEAK,
    };
}

/** The `voice` field the attachment content carries (inside the encryption). */
export function voiceMetaOf(take: Pick<VoiceTake, 'durationMs' | 'waveform'>): VoiceNoteMeta {
    return { duration_ms: Math.round(take.durationMs), waveform_b64: encodeWaveformB64(take.waveform) };
}

/** The File the attachment pipeline uploads (named for the local time it is sent). */
export function voiceTakeFile(take: Pick<VoiceTake, 'blob' | 'mime'>, at: Date = new Date()): File {
    return new File([take.blob], voiceNoteFilename(at, take.mime), { type: take.mime });
}
