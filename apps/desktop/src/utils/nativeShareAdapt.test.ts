import { describe, it, expect } from 'vitest';
import { FpsHoldGovernor, ADAPT } from './nativeShareAdapt';

describe('FpsHoldGovernor (adapt, do not degrade)', () => {
    it('steps the bitrate down while 90 is not held, never under the floor, and back up once it is', () => {
        const g = new FpsHoldGovernor(20_000_000);
        const w = (carried: number) => g.window({ carriedFps: carried, targetFps: 90, captureFps: 90, currentBps: 16_000_000 });
        expect(w(60).changed).toBe(false);
        const d1 = w(60); expect(d1.dir).toBe('down'); expect(d1.capBps).toBe(12_800_000);
        for (let i = 0; i < 40; i++) w(40);
        expect(g.capBps()).toBe(ADAPT.floorBps);
        let ups = 0;
        for (let i = 0; i < 200 && g.capBps() !== null; i++) if (w(89).dir === 'up') ups++;
        expect(g.capBps()).toBeNull();          // back to the share's own ceiling
        expect(ups).toBeGreaterThan(3);
    });
    it('a game drawing 70 fps is not a shortfall when 70 are carried (the source, not us)', () => {
        const g = new FpsHoldGovernor(20_000_000);
        for (let i = 0; i < 10; i++) expect(g.window({ carriedFps: 68, targetFps: 90, captureFps: 70, currentBps: 16e6 }).changed).toBe(false);
        expect(g.capBps()).toBeNull();
    });
    it('NEGATIVE CONTROL: the same 68 carried against a 90 fps source IS a shortfall', () => {
        const g = new FpsHoldGovernor(20_000_000);
        let down = false;
        for (let i = 0; i < 4; i++) if (g.window({ carriedFps: 68, targetFps: 90, captureFps: 90, currentBps: 16e6 }).dir === 'down') down = true;
        expect(down).toBe(true);
    });
});
