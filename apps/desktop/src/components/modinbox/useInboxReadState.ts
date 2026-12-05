import { useCallback, useEffect, useRef, useState } from 'react';
import { secureLocalStore } from '../../utils/secureLocalStore';
import { EMPTY_READ, parseReadMap, pruneRead, type ReadMap } from './modInboxRows';

/**
 * The Mod inbox's read / unread marks (INBOX-EMAIL-SPEC rule 1): `{ itemKey: readAtMs }` per account and server, on THIS device
 * only, in the encrypted secureLocalStore. The server never sees it (no route, no metadata) and it does not sync between devices.
 * Not in the encrypted backup either (backupRegistry `cl_mi_read_v1_`): short-lived triage state, pruned as items close.
 *
 * Writes happen only on a moderator's own action (opening an item, Mark as read / unread, Delete), never on mount, and only once
 * the account's encrypted records are loaded (secureLocalStore.isAccountReady): before that the store reads empty for this
 * account and a write would replace the real marks with whatever this screen happened to hold.
 */
const storeKey = (userId: string, serverId: string) => `cl_mi_read_v1_${userId}_${serverId}`;

function readStored(userId: string | null, serverId: string): ReadMap {
    if (!userId) return EMPTY_READ;
    try { return parseReadMap(secureLocalStore.getItem(storeKey(userId, serverId))); } catch { return EMPTY_READ; }
}

function writeStored(userId: string, serverId: string, map: ReadMap): void {
    try {
        if (!secureLocalStore.isAccountReady(userId)) return;
        if (Object.keys(map).length === 0) secureLocalStore.removeItem(storeKey(userId, serverId));
        else secureLocalStore.setItem(`cl_mi_read_v1_${userId}_${serverId}`, JSON.stringify(map));
    } catch { /* a locked store: the marks live for this session only */ }
}

export interface InboxReadState {
    read: ReadMap;
    /**
     * Apply a change made by the moderator. `listed` (the keys the inbox currently lists, when it has loaded) prunes marks for
     * items that are gone in the same write.
     */
    update: (fn: (m: ReadMap) => ReadMap, listed?: ReadonlySet<string> | null) => void;
}

export function useInboxReadState(userId: string | null, serverId: string): InboxReadState {
    const [read, setRead] = useState<ReadMap>(() => readStored(userId, serverId));
    const ref = useRef(read);

    // A different account or server reads its own marks; a cold account (just signed in) is read again once it is ready.
    useEffect(() => {
        let live = true;
        const load = () => { const m = readStored(userId, serverId); ref.current = m; setRead(m); };
        load();
        void secureLocalStore.whenAccountReady?.().then(() => { if (live) load(); }).catch(() => undefined);
        return () => { live = false; };
    }, [userId, serverId]);

    const update = useCallback((fn: (m: ReadMap) => ReadMap, listed?: ReadonlySet<string> | null) => {
        const prev = ref.current;
        let next = fn(prev);
        if (listed) next = pruneRead(next, listed);
        if (next === prev) return;
        ref.current = next;
        setRead(next);
        if (userId) writeStored(userId, serverId, next);
    }, [userId, serverId]);

    return { read, update };
}
