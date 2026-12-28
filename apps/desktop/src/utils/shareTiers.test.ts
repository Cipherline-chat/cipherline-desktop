import { describe, it, expect } from 'vitest';
import {
    SHARE_HARD_CAP_BPS, SHARE_TIERS, clampShareBps, peakBitsInWindow, tierFpsCeiling, sourceFpsCeiling, clampFpsForResolution,
} from './shareTiers';
import { computeSSBitrate } from './screenShare';
import { nativeShareBitrate } from './nativeShareAutoBitrate';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const RES = ['source', '2160p', '1440p', '1080p', '720p', '480p'] as const;
const FPS = [15, 30, 60, 90, 120] as const;
const CODECS = ['h264', 'vp9', 'vp8', 'h265'] as const;

describe('share tiers: 20 Mbps hard clamp', () => {
    it('the cap is 20 Mbps and clampShareBps never returns more', () => {
        expect(SHARE_HARD_CAP_BPS).toBe(20_000_000);
        expect(clampShareBps(1e12)).toBe(20_000_000);
        expect(clampShareBps(Infinity)).toBe(0);
        expect(clampShareBps(NaN)).toBe(0);
        expect(clampShareBps(5_000_000)).toBe(5_000_000);
    });
    it('every tier ceiling is at or below the cap', () => {
        for (const t of Object.values(SHARE_TIERS)) expect(t.ceilingBps).toBeLessThanOrEqual(SHARE_HARD_CAP_BPS);
    });
    it('every resolution x fps x codec the Chromium path can ask for stays at or below the cap', () => {
        for (const r of RES) for (const f of FPS) for (const c of CODECS) {
            expect(computeSSBitrate(r, f, c)).toBeLessThanOrEqual(SHARE_HARD_CAP_BPS);
            expect(computeSSBitrate(r, f, c, { width: 3840, height: 2160 })).toBeLessThanOrEqual(SHARE_HARD_CAP_BPS);
        }
    });
    it('the native path (Auto and not) stays at or below the cap, even when the caller asks for 60 Mbps', () => {
        for (const r of RES) for (const f of FPS) for (const auto of [true, false]) {
            const b = nativeShareBitrate(60_000_000, r, f, { auto, uplinkHintKbps: 500_000 });
            expect(b.ceilingBps).toBeLessThanOrEqual(SHARE_HARD_CAP_BPS);
            if (b.startBps !== null) expect(b.startBps).toBeLessThanOrEqual(SHARE_HARD_CAP_BPS);
        }
    });
    it('the headline tiers exist and 1080p120 is offered', () => {
        expect(SHARE_TIERS['1440p90']).toMatchObject({ resolution: '1440p', frameRate: 90, headline: true });
        expect(SHARE_TIERS['2160p60']).toMatchObject({ resolution: '2160p', frameRate: 60, headline: true });
        expect(SHARE_TIERS['1080p120']).toMatchObject({ resolution: '1080p', frameRate: 120 });
        for (const t of Object.values(SHARE_TIERS)) expect(tierFpsCeiling(t.resolution)).toBeGreaterThanOrEqual(t.frameRate);
        expect(clampFpsForResolution(120, '2160p')).toBe(60);
        expect(clampFpsForResolution(120, '1440p')).toBe(90);
        expect(clampFpsForResolution(120, '1080p')).toBe(120);
        expect(sourceFpsCeiling(3840, 2160)).toBe(60);
        expect(sourceFpsCeiling(2560, 1440)).toBe(90);
        expect(sourceFpsCeiling(1920, 1080)).toBe(120);
    });
    it('the Rust host allows Ultra what the plan sends (share_encode.rs PLUS_HARD_CAP_BPS)', () => {
        const rs = readFileSync(resolve(__dirname, '../../../desktop-host/src/share_encode.rs'), 'utf8');
        const plans = readFileSync(resolve(__dirname, '../../../../packages/shared/plans.ts'), 'utf8');
        expect(rs).toContain('pub const PLUS_HARD_CAP_BPS: u32 = 30_000_000;');
        expect(plans).toMatch(/PLUS_MEDIA[^\n]*share_max_bps: 30_000_000/);
    });
    it('the Rust host uses the same number (share_encode.rs HARD_CAP_BPS)', () => {
        const rs = readFileSync(resolve(__dirname, '../../../desktop-host/src/share_encode.rs'), 'utf8');
        expect(rs).toMatch(/pub const HARD_CAP_BPS: u32 = 20_000_000;/);
    });
});

describe('4K60 is always available in H.264 (owner 2026-12-15)', () => {
    it('is a headline tier and is never swapped for 1440p or made to depend on H.265', () => {
        expect(SHARE_TIERS['2160p60']).toMatchObject({ resolution: '2160p', frameRate: 60, headline: true, ceilingBps: SHARE_HARD_CAP_BPS });
        // The tier is reachable at 60 fps with H.264 alone: the rate is a real, positive, at-cap number, not a refusal.
        const h264 = computeSSBitrate('2160p', 60, 'h264', { width: 3840, height: 2160 });
        expect(h264).toBeGreaterThan(0);
        expect(h264).toBeLessThanOrEqual(SHARE_HARD_CAP_BPS);
        // H.265 is at most an upgrade on top: never a lower rate than H.264 would be needed for, never above the cap.
        expect(computeSSBitrate('2160p', 60, 'h265', { width: 3840, height: 2160 })).toBeLessThanOrEqual(SHARE_HARD_CAP_BPS);
        // Auto does not step 4K down to 1440p: the resolution/fps ceilings keep 2160p at 60 and 'source' of a 4K screen at 60.
        expect(clampFpsForResolution(60, '2160p')).toBe(60);
        expect(sourceFpsCeiling(3840, 2160)).toBe(60);
        const nat = nativeShareBitrate(60_000_000, '2160p', 60, { auto: true, uplinkHintKbps: 500_000 });
        expect(nat.ceilingBps).toBe(SHARE_HARD_CAP_BPS);
    });
});

describe('peakBitsInWindow (1 second peak)', () => {
    it('a steady 20 Mbps stream peaks at 20 Mbps, not more', () => {
        const ev = Array.from({ length: 500 }, (_, i) => ({ t: i * 20, bytes: 20_000_000 / 8 / 50 }));
        expect(peakBitsInWindow(ev)).toBeLessThanOrEqual(SHARE_HARD_CAP_BPS + 1);
    });
    it('a burst is seen: two key frames inside a second add up', () => {
        const ev = [{ t: 0, bytes: 1_500_000 }, { t: 500, bytes: 1_500_000 }, { t: 1500, bytes: 10 }];
        expect(peakBitsInWindow(ev)).toBe(24_000_000);
    });
    it('the window slides: the same burst split over more than a second does not count together', () => {
        const ev = [{ t: 0, bytes: 1_500_000 }, { t: 1000, bytes: 1_500_000 }];
        expect(peakBitsInWindow(ev)).toBe(12_000_000);
    });
});
