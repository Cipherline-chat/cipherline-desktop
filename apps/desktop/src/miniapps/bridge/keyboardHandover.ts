/**
 * Giving an app the keyboard when the member goes to it (contract §4.6): they pressed Open on a card or the app in the
 * list, so a word game takes letters at once instead of after one more click into it.
 *
 * Only the member's own press does this, never an app and never a view that comes back by itself; and never while
 * something of Cipherline's is being written in, a dialog is open, or the window is in the background. It is not a click in
 * the app: nothing that needs one is unlocked by it (`activationWatch` is told).
 */
import { useEffect, useState } from 'react';
import { isTextEntry } from './keyboardGuard';

/** An app may need a while to load the first time. */
export const HANDOVER_WITHIN_MS = 15_000;
const pressed = new Map<string, number>();

/** The member is on their way to this app. Counts only while the browser says that they have just pressed something. */
export function noteWayIn(installId: string, now = Date.now(), nav: { userActivation?: { isActive: boolean } } = navigator): void {
    if (nav.userActivation?.isActive) pressed.set(installId, now);
}
/** The app is about to go on in a fresh frame (from its list into a room, or back): a keyboard that is in the app now goes along. */
export function keepKeyboard(installId: string, now = Date.now(), doc: Document = document): void {
    if ((doc.activeElement as HTMLElement | null)?.dataset?.mappFrame === installId) pressed.set(installId, now);
}
/** Views on screen that can take the keyboard, by app. */
const takers = new Map<string, () => void>();
export function onKeyboardBack(installId: string, take: () => void): () => void {
    takers.set(installId, take);
    return () => { if (takers.get(installId) === take) takers.delete(installId); };
}
/**
 * One of Cipherline's windows opens over an app that has the keyboard (invite somebody, pick a person). Call what this returns
 * when the window is gone: the app gets back what it had, unless the member has put the keyboard somewhere else meanwhile.
 */
export function borrowKeyboard(doc: Document = document): () => void {
    const installId = (doc.activeElement as HTMLElement | null)?.dataset?.mappFrame;
    if (!installId) return () => { /* it was not in an app */ };
    return () => {
        setTimeout(() => {
            if (doc.activeElement && doc.activeElement !== doc.body) return;
            pressed.set(installId, Date.now());
            takers.get(installId)?.();
        }, 0);
    };
}
/** `borrowKeyboard` for as long as a window is there. */
export function useBorrowedKeyboard(): void {
    const [giveBack] = useState(() => borrowKeyboard()); // before the window takes the focus itself
    useEffect(() => giveBack, [giveBack]);
}
export function _resetWayInForTests(): void { pressed.clear(); takers.clear(); }

/** The app is on screen: hands it the keyboard, once per press. True when it did. */
export function handOver(installId: string, frame: HTMLElement, now = Date.now(), doc: Document = document): boolean {
    const at = pressed.get(installId);
    if (at === undefined) return false;
    pressed.delete(installId);
    if (now - at > HANDOVER_WITHIN_MS) return false;
    return give(frame, doc);
}

/**
 * The pointer left the app before the member typed anything, so Cipherline took the keyboard back and parked it on `spot`.
 * It comes back with the pointer when nothing else took it meanwhile: a round that starts then hears the first letter.
 */
export function comeBack(frame: HTMLElement, spot: Element | null, doc: Document = document): boolean {
    return !!spot && doc.activeElement === spot && give(frame, doc);
}

function give(frame: HTMLElement, doc: Document): boolean {
    if (!doc.hasFocus() || isTextEntry(doc.activeElement)) return false;
    if (doc.querySelector('[role="dialog"], [aria-modal="true"]')) return false;
    frame.focus({ preventScroll: true });
    return doc.activeElement === frame;
}
