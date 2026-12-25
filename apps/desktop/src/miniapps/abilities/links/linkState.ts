/** The one open "open this link?" question (state only; the window is LinkDialog.tsx). */
import type { LinkQuestion } from './question';

/** `remember`: the member ticked "Don't ask again for this site in this app". */
export type LinkAnswer = { yes: false } | { yes: true; remember: boolean };
export type OpenOutcome = 'opened' | 'no_program' | 'failed';

export interface PendingLink {
    id: number;
    owner: object;
    question: LinkQuestion;
    app: string;
    appId: string;
    /** What a game server calls itself. */
    name: string;
    /** Opens it; only the window's own button calls this. */
    open: () => Promise<OpenOutcome>;
    /** `no_program` is not a "no". */
    done: (r: { answer: 'yes' | 'no' | 'gone'; outcome?: OpenOutcome; remember?: boolean }) => void;
}

let current: PendingLink | null = null;
let seq = 0;
const listeners = new Set<() => void>();
const emit = () => { for (const l of [...listeners]) l(); };

export const subscribeLink = (l: () => void) => { listeners.add(l); return () => { listeners.delete(l); }; };
export const currentLink = (): PendingLink | null => current;

export function askLink(p: Omit<PendingLink, 'id'>): boolean {
    if (current) return false;
    current = { ...p, id: ++seq };
    emit();
    return true;
}

export function closeLink(id: number, r: Parameters<PendingLink['done']>[0]): void {
    if (current?.id !== id) return;
    const was = current;
    current = null;
    emit();
    was.done(r);
}

/** The app went away, or links were switched off: its question goes with it. */
export function dropLinkOf(owner: object): void {
    if (current?.owner === owner) closeLink(current.id, { answer: 'gone' });
}
