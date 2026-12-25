/** The two windows the helper ability asks Cipherline to show: the yes before a risky call, and "Connect a helper". */
import type { RiskyAsk } from './env';

export interface OpenRisky extends RiskyAsk { answer(yes: boolean): void }
export interface OpenManage { installId: string; serverId: string; done(changed: boolean): void }
let risky: OpenRisky | null = null;
let managing: OpenManage | null = null;
const listeners = new Set<() => void>();
const emit = () => { for (const l of listeners) l(); };

export const subscribeHelperAsks = (l: () => void) => { listeners.add(l); return () => { listeners.delete(l); }; };
export const currentRisky = (): OpenRisky | null => risky;
export const currentManage = (): OpenManage | null => managing;

/** One at a time, and never without a window to ask in: then the answer is no. */
export function askRisky(ask: RiskyAsk): Promise<boolean> {
    if (risky || !listeners.size) return Promise.resolve(false);
    return new Promise((resolve) => { risky = { ...ask, answer: (yes) => { risky = null; emit(); resolve(yes); } }; emit(); });
}
export function openManage(installId: string, serverId: string): Promise<{ changed: boolean }> {
    if (managing || !listeners.size) return Promise.resolve({ changed: false });
    return new Promise((resolve) => { managing = { installId, serverId, done: (changed) => { managing = null; emit(); resolve({ changed }); } }; emit(); });
}
/** The app closed or the account changed. */
export function dropHelperAsks(): void { risky?.answer(false); managing?.done(false); }
