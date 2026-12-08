import { describe, expect, it, vi, beforeEach } from 'vitest';

// secureLocalStore is hydrated at app boot; here a plain map stands in.
const mem = vi.hoisted(() => new Map<string, string>());
vi.mock('../secureLocalStore', () => ({
    default: {
        getItem: (k: string) => mem.get(k) ?? null,
        setItem: (k: string, v: string) => { mem.set(k, v); },
        removeItem: (k: string) => { mem.delete(k); },
    },
}));

import {
    VOICE_NOTE_MIN_MS, VOICE_NOTE_WAVEFORM_BARS, computeVoiceWaveform, parseVoiceNote, voiceNoteLabel,
    encodeWaveformB64,
} from '@cipherline/shared';
import { FRAME_SAMPLES, LiveBars, peakOf, peakToHeight, samplesToMs } from './levels';
import { SILENT_TAKE_PEAK, VOICE_NOTE_SEND_MIME, buildTake, voiceMetaOf, voiceTakeFile } from './take';
import { voiceNoteOf, voiceNotifText, voicePreviewText } from './surfaces';
import {
    AUTOPLAY_WAIT_MS, PLAYED_CAP, __resetVoicePlaybackForTests, advanceVoicePlayback, claimVoicePlayback,
    currentVoicePlayback, getVoiceSpeed, isVoiceNotePlayed, markVoiceNotePlayed, nextVoiceSpeed, registerVoicePlayer,
    releaseVoicePlayback, setVoiceSpeed, takeAutoplay,
} from './playback';
import { replyQuoteLine } from '../replyQuoteLine';
import { reactionTargetPreview } from '../dmReactionAlert';
import { recorderErrorKind, recorderErrorText } from './recorder';

const EBML = [0x1a, 0x45, 0xdf, 0xa3];
const webmBytes = (n = 64) => Uint8Array.from([...EBML, ...new Array(n).fill(7)]);
const voiceContent = (ms = 12_480) => ({
    type: 'attachment', mime: 'audio/webm', filename: 'voice-message-2026-12-06-153012.webm',
    voice: { duration_ms: ms, waveform_b64: encodeWaveformB64(new Uint8Array(64).fill(128)) },
});

describe('levels: the live bars use the stored waveform\'s dB scale', () => {
    it('a 20 ms frame is 960 samples at 48 kHz', () => {
        expect(FRAME_SAMPLES).toBe(960);
        expect(samplesToMs(48_000)).toBe(1000);
        expect(samplesToMs(-5)).toBe(0);
    });

    it('peakOf is the largest |sample|, clamped and NaN-safe', () => {
        expect(peakOf([0.1, -0.5, 0.3])).toBe(0.5);
        expect(peakOf([2])).toBe(1);
        expect(peakOf([NaN])).toBe(0);
        expect(peakOf([])).toBe(0);
    });

    it('peakToHeight agrees with computeVoiceWaveform (one quiet bar is not normalised there)', () => {
        // A single level below the normalise threshold maps identically in both.
        const quiet = 10 ** (-40 / 20); // -40 dBFS -> (8/48) = 0.1667
        const stored = computeVoiceWaveform([quiet], 1)[0] / 255;
        expect(peakToHeight(quiet)).toBeCloseTo(stored, 2);
        expect(peakToHeight(1)).toBe(1);
        expect(peakToHeight(0)).toBe(0);
        expect(peakToHeight(10 ** (-60 / 20))).toBe(0);
    });

    it('LiveBars groups frames (loudest wins), keeps the newest maxBars, and reports the bar being built', () => {
        const lb = new LiveBars(3, 2);
        lb.push(0.01); lb.push(1); lb.push(0.01);          // bar 1 = 1
        expect(lb.snapshot()).toEqual([1]);
        lb.push(0.5);
        expect(lb.pending().progress).toBeCloseTo(1 / 3);
        expect(lb.pending().height).toBeCloseTo(peakToHeight(0.5));
        lb.push(0); lb.push(0);                             // bar 2
        lb.push(0); lb.push(0); lb.push(0);                 // bar 3 pushes bar 1 out
        expect(lb.snapshot().length).toBe(2);
        expect(lb.snapshot()[0]).toBeCloseTo(peakToHeight(0.5));
        expect(lb.frames).toBe(9);
        expect(() => new LiveBars(0, 1)).toThrow();
    });
});

describe('take: what a finished recording sends', () => {
    it('discards anything under VOICE_NOTE_MIN_MS (a slipped click is not an error)', () => {
        expect(buildTake({ bytes: webmBytes(), durationMs: VOICE_NOTE_MIN_MS - 1, levels: [0.5], encoder: 'webcodecs' })).toBeNull();
        expect(buildTake({ bytes: null, durationMs: 100, levels: [], encoder: 'webcodecs' })).toBeNull();
    });

    it('refuses a long-enough take with no playable WebM', () => {
        expect(() => buildTake({ bytes: null, durationMs: 2000, levels: [0.5], encoder: 'webcodecs' })).toThrow();
        expect(() => buildTake({ bytes: new Uint8Array([1, 2, 3, 4, 5]), durationMs: 2000, levels: [0.5], encoder: 'webcodecs' })).toThrow();
    });

    it('carries the contract waveform, the sample-exact duration and a silence flag', () => {
        const levels = Array.from({ length: 150 }, (_, i) => (i % 10) / 10);
        const t = buildTake({ bytes: webmBytes(), durationMs: 3000, levels, encoder: 'webcodecs' })!;
        expect(t.mime).toBe(VOICE_NOTE_SEND_MIME);
        expect(t.durationMs).toBe(3000);
        expect([...t.waveform]).toEqual([...computeVoiceWaveform(levels)]);
        expect(t.waveform.length).toBe(VOICE_NOTE_WAVEFORM_BARS);
        expect(t.silent).toBe(false);
        expect(buildTake({ bytes: webmBytes(), durationMs: 3000, levels: [SILENT_TAKE_PEAK / 2], encoder: 'mediarecorder' })!.silent).toBe(true);
    });

    it('the voice field it builds passes the reader-side validator, and the file is named by the contract', () => {
        const t = buildTake({ bytes: webmBytes(), durationMs: 12_480, levels: [0.2, 0.9, 0.4], encoder: 'webcodecs' })!;
        const meta = voiceMetaOf(t);
        const parsed = parseVoiceNote({ mime: t.mime, voice: meta });
        expect(parsed).not.toBeNull();
        expect(parsed!.durationMs).toBe(12_480);
        expect([...parsed!.waveform]).toEqual([...t.waveform]);
        const f = voiceTakeFile(t, new Date(2026, 11, 6, 15, 30, 12));
        expect(f.name).toBe('voice-message-2026-12-06-153012.webm');
        expect(f.type).toBe('audio/webm');
        expect(f.size).toBe(t.blob.size);
    });
});

describe('surfaces: every text line says "Voice message (m:ss)"', () => {
    it('only a valid voice note on an attachment counts', () => {
        expect(voiceNoteOf(voiceContent())?.durationMs).toBe(12_480);
        expect(voiceNoteOf({ ...voiceContent(), type: 'text' })).toBeNull();
        expect(voiceNoteOf({ ...voiceContent(), mime: 'image/png' })).toBeNull();
        expect(voiceNoteOf({ type: 'attachment', mime: 'audio/webm' })).toBeNull();
        expect(voiceNoteOf(null)).toBeNull();
        expect(voicePreviewText(voiceContent())).toBe('Voice message (0:12)');
        expect(voiceNotifText(voiceContent(65_000))).toBe('🎤 Voice message (1:05)');
        expect(voicePreviewText({ type: 'attachment', mime: 'audio/webm', filename: 'song.webm' })).toBeNull();
    });

    it('reply quote and reaction toast use it; a plain audio file does not (moderator copy: modLogCopy.test.ts)', () => {
        const snip = () => '';
        expect(replyQuoteLine(voiceContent(), snip)).toBe(voiceNoteLabel(12_480));
        expect(replyQuoteLine({ type: 'attachment', mime: 'audio/webm' }, snip)).toBe('Attachment');
        expect(reactionTargetPreview(voiceContent() as never)).toBe('🎤 Voice message (0:12)');
        expect(reactionTargetPreview({ type: 'attachment' })).toBe('📎 Attachment');
    });
});

describe('playback: one at a time, auto-advance, local played marks and speed', () => {
    beforeEach(() => {
        mem.clear();
        mem.set('cipherline_user_id', 'u1');
        __resetVoicePlaybackForTests();
    });

    const handle = (canPlay = true) => ({ play: vi.fn(() => canPlay), pause: vi.fn() });

    it('claiming playback pauses the note that was playing', () => {
        const a = handle(); const b = handle();
        registerVoicePlayer('a', a); registerVoicePlayer('b', b);
        claimVoicePlayback('a');
        claimVoicePlayback('b');
        expect(a.pause).toHaveBeenCalledTimes(1);
        expect(currentVoicePlayback()).toBe('b');
        releaseVoicePlayback('b');
        expect(currentVoicePlayback()).toBeNull();
    });

    it('advances to the next note, or queues it until its audio is ready (and not forever)', () => {
        const b = handle(true);
        registerVoicePlayer('b', b);
        expect(advanceVoicePlayback('b')).toBe(true);
        expect(b.play).toHaveBeenCalled();
        expect(advanceVoicePlayback(null)).toBe(false);

        const c = handle(false);           // still decrypting
        registerVoicePlayer('c', c);
        expect(advanceVoicePlayback('c', 1000)).toBe(false);
        expect(takeAutoplay('other', 1001)).toBe(false);
        expect(takeAutoplay('c', 1002)).toBe(true);
        expect(takeAutoplay('c', 1003)).toBe(false);     // consumed

        advanceVoicePlayback('d', 0);                     // not mounted at all
        expect(takeAutoplay('d', AUTOPLAY_WAIT_MS + 1)).toBe(false);
    });

    it('unregistering a player drops it', () => {
        const a = handle();
        const off = registerVoicePlayer('a', a);
        off();
        expect(advanceVoicePlayback('a')).toBe(false);
    });

    it('played marks are per account, persisted encrypted-at-rest, and capped', () => {
        expect(isVoiceNotePlayed('m1')).toBe(false);
        markVoiceNotePlayed('m1');
        expect(isVoiceNotePlayed('m1')).toBe(true);
        expect(JSON.parse(mem.get('cipherline_voice_note_played_u1')!)).toEqual(['m1']);
        // Another account on the same device sees nothing.
        mem.set('cipherline_user_id', 'u2');
        expect(isVoiceNotePlayed('m1')).toBe(false);
        // Cap: the oldest fall off.
        for (let i = 0; i < PLAYED_CAP + 5; i++) markVoiceNotePlayed(`x${i}`);
        expect(isVoiceNotePlayed('x0')).toBe(false);
        expect(isVoiceNotePlayed(`x${PLAYED_CAP + 4}`)).toBe(true);
        expect(JSON.parse(mem.get('cipherline_voice_note_played_u2')!).length).toBe(PLAYED_CAP);
    });

    it('no account: nothing is written', () => {
        mem.delete('cipherline_user_id');
        markVoiceNotePlayed('m1');
        setVoiceSpeed(2);
        expect([...mem.keys()]).toEqual([]);
        expect(getVoiceSpeed()).toBe(1);
    });

    it('speed cycles 1 -> 1.5 -> 2 -> 1 and is remembered; junk reads as 1', () => {
        expect(getVoiceSpeed()).toBe(1);
        expect(nextVoiceSpeed(1)).toBe(1.5);
        expect(nextVoiceSpeed(1.5)).toBe(2);
        expect(nextVoiceSpeed(2)).toBe(1);
        setVoiceSpeed(1.5);
        expect(getVoiceSpeed()).toBe(1.5);
        mem.set('cipherline_voice_note_speed_u1', '7');
        expect(getVoiceSpeed()).toBe(1);
    });
});

describe('recorder: every start failure has plain words and a fix', () => {
    it('maps getUserMedia errors', () => {
        expect(recorderErrorKind({ name: 'NotAllowedError' })).toBe('permission');
        expect(recorderErrorKind({ name: 'NotFoundError' })).toBe('no_device');
        expect(recorderErrorKind({ name: 'OverconstrainedError' })).toBe('no_device');
        expect(recorderErrorKind({ name: 'NotReadableError' })).toBe('busy');
        expect(recorderErrorKind(new Error('x'))).toBe('failed');
        expect(recorderErrorKind(null)).toBe('failed');
    });
    it('says how to fix each one', () => {
        expect(recorderErrorText('permission')).toMatch(/privacy settings/);
        expect(recorderErrorText('no_device')).toMatch(/Voice & Video/);
        expect(recorderErrorText('busy')).toMatch(/another app/);
    });
});
