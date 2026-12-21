import { useSyncExternalStore } from 'react';
import type { WebController, WebSnapshot } from './webController';

const none = (): (() => void) => () => undefined;
export function useWebSnapshot(c: WebController | null): WebSnapshot | null {
    return useSyncExternalStore(c ? c.subscribe : none, () => (c ? c.snapshot() : null), () => null);
}
