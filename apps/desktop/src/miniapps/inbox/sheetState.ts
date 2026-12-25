/** The one open inbox sheet (state only; the dialogs are InboxSheets.tsx). Drawn by Cipherline, outside any frame. */
import { MiniappError } from '../contract';

export interface SheetPerson {
    name: string;
    devices: number;
    /** Not on the list this member last confirmed (send) or not on the current list (access). */
    isNew: boolean;
    /** Cipherline knows a different key for one of these devices. Shown, never blocking. */
    warn: boolean;
}

export type InboxSheet =
    | { kind: 'send'; app: string; readers: SheetPerson[]; code: string; first: boolean; reset: boolean; values: Array<{ label: string; value: string }>; more: number; files: string[] }
    | { kind: 'access'; app: string; setup: boolean; locked: boolean; canReset: boolean; readers: SheetPerson[]; removed: string[] }
    | { kind: 'broken'; app: string }
    /** §26 "Who can see this form": roles and members of this server. */
    | { kind: 'audience'; app: string; serverId: string; restricted: boolean; roleIds: string[]; userIds: string[]; token: string };

export interface SheetAnswer { ok: boolean; history?: boolean; reset?: boolean; restricted?: boolean; roleIds?: string[]; userIds?: string[] }
export interface OpenSheet { sheet: InboxSheet; owner: object; resolve: (a: SheetAnswer) => void }

let current: OpenSheet | null = null;
const listeners = new Set<() => void>();
const emit = () => { for (const l of listeners) l(); };

/** Rejects (MINIAPP_RATE_LIMITED) while another sheet is open. `owner` is the view asking, so closing it closes the sheet. */
export function openInboxSheet(sheet: InboxSheet, owner: object): Promise<SheetAnswer> {
    if (current) return Promise.reject(new MiniappError('MINIAPP_RATE_LIMITED', 'another confirmation is open'));
    return new Promise((resolve) => { current = { sheet, owner, resolve }; emit(); });
}

export const subscribeSheet = (l: () => void) => { listeners.add(l); return () => { listeners.delete(l); }; };
export const currentSheet = (): OpenSheet | null => current;

export function finishSheet(open: OpenSheet, answer: SheetAnswer): void {
    if (current !== open) return;
    current = null;
    emit();
    open.resolve(answer);
}

/** A view that is going away takes its sheet with it, so nothing is sent for an app that is no longer there. */
export function cancelSheetsOf(owner: object): void {
    if (current?.owner === owner) finishSheet(current, { ok: false });
}
