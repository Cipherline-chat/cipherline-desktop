/** The one open "what will change" window of the Verification set-up helper (state only; the window is SetupConfirm.tsx). */
import { MiniappError } from '../contract';
import type { ConfirmSetup } from './host';

export interface OpenConfirm { installId: string; appName: string; what: 'apply' | 'undo'; lines: string[]; answer: (yes: boolean) => void }
let current: OpenConfirm | null = null;
const listeners = new Set<() => void>();
const emit = () => { for (const l of listeners) l(); };

export function confirmSetup(installId: string, appName: string): ConfirmSetup {
    return ask => {
        if (current) return Promise.reject(new MiniappError('MINIAPP_RATE_LIMITED', 'a window is already open'));
        return new Promise<boolean>(resolve => { current = { installId, appName, ...ask, answer: yes => { current = null; emit(); resolve(yes); } }; emit(); });
    };
}
/** The app closed, or the account changed: the question goes with it, as a no. */
export function dropConfirm(installId?: string): void { if (current && (!installId || current.installId === installId)) current.answer(false); }
export const subscribeConfirm = (l: () => void) => { listeners.add(l); return () => { listeners.delete(l); }; };
export const currentConfirm = (): OpenConfirm | null => current;
