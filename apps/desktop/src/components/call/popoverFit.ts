/** Gap kept between a call-participant menu and the window edge, px. */
export const POPOVER_VIEWPORT_MARGIN = 16;

/**
 * Where a menu of `height` px whose top edge is `top` must sit so it ends inside a window of `viewportHeight`
 * px. Moves it up only as far as needed, never above the margin (a menu taller than the window starts at the
 * margin and scrolls: see PopoverMenu's max-height). Pure.
 */
export function popoverFitTop(top: number, height: number, viewportHeight: number, margin = POPOVER_VIEWPORT_MARGIN): number {
    if (!(height > 0)) return top;
    const bottomLimit = viewportHeight - margin;
    if (top + height <= bottomLimit) return top;
    return Math.max(margin, bottomLimit - height);
}
