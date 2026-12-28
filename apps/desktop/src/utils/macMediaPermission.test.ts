import { describe, it, expect, vi, afterEach } from 'vitest';
import { isMacMediaBlocked, warnIfMacMediaBlocked } from './macMediaPermission';

afterEach(() => { vi.unstubAllGlobals(); });

const stub = (api: Record<string, unknown>) => vi.stubGlobal('window', { electronAPI: api });

describe('isMacMediaBlocked', () => {
    it('blocks on a refusal, and on an undecided screen grant only', () => {
        for (const kind of ['screen', 'camera', 'microphone'] as const) {
            expect(isMacMediaBlocked(kind, 'denied')).toBe(true);
            expect(isMacMediaBlocked(kind, 'restricted')).toBe(true);
            for (const s of ['granted', 'unknown', 'not-applicable', undefined]) expect(isMacMediaBlocked(kind, s)).toBe(false);
        }
        expect(isMacMediaBlocked('screen', 'not-determined')).toBe(true);
        expect(isMacMediaBlocked('camera', 'not-determined')).toBe(false);
    });
});

describe('warnIfMacMediaBlocked', () => {
    it('toasts with a button that opens the matching settings pane', async () => {
        const open = vi.fn();
        stub({ platform: 'mac', getMediaAccess: async () => 'denied', openMediaPrivacySettings: open });
        const push = vi.fn();
        expect(await warnIfMacMediaBlocked('camera', push)).toBe(true);
        push.mock.calls[0][0].action.onClick();
        expect(open).toHaveBeenCalledWith('camera');
    });

    it('stays quiet off macOS, when granted, and when the probe fails', async () => {
        const push = vi.fn();
        stub({ platform: 'windows', getMediaAccess: async () => 'denied' });
        expect(await warnIfMacMediaBlocked('camera', push)).toBe(false);
        stub({ platform: 'mac', getScreenCaptureAccess: async () => 'granted' });
        expect(await warnIfMacMediaBlocked('screen', push)).toBe(false);
        stub({ platform: 'mac', getMediaAccess: async () => { throw new Error('x'); } });
        expect(await warnIfMacMediaBlocked('microphone', push)).toBe(false);
        expect(push).not.toHaveBeenCalled();
    });
});
