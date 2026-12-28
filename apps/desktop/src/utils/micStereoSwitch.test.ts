import { describe, expect, it } from 'vitest';
import { getCallStereo, setCallStereo } from './planMedia';
import { switchCallStereo, type MicPublisher, type SwitchableMicTrack } from './micStereoSwitch';

function fake(failRestart = false) {
    const log: string[] = [];
    const track: SwitchableMicTrack = {
        getProcessor: () => ({}),
        stopProcessor: async () => { log.push('stopProcessor'); },
        restartTrack: async () => { log.push('restart'); if (failRestart) throw new Error('no device'); },
    };
    const mic: MicPublisher<SwitchableMicTrack> = {
        getTrack: () => track,
        unpublish: async () => { log.push('unpublish'); },
        publish: async (_t, o) => { log.push(`publish stereo=${o.forceStereo}`); },
        constraints: () => ({}),
        setPublishDefaults: () => { log.push('defaults'); },
    };
    return { log, mic };
}

describe('switchCallStereo', () => {
    it('republishes the mic in the new mode, one change at a time', async () => {
        const { log, mic } = fake();
        const a = switchCallStereo(true, mic);
        const b = switchCallStereo(false, mic);
        await Promise.all([a, b]);
        const once = (s: boolean) => ['defaults', 'stopProcessor', 'unpublish', 'restart', `publish stereo=${s}`];
        expect(log).toEqual([...once(true), ...once(false)]);
        expect(getCallStereo()).toBe(false);
    });
    it('still publishes the mic when re-opening it fails', async () => {
        const { log, mic } = fake(true);
        await switchCallStereo(false, mic);
        expect(log.at(-1)).toBe('publish stereo=false');
        setCallStereo(false);
    });
});
