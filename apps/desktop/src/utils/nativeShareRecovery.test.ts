import { describe, it, expect, beforeEach } from 'vitest';
import { registerNativeShareRecovery, recoverNativeShareAfterGpuLoss, resetNativeShareRecovery, NATIVE_SHARE_RECOVERY_COOLDOWN_MS, nativeStandInPrefersHigh, recoverNativeShareStarved, nativeShareHeldOff, STAND_IN_HOLD_MS } from './nativeShareRecovery';

describe('nativeShareRecovery', () => {
    beforeEach(resetNativeShareRecovery);
    it('does nothing without a panel', () => { expect(recoverNativeShareAfterGpuLoss(0)).toBe('none'); });
    it('does nothing when the share is not native (handler says false)', () => {
        registerNativeShareRecovery(() => false);
        expect(recoverNativeShareAfterGpuLoss(0)).toBe('none');
    });
    it('republishes a native share once, then holds for the cooldown', () => {
        let n = 0;
        registerNativeShareRecovery(() => { n++; return true; });
        expect(recoverNativeShareAfterGpuLoss(1000)).toBe('republished');
        expect(recoverNativeShareAfterGpuLoss(1000 + NATIVE_SHARE_RECOVERY_COOLDOWN_MS - 1)).toBe('none');
        expect(recoverNativeShareAfterGpuLoss(1000 + NATIVE_SHARE_RECOVERY_COOLDOWN_MS)).toBe('republished');
        expect(n).toBe(2);
    });
    it('a throwing handler never escapes and does not start the cooldown', () => {
        registerNativeShareRecovery(() => { throw new Error('x'); });
        expect(recoverNativeShareAfterGpuLoss(0)).toBe('none');
    });
    it('unregister removes only its own handler', () => {
        const off = registerNativeShareRecovery(() => true);
        off();
        expect(recoverNativeShareAfterGpuLoss(0)).toBe('none');
    });
});

describe('stand-in starvation (owner 12-15: SFU "publish time out", then a D3D12 stand-in crashed the GPU process)', () => {
    beforeEach(resetNativeShareRecovery);
    it('the stand-in never moves to the GPU (High / D3D12) encoder, however many times it starves', () => {
        registerNativeShareRecovery(() => true);
        let t = 1000;
        for (let i = 0; i < 6; i++) { recoverNativeShareStarved(t); expect(nativeStandInPrefersHigh()).toBe(false); t += NATIVE_SHARE_RECOVERY_COOLDOWN_MS; }
    });
    it('a starve is never answered with a republish of the same native share: the caller falls back to the normal share', () => {
        let republished = 0;
        registerNativeShareRecovery(() => { republished++; return true; });
        expect(recoverNativeShareStarved(1000)).toBe('fallback');
        expect(republished).toBe(0);
    });
    it('holds native shares off for STAND_IN_HOLD_MS after a starve, then lets them start again', () => {
        expect(nativeShareHeldOff(500)).toBe(false);
        recoverNativeShareStarved(1000);
        expect(nativeShareHeldOff(1001)).toBe(true);
        expect(nativeShareHeldOff(1000 + STAND_IN_HOLD_MS - 1)).toBe(true);
        expect(nativeShareHeldOff(1000 + STAND_IN_HOLD_MS)).toBe(false);
    });
    it('NEGATIVE: with no starve nothing is held off, and the reset hook clears a hold', () => {
        expect(nativeShareHeldOff(0)).toBe(false);
        recoverNativeShareStarved(0);
        resetNativeShareRecovery();
        expect(nativeShareHeldOff(1)).toBe(false);
    });
});
