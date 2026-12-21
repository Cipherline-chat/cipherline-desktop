import { SHARE_HARD_CAP_BPS, clampShareBps } from './shareTiers';

/**
 * The native (host-encoded) share's bitrate ceiling and start, on Cipherline Next / Windows.
 *
 * Owner 2026-12-14 (reports on 0.2.5-106): hardware share held 83 fps at ~20 Mbps only because the ceiling was 27.6 Mbps; the rig needed
 * ~60 Mbps for VMAF 85 on a hard 2560x1440 scene at source resolution. Default is "Auto, up to 20 Mbps" (was 60 Mbps for one day, then 30; see below) for a SOURCE-resolution
 * share at a high frame rate: the encoder starts high and the BitrateController (nativeShareInject.ts) lowers it from the sharer's
 * bandwidth estimate, loss and RTT the moment the uplink cannot keep up.
 *
 * REVERTED to 30 Mbps on 2026-12-15 (owner, 0.2.5-107 hardware-ON share: "way worse than it was, not usable"): at the 60 Mbps ceiling the
 * share ran 27-57 Mbps, the viewer asked for a key frame every ~2.5 s (22 PLIs in 50 s, RTT spikes to 74 ms, 9 % of the access units
 * replaced or dropped around the forced IDRs), and 0.2.5-106 had been fine at ~20 Mbps under a 27.6 Mbps cap. 30 Mbps is that proven range.
 * Raise it again only with a viewer-side call test (a real second client), not a host-level rig score. The host's MAX_BPS (share_encode.rs)
 * stays at 60 Mbps: it is a clamp, and must stay >= this.
 *
 * LOWERED to 20 Mbps on 2026-12-15 (owner decision, 03:55 UTC): a 90 fps share should sit around 20 Mbps, not 30; 0.2.5-106 held ~20 Mbps and was
 * "pretty good". Start 12 Mbps (60 % of the ceiling), ramping up and lowered from the uplink estimate. The Chromium path (computeSSBitrate) uses the
 * same ceiling for 60+ fps source/1440p shares, so both paths match.
 */
export const NATIVE_SHARE_AUTO_MAX_BPS = SHARE_HARD_CAP_BPS;   // THE one number to change (host MAX_BPS and DEFAULT_BITRATE_MAP.maxBps must stay >= it)
/** Auto applies from this frame rate up (below it the normal per-resolution ceiling is plenty). */
export const NATIVE_SHARE_AUTO_MIN_FPS = 60;
/** The encoder opens at this share of the ceiling when nothing is known about the uplink. */
export const NATIVE_SHARE_AUTO_START_FRACTION = 0.6;   // 0.6 x 20 Mbps = 12 Mbps
/** With a remembered uplink measurement, open at this share of it (never above the blind start, never below the old 12 Mbps start). */
export const NATIVE_SHARE_AUTO_HINT_FRACTION = 0.8;
const LEGACY_CAP_BPS = SHARE_HARD_CAP_BPS;   // owner 2026-12-15: 20 Mbps hard clamp for every tier (was 30 on the non-Auto path)
const MIN_START_BPS = 12_000_000;

export function nativeShareBitrate(
    maxBitrateBps: number, resolution: string, fps: number, opts: { auto: boolean; uplinkHintKbps?: number | null },
): { ceilingBps: number; startBps: number | null; auto: boolean } {
    const auto = opts.auto && resolution === 'source' && fps >= NATIVE_SHARE_AUTO_MIN_FPS;
    if (!auto) return { ceilingBps: clampShareBps(Math.min(maxBitrateBps, LEGACY_CAP_BPS)), startBps: null, auto: false };
    const ceilingBps = clampShareBps(NATIVE_SHARE_AUTO_MAX_BPS);
    const blind = Math.round(ceilingBps * NATIVE_SHARE_AUTO_START_FRACTION);
    const hint = opts.uplinkHintKbps;
    const startBps = typeof hint === 'number' && Number.isFinite(hint) && hint > 0
        ? Math.min(blind, Math.max(MIN_START_BPS, Math.round(hint * 1000 * NATIVE_SHARE_AUTO_HINT_FRACTION)))
        : blind;
    return { ceilingBps, startBps, auto: true };
}
