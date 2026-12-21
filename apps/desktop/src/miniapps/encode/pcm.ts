/**
 * Plain sample maths for the soundboard encoder: mix to mono, cut silence at the ends, trim to the length cap with a
 * short fade so the cut does not click. Pure, unit-tested in Node.
 */

/** Below this a sample counts as silence when trimming the ends (about -54 dBFS). */
export const SILENCE = 0.002;
/** Fade applied where a clip is cut short (avoids a click at the cut). */
export const FADE_SECONDS = 0.008;

export function downmix(channels: readonly Float32Array[]): Float32Array {
    if (channels.length === 0) return new Float32Array(0);
    if (channels.length === 1) return new Float32Array(channels[0]);
    const n = Math.min(...channels.map(c => c.length));
    const out = new Float32Array(n);
    const k = 1 / channels.length;
    for (const c of channels) for (let i = 0; i < n; i++) out[i] += c[i] * k;
    return out;
}

export interface TrimResult { samples: Float32Array; cut: boolean; leadingSeconds: number }

/**
 * Remove leading and trailing silence (a soundboard sound should start the moment it is pressed), then keep at most
 * `maxSeconds`. When the clip is cut, fade the last few ms.
 */
export function trimClip(x: Float32Array, sampleRate: number, maxSeconds: number): TrimResult {
    let start = 0;
    while (start < x.length && Math.abs(x[start]) < SILENCE) start++;
    let end = x.length;
    while (end > start && Math.abs(x[end - 1]) < SILENCE) end--;
    // Keep a hair of the tail so a natural decay is not chopped.
    end = Math.min(x.length, end + Math.round(0.02 * sampleRate));
    const max = Math.floor(maxSeconds * sampleRate);
    const cut = end - start > max;
    if (cut) end = start + max;
    const samples = x.slice(start, end);
    if (cut) {
        const fade = Math.min(samples.length, Math.round(FADE_SECONDS * sampleRate));
        for (let i = 0; i < fade; i++) samples[samples.length - 1 - i] *= i / fade;
    }
    return { samples, cut, leadingSeconds: start / sampleRate };
}
