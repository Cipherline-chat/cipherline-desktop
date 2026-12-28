/**
 * Where an app's video goes (`media.youtube`). Pure, and the one place for it: the desktop app (miniapps/stage.ts) and the
 * developer kit's preview both read it, so the preview draws the video where Cipherline would.
 */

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

export interface MediaBox { left: number; top: number; width: number; height: number }

/**
 * The video's box and where the app starts, for a slot of `width` x `height`. `roomy` (the app has a window of its own open): the app
 * gets as much height as there is, the video stays in sight at YouTube's smallest or better. Side by side when the app can have
 * 340 px or more beside a video of at least 340, otherwise on top at 200.
 *
 * `fit.need` (§24) is the height the app's controls need with the video above them. When the usual place would leave them less, the
 * video gets what is left (never under 200), or goes beside the app where that shows it larger; `fit.side` is where it is now, so
 * that a few pixels do not move it to and fro. The number is a wish: it can never take the video under 200.
 */
export function mediaPlaces(width: number, height: number, roomy: boolean, fit?: { need?: number; side?: boolean; min?: { width: number; height: number } }): { side: boolean; video: MediaBox; app: { left: number; top: number } } {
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
    // A site whose player has a smallest size (Twitch: 400 x 300): it gets that wherever there is room, and the app keeps 200.
    if (fit?.min) {
        if (side && width - sideW < fit.min.width) sideW = Math.max(280, width - fit.min.width);
        if (side && width - sideW < fit.min.width) { side = false; stageH = Math.round(width * 9 / 16); }
        if (!side) stageH = Math.max(stageH, Math.min(fit.min.height, height - 200));
    }
    return side
        ? { side, video: { left: 0, top: 0, width: width - sideW, height }, app: { left: width - sideW, top: 0 } }
        : { side, video: { left: 0, top: 0, width, height: stageH }, app: { left: 0, top: stageH } };
}

/** The most an app may round the video's corners: enough to sit in a design, never enough to cut into YouTube's own marks and buttons. */
export const PLACE_MAX_RADIUS = 12;

/**
 * The video where the app asked for it (`media.youtube.place`), in the app's own frame of `frame`. The app's rectangle is a wish
 * inside two limits that are not the app's: the player stays whole inside the app's area, and at least 200 x 200 (YouTube's
 * terms; `min` for a site that asks for more). A rectangle that reaches outside is moved in, not squashed.
 */
export function appBox(frame: { width: number; height: number }, rect: { x: number; y: number; width: number; height: number; radius?: number }, min?: { width: number; height: number }): MediaBox & { radius: number } {
    const width = Math.round(Math.min(frame.width, Math.max(min?.width ?? 200, rect.width)));
    const height = Math.round(Math.min(frame.height, Math.max(min?.height ?? 200, rect.height)));
    const left = Math.round(Math.min(Math.max(0, rect.x), Math.max(0, frame.width - width)));
    const top = Math.round(Math.min(Math.max(0, rect.y), Math.max(0, frame.height - height)));
    return { left, top, width, height, radius: Math.round(Math.min(PLACE_MAX_RADIUS, Math.max(0, rect.radius ?? 0))) };
}
