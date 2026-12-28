/**
 * Where a server's calls are drawn (owner, 2026-12-26: "back to the way it was, on the right-hand sidebar").
 *
 * In the right panel: the huddle cards, the voice rooms, the people in them and the call's video, with the controls (mute,
 * share, leave) along the panel's bottom edge. A call that runs or rings opens the panel in full and keeps it open, so the
 * controls have exactly one place. With the panel collapsed (a strip, or hidden) and no call, the calls are the Calls block
 * that closes the channel list. Never in both, and never as rows between the text channels: that was the 0.2.7 design
 * (2026-12-24), which this replaces. How calls stored between text channels are split off: components/server/callsSplit.ts.
 */
import type { RightPanelMode } from './rightPanelMode';

export interface CallPlacementInput {
    /** What the right panel is drawn as (rightPanelMode.effectiveRightPanelMode). */
    panel: RightPanelMode;
    /** A server's channel is open, so the panel shows that server. */
    hasActiveChannel: boolean;
    /** Something else has the whole panel: an app that is a panel. */
    panelTaken: boolean;
    activeTab: string;
}

export interface CallPlacement {
    /** The one place that lists the open server's calls. */
    calls: 'panel' | 'list';
    /** "Happening now" at the top of the channel list. An expanded panel already lists the calls (owner, 2026-12-17). */
    happeningNow: boolean;
}

/** A running call, and one that rings, is shown in the panel: it must be open. */
export const callNeedsPanel = (o: { active: boolean; ringing: boolean }): boolean => o.active || o.ringing;

export function callPlacement(o: CallPlacementInput): CallPlacement {
    const open = o.panel === 'full' && !o.panelTaken;
    // Friends, Home and Discover draw a panel of their own.
    const servers = o.activeTab !== 'friends' && o.activeTab !== 'home' && o.activeTab !== 'discover';
    return { calls: open && o.hasActiveChannel && servers ? 'panel' : 'list', happeningNow: !open };
}

/**
 * Where the running call's VIDEO is drawn: one place at a time (owner, 2026-12-26: "pop out calls"). The people and the
 * controls stay in the panel in all three; `window` is the call's own window (components/call/popout/).
 */
export type CallVideoPlace = 'panel' | 'fullscreen' | 'window';
export const callVideoPlace = (o: { inOwnWindow: boolean; fullscreen: boolean }): CallVideoPlace =>
    o.inOwnWindow ? 'window' : o.fullscreen ? 'fullscreen' : 'panel';

/** An app in full screen covers the panel: the video of whoever talks floats over it (components/call/pip/). Not when the
 *  panel stands beside that app (its chat is open there): the videos are in sight already. */
export const callVideoFloats = (o: { inOwnWindow: boolean; fullscreen: boolean; appFullscreen: boolean; panelBeside: boolean }): boolean =>
    o.appFullscreen && !o.panelBeside && callVideoPlace(o) === 'panel';
