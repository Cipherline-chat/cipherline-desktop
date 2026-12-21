import { describe, it, expect } from 'vitest';
import { ShareRxStallRecovery, FOREGROUND_GRACE_MS } from './shareRxStallRecovery';
import { ShareLossFallback, type ShareRxTick } from './shareLossFallback';

function recovery() {
    const s = { t: 0, bg: false, paused: 0 };
    const rec = new ShareRxStallRecovery({
        now: () => s.t, pause: () => { s.paused++; return () => undefined; }, cap: () => false, withdrawH265: () => false,
        log: () => undefined, background: () => s.bg, setTimer: () => 1, clearTimer: () => undefined,
    });
    return { s, rec };
}

describe('viewer in the background (report 6c78d22f: 8 s and 14 s freezes, a 5 s flush that drained nothing)', () => {
    it('a stall while the window is in the background starts NO flush', () => {
        const { s, rec } = recovery();
        s.bg = true;
        for (let i = 0; i < 20; i++) { s.t += 2000; rec.tick(true, 100); }
        expect(s.paused).toBe(0);
    });
    it('after coming back the decoder gets the grace to catch up, then a still-stalled share is flushed as before', () => {
        const { s, rec } = recovery();
        s.bg = true; s.t = 10_000; rec.tick(true, 100);
        s.bg = false; s.t += 1000; rec.tick(true, 100);
        expect(s.paused).toBe(0);
        s.t += FOREGROUND_GRACE_MS; rec.tick(true, 100);
        expect(s.paused).toBe(1);
    });
    it('NEGATIVE: in the foreground (and with no background hook at all) the flush starts at once, unchanged', () => {
        const { s, rec } = recovery();
        s.t = 5000; rec.tick(true, 100);
        expect(s.paused).toBe(1);
        const plain = new ShareRxStallRecovery({ now: () => 0, pause: () => { s.paused++; return () => undefined; }, cap: () => false, withdrawH265: () => false, log: () => undefined, setTimer: () => 1, clearTimer: () => undefined });
        plain.tick(true, 1);
        expect(s.paused).toBe(2);
    });
});

describe('ShareLossFallback: a freeze in the background is not a reason to drop the lighter copy', () => {
    const tick = (now: number, o: Partial<ShareRxTick> = {}): ShareRxTick => ({ now, lossPct: 0, frozen: true, keyframeAsked: true, wantsTop: true, layers: 2, ...o });
    it('frozen + PLIs for a long while in the background never trips the cap', () => {
        const fb = new ShareLossFallback();
        for (let i = 1; i <= 30; i++) expect(fb.observe(tick(i * 2000, { background: true })).changed).toBe(false);
    });
    it('NEGATIVE: the same freeze in the foreground still trips it (control)', () => {
        const fb = new ShareLossFallback();
        let tripped = false;
        for (let i = 1; i <= 30; i++) if (fb.observe(tick(i * 2000)).changed) tripped = true;
        expect(tripped).toBe(true);
    });
    it('NEGATIVE: real packet loss in the background still trips it', () => {
        const fb = new ShareLossFallback();
        let tripped = false;
        for (let i = 1; i <= 30; i++) if (fb.observe(tick(i * 2000, { background: true, frozen: false, keyframeAsked: false, lossPct: 12 })).changed) tripped = true;
        expect(tripped).toBe(true);
    });
});
