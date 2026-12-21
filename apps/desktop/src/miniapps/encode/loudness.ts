/**
 * Loudness of a mono 48 kHz signal (ITU-R BS.1770-4 integrated loudness, LUFS) and the gain that brings it to the
 * soundboard target (contract §8.2: -16 LUFS) without clipping (security-review T19: no "earrape" uploads).
 *
 * Measurement, not crypto: K-weighting (two biquads at their published 48 kHz coefficients), 400 ms blocks with 75 %
 * overlap, absolute gate at -70 LUFS, relative gate 10 LU below the absolute-gated mean. Clips shorter than one block
 * are measured as one block over what there is, so a 150 ms "pop" still gets a number.
 *
 * Pure: no DOM, unit-tested in Node against signals with known loudness.
 */

export const TARGET_LUFS = -16;
/** Sample-peak ceiling after gain (-1 dBFS). Opus adds a little overshoot on decode; this leaves room for it. */
export const PEAK_CEILING = Math.pow(10, -1 / 20);
/** Never boost a quiet clip by more than this (keeps room noise in a near-silent clip from being blown up). */
export const MAX_BOOST_DB = 18;

const SR = 48000;

// BS.1770-4 K-weighting at 48 kHz: stage 1 high shelf, stage 2 RLB high-pass.
const K1 = { b0: 1.53512485958697, b1: -2.69169618940638, b2: 1.19839281085285, a1: -1.69065929318241, a2: 0.73248077421585 };
const K2 = { b0: 1, b1: -2, b2: 1, a1: -1.99004745483398, a2: 0.99007225036621 };

function biquad(x: Float32Array, c: typeof K1): Float32Array {
    const y = new Float32Array(x.length);
    let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
    for (let i = 0; i < x.length; i++) {
        const xi = x[i];
        const yi = c.b0 * xi + c.b1 * x1 + c.b2 * x2 - c.a1 * y1 - c.a2 * y2;
        x2 = x1; x1 = xi; y2 = y1; y1 = yi;
        y[i] = yi;
    }
    return y;
}

const toLufs = (meanSquare: number): number => -0.691 + 10 * Math.log10(meanSquare);

/** Integrated loudness in LUFS of mono 48 kHz samples. `-Infinity` for silence. */
export function integratedLoudness(samples: Float32Array): number {
    if (samples.length === 0) return -Infinity;
    const k = biquad(biquad(samples, K1), K2);
    const block = Math.round(0.4 * SR);
    const step = Math.round(0.1 * SR);

    const powers: number[] = [];
    if (k.length < block) {
        let sum = 0;
        for (let i = 0; i < k.length; i++) sum += k[i] * k[i];
        powers.push(sum / k.length);
    } else {
        // Running sum of squares over a sliding 400 ms window.
        let sum = 0;
        for (let i = 0; i < block; i++) sum += k[i] * k[i];
        powers.push(sum / block);
        for (let start = step; start + block <= k.length; start += step) {
            for (let i = start - step; i < start; i++) sum -= k[i] * k[i];
            for (let i = start + block - step; i < start + block; i++) sum += k[i] * k[i];
            powers.push(Math.max(0, sum) / block);
        }
    }

    const absGated = powers.filter(p => p > 0 && toLufs(p) > -70);
    if (absGated.length === 0) return -Infinity;
    const absMean = absGated.reduce((a, p) => a + p, 0) / absGated.length;
    const relGate = toLufs(absMean) - 10;
    const relGated = absGated.filter(p => toLufs(p) > relGate);
    const mean = relGated.reduce((a, p) => a + p, 0) / relGated.length;
    return toLufs(mean);
}

export function samplePeak(samples: Float32Array): number {
    let peak = 0;
    for (let i = 0; i < samples.length; i++) {
        const a = Math.abs(samples[i]);
        if (a > peak) peak = a;
    }
    return peak;
}

export interface GainPlan {
    lufsIn: number;
    peakIn: number;
    /** Linear gain to apply. */
    gain: number;
    gainDb: number;
}

/**
 * The gain that takes a clip to the target, capped so the peak stays under the ceiling and a quiet clip is not
 * boosted past MAX_BOOST_DB. A loud clip is always turned DOWN to the target (that cap never limits a cut).
 */
export function planGain(samples: Float32Array, target = TARGET_LUFS): GainPlan {
    const lufsIn = integratedLoudness(samples);
    const peakIn = samplePeak(samples);
    if (!Number.isFinite(lufsIn) || peakIn === 0) return { lufsIn, peakIn, gain: 1, gainDb: 0 };
    let gainDb = Math.min(target - lufsIn, MAX_BOOST_DB);
    const peakRoomDb = 20 * Math.log10(PEAK_CEILING / peakIn);
    if (gainDb > peakRoomDb) gainDb = peakRoomDb;
    return { lufsIn, peakIn, gain: Math.pow(10, gainDb / 20), gainDb };
}

/** Multiply in place. */
export function applyGain(samples: Float32Array, gain: number): void {
    if (gain === 1) return;
    for (let i = 0; i < samples.length; i++) samples[i] *= gain;
}
