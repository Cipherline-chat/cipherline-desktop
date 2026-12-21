import { afterEach, describe, expect, it } from 'vitest';
import { rendererCrashStruck } from './rendererCrashStrike';
import { __resetHevcForTests, hasHevcCrashStruck, hasHevcFailed } from './hevcNegotiation';
import { crashStruckShareDecision, decideScreenShareCodec, type HardwareEncoderSupport } from './screenShare';

const w = globalThis as unknown as { window?: unknown };
const hw = { h264: true, h264High: false, vp9: false, h265: true } as unknown as HardwareEncoderSupport;

afterEach(() => { delete w.window; __resetHevcForTests(); });

describe('renderer 0xC000001D containment (screen share)', () => {
    it('a struck machine shares in software VP8 even with a hardware H.264 encoder and an explicit H.264 preference', () => {
        for (const pref of ['auto', 'h264', 'vp9', 'h265'] as const) {
            const raw = decideScreenShareCodec(pref, hw, null);
            expect(crashStruckShareDecision(raw, true).codec).toBe('vp8');
        }
    });
    it('not struck: the decision is untouched (positive control, so the VP8 assertion is not vacuous)', () => {
        const raw = decideScreenShareCodec('auto', hw, null);
        expect(raw.codec).toBe('h264');
        expect(crashStruckShareDecision(raw, false)).toBe(raw);
    });
    it('a strike also takes H.265 encode out of every path (camera switch, republish), via hasHevcFailed', async () => {
        w.window = { electronAPI: { cameraHwCrashStrike: async () => true } };
        expect(hasHevcFailed()).toBe(false);
        expect(await rendererCrashStruck()).toBe(true);
        expect(hasHevcCrashStruck()).toBe(true);
        expect(hasHevcFailed()).toBe(true);
        expect(hasHevcFailed(Date.now() + 365 * 86_400_000)).toBe(true);
    });
    it('fails open: no bridge, a false answer, or a throwing bridge leaves everything alone', async () => {
        expect(await rendererCrashStruck()).toBe(false);
        w.window = { electronAPI: { cameraHwCrashStrike: async () => false } };
        expect(await rendererCrashStruck()).toBe(false);
        w.window = { electronAPI: { cameraHwCrashStrike: async () => { throw new Error('ipc'); } } };
        expect(await rendererCrashStruck()).toBe(false);
        expect(hasHevcFailed()).toBe(false);
    });
});
