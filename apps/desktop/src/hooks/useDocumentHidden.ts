import { useSyncExternalStore } from 'react';

const subscribe = (cb: () => void): (() => void) => {
    if (typeof document === 'undefined') return () => {};
    document.addEventListener('visibilitychange', cb);
    return () => document.removeEventListener('visibilitychange', cb);
};
const read = (): boolean => (typeof document !== 'undefined' ? document.visibilityState === 'hidden' : false);

/**
 * True while the whole window is hidden (minimised or sent to the tray). Both hosts disable Chromium's occlusion
 * tracking (CalculateNativeWinOcclusion), so this never fires for a window that is merely covered or unfocused.
 */
export function useDocumentHidden(): boolean {
    return useSyncExternalStore(subscribe, read, () => false);
}
