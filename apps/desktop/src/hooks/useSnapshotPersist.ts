import { useCallback, useEffect, useRef } from 'react';
import { secureLocalStore } from '../utils/secureLocalStore';
import { useCoalescedPersist } from './useCoalescedPersist';

/** `{}`, `[]` or `0`. */
export function isEmptySnapshot(value: unknown): boolean {
    if (typeof value === 'number') return value === 0;
    return !value || Object.keys(value as object).length === 0;
}

/**
 * Coalesced persist for small badge state (unread / mention counters).
 *
 * Unlike the message caches, an empty value here is a real state ("everything is
 * read") and must be written. It is only skipped while nothing non-empty has been
 * seen for this key since mount — the shape of a store that read as empty
 * because it was not readable yet, where writing would clobber good data.
 */
export function useSnapshotPersist(key: string | null, value: object | number, canWrite: () => boolean): void {
    const seenKeyRef = useRef<string | null>(null);
    useEffect(() => {
        if (key && !isEmptySnapshot(value)) seenKeyRef.current = key;
    }, [key, value]);
    const write = useCallback((k: string, v: unknown) => {
        if (!canWrite()) return;
        if (isEmptySnapshot(v) && seenKeyRef.current !== k) return;
        secureLocalStore.setItem(k, JSON.stringify(v));
    }, [canWrite]);
    useCoalescedPersist(key, value as unknown as Record<string, unknown>, { skipEmpty: false, write });
}
