/**
 * The chat window beside an open app (owner, 2026-12-26: "move the call up to the top and then have the chat be like a
 * little window that pops up ... you can just drag how big you want the chat window to be"). It is the lower part of the
 * right-hand panel; the panel itself (the call, the calls list, the members) goes on above it.
 *
 * Pure numbers only, so the panel, the harness and the tests read the same answer. The height is kept as a share of the
 * panel, one for a panel with a call in it and one without: with nobody talking the chat may have most of the room.
 */

/** secureLocalStore key (classified in backupRegistry). */
export const PANEL_CHAT_KEY = 'cipherline_app_chat_share';

/** The strip that is dragged, between the two parts. */
export const PANEL_CHAT_DIVIDER_PX = 14;
/** The space around the card, so that it reads as a window lying in the panel. */
export const PANEL_CHAT_INSET_PX = 8;
/** The chat never gets lower than its header, one line of messages and the message box. */
export const PANEL_CHAT_MIN_PX = 236;
/** What is left above it: the call's controls and a row of the call, or the first members. */
export const ABOVE_MIN_CALL_PX = 176;
export const ABOVE_MIN_QUIET_PX = 72;
/** One press of an arrow key. */
export const PANEL_CHAT_STEP_PX = 24;

export interface PanelChatShares { call: number; quiet: number }
export const DEFAULT_SHARES: PanelChatShares = { call: 0.5, quiet: 0.74 };

const share = (v: unknown, fallback: number): number => (typeof v === 'number' && Number.isFinite(v) && v > 0 && v < 1 ? v : fallback);

export function parsePanelChatShares(raw: string | null | undefined): PanelChatShares {
    try {
        const v = JSON.parse(raw ?? '') as Partial<PanelChatShares> | null;
        return { call: share(v?.call, DEFAULT_SHARES.call), quiet: share(v?.quiet, DEFAULT_SHARES.quiet) };
    } catch { return { ...DEFAULT_SHARES }; }
}

/** The lowest and tallest the lower part (divider, chat) may be in a panel `panelPx` high. When both do not fit, the chat gives way last. */
export function panelChatLimits(panelPx: number, call: boolean): { min: number; max: number } {
    const min = Math.min(PANEL_CHAT_MIN_PX, Math.max(0, panelPx));
    return { min, max: Math.max(min, panelPx - (call ? ABOVE_MIN_CALL_PX : ABOVE_MIN_QUIET_PX)) };
}

export function clampPanelChat(px: number, panelPx: number, call: boolean): number {
    const { min, max } = panelChatLimits(panelPx, call);
    return Math.round(Math.min(max, Math.max(min, px)));
}

/** Height in px of the lower part for the share the member chose. */
export const panelChatHeight = (panelPx: number, shares: PanelChatShares, call: boolean): number =>
    clampPanelChat(panelPx * (call ? shares.call : shares.quiet), panelPx, call);

/** The shares after the lower part was made `px` high. */
export function withPanelChatHeight(shares: PanelChatShares, px: number, panelPx: number, call: boolean): PanelChatShares {
    if (!(panelPx > 0)) return shares;
    const v = Math.round((clampPanelChat(px, panelPx, call) / panelPx) * 1000) / 1000;
    return call ? { ...shares, call: v } : { ...shares, quiet: v };
}

/** Where a key moves the divider, or null for a key that is not its business. Up = the chat grows. */
export function panelChatKey(key: string, px: number, panelPx: number, call: boolean): number | null {
    const { min, max } = panelChatLimits(panelPx, call);
    switch (key) {
        case 'ArrowUp': return clampPanelChat(px + PANEL_CHAT_STEP_PX, panelPx, call);
        case 'ArrowDown': return clampPanelChat(px - PANEL_CHAT_STEP_PX, panelPx, call);
        case 'Home': return min;
        case 'End': return max;
        default: return null;
    }
}
