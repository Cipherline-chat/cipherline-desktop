/**
 * Voice notes: the pure half of the recorder's level handling (tested in node).
 *
 * The AudioWorklet tap (./recorder.ts) hands over one 20 ms frame of 48 kHz mono
 * PCM at a time together with that frame's PEAK |sample|. Those peaks are used
 * twice:
 *   - live: the recording bar's scrolling waveform (LiveBars below);
 *   - at the end: the stored waveform, `computeVoiceWaveform(levels)` from
 *     packages/shared/voice-note.ts (the contract; never re-implemented here).
 *
 * Bars are drawn on the SAME dB scale the stored waveform uses
 * (VOICE_NOTE_WAVEFORM_FLOOR_DB), so what you watch while recording is what the
 * other person sees in the bubble.
 */
import { VOICE_NOTE_SAMPLE_RATE, VOICE_NOTE_WAVEFORM_FLOOR_DB } from '@cipherline/shared';

/** One frame = 20 ms at 48 kHz (also the Opus frame length the encoder uses). */
export const FRAME_MS = 20;
export const FRAME_SAMPLES = (VOICE_NOTE_SAMPLE_RATE * FRAME_MS) / 1000;

/** Peak |sample| of a block (0..1, NaN-safe). */
export function peakOf(pcm: ArrayLike<number>): number {
    let p = 0;
    for (let i = 0; i < pcm.length; i++) {
        const v = Math.abs(pcm[i]);
        if (v > p) p = v;
    }
    return Number.isFinite(p) ? Math.min(1, p) : 0;
}

/**
 * A linear peak → 0..1 bar height on the stored waveform's dB scale
 * (FLOOR dBFS and below = 0, 0 dBFS = 1). No normalisation: live bars cannot
 * know the loudest moment yet.
 */
export function peakToHeight(peak: number): number {
    const p = Number.isFinite(peak) ? Math.abs(peak) : 0;
    const db = 20 * Math.log10(Math.max(p, 1e-9));
    return Math.min(1, Math.max(0, (db - VOICE_NOTE_WAVEFORM_FLOOR_DB) / -VOICE_NOTE_WAVEFORM_FLOOR_DB));
}

/** Milliseconds of audio in `samples` at the voice-note rate (integer, floor). */
export function samplesToMs(samples: number, rate: number = VOICE_NOTE_SAMPLE_RATE): number {
    if (!Number.isFinite(samples) || samples <= 0 || rate <= 0) return 0;
    return Math.floor((samples * 1000) / rate);
}

/**
 * The live waveform's model: frames are grouped `framesPerBar` at a time (the
 * loudest frame wins, so a short consonant never vanishes) and only the newest
 * `maxBars` are kept. `progress` (0..1) is how far the bar being built is, so
 * the drawing can scroll smoothly between bars instead of jumping.
 */
export class LiveBars {
    private bars: number[] = [];
    private building = 0;
    private framesIn = 0;
    private total = 0;
    readonly framesPerBar: number;
    readonly maxBars: number;

    constructor(framesPerBar: number, maxBars: number) {
        if (!(framesPerBar >= 1) || !(maxBars >= 1)) throw new Error('bad LiveBars size');
        this.framesPerBar = framesPerBar;
        this.maxBars = maxBars;
    }

    push(peak: number): void {
        const h = peakToHeight(peak);
        if (h > this.building) this.building = h;
        this.framesIn++;
        this.total++;
        if (this.framesIn >= this.framesPerBar) {
            this.bars.push(this.building);
            if (this.bars.length > this.maxBars) this.bars.splice(0, this.bars.length - this.maxBars);
            this.building = 0;
            this.framesIn = 0;
        }
    }

    /** Finished bars, oldest first (a copy). */
    snapshot(): number[] { return this.bars.slice(); }

    /** The bar still being built (0..1) and how much of it is in (0..1). */
    pending(): { height: number; progress: number } {
        return { height: this.building, progress: this.framesIn / this.framesPerBar };
    }

    /** Frames pushed since the start. */
    get frames(): number { return this.total; }
}
