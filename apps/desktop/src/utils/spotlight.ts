import { useSyncExternalStore } from 'react';

/**
 * The "spotlight": one self-opening celebration at a time.
 *
 * Most pop-ups in the app open because you did something. A few open by
 * themselves (What's new, the trial-ending offer, first-week nudges, ambient
 * moments, the one-month anniversary claim). This module lets a host that
 * opens by itself (1) wait until nothing else is on screen
 * (`otherDialogOpen`) and (2) say "I'm up" (`claimSpotlight`) so the other
 * self-opening hosts hold back (`useSpotlightBusy` / `spotlightBusy`) until it
 * is released. Nothing here is persisted; it is a single in-memory owner.
 */

let owner: string | null = null;
const listeners = new Set<() => void>();
const emit = () => { for (const l of listeners) l(); };

/** Take the spotlight. False when someone else holds it. */
export function claimSpotlight(id: string): boolean {
    if (owner && owner !== id) return false;
    if (owner !== id) { owner = id; emit(); }
    return true;
}

/** Give it back (only the holder can). */
export function releaseSpotlight(id: string): void {
    if (owner !== id) return;
    owner = null;
    emit();
}

export const spotlightOwner = (): string | null => owner;
export const spotlightBusy = (): boolean => owner !== null;

const subscribe = (l: () => void) => { listeners.add(l); return () => { listeners.delete(l); }; };
/** React: true while a self-opening celebration owns the screen. */
export function useSpotlightBusy(): boolean {
    return useSyncExternalStore(subscribe, spotlightBusy, spotlightBusy);
}

/**
 * Is any OTHER dialog, overlay or moment visible right now? ClModal cards are
 * `role="dialog" aria-modal="true"`; moments and full-screen celebrations are
 * `role="dialog"` too. `except` = the caller's own root (ignored).
 */
export function otherDialogOpen(except?: Element | null, root: ParentNode | null = typeof document !== 'undefined' ? document : null): boolean {
    if (!root) return false;
    const els = root.querySelectorAll('[role="dialog"], [role="alertdialog"], [aria-modal="true"]');
    for (const el of Array.from(els)) {
        if (except && (except === el || except.contains(el))) continue;
        if ((el as HTMLElement).getClientRects?.().length === 0) continue;   // display:none / not laid out
        return true;
    }
    return false;
}

/** Test seam. */
export function __resetSpotlight(): void { owner = null; emit(); }
