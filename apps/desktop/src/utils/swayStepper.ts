/**
 * The Keys mascot's idle limb sway, stepped at SWAY_FPS instead of every display frame.
 *
 * Why: the sway animates `transform` on 12 SVG child groups per mascot (styles/keys.css,
 * k2LegSway / k2ForeBend / k2FootBend). SVG children cannot get their own compositor
 * layer, so a running CSS animation on them costs a main-thread style recalc + an SVG
 * layout + a repaint on EVERY display frame for as long as a mascot is on screen: 60 a
 * second on a 60 Hz screen, 165 on the owner's. Measured 2026-12-18 with Settings left
 * idle at 4x CPU throttle: ~20-25 layouts a second from the sway alone (the throttled
 * CPU could not render more frames), against 0.4 with the sway removed.
 *
 * How: the CSS stays the single source of the motion (keyframes, durations, delays,
 * the pulse/alert/sad cadences, the one-shot kicks, every gate). This module only
 * takes over the CLOCK of the three sway animations: it pauses each one through the
 * Web Animations API as it starts (`animationstart`), then advances all of them
 * together in one animation frame, SWAY_FPS times a second. A paused animation
 * produces no frames at all (measured: 0.6 layouts/s, the same as no sway), so the
 * page renders SWAY_FPS sway frames a second, all 12 limbs (and every mascot on
 * screen) in the same frame.
 *
 * What changes on screen: the limbs move in 1/SWAY_FPS-second steps. At the fastest
 * cadence (`alert`, 1.3 s) the forearm turns about 0.4 deg per step, a fraction of a
 * pixel at the tip even on the large Home mascot, so the sway still reads as smooth.
 *
 * Gates: the CSS gates (window idle, scrolling, occluded, reduced motion) set
 * `animation: none`, which CANCELS the animation (`animationcancel` drops it here)
 * and restarts it from its delay when the gate lifts (`animationstart` takes it over
 * again). `.k2-asleep` pauses the sway in CSS with `animation-play-state`, which a
 * WAAPI pause overrides, so an asleep mascot is simply not advanced.
 *
 * Electron and Cipherline Next both render this in Chromium (Next on WebView2), so
 * the behaviour is the same in both. Where the Web Animations API or `animationstart`
 * is missing (jsdom), nothing is installed and the CSS animations run as before.
 */
import { createFramePacer, type FramePacer } from './framePacer';

/** Sway updates per second. ~3x fewer than a 60 Hz screen, ~11x fewer than 165 Hz. */
export const SWAY_FPS = 15;

/** The CSS keyframes this module clocks (styles/keys.css). Nothing else is touched. */
export const SWAY_ANIMATIONS: ReadonlySet<string> = new Set(['k2LegSway', 'k2ForeBend', 'k2FootBend']);

interface Tracked {
    anim: Animation;
    el: Element;
    /** Our own copy of the animation's time. Reading `currentTime` (or `playState`) back
     *  from a CSS animation flushes style, so with 12 limbs that was 12 extra style
     *  recalcs per step (measured 148 a second); the tick only ever writes. */
    t: number;
}

let installed = false;
/** The running stepper's clock input (null when not installed). */
let stepAt: ((now: number) => void) | null = null;
/** How many drawing loops currently lend their frames (borrowSwayClock). */
let borrowers = 0;
let onBorrowChange: (() => void) | null = null;

/** Steps fire on the first frame at least this long after the previous one (a few ms early is fine: frames jitter). */
const STEP_MS = 1000 / SWAY_FPS;
const STEP_EARLY_MS = 6;

/**
 * Another decorative loop that already draws a frame SWAY_FPS times a second or more
 * (the Settings water motes) lends its frames to the sway: while borrowed, the
 * stepper keeps no timer of its own and steps inside that loop's frames instead, so
 * the page renders one frame for both rather than two unaligned ones (measured: with
 * the motes at 15/s and the sway at 15/s on separate clocks the frame count did not
 * drop at all). Call `swayFrame(now)` from every drawing; call the returned release
 * when the loop stops drawing.
 */
export function borrowSwayClock(): () => void {
    borrowers++;
    onBorrowChange?.();
    let released = false;
    return () => {
        if (released) return;
        released = true;
        borrowers--;
        onBorrowChange?.();
    };
}

/** One frame of a loop that borrowed the clock: steps the sway if a step is due. */
export function swayFrame(now: number): void {
    stepAt?.(now);
}

/** Test seam. */
export interface SwayStepperEnv {
    pacer?: (draw: (now: number, dt: number) => void, fps: number) => FramePacer;
}

/**
 * Starts the stepper. Idempotent. Returns a teardown (tests; the app never stops it),
 * which hands every taken-over animation back to the CSS clock.
 */
export function installSwayStepper(doc: Document = document, env: SwayStepperEnv = {}): () => void {
    const proto = (doc.defaultView as (Window & typeof globalThis) | null)?.Element?.prototype;
    if (installed || !proto || typeof proto.getAnimations !== 'function') return () => { /* unsupported or already running */ };
    installed = true;

    const tracked = new Map<Animation, Tracked>();
    let last = 0;

    const step = (now: number) => {
        if (tracked.size === 0) return;
        if (!last) { last = now; return; }
        const dt = now - last;
        if (dt < STEP_MS - STEP_EARLY_MS) return;
        last = now;
        for (const t of tracked.values()) {
            // Cancelled animations leave through animationcancel; a removed element sends none.
            if (!t.el.isConnected) { tracked.delete(t.anim); continue; }
            if (t.el.closest('.k2-asleep')) continue;
            t.t += dt;
            t.anim.currentTime = t.t;
        }
        sync();
    };
    const pacer = (env.pacer ?? createFramePacer)((now) => step(now), SWAY_FPS);
    // Own timer only while something is tracked and nobody lends frames.
    const sync = () => {
        if (tracked.size > 0 && borrowers === 0) pacer.start();
        else pacer.stop();
        if (tracked.size === 0) last = 0;
    };
    stepAt = step;
    onBorrowChange = sync;

    const onStart = (e: Event) => {
        const name = (e as AnimationEvent).animationName;
        if (!SWAY_ANIMATIONS.has(name)) return;
        const el = e.target as Element | null;
        if (!el || typeof el.getAnimations !== 'function') return;
        for (const anim of el.getAnimations()) {
            if ((anim as CSSAnimation).animationName !== name || tracked.has(anim)) continue;
            anim.pause();
            tracked.set(anim, { anim, el, t: Number(anim.currentTime ?? 0) });
        }
        sync();
    };
    const onEnd = (e: Event) => {
        const name = (e as AnimationEvent).animationName;
        if (!SWAY_ANIMATIONS.has(name)) return;
        const el = e.target as Element | null;
        for (const t of tracked.values()) if (t.el === el && (t.anim as CSSAnimation).animationName === name) tracked.delete(t.anim);
        sync();
    };

    doc.addEventListener('animationstart', onStart, true);
    doc.addEventListener('animationcancel', onEnd, true);
    doc.addEventListener('animationend', onEnd, true);

    return () => {
        pacer.stop();
        stepAt = null;
        onBorrowChange = null;
        doc.removeEventListener('animationstart', onStart, true);
        doc.removeEventListener('animationcancel', onEnd, true);
        doc.removeEventListener('animationend', onEnd, true);
        for (const t of tracked.values()) { try { t.anim.play(); } catch { /* gone */ } }
        tracked.clear();
        installed = false;
    };
}
