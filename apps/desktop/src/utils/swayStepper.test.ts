// @vitest-environment jsdom
import { describe, it, expect, afterEach, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { installSwayStepper, borrowSwayClock, swayFrame, SWAY_FPS } from './swayStepper';
import type { FramePacer } from './framePacer';

/** A CSS animation stand-in: counts reads of currentTime (a style flush in Chrome). */
function fakeAnim(name: string, t0 = 0) {
    let t = t0;
    const a = {
        animationName: name,
        paused: false,
        reads: 0,
        writes: [] as number[],
        pause() { a.paused = true; },
        play() { a.paused = false; },
        get currentTime() { a.reads++; return t; },
        set currentTime(v: number) { t = v; a.writes.push(v); },
    };
    return a;
}

function fakePacer() {
    let draw: ((now: number, dt: number) => void) | null = null;
    const p = { running: false, starts: 0 };
    const make = (d: (now: number, dt: number) => void): FramePacer => {
        draw = d;
        return {
            start() { if (!p.running) { p.running = true; p.starts++; } },
            stop() { p.running = false; },
            get running() { return p.running; },
        };
    };
    return { p, make, frame: (now: number) => { if (p.running) draw!(now, 0); } };
}

function limb(cls: string, anims: ReturnType<typeof fakeAnim>[]) {
    const el = document.createElement('div');
    el.className = cls;
    (el as unknown as { getAnimations: () => unknown[] }).getAnimations = () => anims;
    document.body.appendChild(el);
    return el;
}

function fire(el: Element, type: string, animationName: string) {
    const e = new Event(type, { bubbles: true });
    (e as unknown as { animationName: string }).animationName = animationName;
    el.dispatchEvent(e);
}

const STEP = 1000 / SWAY_FPS;
let teardown: (() => void) | null = null;
afterEach(() => { teardown?.(); teardown = null; document.body.innerHTML = ''; vi.restoreAllMocks(); });

function setup() {
    // jsdom has no Web Animations API; give Element one so the stepper installs.
    (Element.prototype as unknown as { getAnimations?: () => unknown[] }).getAnimations ??= () => [];
    const fp = fakePacer();
    teardown = installSwayStepper(document, { pacer: fp.make });
    return fp;
}

describe('swayStepper', () => {
    it('takes over only the three sway animations, pausing them as they start', () => {
        const fp = setup();
        const sway = fakeAnim('k2LegSway', 400);
        const kick = fakeAnim('k2-kickA');
        const el = limb('k2-leg k2-leg-1', [sway, kick]);
        fire(el, 'animationstart', 'k2-kickA');
        expect(kick.paused).toBe(false);
        expect(fp.p.running).toBe(false);
        fire(el, 'animationstart', 'k2LegSway');
        expect(sway.paused).toBe(true);
        expect(kick.paused).toBe(false);
        expect(fp.p.running).toBe(true);
    });

    it('advances every limb in the same frame, SWAY_FPS times a second, and never reads currentTime back', () => {
        const fp = setup();
        const a = fakeAnim('k2LegSway', 400), b = fakeAnim('k2ForeBend', 300);
        fire(limb('k2-leg', [a]), 'animationstart', 'k2LegSway');
        fire(limb('k2-fore', [b]), 'animationstart', 'k2ForeBend');
        const readsAfterAdopt = a.reads + b.reads;
        fp.frame(1000);                 // first frame only sets the clock
        fp.frame(1000 + STEP / 2);      // not due yet
        expect(a.writes).toEqual([]);
        fp.frame(1000 + STEP);
        expect(a.writes.length).toBe(1);
        expect(a.writes[0]).toBeCloseTo(400 + STEP);
        expect(b.writes[0]).toBeCloseTo(300 + STEP);
        fp.frame(1000 + 2 * STEP);
        expect(a.writes.at(-1)).toBeCloseTo(400 + 2 * STEP);
        expect(a.reads + b.reads).toBe(readsAfterAdopt);
    });

    it('drops a cancelled animation (a CSS gate set animation: none) and stops its timer when none are left', () => {
        const fp = setup();
        const a = fakeAnim('k2FootBend');
        const el = limb('k2-foot', [a]);
        fire(el, 'animationstart', 'k2FootBend');
        expect(fp.p.running).toBe(true);
        fire(el, 'animationcancel', 'k2FootBend');
        expect(fp.p.running).toBe(false);
        fp.frame(0); fp.frame(1000);
        expect(a.writes).toEqual([]);
    });

    it('does not move an asleep mascot', () => {
        const fp = setup();
        const a = fakeAnim('k2LegSway');
        const wrap = document.createElement('div');
        wrap.className = 'k2-asleep';
        document.body.appendChild(wrap);
        const el = limb('k2-leg', [a]);
        wrap.appendChild(el);
        fire(el, 'animationstart', 'k2LegSway');
        fp.frame(0); fp.frame(1000);
        expect(a.writes).toEqual([]);
    });

    it('steps inside a borrowing loop\'s frames instead of its own timer', () => {
        const fp = setup();
        const a = fakeAnim('k2LegSway');
        fire(limb('k2-leg', [a]), 'animationstart', 'k2LegSway');
        expect(fp.p.running).toBe(true);
        const release = borrowSwayClock();
        expect(fp.p.running).toBe(false);
        // A 30 fps loop: the sway steps on every second drawing.
        for (let i = 0; i <= 6; i++) swayFrame(1000 + i * (1000 / 30));
        expect(a.writes.length).toBe(3);
        release();
        release(); // idempotent
        expect(fp.p.running).toBe(true);
    });

    it('teardown hands the animations back to the CSS clock', () => {
        setup();
        const a = fakeAnim('k2LegSway');
        fire(limb('k2-leg', [a]), 'animationstart', 'k2LegSway');
        teardown!(); teardown = null;
        expect(a.paused).toBe(false);
    });
});

describe('wiring', () => {
    const SRC = join(dirname(fileURLToPath(import.meta.url)), '..');
    it('main.tsx installs the stepper at boot, next to the idle gate', () => {
        expect(readFileSync(join(SRC, 'main.tsx'), 'utf8')).toMatch(/installIdleMotionGate\(\);\s*\n(?:\s*\/\/.*\n)*\s*installSwayStepper\(\);/);
    });
    it('the Settings motes lend their frames to the sway and drop to the settled rate', () => {
        const src = readFileSync(join(SRC, 'components/settings/SeaBackdrop.tsx'), 'utf8');
        expect(src).toMatch(/swayFrame\(now\)/);
        expect(src).toMatch(/borrowSwayClock\(\)/);
        expect(src).toMatch(/onInputSettledChange\(sync\)/);
        expect(src).toMatch(/SEA_SETTLED_FPS = 15/);
    });
});
