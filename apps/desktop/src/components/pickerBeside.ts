/**
 * Which side of its button a picker goes when there is room neither above nor below: the side where it stays inside what
 * the button belongs to (an app's frame, a settings dialog), before the side that only stays on the screen.
 */
export function besideSide(
    anchor: { left: number; right: number }, width: number, windowWidth: number, margin: number, keepIn?: { left: number; right: number },
): 'before' | 'after' | null {
    const need = width + margin;
    const fits = (left: number, right: number): 'before' | 'after' | null =>
        anchor.left - need >= left ? 'before' : anchor.right + need <= right ? 'after' : null;
    return (keepIn ? fits(keepIn.left, keepIn.right) : null) ?? fits(margin, windowWidth - margin);
}

/** The CSS `right` of a picker above or below its button, moved so that it stays inside what the button belongs to, when it fits there. */
export function rightInside(right: number, width: number, windowWidth: number, keepIn?: { left: number; right: number }): number {
    if (!keepIn || keepIn.right - keepIn.left < width) return right;
    return Math.min(Math.max(right, windowWidth - keepIn.right), windowWidth - keepIn.left - width);
}
