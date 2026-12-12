import { describe, it, expect, beforeEach, vi } from 'vitest';
import { openDb, KV_STORE } from './attachmentCache';
import { collectKvRows, restoreFromHandover, writeKvRows } from './kvHandover';

const put = async (k: string, v: unknown) => {
    const db = await openDb();
    await new Promise<void>((res, rej) => { const tx = db.transaction(KV_STORE, 'readwrite'); tx.objectStore(KV_STORE).put(v, k); tx.oncomplete = () => res(); tx.onerror = () => rej(tx.error); });
};
const all = async (): Promise<Record<string, unknown>> => {
    const db = await openDb();
    return new Promise((res) => {
        const out: Record<string, unknown> = {};
        const tx = db.transaction(KV_STORE, 'readonly');
        const r = tx.objectStore(KV_STORE).openCursor();
        r.onsuccess = () => { const c = r.result; if (c) { out[String(c.key)] = c.value; c.continue(); } };
        tx.oncomplete = () => res(out);
    });
};

describe('kv hand-over', () => {
    beforeEach(async () => { await writeKvRows([]); });

    it('moves every sealed record verbatim, bytes included', async () => {
        const big = new Uint8Array(100_000).map((_, i) => i % 251);
        await put('cipherline_token', { o: 'u1', b: new Uint8Array([1, 2, 3, 255]) });
        await put('theme', { o: null, b: big });
        await put('junk', { o: 5, b: 'not bytes' });          // malformed: skipped, never guessed at
        const rows = await collectKvRows();
        expect(rows.map((r) => r.k).sort()).toEqual(['cipherline_token', 'theme']);
        await writeKvRows([]);                                   // a fresh Next origin
        const done = vi.fn(async () => ({}));
        expect(await restoreFromHandover({ handoverTake: async () => rows, handoverDone: done })).toBe('restored');
        expect(done).toHaveBeenCalledWith(true);
        const got = await all();
        expect(Object.keys(got).sort()).toEqual(['cipherline_token', 'theme']);
        expect(got.cipherline_token).toEqual({ o: 'u1', b: new Uint8Array([1, 2, 3, 255]) });
        expect((got.theme as { b: Uint8Array }).b).toEqual(big);
    });

    it('replaces whatever was there (one transaction)', async () => {
        await put('stale', { o: null, b: new Uint8Array([9]) });
        await restoreFromHandover({ handoverTake: async () => [{ k: 'a', o: null, b: 'AQ==' }], handoverDone: async () => ({}) });
        expect(Object.keys(await all())).toEqual(['a']);
    });

    it('a malformed hand-over writes nothing and reports failure for a retry', async () => {
        await put('keep', { o: null, b: new Uint8Array([1]) });
        const done = vi.fn(async () => ({}));
        expect(await restoreFromHandover({ handoverTake: async () => [{ k: 'a', o: null, b: 'AQ==' }, { k: '', o: null, b: 'AQ==' }], handoverDone: done })).toBe('failed');
        expect(done).toHaveBeenCalledWith(false);
        expect(Object.keys(await all())).toEqual(['keep']);
        expect(await restoreFromHandover({ handoverTake: async () => [{ k: 'a', o: null, b: '%%%' }], handoverDone: done })).toBe('failed');
        expect(Object.keys(await all())).toEqual(['keep']);
    });

    it('is a no-op on Electron and when nothing is pending', async () => {
        expect(await restoreFromHandover(undefined)).toBe('none');
        expect(await restoreFromHandover({})).toBe('none');
        const done = vi.fn();
        expect(await restoreFromHandover({ handoverTake: async () => null, handoverDone: done })).toBe('none');
        expect(done).not.toHaveBeenCalled();
    });
});
