import { describe, it, expect } from 'vitest';
import { nativeShareBitrate, NATIVE_SHARE_AUTO_MAX_BPS } from './nativeShareAutoBitrate';

describe('nativeShareBitrate: Auto up to 30 Mbps for source resolution at high fps (60 Mbps was reverted 2026-12-15)', () => {
    it('source at 90 fps on Next = 30 Mbps ceiling, starting at 15', () => {
        expect(nativeShareBitrate(27_600_000, 'source', 90, { auto: true })).toEqual({ ceilingBps: NATIVE_SHARE_AUTO_MAX_BPS, startBps: 12_000_000, auto: true });
        expect(NATIVE_SHARE_AUTO_MAX_BPS).toBe(20_000_000);   // owner 12-15: ~20 Mbps, what 0.2.5-106 held
    });
    it('a known slow uplink starts lower (a fast one never above the blind start), but never under the old 12 Mbps start', () => {
        expect(nativeShareBitrate(27_600_000, 'source', 90, { auto: true, uplinkHintKbps: 20_000 }).startBps).toBe(12_000_000);   // 80 % of the hint is 16 Mbps, but never above the blind 12 Mbps start
        expect(nativeShareBitrate(27_600_000, 'source', 90, { auto: true, uplinkHintKbps: 4_000 }).startBps).toBe(12_000_000);
        expect(nativeShareBitrate(27_600_000, 'source', 90, { auto: true, uplinkHintKbps: 500_000 }).startBps).toBe(12_000_000);
    });
    it('NEGATIVE: 30 fps, a named resolution, or Linux (auto off) keep the 20 Mbps hard cap (was 30 until 2026-12-15)', () => {
        expect(nativeShareBitrate(40_000_000, 'source', 30, { auto: true })).toEqual({ ceilingBps: 20_000_000, startBps: null, auto: false });
        expect(nativeShareBitrate(12_000_000, '1080p', 120, { auto: true }).ceilingBps).toBe(12_000_000);
        expect(nativeShareBitrate(40_000_000, 'source', 90, { auto: false }).ceilingBps).toBe(20_000_000);
    });
});
