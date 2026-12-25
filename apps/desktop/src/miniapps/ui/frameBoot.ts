/**
 * Which open frames have shown their first screen. Until then the slot behind the (still transparent) frame shows
 * "Opening …" instead of an empty panel (Pruva 2026-12-20: Board Night, Word Night and Party Night opened on a blank
 * panel for 2 to 10 s). A frame counts as shown once it loaded its state, or a moment after `app.ready` for an app
 * that keeps none.
 */
import { useSyncExternalStore } from 'react';

const shown = new Set<string>();
const listeners = new Set<() => void>();
const tell = () => { for (const l of listeners) l(); };

export function frameShown(key: string): void { if (!shown.has(key)) { shown.add(key); tell(); } }
export function frameGone(key: string): void { if (shown.delete(key)) tell(); }
export const isFrameShown = (key: string): boolean => shown.has(key);
export function useFrameShown(key: string): boolean {
    return useSyncExternalStore((l) => { listeners.add(l); return () => { listeners.delete(l); }; }, () => shown.has(key), () => shown.has(key));
}
/** One key per frame load: a new session reloads the frame. */
export const frameKey = (installId: string, sessionId: string): string => `${installId}\u0000${sessionId}`;

/** Everything AppFrame's set-up reads: a change to any of it needs a fresh frame (its React key), not a re-run on the
 *  same page, which closed the app's port and never sent a new hello (Pruva round 4, 2026-12-20). */
export const appFrameKey = (v: { installId: string; sessionId: string; channelId: string; serverId: string; appId: string; releaseId: string }, src: string): string =>
    [v.installId, v.sessionId, v.channelId, v.serverId, v.appId, v.releaseId, src].join('\u0000');
