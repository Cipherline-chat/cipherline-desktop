/** "Hide for this call" on the floating video. Kept here, not in the component: leaving full screen and coming back is the
 *  same call. */
import { useSyncExternalStore } from 'react';

let hiddenIn: string | null = null;
const listeners = new Set<() => void>();
const subscribe = (l: () => void) => { listeners.add(l); return () => { listeners.delete(l); }; };

/** The call to hide it in, or null to show it again. */
export function hideTalkingVideo(callId: string | null): void { hiddenIn = callId; for (const l of [...listeners]) l(); }
export function useTalkingVideoHidden(callId: string): boolean {
    return useSyncExternalStore(subscribe, () => !!callId && hiddenIn === callId, () => false);
}
