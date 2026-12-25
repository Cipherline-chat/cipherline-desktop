/** §31: the questions status and proximity ask the member; askHost.tsx draws them, outside any frame. */

export interface Ask { key: string; appId: string; app: string; title: string; body: string; yes: string }

let queue: Array<Ask & { done: Array<(ok: boolean) => void> }> = [];
const listeners = new Set<() => void>();
const emit = () => { for (const l of listeners) l(); };
/** "Not now" holds until Cipherline restarts, so that an app cannot ask again and again. */
const declined = new Set<string>();

export function askMember(a: Ask): Promise<boolean> {
    if (declined.has(a.key)) return Promise.resolve(false);
    return new Promise((resolve) => {
        const open = queue.find((q) => q.key === a.key);
        if (open) { open.done.push(resolve); return; }
        queue = [...queue, { ...a, done: [resolve] }];
        emit();
    });
}

export const wasDeclined = (key: string): boolean => declined.has(key);
/** The question for this is on screen (or queued): a later call waits for the same answer. */
export const isAsking = (key: string): boolean => queue.some((q) => q.key === key);

export function answerAsk(ok: boolean): void {
    const cur = queue[0];
    if (!cur) return;
    queue = queue.slice(1);
    if (!ok) declined.add(cur.key);
    emit();
    for (const d of cur.done) d(ok);
}

/** Tests only. */
export function _resetAsk(): void { queue = []; declined.clear(); }
export const _pendingAsk = (): Ask | null => queue[0] ?? null;

export const subscribeAsk = (l: () => void) => { listeners.add(l); return () => { listeners.delete(l); }; };
export const askQueue = () => queue;
