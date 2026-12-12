/**
 * Electron → Cipherline Next hand-over of the page's encrypted key/value store.
 *
 * `kv_enc` records are `{ o, b }`, where `b` is AES-256-GCM ciphertext under
 * the device master key (HKDF per account). Nothing in them is bound to the
 * page's origin, and Next adopts Electron's master key. So they move verbatim
 * as base64: nothing is decrypted here, and no plaintext leaves the store.
 *
 *  - Electron, last run: `collectKvRows()` after a final flush; main writes
 *    them into `next-handover.json` (electron/next-handover.ts).
 *  - Next, first run: `restoreFromHandover()` runs BEFORE `secureLocalStore.hydrate()`.
 *    It takes the rows from the host once, replaces `kv_enc` with them in one
 *    transaction, and reports back. On Electron, `handoverTake` does not exist,
 *    so this is a no-op.
 */
import { openDb, KV_STORE } from './attachmentCache';

export interface HandoverRow { k: string; o: string | null; b: string }

const toB64 = (u: Uint8Array): string => {
    let s = '';
    for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode(...u.subarray(i, i + 0x8000));
    return btoa(s);
};
const fromB64 = (s: string): Uint8Array => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

/** Every raw `kv_enc` record, still sealed. A malformed record is skipped, not guessed at. */
export async function collectKvRows(): Promise<HandoverRow[]> {
    const db = await openDb();
    return new Promise((resolve, reject) => {
        const rows: HandoverRow[] = [];
        const tx = db.transaction(KV_STORE, 'readonly');
        const req = tx.objectStore(KV_STORE).openCursor();
        req.onsuccess = () => {
            const c = req.result;
            if (!c) return;
            const v = c.value as { o?: unknown; b?: unknown } | null;
            if (typeof c.key === 'string' && v && v.b instanceof Uint8Array && v.b.length > 0 && (v.o === null || typeof v.o === 'string')) {
                rows.push({ k: c.key, o: v.o, b: toB64(v.b) });
            }
            c.continue();
        };
        tx.oncomplete = () => resolve(rows);
        tx.onerror = () => reject(tx.error);
    });
}

const isRow = (r: unknown): r is HandoverRow => {
    const x = r as HandoverRow;
    return !!x && typeof x.k === 'string' && x.k.length > 0 && (x.o === null || typeof x.o === 'string') && typeof x.b === 'string' && x.b.length > 0;
};

/** Replaces `kv_enc` with the given rows in ONE transaction (all or nothing). */
export async function writeKvRows(rows: HandoverRow[]): Promise<void> {
    const decoded = rows.map((r) => ({ k: r.k, v: { o: r.o, b: fromB64(r.b) } }));
    const db = await openDb();
    await new Promise<void>((resolve, reject) => {
        const tx = db.transaction(KV_STORE, 'readwrite');
        const store = tx.objectStore(KV_STORE);
        // A fresh Next profile has nothing here that its new key could read, so
        // nothing of value is lost; clearing keeps stale records from lingering.
        store.clear();
        for (const { k, v } of decoded) store.put(v, k);
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
        tx.onabort = () => reject(tx.error ?? new Error('aborted'));
    });
}

type Bridge = { handoverTake?: () => Promise<unknown>; handoverDone?: (ok: boolean) => Promise<unknown> };

/** Next's first boot after adopting Electron's profile. Never throws. */
export async function restoreFromHandover(bridge: Bridge | undefined = typeof window === 'undefined' ? undefined : window.electronAPI): Promise<'none' | 'restored' | 'failed'> {
    if (typeof bridge?.handoverTake !== 'function') return 'none';
    let rows: unknown;
    try { rows = await bridge.handoverTake(); } catch { return 'none'; }
    if (!Array.isArray(rows)) return 'none';
    let ok = false;
    try {
        if (!rows.every(isRow)) throw new Error('malformed hand-over rows');
        await writeKvRows(rows);
        ok = true;
    } catch (e) {
        console.error('[handover] restore failed; it will be retried next launch', e);
    }
    try { await bridge.handoverDone?.(ok); } catch { /* the host retries from its pending file */ }
    return ok ? 'restored' : 'failed';
}
