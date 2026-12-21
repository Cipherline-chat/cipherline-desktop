import { describe, it, expect, vi, afterEach } from 'vitest';
import { installIdleMotionGate, isInputSettled, onInputSettledChange, INPUT_SETTLED_MS, INPUT_IDLE_MS, MOTION_IDLE } from './idleMotion';

function stubs() {
    const attrs: Record<string, string> = {};
    const doc = {
        hidden: false,
        hasFocus: () => true,
        documentElement: {
            getAttribute: (k: string) => (k in attrs ? attrs[k] : null),
            setAttribute: (k: string, v: string) => { attrs[k] = v; },
            hasAttribute: (k: string) => k in attrs,
            removeAttribute: (k: string) => { delete attrs[k]; },
        },
        addEventListener: () => {},
        removeEventListener: () => {},
    } as unknown as Document;
    const listeners: Record<string, Array<(e?: unknown) => void>> = {};
    const win = {
        document: doc,
        addEventListener: (ev: string, fn: () => void) => { (listeners[ev] ||= []).push(fn); },
        removeEventListener: (ev: string, fn: () => void) => { listeners[ev] = (listeners[ev] || []).filter(f => f !== fn); },
    } as unknown as Window;
    return { attrs, win, listeners };
}

afterEach(() => { vi.useRealTimers(); });

describe('input settled (INPUT_SETTLED_MS)', () => {
    it('settles after INPUT_SETTLED_MS without input, writes no DOM attribute, and the first input unsettles', () => {
        vi.useFakeTimers();
        const s = stubs();
        const seen: boolean[] = [];
        const offCb = onInputSettledChange(v => seen.push(v));
        const off = installIdleMotionGate(s.win);
        const attrsBefore = JSON.stringify(s.attrs);
        vi.advanceTimersByTime(INPUT_SETTLED_MS - 1);
        expect(isInputSettled()).toBe(false);
        vi.advanceTimersByTime(1);
        expect(isInputSettled()).toBe(true);
        expect(JSON.stringify(s.attrs)).toBe(attrsBefore);
        s.listeners.pointermove![0]!();
        expect(isInputSettled()).toBe(false);
        expect(seen).toEqual([true, false]);
        off(); offCb();
    });

    it('still goes idle at INPUT_IDLE_MS (the one timer serves both steps), and input during the settled step re-arms', () => {
        vi.useFakeTimers();
        const s = stubs();
        const off = installIdleMotionGate(s.win);
        vi.advanceTimersByTime(INPUT_SETTLED_MS + 1000);
        s.listeners.keydown![0]!();          // input while settled
        expect(isInputSettled()).toBe(false);
        vi.advanceTimersByTime(INPUT_SETTLED_MS);
        expect(isInputSettled()).toBe(true);
        expect(s.attrs['data-cl-motion']).not.toBe(MOTION_IDLE);
        vi.advanceTimersByTime(INPUT_IDLE_MS - INPUT_SETTLED_MS);
        expect(s.attrs['data-cl-motion']).toBe(MOTION_IDLE);
        off();
        expect(isInputSettled()).toBe(false);
    });
});
