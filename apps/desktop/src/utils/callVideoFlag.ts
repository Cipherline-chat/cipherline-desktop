import { useSyncExternalStore } from 'react';

/**
 * Is any video tile showing in the call I am in (a camera, or a share I watch)? Written by SidebarConference, read by the
 * Dashboard, which opens the right panel for it. A flag of its own instead of the call telemetry context: it changes a few
 * times per call, telemetry several times a minute, and the Dashboard is the most expensive component to redraw.
 */
let on = false;
const listeners = new Set<() => void>();

export function setCallHasVideo(v: boolean): void {
    if (v === on) return;
    on = v;
    listeners.forEach(l => l());
}

const subscribe = (l: () => void) => { listeners.add(l); return () => { listeners.delete(l); }; };

export const useCallHasVideo = (): boolean => useSyncExternalStore(subscribe, () => on, () => false);
