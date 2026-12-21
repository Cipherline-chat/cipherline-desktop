// @vitest-environment jsdom
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { whenNearViewport } from './nearViewport';

type Rec = { target: Element; isIntersecting: boolean };
let made: FakeIO[] = [];
class FakeIO {
    cb: (r: Rec[]) => void; opts: { rootMargin?: string }; watched = new Set<Element>(); disconnected = false;
    constructor(cb: (r: Rec[]) => void, opts: { rootMargin?: string }) { this.cb = cb; this.opts = opts; made.push(this); }
    observe(el: Element) { this.watched.add(el); }
    unobserve(el: Element) { this.watched.delete(el); }
    disconnect() { this.disconnected = true; this.watched.clear(); }
    fire(el: Element, yes = true) { this.cb([{ target: el, isIntersecting: yes }]); }
}

describe('whenNearViewport', () => {
    beforeEach(() => { made = []; vi.stubGlobal('IntersectionObserver', FakeIO); });
    afterEach(() => { vi.unstubAllGlobals(); });

    it('shares ONE observer per margin and fires each element once', () => {
        const a = document.createElement('div'); const b = document.createElement('div');
        const fa = vi.fn(); const fb = vi.fn();
        whenNearViewport(a, '10px', fa); whenNearViewport(b, '10px', fb);
        expect(made).toHaveLength(1);
        expect(made[0].opts.rootMargin).toBe('10px');
        made[0].fire(a, false); expect(fa).not.toHaveBeenCalled();
        made[0].fire(a); made[0].fire(a);
        expect(fa).toHaveBeenCalledTimes(1); expect(fb).not.toHaveBeenCalled();
        expect(made[0].watched.has(a)).toBe(false);
        made[0].fire(b);
        expect(fb).toHaveBeenCalledTimes(1);
        // Nobody left waiting: the observer is gone, and the next wait builds a new one.
        expect(made[0].disconnected).toBe(true);
        whenNearViewport(a, '10px', fa); expect(made).toHaveLength(2);
    });

    it('a different margin gets its own observer', () => {
        whenNearViewport(document.createElement('i'), '1px', () => {});
        whenNearViewport(document.createElement('i'), '2px', () => {});
        expect(made).toHaveLength(2);
    });

    it('cancel stops the call; two waits on one element cancel independently', () => {
        const el = document.createElement('div'); const f1 = vi.fn(); const f2 = vi.fn();
        const c1 = whenNearViewport(el, '5px', f1); whenNearViewport(el, '5px', f2);
        c1();
        expect(made[0].watched.has(el)).toBe(true);
        made[0].fire(el);
        expect(f1).not.toHaveBeenCalled(); expect(f2).toHaveBeenCalledTimes(1);
    });

    it('cancelling the last wait drops the observer', () => {
        const c = whenNearViewport(document.createElement('div'), '7px', () => {});
        c();
        expect(made[0].disconnected).toBe(true);
    });

    it('without IntersectionObserver it answers at once', () => {
        vi.stubGlobal('IntersectionObserver', undefined);
        const f = vi.fn();
        whenNearViewport(document.createElement('div'), '1px', f);
        expect(f).toHaveBeenCalledTimes(1);
    });
});
