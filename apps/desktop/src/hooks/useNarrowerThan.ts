import { useLayoutEffect, useState, type RefObject } from 'react';

/** Whether an element is narrower than `px` right now. Renders only when the answer changes, not on every step of a drag. */
export function useNarrowerThan(ref: RefObject<HTMLElement | null>, px: number): boolean {
    const [narrow, setNarrow] = useState(false);
    useLayoutEffect(() => {
        const el = ref.current;
        if (!el || typeof ResizeObserver === 'undefined') return;
        const look = () => { const w = el.clientWidth; if (w > 0) setNarrow(w < px); };
        look();
        const ro = new ResizeObserver(look);
        ro.observe(el);
        return () => ro.disconnect();
    }, [ref, px]);
    return narrow;
}
