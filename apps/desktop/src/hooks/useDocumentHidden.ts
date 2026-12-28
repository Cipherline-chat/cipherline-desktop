import { useCallback, useSyncExternalStore } from 'react';
import { useViewWindow } from '../contexts/ViewWindowContext';

const subscribe = (document: Document | undefined, cb: () => void): (() => void) => {
    if (!document) return () => {};
    document.addEventListener('visibilitychange', cb);
    return () => document.removeEventListener('visibilitychange', cb);
};
const read = (document: Document | undefined): boolean => document?.visibilityState === 'hidden';

/**
 * True while the whole window is hidden (minimised or sent to the tray). Both hosts disable Chromium's occlusion
 * tracking (CalculateNativeWinOcclusion), so this never fires for a window that is merely covered or unfocused.
 */
export function useDocumentHidden(): boolean {
    const doc: Document | undefined = useViewWindow()?.document;
    return useSyncExternalStore(useCallback((cb: () => void) => subscribe(doc, cb), [doc]), useCallback(() => read(doc), [doc]), () => false);
}
