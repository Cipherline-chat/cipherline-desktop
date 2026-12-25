/** The linked account question that waits to be shown (§36), one at a time. No React here: the ability uses it. */
import type { Miniapps } from '@cipherline/shared';

export interface AccountAsk {
    installId: string;
    appId: string;
    app: string;
    provider: Miniapps.AccountProvider;
    /** What a yes gives (1 = the app and its website, 2 = its helper): the sentences shown. */
    needs: number;
    /** false = a Steam account has to be linked first. */
    linked: boolean;
    /** Asks the API again: has the Steam account arrived? */
    recheck: () => Promise<boolean>;
}
export type AccountAnswer = { share: false } | { share: true; hidden: boolean };

interface Waiting { id: number; owner: object; ask: AccountAsk; resolve: (a: AccountAnswer) => void }
let queue: readonly Waiting[] = [];
let seq = 0;
const listeners = new Set<() => void>();
const emit = () => { for (const l of [...listeners]) l(); };

export const subscribeAccountAsk = (l: () => void): (() => void) => { listeners.add(l); return () => { listeners.delete(l); }; };
export const currentAccountAsk = (): Waiting | null => queue[0] ?? null;

export function askAccount(owner: object, ask: AccountAsk): Promise<AccountAnswer> {
    // One question per frame: an app that asks again while one is up gets "no".
    if (queue.some((w) => w.owner === owner)) return Promise.resolve({ share: false });
    return new Promise((resolve) => { queue = [...queue, { id: ++seq, owner, ask, resolve }]; emit(); });
}

export function answerAccount(id: number, a: AccountAnswer): void {
    const w = queue.find((x) => x.id === id);
    if (!w) return;
    queue = queue.filter((x) => x !== w);
    w.resolve(a);
    emit();
}

/** The frame closed, or accounts were switched off: its question goes away unanswered. */
export function dropAccountAsks(owner: object): void {
    for (const w of queue.filter((x) => x.owner === owner)) answerAccount(w.id, { share: false });
}
