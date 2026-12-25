/** This window's copy of the transfers the main process runs (contract §32), for the transfers window and the apps' events. */
import { isAbilityOff, onAbilitiesOff } from '../off';
import { callFiles, nativeFiles, type TransferView } from './native';
export type { TransferView };

let items: readonly TransferView[] = [];
const listeners = new Set<() => void>();
const changes = new Set<(t: TransferView) => void>();
let unsubscribe: (() => void) | null = null;

const tell = () => { for (const l of [...listeners]) l(); };

function take(t: TransferView): void {
    if (!t || typeof t.id !== 'string') return;
    const at = items.findIndex((x) => x.id === t.id);
    items = at < 0 ? [...items, t] : items.map((x, i) => (i === at ? t : x));
    tell();
    for (const c of [...changes]) c(t);
}

/** Safe to call often; listens once. */
export function listenForTransfers(): void {
    const n = nativeFiles();
    if (!n || unsubscribe) return;
    unsubscribe = n.onTransfer(take);
    // A reloaded window finds what the member said may go on.
    void callFiles<TransferView[]>('list').then((all) => all.forEach(take)).catch(() => { /* none */ });
}

export const transfers = (): readonly TransferView[] => items;
export const subscribeTransfers = (l: () => void): (() => void) => { listeners.add(l); return () => { listeners.delete(l); }; };
export const onTransferChange = (c: (t: TransferView) => void): (() => void) => { changes.add(c); return () => { changes.delete(c); }; };
export const hasRunningTransfer = (installId: string): boolean => items.some((t) => t.installId === installId && t.state === 'running');
export const runningCount = (installId: string): number => items.filter((t) => t.installId === installId && t.state === 'running').length;

const act = (op: string, args: object) => { void callFiles(op, args).catch(() => { /* gone already */ }); };
export const cancelTransfer = (id: string) => act('cancel', { id });
export const resumeTransfer = (id: string) => act('resume', { id });
export const keepTransfer = (id: string, keep: boolean) => act('keep', { id, keep });
export function removeTransfer(id: string): void {
    act('remove', { id });
    items = items.filter((t) => t.id !== id);
    tell();
}
/** Signing out, or the ability switched off: nothing goes on. */
export function cancelAllTransfers(): void {
    if (!nativeFiles()) return;
    act('cancel-all', {});
    items = [];
    tell();
}
onAbilitiesOff(() => { if (isAbilityOff('files')) cancelAllTransfers(); });

export function _resetTransfersForTests(): void { items = []; unsubscribe?.(); unsubscribe = null; listeners.clear(); changes.clear(); }
