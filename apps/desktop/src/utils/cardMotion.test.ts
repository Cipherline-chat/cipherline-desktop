// @vitest-environment jsdom
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { watchCardMotion, CARD_OFF_ATTR } from './cardMotion';

type Cb = (entries: Array<{ target: Element; isIntersecting: boolean }>) => void;
let instances: FakeIO[] = [];
class FakeIO {
    cb: Cb; observed = new Set<Element>(); disconnected = false;
    constructor(cb: Cb) { this.cb = cb; instances.push(this); }
    observe(el: Element) { this.observed.add(el); }
    unobserve(el: Element) { this.observed.delete(el); }
    disconnect() { this.disconnected = true; this.observed.clear(); }
    fire(el: Element, on: boolean) { this.cb([{ target: el, isIntersecting: on }]); }
}

describe('cardMotion', () => {
    const orig = (globalThis as any).IntersectionObserver;
    beforeEach(() => { instances = []; (globalThis as any).IntersectionObserver = FakeIO; });
    afterEach(() => { (globalThis as any).IntersectionObserver = orig; });

    it('marks a card off screen and back, with one shared observer', () => {
        const a = document.createElement('div'); const b = document.createElement('div');
        const stopA = watchCardMotion(a); const stopB = watchCardMotion(b);
        expect(instances).toHaveLength(1);
        const io = instances[0];
        io.fire(a, false);
        expect(a.hasAttribute(CARD_OFF_ATTR)).toBe(true);
        expect(b.hasAttribute(CARD_OFF_ATTR)).toBe(false);
        io.fire(a, true);
        expect(a.hasAttribute(CARD_OFF_ATTR)).toBe(false);
        stopA(); stopB();
    });

    it('a stopped card is left running (attribute cleared) and the last one drops the observer', () => {
        const a = document.createElement('div');
        const stop = watchCardMotion(a);
        const io = instances[0];
        io.fire(a, false);
        stop();
        expect(a.hasAttribute(CARD_OFF_ATTR)).toBe(false);
        expect(io.disconnected).toBe(true);
        // A later card gets a fresh observer.
        const b = document.createElement('div');
        const stopB = watchCardMotion(b);
        expect(instances).toHaveLength(2);
        stopB();
    });

    it('without IntersectionObserver it does nothing (cards keep animating)', () => {
        (globalThis as any).IntersectionObserver = undefined;
        const a = document.createElement('div');
        const stop = watchCardMotion(a);
        expect(a.hasAttribute(CARD_OFF_ATTR)).toBe(false);
        expect(() => stop()).not.toThrow();
        vi.restoreAllMocks();
    });
});
