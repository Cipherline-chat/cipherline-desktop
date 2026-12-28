/**
 * Which window a part of the interface is drawn in.
 *
 * Almost everything is in the app's own window. The call pop-out (components/call/popout) is drawn by the same React
 * tree into a second window's document, where the global `window` and `document` are the WRONG ones: a menu would open in
 * the main window, a tile would measure with the main window's pixel ratio, a key press would never arrive. Components
 * that are used in both ask here instead. Without a provider the answer is the app's own window, so nothing else changes.
 */
import React, { createContext, useContext } from 'react';

const ViewWindowContext = createContext<Window | null>(null);

export type ViewWindow = Window & typeof globalThis;

/** The window this component is drawn in. */
// eslint-disable-next-line react-refresh/only-export-components -- co-located hook export
export function useViewWindow(): ViewWindow {
    return (useContext(ViewWindowContext) ?? (typeof window === 'undefined' ? undefined : window)) as ViewWindow;
}

/** The window an element lives in, for code that has the element and no context. */
// eslint-disable-next-line react-refresh/only-export-components -- co-located helper export
export function windowOf(el: Node | null | undefined): ViewWindow {
    const doc = el?.ownerDocument;
    return (!doc || doc === document ? window : doc.defaultView ?? window) as ViewWindow;
}

export const ViewWindowProvider: React.FC<{ view: Window; children: React.ReactNode }> = ({ view, children }) => (
    <ViewWindowContext.Provider value={view}>{children}</ViewWindowContext.Provider>
);
