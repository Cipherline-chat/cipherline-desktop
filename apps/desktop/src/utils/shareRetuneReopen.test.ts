import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
    applyScreenShareSenderParams,
    buildScreenSharePublishOptions,
    captureFrameRateFor,
    clampShareFps,
    layeredEncoderReopenFps,
    retuneScreenShareInPlace,
} from './screenShare';
import { capFrameRate, chromiumPathFpsCap } from './linuxShareDefaults';

/**
 * Report ef7cf43e (0.1.3, Windows, RTX 2070 SUPER, H.265 in hardware with the lighter copy):
 * a share retuned 30 -> 60 in place kept encoding exactly 30 fps. libwebrtc's
 * SimulcastEncoderAdapter keeps each layer's frame-rate limit from when the encoder was opened
 * and only re-opens it for a maxFramerate change that differs from the codec's maximum. The
 * numbers are in layeredEncoderReopenFps's doc comment (Electron 43.2.0 harness).
 */

type Enc = RTCRtpEncodingParameters;

/** A sender that behaves like Chromium's: getParameters() hands out a COPY, setParameters() stores a copy. */
function fakeSender(encodings: Enc[], opts: { failOnCall?: number; settings?: { width: number; height: number } } = {}) {
    let stored: RTCRtpSendParameters = { encodings: encodings.map(e => ({ ...e })) } as RTCRtpSendParameters;
    const calls: RTCRtpSendParameters[] = [];
    const clone = (p: RTCRtpSendParameters) => ({ ...p, encodings: (p.encodings ?? []).map(e => ({ ...e })) }) as RTCRtpSendParameters;
    const sender = {
        track: { getSettings: () => opts.settings ?? { width: 1920, height: 1080 } },
        getParameters: () => clone(stored),
        setParameters: vi.fn(async (p: RTCRtpSendParameters) => {
            calls.push(clone(p));
            if (opts.failOnCall === calls.length) throw new Error('InvalidModificationError');
            stored = clone(p);
        }),
    } as unknown as RTCRtpSender;
    return { sender, calls, now: () => stored.encodings! };
}

/** The lighter copy (q, inactive until two people watch) under the full layer (h), both published at 30. */
const layered30 = (lowActive = false): Enc[] => [
    { rid: 'q', active: lowActive, maxFramerate: 30, scaleResolutionDownBy: 1.5 },
    { rid: 'h', active: true, maxFramerate: 30 },
];

describe('layeredEncoderReopenFps', () => {
    it.each([
        // prev, next, encodings -> bump
        [30, 60, 2, 61],   // the report: a raise on a layered sender
        [60, 90, 2, 91],
        [30, 90, 3, 91],
        [15, 30, 2, 31],
        [30, 60, 1, null], // one encoding: no adapter, the new rate reaches the encoder (measured 59.9)
        [60, 30, 2, null], // lowering lands without a re-open (measured 30.2)
        [60, 60, 2, null], // nothing changed
        [undefined, 60, 2, null], // unknown before: nothing to compare (LiveKit always sets it at publish)
        [0, 60, 2, null],
        [Number.NaN, 60, 2, null],
        [30, Number.NaN, 2, null],
    ] as const)('prev %s -> next %s on %s encoding(s): %s', (prev, next, n, want) => {
        expect(layeredEncoderReopenFps(prev, next, n)).toBe(want);
    });

    it('is always above the new full-layer rate, which is what makes libwebrtc re-open the encoder', () => {
        for (const [prev, next] of [[15, 30], [30, 60], [60, 90], [30, 90]] as const) {
            expect(layeredEncoderReopenFps(prev, next, 2)!).toBeGreaterThan(next);
        }
    });
});

describe('applyScreenShareSenderParams: a higher frame rate on a layered sender', () => {
    let warn: ReturnType<typeof vi.spyOn>;
    beforeEach(() => { warn = vi.spyOn(console, 'warn').mockImplementation(() => {}); });
    afterEach(() => { warn.mockRestore(); });

    it('30 -> 60 with the lighter copy inactive: the raise carries the re-open, then the copy goes back to its own cap', async () => {
        const s = fakeSender(layered30(false));
        await applyScreenShareSenderParams(s.sender, 60, 8_200_000, { codec: 'h265' });

        expect(s.calls).toHaveLength(2);
        // Call 1: the full layer at 60 AND the copy above it, in ONE call (that is what re-opens the encoder).
        expect(s.calls[0].encodings![1].maxFramerate).toBe(60);
        expect(s.calls[0].encodings![1].maxBitrate).toBe(8_200_000);
        expect(s.calls[0].encodings![0].maxFramerate).toBe(61);
        // Call 2: the copy back at <= 30, the full layer left at 60.
        expect(s.calls[1].encodings![0].maxFramerate).toBe(30);
        expect(s.calls[1].encodings![1].maxFramerate).toBe(60);
        // Never touches `active` (dynacast / the lighter-copy gate own it).
        expect(s.calls.every(c => c.encodings![0].active === false && c.encodings![1].active === true)).toBe(true);
        // End state: every ACTIVE layer encodes at the new rate; the inactive copy keeps its own cap.
        const end = s.now();
        expect(end.filter(e => e.active !== false).map(e => e.maxFramerate)).toEqual([60]);
        expect(end[0].maxFramerate).toBe(30);
    });

    it('30 -> 60 with the lighter copy ACTIVE (two viewers): the full layer is 60, the copy stays at its 30 cap after the re-open', async () => {
        const s = fakeSender(layered30(true));
        await applyScreenShareSenderParams(s.sender, 60, 8_200_000, { codec: 'h265' });
        expect(s.calls).toHaveLength(2);
        expect(s.calls[0].encodings![0].maxFramerate).toBe(61);
        const end = s.now();
        expect(end[1].maxFramerate).toBe(60);
        expect(end[0].maxFramerate).toBe(30);
        expect(end[0].active).toBe(true);
    });

    it('60 -> 90 re-opens the same way', async () => {
        const s = fakeSender([{ rid: 'q', active: false, maxFramerate: 30 }, { rid: 'h', active: true, maxFramerate: 60 }]);
        await applyScreenShareSenderParams(s.sender, 90, 14_000_000, { codec: 'h265' });
        expect(s.calls.map(c => c.encodings!.map(e => e.maxFramerate))).toEqual([[91, 90], [30, 90]]);
    });

    it('one encoding: a single call, the new rate on the layer (no adapter in the way)', async () => {
        const s = fakeSender([{ active: true, maxFramerate: 30 }]);
        await applyScreenShareSenderParams(s.sender, 60, 8_200_000, { codec: 'h265' });
        expect(s.calls).toHaveLength(1);
        expect(s.now()[0].maxFramerate).toBe(60);
    });

    it('lowering (60 -> 30) and re-applying the same rate stay a single call', async () => {
        const down = fakeSender([{ rid: 'q', active: false, maxFramerate: 30 }, { rid: 'h', active: true, maxFramerate: 60 }]);
        await applyScreenShareSenderParams(down.sender, 30, 5_410_000, { codec: 'h265' });
        expect(down.calls).toHaveLength(1);
        expect(down.now().map(e => e.maxFramerate)).toEqual([30, 30]);

        const same = fakeSender(layered30(false));
        await applyScreenShareSenderParams(same.sender, 30, 5_410_000, { codec: 'h265' });
        expect(same.calls).toHaveLength(1);
    });

    it('a refused put-back is not fatal: the raise stands, a warning is logged', async () => {
        const s = fakeSender(layered30(false), { failOnCall: 2 });
        await expect(applyScreenShareSenderParams(s.sender, 60, 8_200_000, { codec: 'h265' })).resolves.toBeUndefined();
        expect(s.now()[1].maxFramerate).toBe(60);
        expect(warn).toHaveBeenCalled();
    });
});

describe('retuneScreenShareInPlace: 30 -> 60 on a layered hardware share (the report)', () => {
    let info: ReturnType<typeof vi.spyOn>;
    let warn: ReturnType<typeof vi.spyOn>;
    beforeEach(() => {
        info = vi.spyOn(console, 'info').mockImplementation(() => {});
        warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    });
    afterEach(() => { info.mockRestore(); warn.mockRestore(); });

    it('raises the capture ask to the paced 60 fps rate and leaves the active layer at 60, re-opened', async () => {
        const applyConstraints = vi.fn(async () => {});
        const mediaStreamTrack = {
            readyState: 'live', applyConstraints,
            getSettings: () => ({ width: 1920, height: 1080, frameRate: 38 }),
        } as unknown as MediaStreamTrack;
        const s = fakeSender(layered30(false));

        const ok = await retuneScreenShareInPlace({ mediaStreamTrack, sender: s.sender, codec: 'h265' }, '1080p', 60);

        expect(ok).toBe(true);
        expect(applyConstraints).toHaveBeenCalledWith(expect.objectContaining({ frameRate: { max: captureFrameRateFor(60) } }));
        expect(captureFrameRateFor(60)).toBe(75); // was 38 for the 30 fps start
        expect(s.calls[0].encodings![0].maxFramerate).toBeGreaterThan(60); // the re-open
        const end = s.now();
        expect(end.filter(e => e.active !== false).every(e => e.maxFramerate === 60)).toBe(true);
    });
});

describe('a 60 fps pick publishes at 60 from the start (no policy starts it lower)', () => {
    it('window share on Windows: neither the source clamp nor the Linux Chromium cap touches 60', () => {
        expect(clampShareFps(60, 'window:12345:0')).toBe(60);
        expect(capFrameRate(60, chromiumPathFpsCap({ platform: 'win32', nativeLikely: false }))).toBe(60);
    });

    it('the publish options carry 60 on the full layer; the lighter copy is the only thing held to 30', () => {
        const o = buildScreenSharePublishOptions('1080p', 60, 'h265', { lowerLayer: true });
        expect(o.screenShareEncoding.maxFramerate).toBe(60);
        expect(o.simulcast).toBe(true);
        expect(o.screenShareSimulcastLayers![0].encoding.maxFramerate).toBe(30);
        // HW H.264/H.265 holds the resolution so libwebrtc's quality scaler cannot flip it (claude/next-share-reports-2026-12-11).
        expect(o.degradationPreference).toBe('maintain-framerate-and-resolution');
    });
});
