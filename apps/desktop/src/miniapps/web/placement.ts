/**
 * Where the page goes, and when it has to get out of the way. The page is a native view that paints over everything in the
 * window, so before something of ours opens above it (a dialog, a menu, a call tile, a toast) it is swapped for a still
 * picture of itself. "Something is above it" is read from the document itself, so no dialog has to know about the web slot.
 */
import type { WebRect } from './policy';

export const PAGE_RADIUS = 10;
const MOBILE_W = 430, MOBILE_H = 932;

/** The page inside its area: all of it, or a phone-sized column in the middle. Whole pixels, so text stays sharp. */
export function pageRect(a: { left: number; top: number; width: number; height: number }, mobile: boolean, radius: number): WebRect | null {
    if (a.width < 2 || a.height < 2) return null;
    const w = mobile ? Math.min(MOBILE_W, a.width) : a.width;
    const h = mobile && a.width > MOBILE_W + 80 ? Math.min(MOBILE_H, a.height) : a.height;
    const x = Math.round(a.left + (a.width - w) / 2), y = Math.round(a.top + (a.height - h) / 2);
    return { x, y, width: Math.round(w), height: Math.round(h), radius };
}

/** Is anything that is not ours on top of this rectangle? `at` is `document.elementFromPoint`. */
export function covered(r: WebRect, step: number, at: (x: number, y: number) => Element | null, own: (e: Element) => boolean): boolean {
    const nx = Math.max(1, Math.ceil(r.width / step)), ny = Math.max(1, Math.ceil(r.height / step));
    for (let j = 0; j <= ny; j++) for (let i = 0; i <= nx; i++) {
        const e = at(Math.min(r.x + r.width - 1, r.x + 1 + (i * (r.width - 2)) / nx), Math.min(r.y + r.height - 1, r.y + 1 + (j * (r.height - 2)) / ny));
        if (e && !own(e)) return true;
    }
    return false;
}

/**
 * What may lie under a point of the page without covering it: the page's own rectangle and the box around it. The box counts
 * because the rectangle has round corners: a point right in a corner hits the box, and must not hide the page.
 */
export function ours(page: Element): (e: Element) => boolean {
    const box = page.closest('.cl-web') ?? page;
    return (e) => box.contains(e) || e === page.ownerDocument.documentElement;
}

/**
 * A tooltip takes no pointer, so reading the document at a point never finds it: its own rectangle is looked at.
 */
export function tooltipOver(r: WebRect, tips: Iterable<Element>): boolean {
    for (const tip of tips) {
        const b = tip.getBoundingClientRect();
        if (b.width > 0 && b.height > 0 && b.left < r.x + r.width && r.x < b.right && b.top < r.y + r.height && r.y < b.bottom) return true;
    }
    return false;
}

/** What is left of a page beside a window of ours is at least this, or cutting it is no use. */
const CUT_MIN_W = 280, CUT_MIN_H = 160, CUT_GAP = 8;

/**
 * The small floating window over a page: the page ends beside it (above, below or to one side, whichever leaves the
 * most), so both stay on screen and the page goes on running. Untouched when they do not meet, or when nothing usable
 * would be left (then the still picture stands in, as for a dialog).
 */
export function cutAround(r: WebRect, w: { left: number; top: number; right: number; bottom: number }): WebRect {
    const right = r.x + r.width, bottom = r.y + r.height;
    if (w.right <= r.x || w.left >= right || w.bottom <= r.y || w.top >= bottom) return r;
    const left = Math.floor(w.left - CUT_GAP), top = Math.floor(w.top - CUT_GAP);
    const from = Math.ceil(w.right + CUT_GAP), under = Math.ceil(w.bottom + CUT_GAP);
    const rest = [
        { ...r, width: left - r.x }, { ...r, x: from, width: right - from },
        { ...r, height: top - r.y }, { ...r, y: under, height: bottom - under },
    ].filter((c) => c.width >= CUT_MIN_W && c.height >= CUT_MIN_H);
    return rest.sort((a, b) => b.width * b.height - a.width * a.height)[0] ?? r;
}
