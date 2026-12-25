/**
 * `files.saveMany` in the window (contract §32.7): what the question and the progress window show. One at a time.
 * The names are the ones the main process planned; the bytes go straight on to it and are never kept here.
 */
export type ManyState = 'saved' | 'renamed' | 'failed' | 'canceled';
export type ManyReason = 'disk_full' | 'no_permission' | 'write';

export interface ManyItem {
    /** The name it will be given, and the name it got when the folder had that one already. */
    name: string;
    finalName?: string;
    size: number;
    written: number;
    state?: ManyState;
    reason?: ManyReason;
}

export interface ManyView {
    /** The app frame it belongs to. */
    owner: object;
    appName: string;
    phase: 'ask' | 'folder' | 'saving' | 'done';
    items: readonly ManyItem[];
    answer: (yes: boolean) => void;
    cancel: () => void;
}

let current: ManyView | null = null;
const listeners = new Set<() => void>();
const changed = () => { for (const l of listeners) l(); };

export const currentMany = (): ManyView | null => current;
export const subscribeMany = (l: () => void) => { listeners.add(l); return () => { listeners.delete(l); }; };
/** A question or a save is on screen; a finished one may be replaced. */
export const manyBusy = (): boolean => !!current && current.phase !== 'done';

/** Shows the question. Resolves with the member's answer. */
export function askMany(o: { owner: object; appName: string; items: ManyItem[]; cancel: () => void }): Promise<boolean> {
    return new Promise((resolve) => {
        let answered = false;
        current = {
            ...o, phase: 'ask',
            answer: (yes) => {
                if (answered) return;
                answered = true;
                if (yes) setMany(o.owner, { phase: 'folder' }); else closeMany(o.owner);
                resolve(yes);
            },
        };
        changed();
    });
}

export function setMany(owner: object, patch: Partial<Pick<ManyView, 'phase' | 'items'>>): void {
    if (current?.owner !== owner) return;
    current = { ...current, ...patch };
    if (current.phase === 'saving' && current.items.every((i) => i.state)) current.phase = 'done';
    changed();
}

export function setManyItem(owner: object, index: number, patch: Partial<ManyItem>): void {
    if (current?.owner !== owner || !current.items[index]) return;
    setMany(owner, { items: current.items.map((it, i) => (i === index ? { ...it, ...patch } : it)) });
}

export function closeMany(owner?: object): void {
    if (!current || (owner && current.owner !== owner)) return;
    current = null;
    changed();
}

/** The app closed: a question is answered no; a save that was running shows what was not written. */
export function abandonMany(owner: object): void {
    if (current?.owner !== owner) return;
    if (current.phase === 'ask' || current.phase === 'folder') { current.answer(false); closeMany(owner); return; }
    setMany(owner, { items: current.items.map((i) => (i.state ? i : { ...i, state: 'canceled' })) });
}
