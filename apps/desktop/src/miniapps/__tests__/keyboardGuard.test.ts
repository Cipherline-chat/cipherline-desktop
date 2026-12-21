// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { guardKeyboard, isTextEntry } from '../bridge/keyboardGuard';

function setup(o: { touch?: boolean } = {}) {
    const frame = document.createElement('iframe');
    const field = document.createElement('textarea');
    const button = document.createElement('button');
    document.body.append(field, button, frame);
    const docL = new Map<string, (e: Event) => void>();
    const winL = new Map<string, (e: Event) => void>();
    const doc = {
        activeElement: document.body as Element | null,
        elementFromPoint: () => frame as Element,
        addEventListener: (t: string, f: (e: Event) => void) => { docL.set(t, f); },
        removeEventListener: (t: string) => { docL.delete(t); },
    };
    const win = { addEventListener: (t: string, f: (e: Event) => void) => { winL.set(t, f); }, removeEventListener: (t: string) => { winL.delete(t); } };
    let pointer: ((p: { x: number; y: number }) => void) | null = null;
    const focus = vi.spyOn(field, 'focus');
    const close = vi.fn();
    const stop = guardKeyboard({ frame, doc, win, close, touch: o.touch, now: () => Date.now(), pointerDown: (cb) => { pointer = cb; return () => {}; } });
    const focusOn = (el: Element) => { doc.activeElement = el; docL.get('focusin')!({ target: el } as unknown as Event); };
    return {
        frame, field, button, focus, close, stop, docL, winL, focusOn,
        key: (k: string) => docL.get('keydown')!({ isTrusted: true, key: k } as unknown as Event),
        press: () => pointer!({ x: 1, y: 1 }),
        /** The keyboard moves into the app's frame. */
        grab: () => { doc.activeElement = frame; winL.get('blur')!(new Event('blur')); },
        settle: () => vi.advanceTimersByTime(150),
        back: () => { focusOn(field); },
    };
}

beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(1_000_000); });
afterEach(() => { vi.useRealTimers(); document.body.innerHTML = ''; });

describe('guardKeyboard (contract §4.6): the keyboard does not leave a text field for an app by itself', () => {
    it('hands the keyboard back a moment later, not inside the blur itself', () => {
        const h = setup();
        h.focusOn(h.field); h.grab();
        expect(h.focus).not.toHaveBeenCalled();
        h.settle();
        expect(h.focus).toHaveBeenCalledTimes(1);
        expect(h.close).not.toHaveBeenCalled();
        h.stop();
    });

    it('leaves it where the member moved it: a press on the app, or Tab', () => {
        for (const move of ['press', 'late press', 'tab'] as const) {
            const h = setup();
            h.focusOn(h.field);
            if (move === 'press') h.press();
            if (move === 'tab') h.key('Tab');
            h.grab();
            if (move === 'late press') { vi.advanceTimersByTime(40); h.press(); } // the main process's message can trail the focus change
            h.settle();
            expect(h.focus, move).not.toHaveBeenCalled();
            h.stop(); document.body.innerHTML = '';
        }
    });

    it('sending a message does not excuse a grab right after it', () => {
        const h = setup();
        h.focusOn(h.field); h.key('Enter'); h.grab(); h.settle();
        expect(h.focus).toHaveBeenCalledTimes(1);
        h.stop();
    });

    it('does nothing when the keyboard was not in a text field, or the field is gone', () => {
        const h = setup();
        h.focusOn(h.button); h.grab(); h.settle();
        h.focusOn(h.field); h.field.remove(); h.grab(); h.settle();
        expect(h.focus).not.toHaveBeenCalled();
        h.stop();
    });

    it('closes an app that takes it three times within 5 seconds, and still hands it back', () => {
        const h = setup();
        for (let i = 0; i < 3; i++) { h.back(); h.grab(); h.settle(); }
        expect(h.close).toHaveBeenCalledTimes(1);
        expect(h.focus.mock.calls.length).toBeGreaterThanOrEqual(3);
        h.stop();
    });

    it('does not close over grabs far apart', () => {
        const h = setup();
        for (let i = 0; i < 4; i++) { h.back(); h.grab(); h.settle(); vi.advanceTimersByTime(3000); }
        expect(h.close).not.toHaveBeenCalled();
        h.stop();
    });

    it('on a touch screen, where a tap cannot be seen, acts only while the member is typing', () => {
        const h = setup({ touch: true });
        h.focusOn(h.field); h.grab(); h.settle();
        expect(h.focus).not.toHaveBeenCalled();
        h.back(); h.key('a'); h.grab(); h.settle();
        expect(h.focus).toHaveBeenCalledTimes(1);
        h.stop();
    });

    it('stop() removes its listeners and anything still waiting', () => {
        const h = setup();
        h.focusOn(h.field); h.grab(); h.stop(); h.settle();
        expect(h.focus).not.toHaveBeenCalled();
        expect(h.docL.size + h.winL.size).toBe(0);
    });

    it('knows a field from a button', () => {
        const input = (type: string) => Object.assign(document.createElement('input'), { type });
        expect([input('text'), input('password'), document.createElement('textarea')].every(isTextEntry)).toBe(true);
        expect([input('checkbox'), input('button'), document.createElement('button'), document.body, null].some(isTextEntry)).toBe(false);
    });
});
