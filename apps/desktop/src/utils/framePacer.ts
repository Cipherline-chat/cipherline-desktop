/**
 * A drawing loop that produces only the frames it draws.
 *
 * The decorative canvases (Settings' sea motes, the server dock motes) draw at
 * ~30 fps. They used to do that by asking for EVERY display frame with
 * `requestAnimationFrame` and returning early from most of them. A pending rAF
 * callback is a request for a frame: the renderer runs its whole frame pipeline
 * (animation callbacks, style, layout, intersection observers, a commit to the
 * compositor) for every one of them, even the ones where the callback draws
 * nothing. On a 165 Hz monitor that is 165 frames a second for a 30 fps drawing.
 *
 * Owner's performance log, 2026-12-11 (Next 0.2.5, 165 Hz screen, Settings open):
 * the page process sat at 80-128% of a core until the input-idle gate stopped the
 * decorative motion ~45 s in, then dropped to ~34%.
 *
 * Here the loop sleeps on a timer between drawings and asks for ONE animation
 * frame when the next drawing is nearly due, so it still draws in step with the
 * display (no tearing, no drift) but produces about `fps` frames a second
 * whatever the refresh rate. At `fps` >= 60 it is a plain rAF loop.
 */

export interface FramePacer {
    /** Start drawing (no-op while running). The first frame after a start has dt 0. */
    start(): void;
    /** Stop: no timer and no animation frame stay pending. */
    stop(): void;
    readonly running: boolean;
}

/** Test seam: the scheduling primitives. */
export interface FramePacerEnv {
    raf: (cb: (now: number) => void) => number;
    caf: (id: number) => void;
    setTimer: (cb: () => void, ms: number) => unknown;
    clearTimer: (t: unknown) => void;
}

const defaultEnv = (): FramePacerEnv => ({
    raf: (cb) => requestAnimationFrame(cb),
    caf: (id) => cancelAnimationFrame(id),
    setTimer: (cb, ms) => setTimeout(cb, ms),
    clearTimer: (t) => clearTimeout(t as ReturnType<typeof setTimeout>),
});

/**
 * How long to sleep after a drawing before asking for the next frame: the
 * interval less a margin for timer lateness, so the request still lands on the
 * vsync at the due time on a 60 Hz screen (30 fps: woken at ~27 ms, drawn on the
 * 33 ms vsync) and on the next fast vsync after it on 144/165 Hz (~33 fps).
 */
export const PACER_MARGIN_MS = 6;
export function pacerSleepMs(fps: number): number {
    if (!(fps > 0) || fps >= 60) return 0;
    return Math.max(0, 1000 / fps - PACER_MARGIN_MS);
}

/**
 * `draw(now, dtMs)` runs once per paced frame; `dtMs` is the time since the
 * previous drawing (0 on the first after a start), so motion can be scaled by
 * elapsed time and stays the same speed at any frame rate.
 */
export function createFramePacer(draw: (now: number, dtMs: number) => void, fps: number, env: FramePacerEnv = defaultEnv()): FramePacer {
    const sleep = pacerSleepMs(fps);
    let raf = 0;
    let timer: unknown = null;
    let running = false;
    let last = 0;

    const frame = (now: number) => {
        raf = 0;
        if (!running) return;
        const dt = last ? now - last : 0;
        last = now;
        try {
            draw(now, dt);
        } finally {
            if (running) schedule();
        }
    };
    const schedule = () => {
        if (sleep <= 0) { raf = env.raf(frame); return; }
        timer = env.setTimer(() => {
            timer = null;
            if (running) raf = env.raf(frame);
        }, sleep);
    };

    return {
        start() {
            if (running) return;
            running = true;
            last = 0;
            raf = env.raf(frame);
        },
        stop() {
            if (!running) return;
            running = false;
            if (raf) { env.caf(raf); raf = 0; }
            if (timer !== null) { env.clearTimer(timer); timer = null; }
        },
        get running() { return running; },
    };
}
