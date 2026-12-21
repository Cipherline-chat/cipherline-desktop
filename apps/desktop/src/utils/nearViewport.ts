/**
 * "Tell me once this element comes within `margin` of the viewport", for many elements at once.
 *
 * Avatars and invite cards each used to build their OWN IntersectionObserver: a history page mounts 20 rows, and
 * every observer is created, given its own intersection pass on every frame until it fires, and torn down again.
 * One observer per margin serves them all (the same viewport root, the same margin, so the same answers), and an
 * element leaves it as soon as its answer is in.
 */
type Done = () => void;

const observers = new Map<string, { io: IntersectionObserver; waiting: Map<Element, Set<Done>> }>();

/** Calls `onNear` once, the first time `el` is within `margin` (a CSS rootMargin) of the viewport. Returns the cancel function. */
export function whenNearViewport(el: Element, margin: string, onNear: Done): () => void {
    if (typeof IntersectionObserver === 'undefined') { onNear(); return () => {}; }
    let entry = observers.get(margin);
    if (!entry) {
        const waiting = new Map<Element, Set<Done>>();
        const io = new IntersectionObserver((records) => {
            for (const r of records) {
                if (!r.isIntersecting) continue;
                const cbs = waiting.get(r.target);
                if (!cbs) continue;
                waiting.delete(r.target);
                io.unobserve(r.target);
                cbs.forEach(cb => cb());
            }
            if (waiting.size === 0) drop(margin);
        }, { rootMargin: margin });
        entry = { io, waiting };
        observers.set(margin, entry);
    }
    const { io, waiting } = entry;
    // A fresh function per call, so two waits on one element cancel independently.
    const cb: Done = () => onNear();
    const set = waiting.get(el);
    if (set) set.add(cb);
    else { waiting.set(el, new Set([cb])); io.observe(el); }
    return () => {
        const cur = observers.get(margin);
        const cbs = waiting.get(el);
        if (!cur || cur.io !== io || !cbs || !cbs.delete(cb)) return;
        if (cbs.size > 0) return;
        waiting.delete(el);
        io.unobserve(el);
        if (waiting.size === 0) drop(margin);
    };
}

function drop(margin: string): void {
    const cur = observers.get(margin);
    if (!cur || cur.waiting.size > 0) return;
    cur.io.disconnect();
    observers.delete(margin);
}
