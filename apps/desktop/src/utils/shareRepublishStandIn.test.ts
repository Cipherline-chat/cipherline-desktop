import { describe, expect, it, vi } from 'vitest';
import { markStandInTrack } from './nativeShareStandIn';
import { swapShareCodec, type ShareParticipantLike } from './shareRepublish';

/** A live share whose track is an ordinary capture, or a native (hardware) share's stand-in. */
function rig(standIn: boolean) {
    const mst = { readyState: 'live', contentHint: '', getSettings: () => ({ width: 1920, height: 1080 }), stop: vi.fn(), clone: vi.fn() };
    mst.clone.mockImplementation(() => ({ ...mst, clone: vi.fn(), stop: vi.fn() }));
    if (standIn) markStandInTrack(mst);
    const lp = {
        getTrackPublication: () => ({ track: { mediaStreamTrack: mst, codec: 'h264', stop: vi.fn() } }),
        publishTrack: vi.fn(async () => undefined),
        unpublishTrack: vi.fn(async () => undefined),
    };
    const swap = () => swapShareCodec(lp as unknown as ShareParticipantLike, 'h265', { resolution: '1080p', frameRate: 60 }, {
        makeTrack: t => ({ mediaStreamTrack: t, stop: vi.fn() }), lowerLayer: false, reason: 'test', log: () => {}, sleep: async () => {},
    });
    return { mst, lp, swap };
}

describe('swapShareCodec and a hardware share', () => {
    it('never publishes a copy of the stand-in track as the picture', async () => {
        const { mst, lp, swap } = rig(true);
        await expect(swap()).resolves.toBe(false);
        expect(mst.clone).not.toHaveBeenCalled();
        expect(lp.publishTrack).not.toHaveBeenCalled();
        expect(lp.unpublishTrack).not.toHaveBeenCalled();
    });

    it('still switches an ordinary share', async () => {
        const { mst, lp, swap } = rig(false);
        await swap();
        expect(mst.clone).toHaveBeenCalledTimes(1);
        expect(lp.publishTrack).toHaveBeenCalledTimes(1);
    });
});
