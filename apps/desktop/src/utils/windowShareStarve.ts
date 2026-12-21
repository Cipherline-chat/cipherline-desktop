/**
 * A WINDOW share that stops getting new pictures after it started (owner report 0ce355be, Tatakai:
 * Minecraft shared as a window on Electron, game in true fullscreen; the moment he clicked away
 * Windows stopped handing Cipherline new frames and the share fell to 1 fps).
 *
 * What can and cannot be fixed (reasoned from how Windows captures, NOT measured on a fullscreen game here):
 *   - Exclusive-fullscreen games MINIMIZE when they lose focus. No capture API (Windows.Graphics.Capture
 *     or DXGI duplication) can produce pictures of a minimized window, and capturing its monitor shows
 *     whatever is in front instead of the game. Nothing in Cipherline can make that stream move; the
 *     honest answer is to say so (sharer: switch the game to borderless / "Windowed (Fullscreen)";
 *     viewers: "the sharer's game is not sending new pictures").
 *   - A game that also pauses itself on focus loss (Minecraft's pause menu) is frozen at the source.
 *   - A window that is NOT minimized but starved (flip-model / hardware-overlay games that bypass the
 *     compositor, or an occluded window) CAN be seen by capturing its monitor. That shows everything on
 *     the monitor, so it is offered behind a click and never done silently.
 *
 * Pure decision + copy; the wiring is in SidebarConference (sharer) and VideoTile (viewers).
 */
import { msg } from '../i18n';
import { screenForOffer, type WindowGeometry } from './windowShareFallback';

/** Participant attribute: "this share's window is not delivering new pictures". Opaque flag, no names. */
export const SHARE_IDLE_ATTR = 'cl.share_idle';

export type WindowStarveKind =
    /** The window is minimized (exclusive-fullscreen game after a click away): nothing can capture it. */
    | 'minimized'
    /** On another virtual desktop / cloaked. */
    | 'cloaked'
    /** Visible, not minimized, still starved: capture bypasses the compositor; its monitor may work. */
    | 'bypassed'
    /** The window is gone or its state is unknown. */
    | 'unknown';

export interface WindowStarvePlan {
    kind: WindowStarveKind;
    /** The screen source the one-click offer would share, or null (no offer). */
    offerScreenId: string | null;
}

/** Decide what a starved window share is, and whether a whole-screen offer makes sense. Pure. */
export function planWindowStarve(geo: WindowGeometry | null): WindowStarvePlan {
    const w = geo?.window ?? null;
    if (!w || !w.exists) return { kind: 'unknown', offerScreenId: screenForOffer(geo) };
    // A minimized window's monitor shows something else: sharing it would put unrelated content on view.
    if (w.minimized) return { kind: 'minimized', offerScreenId: null };
    if (w.cloaked) return { kind: 'cloaked', offerScreenId: null };
    return { kind: 'bypassed', offerScreenId: screenForOffer(geo) };
}

export const WINDOW_STARVE_SHARER_TEXT: Record<WindowStarveKind, string> = {
    minimized: msg('Your game window is minimized, so Windows can’t send Cipherline new pictures of it. Games in exclusive fullscreen do this when you click away. Viewers are being told. Switch the game to borderless / “Windowed (Fullscreen)” to keep sharing while you use other windows.'),
    cloaked: msg('That window is on another virtual desktop, so Windows can’t send Cipherline new pictures of it. Viewers are being told.'),
    bypassed: msg('Windows has stopped sending Cipherline new pictures of that window (a game in fullscreen often does this when you click away). Viewers are being told. Sharing the whole screen can keep it moving, but everything on that screen will be visible.'),
    unknown: msg('Windows has stopped sending Cipherline new pictures of that window. Viewers are being told. Switching a game to borderless / “Windowed (Fullscreen)” usually fixes it.'),
};

export const WINDOW_STARVE_ACTION_LABEL = msg('Share the whole screen instead');

/** Call-event details: fixed words and booleans only (never a title or program name). */
export function windowStarveEventDetails(phase: 'shown' | 'accepted' | 'cleared', plan: WindowStarvePlan, fgFull: boolean): Record<string, string | boolean> {
    return { phase, kind: plan.kind, offer: plan.offerScreenId !== null, fg_full: fgFull };
}
