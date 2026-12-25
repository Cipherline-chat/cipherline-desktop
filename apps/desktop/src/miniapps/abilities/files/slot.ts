/**
 * Where the transfers button goes while an app is open: a place in the app's own bar, so that it never lies over the app.
 * With no app on screen there is no place, and it floats in the corner like other short notices.
 */
const places: HTMLElement[] = [];
const listeners = new Set<() => void>();
const tell = () => { for (const l of [...listeners]) l(); };

export const subscribeSlot = (l: () => void): (() => void) => { listeners.add(l); return () => { listeners.delete(l); }; };
/** The newest bar wins (an app beside the chat opened last). */
export const currentSlot = (): HTMLElement | null => places[places.length - 1] ?? null;

/** A ref callback for the element an app's bar keeps for it. */
export function transferSlot(el: HTMLElement | null): void | (() => void) {
    if (!el) return;
    places.push(el);
    tell();
    return () => { const i = places.indexOf(el); if (i >= 0) places.splice(i, 1); tell(); };
}
