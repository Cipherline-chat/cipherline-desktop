// @vitest-environment jsdom
/** A click and the request it causes can cross: the host looks again before refusing, and never invents a press. */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { watchActivation } from '../bridge/activationWatch';
import { createBridgeRouter } from '../bridge/router';

function mk(nav: { userActivation?: { isActive: boolean } } = {}) {
    const frame = document.createElement('iframe');
    document.body.appendChild(frame);
    let pointer: ((p: { x: number; y: number }) => void) | null = null;
    let watch: ReturnType<typeof watchActivation> | null = null;
    const full = vi.fn();
    const router = createBridgeRouter({
        capabilities: ['ui.fullscreen'], handlers: { 'ui.requestFullscreen': () => { full(); } },
        stripKeyFragments: async (v) => v, lookAgain: () => watch?.settle(),
    });
    watch = watchActivation({
        frame, nav, note: (t) => router.activation.note(t),
        doc: { activeElement: document.body, elementFromPoint: () => frame },
        pointerDown: (cb) => { pointer = cb; return () => {}; },
    });
    let id = 0;
    const ask = () => router.handle({ v: 1, id: ++id, m: 'ui.requestFullscreen' });
    return { frame, ask, full, press: () => pointer!({ x: 1, y: 1 }), stop: watch };
}
const run = async <T>(p: Promise<T>) => { await vi.advanceTimersByTimeAsync(300); return p; };
afterEach(() => { vi.useRealTimers(); document.body.innerHTML = ''; });

describe('a press that is still on its way', () => {
    it('counts a quick click whose request arrives first, and both of two clicks 2 s apart', async () => {
        vi.useFakeTimers();
        const h = mk();
        for (const gap of [0, 2000]) {
            await vi.advanceTimersByTimeAsync(gap);
            const answer = h.ask();
            setTimeout(h.press, 40); // the main process's message lands after the app's
            expect((await run(answer)).ok).toBe(true);
        }
        expect(h.full).toHaveBeenCalledTimes(2);
        h.stop();
    });

    it('samples the fallback signal at once, ahead of the next poll', async () => {
        vi.useFakeTimers();
        const nav = { userActivation: { isActive: false } };
        const h = mk(nav);
        h.frame.dispatchEvent(new Event('mouseenter'));
        nav.userActivation.isActive = true;
        expect((await run(h.ask())).ok).toBe(true);
        h.stop();
    });

    it('still refuses a call with no press behind it, also while the host is otherwise active', async () => {
        vi.useFakeTimers();
        const h = mk({ userActivation: { isActive: true } });
        h.frame.dispatchEvent(new Event('mouseenter'));
        expect((await run(h.ask())).ok).toBe(false);
        expect(h.full).not.toHaveBeenCalled();
        h.stop();
    });
});
