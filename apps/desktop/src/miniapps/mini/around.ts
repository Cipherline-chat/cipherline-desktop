/** What is on the screen around a floating window: read from the document, so nothing has to announce itself. */
import type { Box, Room } from './geometry';

/** Every small window of ours that floats over a page. A website (a native view) ends beside them (web/placement.ts). */
export const FLOATING = '.mapp-mini, .cl-talk';

/** What a floating window stands behind: menus and dialogs, also those that live lower in the page than the window. */
const STAND_BEHIND = '[role="menu"], [role="dialog"], [aria-modal="true"], [role="listbox"], .ctxm, .mod.open';

export const boxes = (selector: string, keep: (el: Element, r: DOMRect) => boolean): Box[] => {
    const out: Box[] = [];
    for (const el of document.querySelectorAll(selector)) {
        const r = el.getBoundingClientRect();
        if (r.width < 8 || r.height < 8 || r.right <= 0 || r.bottom <= 0 || r.left >= window.innerWidth || r.top >= window.innerHeight) continue;
        if (!keep(el, r)) continue;
        out.push({ left: r.left, top: r.top, width: r.width, height: r.height });
    }
    return out;
};

export const visible = (el: Element): boolean => (typeof el.checkVisibility === 'function' ? el.checkVisibility({ opacityProperty: true, visibilityProperty: true }) : true);

export const popups = (): Box[] => boxes(STAND_BEHIND, (el, r) => {
    // Settings draws over the whole window (z-index), so it is no popup to make room for; the window's own choice is not either.
    if (el.closest(FLOATING) || el.matches('.sd-root, .sd-veil') || !visible(el)) return false;
    // A list that is part of a page (not a popup over it) does not count.
    return el.getAttribute('role') !== 'listbox' || (r.height <= window.innerHeight * 0.6 && /absolute|fixed/.test(getComputedStyle(el).position));
});

export const touches = (a: Box, b: Box) => a.left < b.left + b.width && b.left < a.left + a.width && a.top < b.top + b.height && b.top < a.top + a.height;

/** Below the window's own title bar. */
export function roomNow(): Room {
    const bar = document.querySelector('.drag-region')?.getBoundingClientRect();
    return {
        width: window.innerWidth, height: window.innerHeight,
        top: bar && bar.top <= 0 && bar.height < 80 ? Math.max(0, Math.round(bar.bottom)) : 0,
        rtl: document.documentElement.dir === 'rtl',
    };
}

/** Follows one pointer from press to release, with a mouse, a finger or a pen. `move` starts once it is a drag, not a click. */
export function followPointer(e: React.PointerEvent, move: (dx: number, dy: number) => void, done: (dx: number, dy: number) => void): void {
    const el = e.currentTarget as HTMLElement, pointer = e.pointerId, x0 = e.clientX, y0 = e.clientY;
    let going = false;
    const onMove = (ev: PointerEvent) => {
        if (ev.pointerId !== pointer) return;
        const dx = ev.clientX - x0, dy = ev.clientY - y0;
        if (!going && Math.hypot(dx, dy) < 6) return;
        going = true;
        move(dx, dy);
    };
    const onEnd = (ev: PointerEvent) => {
        if (ev.pointerId !== pointer) return;
        el.removeEventListener('pointermove', onMove);
        el.removeEventListener('pointerup', onEnd);
        el.removeEventListener('pointercancel', onEnd);
        if (going) done(ev.clientX - x0, ev.clientY - y0);
    };
    try { el.setPointerCapture(pointer); } catch { /* the pointer is gone already */ }
    el.addEventListener('pointermove', onMove);
    el.addEventListener('pointerup', onEnd);
    el.addEventListener('pointercancel', onEnd);
}

/** What the window never stands on: the message box, call controls, a ringing call, notices. */
export const KEEP_CLEAR = '.cl-composer, [data-testid="app-chat-off"], #call-controlbar-root > *, [data-over-panel]:not([data-over-panel="bar"]), [data-over-panel="bar"] > *, .cl-console, .anh-card, .rp-prompt, [data-mini-avoid] > *, .cl-unread-pill, .cl-web-card, .cl-media-consent';
// The last two ask before a website or YouTube is contacted: their buttons must stay reachable.
