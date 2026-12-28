/** Where the floating video stands: the same places and snapping as the small app window, its own memory. */
import { MARGIN, MINI_W_MAX, MINI_W_MIN, clampWidth, parsePlace, placeBox, type Box, type MiniPlace, type Room } from '../../../miniapps/mini/geometry';
import { boxes, popups, roomNow, touches, visible } from '../../../miniapps/mini/around';

export const TALK_W = 288;
export const TALK_W_MIN = MINI_W_MIN, TALK_W_MAX = MINI_W_MAX;
/** Top corner at the end side: apps keep their buttons and message boxes at the bottom more often than there. */
export const TALK_PLACE: MiniPlace = { x: 1, y: 0, w: TALK_W };
const KEY = 'cl_call_float';

/** Moved off these where there is room: our own windows, bars, questions and message boxes. */
const KEEP_CLEAR = '.mapp-mini, .cl-web-strip, .cl-web-card, .cl-media-consent, .cl-composer, .cl-console, .anh-card, .rp-prompt, [data-testid="app-chat-off"], [data-mini-avoid] > *';
/** Never on this: YouTube's terms forbid covering its player. */
const PLAYER = '.cl-media-slot--video';

export interface TalkLayout { box: Box; /** a menu or dialog is over it */ covered: boolean; rtl: boolean }

const sizeFor = (w: number, room: Room) => { const width = clampWidth(w, room); return { width, height: Math.round(width * 9 / 16) }; };

/** Pure half: null = no place that leaves the player free, so no floating video. */
export function talkLayout(place: MiniPlace, room: Room, clear: readonly Box[], player: readonly Box[], over: readonly Box[]): TalkLayout | null {
    // Small app windows are at least this high; below that nothing of the app would be left to see.
    if (room.height - room.top < 200 || room.width < TALK_W_MIN + 2 * MARGIN) return null;
    for (const w of place.w > TALK_W_MIN ? [place.w, TALK_W_MIN] : [place.w]) {
        const size = sizeFor(w, room);
        let box = placeBox(place, size, room, [...clear, ...player]);
        // Nowhere free of everything: then at least free of the player.
        if (player.some((p) => touches(p, box))) box = placeBox(place, size, room, player);
        if (!player.some((p) => touches(p, box))) return { box, covered: over.some((o) => touches(o, box)), rtl: room.rtl };
    }
    return null;
}

/** The app's room on screen: below its full-screen bar. */
export function talkRoom(): Room {
    const room = roomNow();
    const bar = document.querySelector('.mapp-full-badge')?.getBoundingClientRect();
    return bar ? { ...room, top: Math.max(room.top, Math.round(bar.bottom)) } : room;
}

/** On screen for real: the app covers the chat, and the message box under it is nothing to keep clear of. */
const onTop = (el: Element, r: DOMRect): boolean => {
    const seen = document.elementsFromPoint(r.left + r.width / 2, r.top + r.height / 2).find((e) => !e.closest('.cl-talk'));
    return !!seen && el.contains(seen);
};

export const measureTalk = (place: MiniPlace): TalkLayout | null =>
    talkLayout(place, talkRoom(), boxes(KEEP_CLEAR, (el, r) => visible(el) && onTop(el, r)), boxes(PLAYER, (el) => visible(el)), popups());

export function readTalkPlace(): MiniPlace {
    try { return parsePlace(JSON.parse(localStorage.getItem(KEY) ?? 'null')) ?? TALK_PLACE; } catch { return TALK_PLACE; }
}
export function saveTalkPlace(p: MiniPlace): void {
    try { localStorage.setItem(KEY, JSON.stringify(p)); } catch { /* full or blocked: the place lasts for this session */ }
}
