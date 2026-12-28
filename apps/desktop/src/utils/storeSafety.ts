/**
 * Is the store that just opened the one that was here before?
 *
 * When one of the store's bookkeeping files is damaged, the browser engine
 * deletes all of it and opens an empty one, and an empty store looks exactly
 * like a new install. The host process keeps a safe copy and knows whether a
 * store was here (electron/store-safety.ts; apps/desktop-host/src/store_safety.rs
 * in the Rust app). This is the page's half: it reports each open and the load,
 * and passes the answer on:
 *   ok       go on.
 *   restart  the store was emptied and a copy can be put back. That needs a
 *            restart, because the engine holds the files.
 *   lost     nothing readable is left to put back: StoreLostScreen.
 * After anything but "ok" the database does not open again in this run, so
 * every write stays in memory and nothing is acknowledged or backed up
 * (secureLocalStore's `storeUnread`).
 *
 * Without the bridge (the website, tests, an older host) all of this is a no-op.
 */
import type { StoreHealthStatus } from './secureLocalStore';

export type StoreVerdict = 'ok' | 'restart' | 'lost';

export interface StoreNotice { kind: 'restored' | 'cut'; at: number | null }
/** Backups that may hold what this device lost: see services/backupLossGuard.ts. */
export interface StoreBackupHold { at: number; copyAt: number | null }
export interface StoreSafetyInfo { lost: boolean; space: boolean; notice: StoreNotice | null; hold: StoreBackupHold | null }

export interface StoreSafetyBridge {
    info: () => Promise<StoreSafetyInfo | null>;
    opened: (created: boolean) => Promise<StoreVerdict>;
    loaded: (report: { status: StoreHealthStatus; records: number }) => Promise<StoreVerdict>;
    retry: () => Promise<boolean>;
    accept: () => Promise<boolean>;
    seenNotice: () => Promise<void>;
    releaseHold: () => Promise<void>;
    forget: () => Promise<void>;
    showFolder: () => Promise<void>;
}

/** The store this device had is gone. Its name is what diagnostics show. */
export class StoreLostError extends Error {
    constructor() {
        super('store_lost');
        this.name = 'StoreLost';
    }
}

export function storeSafetyBridge(): StoreSafetyBridge | null {
    return (typeof window === 'undefined' ? undefined : window.electronAPI?.storeSafety) ?? null;
}

let verdict: StoreVerdict = 'ok';
let info: StoreSafetyInfo | null = null;
let asked: Promise<void> | null = null;
const listeners = new Set<() => void>();

export const storeVerdict = (): StoreVerdict => verdict;
/** What the host said when the store was last opened or loaded. */
export const storeSafetyInfo = (): StoreSafetyInfo | null => info;

/** Called once when the store turns out to be gone, at start or in the middle of a run. */
export function onStoreLost(fn: () => void): () => void {
    if (verdict !== 'ok') fn();
    listeners.add(fn);
    return () => { listeners.delete(fn); };
}

function settle(v: StoreVerdict): StoreVerdict {
    if (verdict === 'ok' && (v === 'restart' || v === 'lost')) {
        verdict = v;
        for (const fn of [...listeners]) { try { fn(); } catch { /* isolate */ } }
    }
    return verdict;
}

/** The host not answering must never keep a healthy store closed. */
const orOk = (p: Promise<StoreVerdict>): Promise<StoreVerdict> =>
    p.catch((e) => { console.error('[storeSafety] the host did not answer', e); return 'ok' as const; });

/** Before the database is opened. Throws when opening it would show an empty one. */
export async function storeMayOpen(bridge: StoreSafetyBridge): Promise<void> {
    asked ??= bridge.info().then((i) => { info = i; if (i?.lost) settle('lost'); }, (e) => { console.error('[storeSafety] the host did not answer', e); });
    await asked;
    if (verdict !== 'ok') throw new StoreLostError();
}

/** After it opened. Throws when it is not the store that was here. */
export async function storeOpened(bridge: StoreSafetyBridge, created: boolean): Promise<void> {
    if (settle(await orOk(bridge.opened(created))) !== 'ok') throw new StoreLostError();
}

/** After the records were read, or failed to be. */
export async function storeLoaded(status: StoreHealthStatus, records: number): Promise<StoreVerdict> {
    const bridge = storeSafetyBridge();
    if (!bridge) return 'ok';
    const v = settle(await orOk(bridge.loaded({ status, records })));
    // A copy that was put back is only confirmed now, with what to say about it.
    info = await bridge.info().catch(() => info);
    return v;
}

/** The member has read the notice about a copy that was put back. */
export function storeNoticeSeen(): void {
    if (info) info = { ...info, notice: null };
    void storeSafetyBridge()?.seenNotice().catch(() => {});
}

/** Backups may be written again: one was restored here. */
export async function releaseStoreBackupHold(): Promise<void> {
    if (!info?.hold) return;
    info = { ...info, hold: null };
    await storeSafetyBridge()?.releaseHold().catch(() => {});
}

/** @internal */
export function _resetStoreSafetyForTest(): void { verdict = 'ok'; info = null; asked = null; listeners.clear(); }
