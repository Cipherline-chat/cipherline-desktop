/**
 * Geometry of the docked call controls (ControlBar / JoiningControlBar's `.cl-console-inner`, the "Call dock"
 * block in index.css) as plain arithmetic, so "every control fits at every panel width" is testable without a
 * browser. The CSS is the source of truth for what paints; this mirrors it, and callConsoleFit.test.ts pins the
 * two together (and to Dashboard's RIGHT_PANEL_MIN_PX).
 *
 * The dock (owner, 2026-12-12) is a 5-column grid in two rows:
 *   row 1: the ping readout and the noise switch (columns 1-3) and Leave with its label (right-aligned in columns 4-5);
 *   row 2: mic, deafen, camera, share, fullscreen, one equal cell each.
 * A live share swaps the share cell for stop + chevron and that column becomes 1.56 cells wide.
 * (Before 2026-12-12 this modelled the one-row glass capsule; that capsule now only exists on the
 * fullscreen stage, sized by utils/fullscreenCallLayout.ts.)
 */

/** Below this console width the dock uses its tighter gap / padding (CSS: `@container (max-width: 251.98px)`). */
export const NARROW_TIER_BELOW_PX = 252;
/** Smallest control width the dock may render: the minimum hit target. */
export const MIN_CONTROL_PX = 28;
/** Control heights (CSS --cs): 46px, 52px from a 380px console (`@container (min-width: 380px)`). */
export const CONTROL_HEIGHT_PX = 46;
export const CONTROL_HEIGHT_ROOMY_PX = 52;
export const ROOMY_FROM_PX = 380;
/** The dock stops growing here (CSS max-width) and centres in a wider console. */
export const DOCK_MAX_PX = 460;
/** The top row's two items at their widest, measured in the window-sizes harness (scene=dmcall):
 *  the ping readout with a 3-digit ping and no city ("▂▄▆█ 187ms" + padding), and Leave with its label. */
export const PING_READOUT_MAX_PX = 62;
export const LEAVE_PILL_PX = 92;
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

/** Horizontal space the panel takes before the console: the aside's 1px border, #call-controlbar-root's px-2, ControlBar's px-1. */
export const PANEL_TO_CONSOLE_PX = 1 + 16 + 8;
export const consoleWidthForPanel = (panelPx: number) => panelPx - PANEL_TO_CONSOLE_PX;

export interface DockGeometry {
    tier: 'base' | 'narrow';
    /** gap between cells and rows */
    cg: number;
    /** dock padding */
    cp: number;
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
    const cg = narrow ? 6 : 8;
    const cp = narrow ? 8 : 10;
    const dockW = Math.min(consoleW, DOCK_MAX_PX);
    const inner = dockW - 2 * cp;
    const units = liveShare ? 5.56 : 5;
    const cell = (inner - 4 * cg) / units;
    const shareCol = liveShare ? 1.56 * cell : 0;
    const shareStop = liveShare ? shareCol - 1 - SHARE_CHEVRON_FRACTION * shareCol : 0;
    const height = consoleW >= ROOMY_FROM_PX ? CONTROL_HEIGHT_ROOMY_PX : CONTROL_HEIGHT_PX;
    const ns = consoleW >= NS_LABEL_FROM_PX ? NS_SWITCH_LABEL_PX : NS_SWITCH_ICON_PX;
    const statusSlack = inner - PING_READOUT_MAX_PX - NS_GAP_PX - ns - LEAVE_PILL_PX - cg;
    return { tier: narrow ? 'narrow' : 'base', cg, cp, dockW, cell, height, shareStop, statusSlack };
}

/** The one-row glass capsule the dock replaced, at its pre-2026-12-12 formula: the control diameter it gave. */
export function legacyCapsuleControlPx(consoleW: number): number {
    const cqi = consoleW / 100;
    const base = (84 * cqi - 8) / 6;
    if (consoleW < NARROW_TIER_BELOW_PX) return Math.min(46, Math.max(MIN_CONTROL_PX, Math.min((100 * cqi - 29) / 6, Math.max(31, base))));
    return Math.min(46, Math.max(31, base));
}
