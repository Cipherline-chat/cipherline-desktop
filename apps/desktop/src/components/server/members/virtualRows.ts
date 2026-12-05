import { useCallback, useEffect, useLayoutEffect, useState } from 'react';

/**
 * Fixed-height row windowing for long lists (a server with thousands of members). Only the rows in view, plus a
 * little overscan, are mounted; the list keeps its full scroll height with a spacer, so the scrollbar and the
 * keyboard work as if every row were there. No dependency: rows here are one fixed height, which is all this needs.
 */
export interface RowWindow { start: number; end: number; padTop: number; padBottom: number }

/** Rows [start, end) to mount for a viewport, clamped to the list. */
export function visibleRange(scrollTop: number, viewport: number, rowHeight: number, count: number, overscan = 6): RowWindow {
    if (count <= 0 || rowHeight <= 0) return { start: 0, end: 0, padTop: 0, padBottom: 0 };
    const first = Math.floor(Math.max(0, scrollTop) / rowHeight);
    const shown = Math.ceil(Math.max(0, viewport) / rowHeight) + 1;
    const start = Math.max(0, Math.min(count - 1, first - overscan));
    const end = Math.min(count, first + shown + overscan);
    return { start, end, padTop: start * rowHeight, padBottom: (count - end) * rowHeight };
}

/** The scrollTop that brings row `index` fully into view (unchanged if it already is). */
export function scrollTopFor(index: number, rowHeight: number, scrollTop: number, viewport: number, headOffset = 0): number {
    const top = index * rowHeight + headOffset;
    const bottom = top + rowHeight;
    if (top < scrollTop + headOffset) return Math.max(0, top - headOffset);
    if (bottom > scrollTop + viewport) return bottom - viewport;
    return scrollTop;
}

export function useVirtualRows(el: HTMLElement | null, count: number, rowHeight: number, overscan = 6): RowWindow & { viewport: number } {
    const [box, setBox] = useState({ top: 0, h: 0 });
    const read = useCallback(() => {
        if (!el) return;
        setBox(prev => (prev.top === el.scrollTop && prev.h === el.clientHeight ? prev : { top: el.scrollTop, h: el.clientHeight }));
    }, [el]);
    useLayoutEffect(read, [read, count]);
    useEffect(() => {
        if (!el) return;
        el.addEventListener('scroll', read, { passive: true });
        const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(read) : null;
        ro?.observe(el);
        return () => { el.removeEventListener('scroll', read); ro?.disconnect(); };
    }, [el, read]);
    return { ...visibleRange(box.top, box.h, rowHeight, count, overscan), viewport: box.h };
}
