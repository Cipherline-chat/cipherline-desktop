import { useSyncExternalStore } from 'react';
import { waitingStore, type WaitingEntry } from '../utils/modState/waitingStore';

/** My own undecided join requests (utils/modState/waitingStore.ts). */
export const useWaitingEntries = (): readonly WaitingEntry[] => useSyncExternalStore(waitingStore.subscribe, waitingStore.get, waitingStore.get);

export function useWaitingFor(serverId: string | null | undefined): WaitingEntry | null {
    const all = useWaitingEntries();
    return serverId ? all.find((e) => e.serverId === serverId) ?? null : null;
}
