import { describe, it, expect, vi, afterEach } from 'vitest';
import { installIdleMotionGate, isScrolling, onScrollingChange, setScrolling, SCROLL_REST_MS } from './idleMotion';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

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
    const opts: Record<string, unknown> = {};
    const win = {
        document: doc,
        addEventListener: (ev: string, fn: () => void, o?: unknown) => { (listeners[ev] ||= []).push(fn); opts[ev] = o; },
        removeEventListener: (ev: string, fn: () => void) => { listeners[ev] = (listeners[ev] || []).filter(f => f !== fn); },
    } as unknown as Window;
    return { attrs, doc, win, listeners, opts };
}

afterEach(() => { vi.useRealTimers(); });

describe('data-cl-scrolling', () => {
    it('listens in the capture phase and passively (scroll does not bubble)', () => {
        const s = stubs();
        const off = installIdleMotionGate(s.win);
        expect(s.listeners.scroll?.length).toBe(1);
        expect(s.opts.scroll).toMatchObject({ capture: true, passive: true });
        off();
        expect(s.listeners.scroll?.length).toBe(0);
    });

    it('is on while scroll events keep coming and rests SCROLL_REST_MS after the last one', () => {
        vi.useFakeTimers();
        const s = stubs();
        const off = installIdleMotionGate(s.win);
        const seen: boolean[] = [];
        const unsub = onScrollingChange(v => seen.push(v));
        s.listeners.scroll[0]();
        expect(s.attrs['data-cl-scrolling']).toBe('on');
        expect(isScrolling(s.doc)).toBe(true);
        vi.advanceTimersByTime(SCROLL_REST_MS - 20);
        s.listeners.scroll[0]();                    // still moving: the rest clock restarts
        vi.advanceTimersByTime(SCROLL_REST_MS - 20);
        expect(isScrolling(s.doc)).toBe(true);
        vi.advanceTimersByTime(SCROLL_REST_MS);
        expect(isScrolling(s.doc)).toBe(false);
        expect(s.attrs['data-cl-scrolling']).toBeUndefined();
        expect(seen).toEqual([true, false]);        // one notification per edge, not per event
        unsub(); off();
    });

    it('setScrolling does not write the attribute twice for the same state', () => {
        const s = stubs();
        const spy = vi.spyOn(s.doc.documentElement, 'setAttribute');
        setScrolling(true, s.doc); setScrolling(true, s.doc);
        expect(spy).toHaveBeenCalledTimes(1);
        setScrolling(false, s.doc);
    });

    it('keys.css stops the mascot loops while scrolling (a paused one still costs a layout per frame)', () => {
        const css = readFileSync(resolve(__dirname, '../styles/keys.css'), 'utf8');
        const rule = css.split('\n').filter(l => l.includes('data-cl-scrolling'));
        expect(rule.length).toBeGreaterThan(0);
        expect(css).toMatch(/data-cl-scrolling="on"\][^{]*\{[^}]*animation:\s*none/);
    });
});
