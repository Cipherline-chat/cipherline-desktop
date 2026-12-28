import { useLayoutEffect, useRef, useState } from 'react';
import { layOutAboveChat, layOutInPanel, type TileFit } from '../utils/tileFit';

export interface AboveChatNow {
    /** Null: no video. */
    tile: TileFit | null;
    /** The usual list under the tiles, or the line of pictures (call/CallPeopleLine). */
    people: 'list' | 'line';
    /** The room is changing under the member's hand: follow it at once, no glide. */
    live: boolean;
}

/** The strip's own margin above and below the tiles. */
const PAD_Y_PX = 16;
export const TILE_FIT_GAP_PX = 6;
/** Under this width a tile's label is the name alone. */
export const SMALL_TILE_PX = 190;
/** A DM or group call's own pictures, before they were ever measured. */
const CARD_PX = 132;

/** How much of the panel the list of people wants before it counts as shown: two rows of the call's card, or the first row
 *  of a DM or group call's pictures. Infinity when there is no row to see (the card is folded). */
function listNeeds(zone: HTMLElement, cards: { px: number }): number {
    const box = zone.querySelector<HTMLElement>('[data-call-roster]');
    if (box) {
        const rows = box.querySelectorAll<HTMLElement>('.cl-memberrow');
        const row = rows[Math.min(1, rows.length - 1)];
        return row ? Math.ceil(row.getBoundingClientRect().bottom - box.getBoundingClientRect().top) + 12 : Infinity;
    }
    const grid = zone.querySelector<HTMLElement>('[data-call-cards]');
    if (!grid) return Infinity;
    const first = grid.firstElementChild as HTMLElement | null;
    if (first?.offsetHeight) cards.px = first.offsetHeight + 24;
    return cards.px;
}

/**
 * How a call is drawn in the panel `host` is in when it has a chat window in its lower part (`[data-panel-chat]`,
 * miniapps/ui/MiniappRightPanel), or when its video tiles do not fit under each other. Null: everything as always.
 * It is measured, not told, so the call view stays one component that works in whatever place holds its host element.
 */
export function useTileFit(host: HTMLElement | null, tiles: number, others: number, padX = 0): AboveChatNow | null {
    const [now, setNow] = useState<AboveChatNow | null>(null);
    const cards = useRef({ px: CARD_PX });
    useLayoutEffect(() => {
        const zone = host?.closest<HTMLElement>('[data-call-scroll-zone]');
        const panel = zone?.parentElement;
        if (!host || !zone || !panel) { setNow(null); return; }
        const measure = () => {
            const chat = panel.hasAttribute('data-panel-chat');
            // With a chat window the controls are under it, not over this zone.
            const bar = chat ? 0 : panel.querySelector<HTMLElement>(':scope > .cl-calldock')?.offsetHeight ?? 0;
            // What else stands with the tiles (a note about them) keeps its height.
            let notes = 0;
            for (const el of host.querySelectorAll<HTMLElement>(':scope > [data-call-note]')) notes += el.offsetHeight;
            // So does what stands above them in the zone (the notice about a caller's device).
            const above = Math.max(0, Math.round(host.getBoundingClientRect().top - zone.getBoundingClientRect().top + zone.scrollTop));
            const height = zone.clientHeight - bar - notes - above;
            const room = { tiles, others, width: host.clientWidth - padX, height, list: listNeeds(zone, cards.current), gap: TILE_FIT_GAP_PX, padY: PAD_Y_PX };
            const next = chat ? layOutAboveChat(room) : layOutInPanel(room);
            if (!next) { panel.removeAttribute('data-call-people'); panel.style.removeProperty('--cl-call-room'); setNow(null); return; }
            const live = panel.hasAttribute('data-panel-chat-drag');
            panel.setAttribute('data-call-people', next.people);
            panel.style.setProperty('--cl-call-room', `${height + notes}px`);
            setNow(prev => (prev && prev.people === next.people && prev.live === live && prev.tile?.cols === next.tile?.cols && prev.tile?.width === next.tile?.width ? prev : { ...next, live }));
        };
        measure();
        const ro = new ResizeObserver(measure);
        ro.observe(zone);
        // The list itself: somebody joins, the card is folded.
        for (const el of zone.children) if (!el.contains(host)) ro.observe(el);
        const bar = panel.querySelector(':scope > .cl-calldock');
        if (bar) ro.observe(bar);
        const mo = new MutationObserver(measure);
        mo.observe(panel, { attributes: true, attributeFilter: ['data-panel-chat', 'data-panel-chat-drag'] });
        const notes = new MutationObserver(measure); // a notice comes or goes
        notes.observe(zone, { childList: true });
        notes.observe(host, { childList: true });
        return () => { ro.disconnect(); mo.disconnect(); notes.disconnect(); panel.removeAttribute('data-call-people'); panel.style.removeProperty('--cl-call-room'); };
    }, [host, tiles, others, padX]);
    return now;
}
