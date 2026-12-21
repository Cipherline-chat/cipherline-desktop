import { useEffect, useState, type RefObject } from 'react';

/**
 * True while `ref`'s element is within `margin` (vertical, px) of the viewport,
 * false once it is scrolled further away. Unlike `useNearViewport` it goes back
 * to false, so a caller can stop work for media nobody can see.
 *
 * One shared IntersectionObserver per margin serves every element (a GIF-heavy
 * channel mounts dozens), so watching costs one observer, not one per tile.
 * Without IntersectionObserver (tests, old runtimes) it is true at once, so
 * nothing ever stays frozen.
 *
 * Why it exists (speed audit 2026-12-18 #8): a <video> started with `play()`
 * keeps decoding while off screen (Chromium only pauses off-screen `autoplay`
 * videos), so every GIF-like video loop in the scrollback kept costing CPU.
 */
type Entry = { set: (v: boolean) => void };
const observers = new Map<number, { io: IntersectionObserver; subs: Map<Element, Entry> }>();

function shared(margin: number) {
    let o = observers.get(margin);
    if (!o) {
        const subs = new Map<Element, Entry>();
        const io = new IntersectionObserver((entries) => {
            for (const e of entries) subs.get(e.target)?.set(e.isIntersecting);
        }, { rootMargin: `${margin}px 0px` });
        o = { io, subs };
        observers.set(margin, o);
    }
    return o;
}

export function useInViewport(ref: RefObject<Element | null>, margin = 200): boolean {
    const [inView, setInView] = useState(true);
    useEffect(() => {
        const el = ref.current;
        if (!el || typeof IntersectionObserver === 'undefined') return;
        const o = shared(margin);
        o.subs.set(el, { set: setInView });
        o.io.observe(el);
        return () => {
            o.subs.delete(el);
            o.io.unobserve(el);
            if (o.subs.size === 0) { o.io.disconnect(); observers.delete(margin); }
        };
    }, [ref, margin]);
    return inView;
}
