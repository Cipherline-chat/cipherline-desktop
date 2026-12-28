/**
 * Where an open app sits in the server view (owner 2026-12-12). Pure, so Dashboard, the harness and the tests read the
 * same answer.
 *
 * The app's manifest declares one of three shapes (`Miniapps.AppShape`):
 *   text   the app fills the chat pane (Board Night)
 *   full   the app fills everything right of the channel list: the chat pane AND the right-hand panel
 *   panel  the app fills the right-hand panel; the chat pane keeps showing channels
 *
 * The app stays open while the member clicks around. With a text or full app open, a single click on a channel opens
 * that channel's chat in the right-hand panel beside the app (the "companion" chat); the full app gives up the panel
 * for it. A live or ringing call keeps the right panel for the call when nothing else is asked of it, as the
 * collapsible panel does (utils/rightPanelMode).
 */
import { Miniapps } from '@cipherline/shared';
import type { Layout } from './contract';

/** Same values as `Miniapps.AppShape` in @cipherline/shared (manifest `shape`). */
export type AppShape = 'text' | 'full' | 'panel';

export interface StagePlacement {
    /** What the chat pane (pane 3) shows. */
    pane3: 'app' | 'chat';
    /** What the right-hand panel (pane 4) shows: the server's own panel (members, calls), the app, the companion
     *  chat, or nothing at all (the panel is collapsed and the chat pane runs to the window edge). */
    pane4: 'members' | 'app' | 'chat' | 'none';
}

export function stagePlacement(p: { shape: AppShape; companion: boolean; callNeedsPanel: boolean }): StagePlacement {
    if (p.shape === 'panel') return { pane3: 'chat', pane4: 'app' };
    if (p.companion) return { pane3: 'app', pane4: 'chat' };
    if (p.shape === 'full') return { pane3: 'app', pane4: p.callNeedsPanel ? 'members' : 'none' };
    return { pane3: 'app', pane4: 'members' };
}

/** Whether an open app hides the chat of `serverId`'s open channel: it fills the chat pane and that chat is not beside
 *  it, or an app is in full screen. The channel list (dot, highlight) and the unread counting read the same answer: a
 *  covered chat is not being read. An app in the small window (`floating`) covers nothing, not even in full screen: what
 *  the member chose comes back with the app. */
export function chatCovered(s: { stage: { serverId: string; shape: AppShape | null; installId?: string } | null; companion: boolean; fullscreen?: string | null; floating?: boolean }, serverId: string): boolean {
    // In full screen the chat beside the app is drawn next to it (contract §2.1): then it is in sight.
    if (s.fullscreen && !(s.floating && s.fullscreen === s.stage?.installId)) return !(s.companion && s.fullscreen === s.stage?.installId && s.stage.serverId === serverId);
    return !s.floating && !!s.stage && s.stage.serverId === serverId && s.stage.shape !== 'panel' && !s.companion;
}

/** The manifest's shape, else `panel` for an app whose first layout is the side panel, else `text`. Mirrors
 *  `Miniapps.manifestShape` in @cipherline/shared; kept here so a renderer running on an older shared build still
 *  draws apps (the type is all this file takes from there). */
export function appShapeOf(m: { layouts?: readonly string[]; shape?: unknown } | null | undefined): AppShape {
    if (m?.shape === 'text' || m?.shape === 'full' || m?.shape === 'panel') return m.shape;
    return m?.layouts?.[0] === 'right_panel' ? 'panel' : 'text';
}

/** The layouts the member may switch between: both only when the app's manifest lists both. */
export function switchableLayouts(m: { layouts?: readonly string[] } | null | undefined): Array<'center' | 'right_panel'> {
    return m?.layouts?.includes('center') && m.layouts.includes('right_panel') ? ['center', 'right_panel'] : ['center'];
}

/** The shape to draw: the manifest's, unless the app offers both and the member chose one. */
export function appShapeChosen(m: { layouts?: readonly string[]; shape?: unknown } | null | undefined, saved: string | undefined): AppShape {
    const own = appShapeOf(m);
    if (switchableLayouts(m).length < 2) return own;
    if (saved === 'right_panel') return 'panel';
    return saved === 'center' && own === 'panel' ? 'text' : own;
}

/** The layout the app is told it is in (contract §7 `context.layout`). */
export function shapeLayout(shape: AppShape): Exclude<Layout, 'call_stage'> {
    return shape === 'panel' ? 'right_panel' : 'center';
}

/** The narrowest the right-hand panel may be while it holds a chat beside an app: a composer and a message line need
 *  more room than the member list does. */
export const COMPANION_MIN_PX = 360;

/** Where an app's video goes: shared with the developer kit's preview (packages/shared/miniapps/medialayout.ts). */
export const { cinemaLayout, mediaPlaces, appBox, PLACE_MAX_RADIUS } = Miniapps;
export type Box = Miniapps.MediaBox;
