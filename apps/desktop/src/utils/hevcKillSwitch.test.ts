import { afterEach, describe, expect, it, vi } from 'vitest';
import { __resetHevcForTests, effectiveHevcCaps, hasHevcFailed, hasHevcRemotePaused, hevcSwitchReason, liveShareWantsHevc, shareWantsHevc } from './hevcNegotiation';
import { refreshHevcKillSwitch, startHevcKillSwitchPoll } from './hevcKillSwitch';
import { parseClientStatus, type ClientStatus } from './clientControl';

vi.mock('./clientStatusFetch', () => ({ fetchClientStatus: vi.fn(async () => null) }));

const status = (hevcPaused: boolean): ClientStatus => ({ shutdown: null, minVersionDesktop: '0.0.0', updateUrl: 'https://cipherline.chat/download', retryAfterS: 30, betaDiagnostics: false, hevcPaused });

afterEach(() => { __resetHevcForTests(); vi.useRealTimers(); });

describe('H.265 remote kill switch', () => {
    it('client-status parsing: only a literal true pauses; absent field (older API) = not paused', () => {
        const base = { shutdown: null, min_version_desktop: '0.0.0', update_url: 'https://cipherline.chat/download', retry_after_s: 30 };
        expect(parseClientStatus({ ...base, hevc_paused: true })?.hevcPaused).toBe(true);
        expect(parseClientStatus({ ...base, hevc_paused: 'true' })?.hevcPaused).toBe(false);
        expect(parseClientStatus({ ...base, hevc_paused: 1 })?.hevcPaused).toBe(false);
        expect(parseClientStatus(base)?.hevcPaused).toBe(false);
    });

    it('control: unpaused leaves H.265 allowed (the test is not vacuous)', async () => {
        await refreshHevcKillSwitch(async () => status(false));
        expect(hasHevcRemotePaused()).toBe(false);
        expect(hasHevcFailed()).toBe(false);
        expect(effectiveHevcCaps({ decode: true, encode: true }).encode).toBe(true);
    });

    it('paused: H.265 encode is off in every path, decode is not, and it lifts when the admin lifts it', async () => {
        expect(await refreshHevcKillSwitch(async () => status(true))).toBe(true);
        expect(hasHevcFailed()).toBe(true);
        expect(hasHevcFailed(Date.now() + 99 * 3_600_000)).toBe(true); // no retry window: nothing re-enables it by waiting
        expect(effectiveHevcCaps({ decode: true, encode: true })).toEqual({ decode: true, encode: false });
        // the loop's `allowed` is false → a live H.265 share/camera moves to the base codec, and a share never starts as H.265
        expect(liveShareWantsHevc(true, 'all', !hasHevcFailed())).toBe(false);
        expect(shareWantsHevc('h265', 'all', !hasHevcFailed())).toBe(false);
        expect(await refreshHevcKillSwitch(async () => status(false))).toBe(false);
        expect(hasHevcFailed()).toBe(false);
        expect(liveShareWantsHevc(true, 'all', !hasHevcFailed())).toBe(true);
    });

    it('a failed read keeps the last known state (never flips on an offline poll)', async () => {
        await refreshHevcKillSwitch(async () => status(true));
        expect(await refreshHevcKillSwitch(async () => null)).toBeNull();
        expect(hasHevcRemotePaused()).toBe(true);
        __resetHevcForTests();
        await refreshHevcKillSwitch(async () => null);
        expect(hasHevcRemotePaused()).toBe(false);
    });

    it('the poll reads at once, again each interval, and stops when told', async () => {
        vi.useFakeTimers();
        const fetchStatus = vi.fn(async () => status(false));
        const stop = startHevcKillSwitchPoll(fetchStatus, 1_000);
        expect(fetchStatus).toHaveBeenCalledTimes(1);
        await vi.advanceTimersByTimeAsync(3_000);
        expect(fetchStatus).toHaveBeenCalledTimes(4);
        stop();
        await vi.advanceTimersByTimeAsync(5_000);
        expect(fetchStatus).toHaveBeenCalledTimes(4);
    });

    it('the switch-off reason is named in the call log', () => {
        expect(hevcSwitchReason(false, 'remote_paused', 'all')).toMatch(/paused/i);
    });
});
