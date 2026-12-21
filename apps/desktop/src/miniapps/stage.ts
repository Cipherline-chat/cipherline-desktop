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

/** The manifest's shape, else `panel` for an app whose first layout is the side panel, else `text`. Mirrors
 *  `Miniapps.manifestShape` in @cipherline/shared; kept here so a renderer running on an older shared build still
 *  draws apps (the type is all this file takes from there). */
export function appShapeOf(m: { layouts?: readonly string[]; shape?: unknown } | null | undefined): AppShape {
    if (m?.shape === 'text' || m?.shape === 'full' || m?.shape === 'panel') return m.shape;
    return m?.layouts?.[0] === 'right_panel' ? 'panel' : 'text';
}

/** The layout the app is told it is in (contract §7 `context.layout`). */
export function shapeLayout(shape: AppShape): Exclude<Layout, 'call_stage'> {
    return shape === 'panel' ? 'right_panel' : 'center';
}

/** The narrowest the right-hand panel may be while it holds a chat beside an app: a composer and a message line need
 *  more room than the member list does. */
export const COMPANION_MIN_PX = 360;

/** Media slot apps (Watch Party): where the video goes. `side`: the app is a sidebar `sideW` px wide to the right of the
 *  player (chosen when the player is then at least about as big as it would be above a 250px app); otherwise the
 *  player sits on top. `stageH`: the height of the player's box (16:9 inside it, never under 200px). */
export function cinemaLayout(width: number, height: number): { side: boolean; sideW: number; stageH: number } {
    const sideW = Math.round(Math.min(400, Math.max(320, width * 0.3)));
    const aboveH = Math.max(200, Math.min(width * 9 / 16, height - 250));
    const besideH = Math.min(height, (width - sideW) * 9 / 16);
    const side = width >= 900 && height >= 420 && besideH >= aboveH * 0.95;
    return { side, sideW, stageH: Math.round(side ? height : aboveH) };
}
