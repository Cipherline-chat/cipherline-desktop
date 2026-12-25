/**
 * Geometry of the docked call controls (ControlBar / JoiningControlBar's `.cl-console-inner`, the "Call strip"
 * block in index.css) as plain arithmetic, so "every control fits at every panel and list width" is testable without a
 * browser. The CSS is the source of truth for what paints; this mirrors it, and callConsoleFit.test.ts pins the
 * two together (and to Dashboard's RIGHT_PANEL_MIN_PX).
 *
 * A 5-column grid in two rows (owner, 2026-12-12), flat in the panel it sits in and smaller since 2026-12-24:
 *   row 1: the ping readout and the noise switch (columns 1-3) and Leave with its label (right-aligned in columns 4-5);
 *   row 2: mic, deafen, camera, share, fullscreen, one equal cell each.
 * A live share swaps the share cell for stop + chevron and that column becomes 1.56 cells wide.
 * (The fullscreen stage sizes the same two rows itself: utils/fullscreenCallLayout.ts.)
 */

/** Below this console width the strip uses its tighter gap (CSS: `@container (max-width: 251.98px)`). */
export const NARROW_TIER_BELOW_PX = 252;
/** Below this one, only reached under a narrow channel list, Leave is its icon and the gap is smallest (CSS: `@container (max-width: 211.98px)`). */
export const TINY_TIER_BELOW_PX = 212;
export const LEAVE_ICON_PX = 34;
/** Smallest control width the dock may render: the minimum hit target. */
export const MIN_CONTROL_PX = 28;
/** Control heights (CSS --cs): 34px, 38px from a 380px console (`@container (min-width: 380px)`). */
export const CONTROL_HEIGHT_PX = 34;
export const CONTROL_HEIGHT_ROOMY_PX = 38;
/** The status row (CSS --sh), the strip's own padding + top line, and with them the strip's height at the base tier. */
export const STATUS_ROW_PX = 28;
export const STRIP_PAD_X_PX = 16;
export const STRIP_PAD_Y_PX = 16;
export const stripHeight = (consoleW: number) => STRIP_PAD_Y_PX + STATUS_ROW_PX + dockGeometry(consoleW, false).cg + dockGeometry(consoleW, false).height;
export const ROOMY_FROM_PX = 380;
/** The controls stop growing here (CSS max-width) and centre in a wider strip. */
export const DOCK_MAX_PX = 460;
/** The top row's two items at their widest, measured in the window-sizes harness (scene=dmcall):
 *  the ping readout with a 3-digit ping and no city ("▂▄▆█ 187ms" + padding), and Leave with its label. */
export const PING_READOUT_MAX_PX = 62;
export const LEAVE_PILL_PX = 80;
/** The noise-suppression switch right of the ping (call/NoiseSwitch.tsx, 2026-12-13): icon only below
 *  NS_LABEL_FROM_PX (CSS `@container (max-width: 299.98px)`), else with its widest label ("Strong"), measured
 *  in the harness; NS_GAP_PX is the status row's flex gap. The city shows only from CITY_FROM_PX. */
export const NS_SWITCH_ICON_PX = 26;
export const NS_SWITCH_LABEL_PX = 69;
export const NS_LABEL_FROM_PX = 300;
export const NS_GAP_PX = 6;
export const CITY_FROM_PX = 400;
/** The live share's chevron share of its column (CSS: `.cl-share-chev { flex: 0 0 36% }`), and the 1px seam. */
export const SHARE_CHEVRON_FRACTION = 0.36;

/** Horizontal space around the console: the 1px border of the panel or list column, and the strip's own padding (`.cl-calldock`). */
export const consoleWidthForPanel = (panelPx: number) => panelPx - 1 - STRIP_PAD_X_PX;
export const consoleWidthForList = consoleWidthForPanel;

export interface DockGeometry {
    tier: 'base' | 'narrow' | 'tiny';
    /** gap between cells and rows */
    cg: number;
    /** the dock's own width */
    dockW: number;
    /** width of one plain control cell */
    cell: number;
    /** control height */
    height: number;
    /** live share: the stop face's width (0 when no share is live) */
    shareStop: number;
    /** room left in the top row once the ping readout, the noise switch and Leave are placed (negative = they collide) */
    statusSlack: number;
}

/** `consoleW` is the `.cl-console` container's inline size. */
export function dockGeometry(consoleW: number, liveShare: boolean): DockGeometry {
    const narrow = consoleW < NARROW_TIER_BELOW_PX;
    const tiny = consoleW < TINY_TIER_BELOW_PX;
    const cg = tiny ? 4 : narrow ? 5 : 6;
    const dockW = Math.min(consoleW, DOCK_MAX_PX);
    const units = liveShare ? 5.56 : 5;
    const cell = (dockW - 4 * cg) / units;
    const shareCol = liveShare ? 1.56 * cell : 0;
    const shareStop = liveShare ? shareCol - 1 - SHARE_CHEVRON_FRACTION * shareCol : 0;
    const height = consoleW >= ROOMY_FROM_PX ? CONTROL_HEIGHT_ROOMY_PX : CONTROL_HEIGHT_PX;
    const ns = consoleW >= NS_LABEL_FROM_PX ? NS_SWITCH_LABEL_PX : NS_SWITCH_ICON_PX;
    const statusSlack = dockW - PING_READOUT_MAX_PX - NS_GAP_PX - ns - (tiny ? LEAVE_ICON_PX : LEAVE_PILL_PX) - cg;
    return { tier: tiny ? 'tiny' : narrow ? 'narrow' : 'base', cg, dockW, cell, height, shareStop, statusSlack };
}
