import { describe, expect, it } from 'vitest';
import {
    VOICE_NOTE_MAX_MS, VOICE_NOTE_MAX_TOLERANCE_MS, computeVoiceWaveform, decodeWaveformB64, encodeWaveformB64,
    formatVoiceDuration, isVoiceNoteContent, isVoiceNoteMime, parseVoiceNote, resampleVoiceWaveform, voiceNoteFilename,
    voiceNoteLabel, voiceNoteProblem,
} from '@cipherline/shared';
import vectors from '../../../../../packages/shared/voice-note-vectors.json';

const wave64 = encodeWaveformB64(new Uint8Array(64).map((_, i) => i * 4));
const good = { type: 'attachment', mime: 'audio/webm', voice: { duration_ms: 12_480, waveform_b64: wave64 } };

describe('voice-note contract (packages/shared/voice-note.ts)', () => {
    it('accepts a well-formed voice note and returns its values', () => {
        expect(voiceNoteProblem(good)).toBeNull();
        const p = parseVoiceNote(good)!;
        expect(p.durationMs).toBe(12_480);
        expect(Array.from(p.waveform.slice(0, 3))).toEqual([0, 4, 8]);
        expect(isVoiceNoteContent(good)).toBe(true);
    });

    it('accepts audio/mp4 and mime parameters', () => {
        expect(voiceNoteProblem({ ...good, mime: 'audio/mp4' })).toBeNull();
        expect(voiceNoteProblem({ ...good, mime: 'audio/webm;codecs=opus' })).toBeNull();
        expect(isVoiceNoteMime('AUDIO/WEBM')).toBe(true);
    });

    it.each([
        ['no field', { ...good, voice: undefined }],
        ['null field', { ...good, voice: null }],
        ['array field', { ...good, voice: [] }],
        ['image mime', { ...good, mime: 'image/png' }],
        ['audio/mpeg mime', { ...good, mime: 'audio/mpeg' }],
        ['missing mime', { ...good, mime: undefined }],
        ['zero duration', { ...good, voice: { ...good.voice, duration_ms: 0 } }],
        ['negative duration', { ...good, voice: { ...good.voice, duration_ms: -5 } }],
        ['fractional duration', { ...good, voice: { ...good.voice, duration_ms: 10.5 } }],
        ['string duration', { ...good, voice: { ...good.voice, duration_ms: '1000' } }],
        ['over cap + tolerance', { ...good, voice: { ...good.voice, duration_ms: VOICE_NOTE_MAX_MS + VOICE_NOTE_MAX_TOLERANCE_MS + 1 } }],
        ['bad base64', { ...good, voice: { ...good.voice, waveform_b64: '!!!!' } }],
        ['unpadded base64', { ...good, voice: { ...good.voice, waveform_b64: 'AAA' } }],
        ['15-byte waveform', { ...good, voice: { ...good.voice, waveform_b64: encodeWaveformB64(new Uint8Array(15)) } }],
        ['129-byte waveform', { ...good, voice: { ...good.voice, waveform_b64: encodeWaveformB64(new Uint8Array(129)) } }],
        ['oversized string', { ...good, voice: { ...good.voice, waveform_b64: 'A'.repeat(1000) } }],
    ])('rejects %s (reader falls back to the audio card)', (_name, c) => {
        expect(voiceNoteProblem(c as never)).not.toBeNull();
        expect(parseVoiceNote(c as never)).toBeNull();
    });

    it('the cap itself (and the tolerance) is accepted', () => {
        expect(voiceNoteProblem({ ...good, voice: { ...good.voice, duration_ms: VOICE_NOTE_MAX_MS + VOICE_NOTE_MAX_TOLERANCE_MS } })).toBeNull();
    });

    it('only an attachment row is a voice note', () => {
        expect(isVoiceNoteContent({ ...good, type: 'text' })).toBe(false);
        expect(isVoiceNoteContent(null)).toBe(false);
    });

    it('base64 round-trips', () => {
        const b = new Uint8Array([0, 1, 127, 128, 254, 255]);
        expect(Array.from(decodeWaveformB64(encodeWaveformB64(b))!)).toEqual(Array.from(b));
    });

    it('matches every shared waveform vector (the phone core checks the same file)', () => {
        for (const v of vectors.waveform) {
            expect(encodeWaveformB64(computeVoiceWaveform(v.levels, v.bars)), v.name).toBe(v.expected_b64);
        }
    });

    it('matches every shared resample vector', () => {
        for (const v of vectors.resample) {
            const got = resampleVoiceWaveform(v.wave, v.bars);
            got.forEach((x, i) => expect(x).toBeCloseTo(v.expected[i], 5));
        }
    });

    it('waveform: silence is flat, a loud note reaches full height, a quiet one is not stretched', () => {
        expect(Array.from(computeVoiceWaveform(new Array(100).fill(0)))).toEqual(new Array(64).fill(0));
        expect(Math.max(...computeVoiceWaveform([0.1, 0.3, 0.05]))).toBe(255);
        const quiet = computeVoiceWaveform(new Array(100).fill(0.005)); // -46 dB → v ≈ 0.04, below the stretch threshold
        expect(Math.max(...quiet)).toBeLessThan(20);
    });

    it('formats durations and labels', () => {
        expect(formatVoiceDuration(0)).toBe('0:00');
        expect(formatVoiceDuration(12_480)).toBe('0:12');
        expect(formatVoiceDuration(65_000)).toBe('1:05');
        expect(formatVoiceDuration(VOICE_NOTE_MAX_MS)).toBe('10:00');
        expect(formatVoiceDuration(NaN)).toBe('0:00');
        expect(voiceNoteLabel(12_480)).toBe('Voice message (0:12)');
        expect(voiceNoteLabel(undefined)).toBe('Voice message');
    });

    it('names the file by local time and mime', () => {
        const at = new Date(2026, 11, 6, 15, 30, 12);
        expect(voiceNoteFilename(at)).toBe('voice-message-2026-12-06-153012.webm');
        expect(voiceNoteFilename(at, 'audio/mp4')).toBe('voice-message-2026-12-06-153012.m4a');
    });
});
