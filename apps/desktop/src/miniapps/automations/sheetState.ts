/** The one open automations sheet behind `automations.edit` (state only; the dialog is AutomationSheet.tsx). */
import type { AppTriggerRef } from '@cipherline/shared';
import { MiniappError } from '../contract';

export interface SheetRequest {
    serverId: string;
    installId: string;
    /** The app's own name, for the sheet's subtitle. */
    appName: string;
    ref: AppTriggerRef;
    token: string;
    userId: string | null;
}
export interface OpenSheet { id: number; req: SheetRequest; resolve: (saved: boolean) => void }

let current: OpenSheet | null = null;
let seq = 0;
const listeners = new Set<() => void>();
const emit = () => { for (const l of listeners) l(); };

/** Opens the sheet and resolves when it is closed. Rejects (MINIAPP_RATE_LIMITED) while one is already open. */
export function openAutomationSheet(req: SheetRequest): Promise<boolean> {
    if (current) return Promise.reject(new MiniappError('MINIAPP_RATE_LIMITED', 'the sheet is already open'));
    return new Promise(resolve => { current = { id: ++seq, req, resolve }; emit(); });
}

export const subscribeSheet = (l: () => void) => { listeners.add(l); return () => { listeners.delete(l); }; };
export const currentSheet = (): OpenSheet | null => current;
export function finishSheet(open: OpenSheet, saved: boolean): void {
    if (current === open) { current = null; emit(); }
    open.resolve(saved);
}
/** The apps host went away (signed out): the sheet goes with it, so it never comes back for the next person. */
export function dropSheet(): void {
    if (current) finishSheet(current, false);
}
