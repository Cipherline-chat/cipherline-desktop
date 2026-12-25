// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('./shareHoldFrame', async () => {
    const actual = await vi.importActual<typeof import('./shareHoldFrame')>('./shareHoldFrame');
    return { ...actual, captureHeldFrame: (v: unknown) => (v ? { canvas: document.createElement('canvas'), width: 1920, height: 1080 } : null) };
});
import { stashViewFrame, takeViewFrame, dropViewFrame, frameFromSibling, VIEW_FRAME_TTL_MS } from './shareViewFrame';

const video = {} as HTMLVideoElement;
beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { dropViewFrame('a', 'screen_share'); vi.useRealTimers(); });

describe('shareViewFrame', () => {
    it('hands the frame to the next tile of the same publication, once', () => {
        stashViewFrame('a', 'screen_share', 'TR_1', video);
        expect(takeViewFrame('a', 'screen_share', 'TR_1')).not.toBeNull();
        expect(takeViewFrame('a', 'screen_share', 'TR_1')).toBeNull();
    });
    it('never gives a frame to a different publication', () => {
        stashViewFrame('a', 'screen_share', 'TR_1', video);
        expect(takeViewFrame('a', 'screen_share', 'TR_2')).toBeNull();
        expect(takeViewFrame('a', 'screen_share', 'TR_1')).toBeNull();
    });
    it('lets go after the TTL and when nothing was decoded', () => {
        stashViewFrame('a', 'screen_share', 'TR_1', video);
        vi.advanceTimersByTime(VIEW_FRAME_TTL_MS + 1);
        expect(takeViewFrame('a', 'screen_share', 'TR_1')).toBeNull();
        stashViewFrame('a', 'screen_share', 'TR_1', null);
        expect(takeViewFrame('a', 'screen_share', 'TR_1')).toBeNull();
    });
    it('copies from another element showing the track, never from itself', () => {
        const own = document.createElement('video');
        expect(frameFromSibling([own], own)).toBeNull();
        expect(frameFromSibling([own, document.createElement('video')], own)).not.toBeNull();
        expect(frameFromSibling([document.createElement('audio')], own)).toBeNull();
    });
});
