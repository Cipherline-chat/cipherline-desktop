/**
 * Pressing a button on an app card. Showing an app that is in another server takes a moment, and people press again when
 * nothing seems to happen. By then the server's own chat may be under the pointer, and that second press would join
 * somebody else's room. So the button answers at once, and a card drawn by such a move takes no press for a moment.
 */
import { useCallback, useLayoutEffect, useRef } from 'react';

/** How long a card that has just come under the pointer is left alone: about the time it takes to see what it is. */
const SETTLE_MS = 700;
/** A card drawn later than this after the move has nothing to do with it. */
const MOVE_MS = 8_000;

let movedAt = -Infinity;
/** A card, a link or a notification is taking the member somewhere else. */
export function cardMoved(): void { movedAt = performance.now(); }
export function _forgetMoveForTests(): void { movedAt = -Infinity; }

/** True while this card has only just been drawn by a move another card started. */
export function useTooSoon(): () => boolean {
    const drawnAt = useRef(0);
    useLayoutEffect(() => { drawnAt.current = performance.now(); }, []);
    return useCallback(() => {
        const since = drawnAt.current - movedAt;
        return since >= 0 && since < MOVE_MS && performance.now() - drawnAt.current < SETTLE_MS;
    }, []);
}

/** After the button has been drawn as busy. A window that is hidden draws nothing, so it never waits long. */
export function painted(): Promise<void> {
    return new Promise(done => {
        const late = setTimeout(done, 80);
        requestAnimationFrame(() => setTimeout(() => { clearTimeout(late); done(); }, 0));
    });
}
