import { useEffect, useRef, useState } from 'react';
import { ROW_BATCH, scrollParentOf, shouldTrimRows } from '../utils/incrementalRows';

/**
 * Mount a long list in batches: the first `batch` rows now, another `batch`
 * each time the returned sentinel (a spacer sized for the unmounted rows) comes
 * within `marginPx` of the scroll container's visible area. Resets to the
 * first batch whenever `resetKey` changes (a different server), computed during
 * render so a switch never paints one frame with the previous list's budget.
 *
 * A list with `total <= batch` never renders the sentinel and never creates an
 * observer: identical to rendering everything.
 */
export function useIncrementalRows(
    resetKey: string,
    total: number,
    batch: number = ROW_BATCH,
    marginPx = 800,
): { budget: number; hidden: number; sentinelRef: (el: HTMLElement | null) => void } {
    const [state, setState] = useState({ key: resetKey, budget: batch });
    const budget = state.key === resetKey ? state.budget : batch;
    const [node, setNode] = useState<HTMLElement | null>(null);
    // The scroll container outlives the sentinel (which unmounts once everything is mounted), so remember it.
    // Looked up once per sentinel, not on every render: scrollParentOf reads computed styles up the tree, and in a
    // big member panel that forced a style recalc on each of its many renders (~0.5 s over a slow-PC start, 2026-12-19).
    const rootRef = useRef<Element | null>(null);
    const rootFor = useRef<HTMLElement | null>(null);
    if (node && rootFor.current !== node) { rootFor.current = node; rootRef.current = scrollParentOf(node); }
    const hidden = Math.max(0, total - budget);

    useEffect(() => {
        if (!node || hidden === 0 || typeof IntersectionObserver === 'undefined') return;
        // Re-created after every growth: an observer only reports CHANGES, so a
        // sentinel that is still in range after a batch lands would never fire again.
        const io = new IntersectionObserver(entries => {
            if (!entries.some(e => e.isIntersecting)) return;
            setState(s => ({ key: resetKey, budget: (s.key === resetKey ? s.budget : batch) + batch }));
        }, { root: rootRef.current, rootMargin: `${marginPx}px 0px` });
        io.observe(node);
        return () => io.disconnect();
    }, [node, hidden, budget, resetKey, batch, marginPx]);

    // Shrink: back near the top of a grown list, drop the far rows again (they sit below the viewport).
    useEffect(() => {
        const root = rootRef.current;
        if (!root || budget <= batch) return;
        let t: ReturnType<typeof setTimeout> | undefined;
        const onScroll = () => {
            if (t) clearTimeout(t);
            t = setTimeout(() => {
                if (!shouldTrimRows(root.scrollTop, budget, batch)) return;
                setState({ key: resetKey, budget: batch });
            }, 400);
        };
        root.addEventListener('scroll', onScroll, { passive: true });
        return () => { root.removeEventListener('scroll', onScroll); if (t) clearTimeout(t); };
    }, [node, hidden, budget, batch, resetKey]);

    return { budget, hidden, sentinelRef: setNode };
}
