/**
 * Placement maths for every anchored menu, popover and filter list (`ClMenu`).
 *
 * Rules (docs/design/moderation-ux/SPEC.md 2.2), all of them pure so they are unit-tested:
 *  - opens directly below the trigger with a 6 px gap, LEFT-aligned to it (`align: 'start'`);
 *    triggers in the right half of a row pass `align: 'end'` and the menu's right edge meets the trigger's;
 *  - flips ABOVE when it does not fit below (and above has more room);
 *  - clamps 8 px inside the window on both axes and scrolls internally past `maxHeight`
 *    (min(520, viewport - 16));
 *  - at least as wide as the trigger, at most 340 px (a menu wider than the window shrinks to fit).
 * Coordinates are viewport-relative (`position: fixed`).
 */

export interface AnchorRect { left: number; right: number; top: number; bottom: number }

export interface MenuPlacement {
    left: number;
    /** Set when opening down. */
    top: number;
    /** Set when opening up (distance from the viewport bottom). */
    bottom: number;
    openUp: boolean;
    width: number;
    /** The menu scrolls internally beyond this. */
    maxHeight: number;
}

export interface PlacementOptions {
    align?: 'start' | 'end';
    gap?: number;
    margin?: number;
    maxMenuHeight?: number;
    maxWidth?: number;
    /** Natural width of the menu content; it is raised to the trigger width and capped at maxWidth. */
    contentWidth?: number;
}

export const MENU_GAP = 6;
export const MENU_MARGIN = 8;
export const MENU_MAX_HEIGHT = 520;
export const MENU_MAX_WIDTH = 340;

export function computeMenuPlacement(
    trigger: AnchorRect,
    menuHeight: number,
    viewport: { width: number; height: number },
    opts: PlacementOptions = {},
): MenuPlacement {
    const gap = opts.gap ?? MENU_GAP;
    const margin = opts.margin ?? MENU_MARGIN;
    const cap = Math.min(opts.maxMenuHeight ?? MENU_MAX_HEIGHT, viewport.height - margin * 2);
    const triggerWidth = Math.max(0, trigger.right - trigger.left);
    const widest = Math.min(opts.maxWidth ?? MENU_MAX_WIDTH, viewport.width - margin * 2);
    const width = Math.max(Math.min(triggerWidth, widest), Math.min(opts.contentWidth ?? 0, widest));

    const below = Math.max(0, viewport.height - margin - (trigger.bottom + gap));
    const above = Math.max(0, trigger.top - gap - margin);
    const wanted = Math.min(menuHeight, cap);
    const openUp = wanted > below && above > below;
    const room = openUp ? above : below;
    const maxHeight = Math.floor(Math.min(wanted, room, cap));

    let left = opts.align === 'end' ? trigger.right - width : trigger.left;
    left = Math.max(margin, Math.min(left, viewport.width - margin - width));

    return {
        left: Math.round(left),
        top: Math.round(trigger.bottom + gap),
        bottom: Math.round(viewport.height - trigger.top + gap),
        openUp,
        width: Math.round(width),
        maxHeight,
    };
}
