// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { watchActivation } from '../bridge/activationWatch';

function setup(nav: { userActivation?: { isActive: boolean } } = {}) {
    const frame = document.createElement('iframe');
    document.body.appendChild(frame);
    const doc = { activeElement: document.body as Element | null };
    const note = vi.fn();
    const stop = watchActivation({ frame, doc, nav, note, now: () => 1234 });
    return { frame, doc, note, stop, nav };
}

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); document.body.innerHTML = ''; });

describe('watchActivation (host-observed click inside the frame)', () => {
    it('window blur while the frame holds focus counts (the old signal still works)', () => {
        const { frame, doc, note, stop } = setup();
        window.dispatchEvent(new Event('blur'));
        expect(note).not.toHaveBeenCalled();
        doc.activeElement = frame;
        window.dispatchEvent(new Event('blur'));
        expect(note).toHaveBeenCalledWith(1234);
        stop();
    });

    it('with no blur (no window manager), pointer over the frame + the frame taking focus counts', () => {
        const { frame, doc, note, stop } = setup();
        frame.dispatchEvent(new Event('mouseenter'));
        vi.advanceTimersByTime(200);
        expect(note).not.toHaveBeenCalled();
        doc.activeElement = frame; // the click focused the iframe
        vi.advanceTimersByTime(60);
        expect(note).toHaveBeenCalledTimes(1);
        vi.advanceTimersByTime(500); // still focused: one click, one note
        expect(note).toHaveBeenCalledTimes(1);
        stop();
    });

    it('with no blur, the host user activation rising while the pointer is over the frame counts', () => {
        const { frame, nav, note, stop } = setup({ userActivation: { isActive: false } });
        frame.dispatchEvent(new Event('mouseenter'));
        nav.userActivation!.isActive = true;
        vi.advanceTimersByTime(60);
        expect(note).toHaveBeenCalledTimes(1);
        stop();
    });

    it('state that was already true when the pointer entered is not a click', () => {
        const { frame, doc, note, stop } = setup({ userActivation: { isActive: true } });
        doc.activeElement = frame;
        frame.dispatchEvent(new Event('mouseenter'));
        vi.advanceTimersByTime(500);
        expect(note).not.toHaveBeenCalled();
        stop();
    });

    it('nothing is noted while the pointer is outside the frame, even if focus or activation change', () => {
        const { frame, doc, nav, note, stop } = setup({ userActivation: { isActive: false } });
        frame.dispatchEvent(new Event('mouseenter'));
        frame.dispatchEvent(new Event('mouseleave'));
        doc.activeElement = frame;
        nav.userActivation!.isActive = true;
        vi.advanceTimersByTime(500);
        expect(note).not.toHaveBeenCalled();
        stop();
    });

    it('an untrusted (script-made) pointerdown on the frame element is ignored', () => {
        const { frame, note, stop } = setup();
        frame.dispatchEvent(new Event('pointerdown', { bubbles: true }));
        expect(note).not.toHaveBeenCalled();
        stop();
    });

    it('stop() removes the listeners and the poll', () => {
        const { frame, doc, note, stop } = setup();
        frame.dispatchEvent(new Event('mouseenter'));
        stop();
        doc.activeElement = frame;
        vi.advanceTimersByTime(500);
        window.dispatchEvent(new Event('blur'));
        expect(note).not.toHaveBeenCalled();
        expect(vi.getTimerCount()).toBe(0);
    });

    it('a press the main process saw on the frame counts even when the frame already had focus (second click)', () => {
        const frame = document.createElement('iframe');
        document.body.appendChild(frame);
        let fire: ((p: { x: number; y: number }) => void) | null = null;
        let unsubbed = false;
        let hit: Element | null = frame;
        const note = vi.fn();
        const stop = watchActivation({
            frame, doc: { activeElement: frame, elementFromPoint: () => hit }, nav: { userActivation: { isActive: true } }, note, now: () => 99,
            pointerDown: (cb) => { fire = cb; return () => { unsubbed = true; }; },
        });
        fire!({ x: 5, y: 5 });
        fire!({ x: 5, y: 5 });
        expect(note).toHaveBeenCalledTimes(2);
        hit = document.body; // something else (a host dialog) is on top of the frame there
        fire!({ x: 5, y: 5 });
        expect(note).toHaveBeenCalledTimes(2);
        stop();
        expect(unsubbed).toBe(true);
    });

    it('Enter or Space counts while the frame holds the keyboard, and not while the keyboard is somewhere else', () => {
        const frame = document.createElement('iframe');
        document.body.appendChild(frame);
        let press: (() => void) | null = null; let unsubbed = false;
        const doc: { activeElement: Element | null } = { activeElement: frame };
        const note = vi.fn();
        const stop = watchActivation({ frame, doc, nav: { userActivation: { isActive: true } }, note, now: () => 99, pressKey: (cb) => { press = cb; return () => { unsubbed = true; }; } });
        press!(); expect(note).toHaveBeenCalledTimes(1);
        doc.activeElement = document.body; press!(); expect(note).toHaveBeenCalledTimes(1);
        stop(); expect(unsubbed).toBe(true);
    });
});

describe('watchActivation: what the host saw beats what an app can bring about (contract §4.6)', () => {
    function host(active = true) {
        const frame = document.createElement('iframe');
        document.body.appendChild(frame);
        const own = new Map<string, (e: Event) => void>();
        let t = 100_000, focused = true;
        let press: (() => void) | null = null, frameKey: (() => void) | null = null, pointer: ((p: { x: number; y: number }) => void) | null = null;
        const doc = {
            activeElement: (active ? frame : document.body) as Element | null,
            elementFromPoint: () => frame as Element, hasFocus: () => focused,
            addEventListener: (type: string, fn: (e: Event) => void) => { own.set(type, fn); },
            removeEventListener: (type: string) => { own.delete(type); },
        };
        const note = vi.fn();
        const stop = watchActivation({
            frame, doc, note, now: () => t,
            pressKey: (cb) => { press = cb; return () => {}; }, frameKey: (cb) => { frameKey = cb; return () => {}; },
            pointerDown: (cb) => { pointer = cb; return () => {}; },
        });
        const blur = () => window.dispatchEvent(new Event('blur'));
        return {
            frame, doc, note, stop, blur, own,
            later: (ms: number) => { t += ms; },
            press: () => press!(), frameKey: () => frameKey!(), pointer: () => pointer!({ x: 1, y: 1 }),
            ownKey: (key: string) => own.get('keydown')!({ isTrusted: true, key } as unknown as Event),
            ownPress: (target: unknown) => own.get('pointerdown')!({ isTrusted: true, target } as unknown as Event),
            windowLosesFocus: () => { focused = false; },
        };
    }

    it('after a key went to an app, the keyboard moving into the frame is not a click (typing cannot become one)', () => {
        const h = host();
        h.frameKey(); h.blur(); h.later(5999); h.blur();
        expect(h.note).not.toHaveBeenCalled();
        h.later(2); h.blur();
        expect(h.note).toHaveBeenCalledTimes(1);
        h.stop();
    });

    it('one counted press is one click: the focus signals stay quiet after it', () => {
        const h = host();
        h.pointer(); h.blur(); h.press();
        expect(h.note).toHaveBeenCalledTimes(2); // the mouse press and the key press, not the blur
        h.stop();
    });

    it('focus that follows Cipherline’s own key or press is not a click (Tab into an app, a dialog closing)', () => {
        const h = host();
        h.ownKey('Tab'); h.blur();
        h.later(1000); h.ownPress(document.body); h.blur();
        expect(h.note).not.toHaveBeenCalled();
        h.later(1000); h.ownPress(h.frame); h.blur(); // a press on the frame element itself does not silence it
        expect(h.note).toHaveBeenCalledTimes(1);
        h.stop();
    });

    it('Enter that this document saw itself is not the app’s (Next cannot tell which web view a key went to)', () => {
        const h = host();
        h.ownKey('Enter'); h.press();
        expect(h.note).not.toHaveBeenCalled();
        h.later(600); h.press();
        expect(h.note).toHaveBeenCalledTimes(1);
        h.stop();
    });

    it('a key this document saw, with the keyboard elsewhere, does not silence the fallback (Next reports every key)', () => {
        const h = host(false);
        h.ownKey('a'); h.frameKey(); h.later(600);
        h.doc.activeElement = h.frame; h.blur(); // a tap on the app
        expect(h.note).toHaveBeenCalledTimes(1);
        h.stop();
    });

    it('Alt+Tab away from a focused app is not a click', () => {
        const h = host();
        h.windowLosesFocus(); h.blur();
        expect(h.note).not.toHaveBeenCalled();
        h.stop();
    });

    it('stop() removes its listeners on the document', () => {
        const h = host();
        h.stop();
        expect(h.own.size).toBe(0);
    });
});
