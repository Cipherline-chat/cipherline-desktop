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

export interface Box { left: number; top: number; width: number; height: number }

/**
 * The video's box and where the app starts, for a slot of `width` x `height`. `roomy` (the app has a window of its own open): the app
 * gets as much height as there is, the video stays in sight at YouTube's smallest or better. Side by side when the app can have
 * 340 px or more beside a video of at least 340, otherwise on top at 200.
 *
 * `fit.need` (§24) is the height the app's controls need with the video above them. When the usual place would leave them less, the
 * video gets what is left (never under 200), or goes beside the app where that shows it larger; `fit.side` is where it is now, so
 * that a few pixels do not move it to and fro. The number is a wish: it can never take the video under 200.
 */
export function mediaPlaces(width: number, height: number, roomy: boolean, fit?: { need?: number; side?: boolean }): { side: boolean; video: Box; app: { left: number; top: number } } {
    let { side, sideW, stageH } = cinemaLayout(width, height);
    if (roomy) {
        side = width >= 680 && height > 260;
        sideW = Math.round(Math.min(560, Math.max(340, width * 0.46), width - 340));
        stageH = side ? height : Math.min(200, stageH);
    } else if (!side && fit?.need && height - stageH < fit.need) {
        const above = Math.max(200, Math.round(Math.min(width * 9 / 16, height - Math.max(250, fit.need))));
        const column = Math.round(Math.min(400, Math.max(320, width * 0.3)));
        const shown = (w: number, h: number) => Math.min(w, h * 16 / 9);
        side = width - column >= 340 && height >= 260 && shown(width - column, height) > shown(width, above) * (fit.side ? 0.95 : 1.05);
        // What the video cannot use beside itself is the app's.
        if (side) sideW = Math.max(column, Math.min(560, width - Math.round(height * 16 / 9)));
        stageH = side ? height : above;
    }
    return side
        ? { side, video: { left: 0, top: 0, width: width - sideW, height }, app: { left: width - sideW, top: 0 } }
        : { side, video: { left: 0, top: 0, width, height: stageH }, app: { left: 0, top: stageH } };
}
