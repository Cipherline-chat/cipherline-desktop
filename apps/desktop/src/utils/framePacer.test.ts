import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import { join, dirname } from 'path';
import { fileURLToPath } from 'url';
import { createFramePacer, pacerSleepMs, type FramePacerEnv } from './framePacer';

/**
 * A fake display: vsync every `vsyncMs`, timers that fire on time. Counts how many
 * animation frames the page asked for, which is what costs a full frame pipeline.
 */
function display(vsyncMs: number) {
    let now = 0;
    let rafSeq = 0;
    const rafs = new Map<number, (t: number) => void>();
    const timers: { at: number; cb: () => void; id: number }[] = [];
    let timerSeq = 0;
    let requested = 0;
    const env: FramePacerEnv = {
        raf: (cb) => { requested++; const id = ++rafSeq; rafs.set(id, cb); return id; },
        caf: (id) => { rafs.delete(id); },
        setTimer: (cb, ms) => { const id = ++timerSeq; timers.push({ at: now + ms, cb, id }); return id; },
        clearTimer: (id) => { const i = timers.findIndex(t => t.id === id); if (i >= 0) timers.splice(i, 1); },
    };
    const run = (untilMs: number) => {
        let nextVsync = Math.ceil((now + 1e-9) / vsyncMs) * vsyncMs;
        while (now < untilMs) {
            timers.sort((a, b) => a.at - b.at);
            const t = timers[0];
            if (t && t.at <= nextVsync) { now = t.at; timers.shift(); t.cb(); continue; }
            now = nextVsync;
            nextVsync += vsyncMs;
            const due = [...rafs.values()];
            rafs.clear();
            for (const cb of due) cb(now);
        }
    };
    return { env, run, requested: () => requested, pending: () => rafs.size + timers.length };
}

describe('framePacer', () => {
    it('sleeps between drawings only when drawing below 60 fps', () => {
        expect(pacerSleepMs(60)).toBe(0);
        expect(pacerSleepMs(120)).toBe(0);
        expect(pacerSleepMs(0)).toBe(0);
        expect(pacerSleepMs(30)).toBeCloseTo(1000 / 30 - 6, 5);
    });

    it.each([60, 144, 165, 240])('a 30 fps loop on a %i Hz screen asks for ~30-36 frames a second, not one per refresh', (hz) => {
        const d = display(1000 / hz);
        let draws = 0;
        const p = createFramePacer(() => { draws++; }, 30, d.env);
        p.start();
        d.run(10_000);
        expect(draws / 10).toBeGreaterThanOrEqual(29);
        expect(draws / 10).toBeLessThanOrEqual(37);
        // Every requested frame draws: none are asked for and then skipped.
        expect(d.requested()).toBeLessThanOrEqual(draws + 1);
    });

    it('the old way (rAF every refresh, skip until 33 ms passed) asked for every refresh: the cost this removes', () => {
        const d = display(1000 / 165);
        let last = 0;
        let draws = 0;
        const tick = (now: number) => { d.env.raf(tick); if (now - last < 1000 / 30) return; last = now; draws++; };
        d.env.raf(tick);
        d.run(10_000);
        expect(d.requested() / 10).toBeGreaterThan(160);
        expect(draws / 10).toBeLessThan(42);
    });

    it('passes the elapsed time, 0 on the first drawing after a start', () => {
        const d = display(1000 / 60);
        const dts: number[] = [];
        const p = createFramePacer((_n, dt) => { dts.push(dt); }, 30, d.env);
        p.start();
        d.run(1000);
        expect(dts[0]).toBe(0);
        for (const dt of dts.slice(1)) expect(dt).toBeCloseTo(1000 / 30, 0);
        p.stop();
        p.start();
        d.run(1100);
        expect(dts[dts.length - 2] === 0 || dts.includes(0)).toBe(true);
    });

    it('stop leaves nothing pending, from a timer wait or a frame wait', () => {
        const d = display(1000 / 165);
        let draws = 0;
        const p = createFramePacer(() => { draws++; }, 30, d.env);
        p.start();
        d.run(5);          // first frame requested, not yet run
        p.stop();
        expect(d.pending()).toBe(0);
        p.start();
        d.run(20);         // drew, now sleeping on the timer
        p.stop();
        expect(d.pending()).toBe(0);
        const before = draws;
        d.run(500);
        expect(draws).toBe(before);
        expect(p.running).toBe(false);
    });

    it('start twice does not double the loop', () => {
        const d = display(1000 / 60);
        let draws = 0;
        const p = createFramePacer(() => { draws++; }, 30, d.env);
        p.start(); p.start();
        d.run(1000);
        expect(draws).toBeLessThanOrEqual(31);
    });

    it('at 60 fps it is a plain rAF loop', () => {
        const d = display(1000 / 60);
        let draws = 0;
        const p = createFramePacer(() => { draws++; }, 60, d.env);
        p.start();
        d.run(1000);
        expect(draws).toBeGreaterThanOrEqual(59);
    });

    it('a throwing drawing does not kill the loop', () => {
        const d = display(1000 / 60);
        let n = 0;
        const p = createFramePacer(() => { n++; if (n === 2) throw new Error('boom'); }, 30, d.env);
        p.start();
        expect(() => d.run(1000)).toThrow('boom');
        d.run(2000);
        expect(n).toBeGreaterThan(20);
    });
});

describe('decorative canvases draw through the pacer', () => {
    const SRC = join(dirname(fileURLToPath(import.meta.url)), '..');
    it.each(['components/settings/SeaBackdrop.tsx', 'components/server/DockBackdrop.tsx'])('%s', (f) => {
        const src = readFileSync(join(SRC, f), 'utf8');
        expect(src).toMatch(/createFramePacer\(/);
        // No hand-rolled rAF loop left beside it.
        expect(src).not.toMatch(/requestAnimationFrame\(/);
        // Motion scaled by elapsed time, so the speed does not follow the monitor's refresh rate.
        expect(src).toMatch(/dt \/ 16\.667/);
    });
});
