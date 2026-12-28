/**
 * Screen-share tiers and the one global bitrate clamp.
 *
 * OWNER RULE 2026-12-15: every screen-share tier is held to 20 Mbps, hard. The headline tiers are 1440p90 and 4K60, with 1080p120 as an
 * option. 20 Mbps is a PEAK over any one-second window (see PeakWindow below and share_encode.rs `PeakLimiter`, which enforces the same
 * number on the host), not an average; a tier that needs more simply runs softer.
 *
 * Every place that turns a picture size and frame rate into a bitrate (computeSSBitrate, nativeShareBitrate, the live retune, the host)
 * ends in `clampShareBps`, so a new tier or codec can never raise the ceiling. Change the number HERE and in share_encode.rs
 * (`HARD_CAP_BPS`); shareTiers.test.ts fails when the two disagree.
 */
import type { ScreenShareOptions } from '../components/ScreenSharePickerModal';
import { getPlanMedia } from './planMedia';

/**
 * The hard ceiling for every share tier (bits per second, over any 1 s window). Ultra alone may send more
 * (owner 2026-12-26): its ceiling comes from the plan (planMedia.ts, `share_max_bps`; the host's `PLUS_HARD_CAP_BPS`).
 */
export const SHARE_HARD_CAP_BPS = 20_000_000;
/** The window the cap is measured over. */
export const SHARE_PEAK_WINDOW_MS = 1000;

/** `bps` held to the hard cap. Anything not a positive finite number is returned as the cap's floor (0), never as a larger number. */
export function clampShareBps(bps: number): number {
    if (!Number.isFinite(bps) || bps <= 0) return 0;
    return Math.min(bps, getPlanMedia().share_max_bps);
}

export type ShareTierKey = '1440p90' | '2160p60' | '1080p120';

export interface ShareTier {
    key: ShareTierKey;
    resolution: ScreenShareOptions['resolution'];
    frameRate: ScreenShareOptions['frameRate'];
    /** What the tier's encoder may spend (<= SHARE_HARD_CAP_BPS). */
    ceilingBps: number;
    /** The two the owner calls headline tiers; 1080p120 is the option. */
    headline: boolean;
}

export const SHARE_TIERS: Readonly<Record<ShareTierKey, ShareTier>> = {
    '1440p90':  { key: '1440p90',  resolution: '1440p', frameRate: 90,  ceilingBps: SHARE_HARD_CAP_BPS, headline: true },
    '2160p60':  { key: '2160p60',  resolution: '2160p', frameRate: 60,  ceilingBps: SHARE_HARD_CAP_BPS, headline: true },
    '1080p120': { key: '1080p120', resolution: '1080p', frameRate: 120, ceilingBps: SHARE_HARD_CAP_BPS, headline: false },
};

/**
 * The highest frame rate a picture size is offered at: 4K tops out at 60, 1440p at 90, 1080p and below at 120. A 'source' share keeps
 * 90 (it is whatever the screen is; a 4K screen at 'source' behaves like the 4K tier, so it is also held to 60 by `sourceFpsCeiling`).
 */
export function tierFpsCeiling(resolution: ScreenShareOptions['resolution']): 60 | 90 | 120 {
    switch (resolution) {
        case '2160p': return 60;
        case '1440p':
        case 'source': return 90;
        default: return 120;
    }
}

/** A 'source' share of a picture of `width` x `height`: held to the fps of the tier its pixel count falls in (4K -> 60). */
export function sourceFpsCeiling(width: number | undefined, height: number | undefined): 60 | 90 | 120 {
    if (!width || !height) return 90;
    const px = width * height;
    if (px > 2560 * 1440 * 1.2) return 60;
    if (px > 1920 * 1080 * 1.2) return 90;
    return 120;
}

/** `fps` held to what `resolution` is offered at. */
export function clampFpsForResolution(fps: number, resolution: ScreenShareOptions['resolution']): number {
    return Math.min(fps, tierFpsCeiling(resolution));
}

/**
 * Peak bits in any `windowMs` window of a stream of (timeMs, bytes) packets/access units: the number the owner rule is about. The window
 * is closed on the left and open on the right, evaluated at every packet's end, which is where the maximum of a sliding sum always sits.
 * Used by the unit test, and usable on a real call's trace.
 */
export function peakBitsInWindow(events: ReadonlyArray<{ t: number; bytes: number }>, windowMs = SHARE_PEAK_WINDOW_MS): number {
    const sorted = [...events].sort((a, b) => a.t - b.t);
    let lo = 0, sum = 0, peak = 0;
    for (let hi = 0; hi < sorted.length; hi++) {
        sum += sorted[hi]!.bytes * 8;
        while (sorted[hi]!.t - sorted[lo]!.t >= windowMs) { sum -= sorted[lo]!.bytes * 8; lo++; }
        if (sum > peak) peak = sum;
    }
    return peak;
}
