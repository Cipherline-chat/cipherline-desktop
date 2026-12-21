/**
 * Owner 2026-12-19: profile pictures must be there instantly after a restart. A restored picture used to cost a
 * full-size read, an unwrap, a decode and a re-encode to display size EVERY launch (~95 ms each at 4x CPU, and a
 * 1,000-member server queued ~1,400 of them). The on-disk entry now carries its display copy, read in batches.
 * These pin the cache half: what is stored, what a batch read returns, and that nothing is written in the clear.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';

const KEY_B64 = Buffer.from(new Uint8Array(32).fill(9)).toString('base64');
type TestGlobal = typeof globalThis & { window?: { electronAPI?: Record<string, unknown> } };
const JPEG = (fill: number, n = 64) => { const b = new Uint8Array(n).fill(fill); b.set([0xff, 0xd8, 0xff, 0xe0]); return b; };
const bytes = async (b: Blob) => new Uint8Array(await b.arrayBuffer());

async function wipeDb(): Promise<void> {
    await new Promise<void>(resolve => {
        const req = indexedDB.deleteDatabase('cipherline');
        req.onsuccess = () => resolve(); req.onerror = () => resolve(); req.onblocked = () => resolve();
    });
}
async function rawEntry(id: string): Promise<Record<string, unknown>> {
    const db = await new Promise<IDBDatabase>((res, rej) => { const r = indexedDB.open('cipherline'); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
    const v = await new Promise<Record<string, unknown>>(res => { const q = db.transaction('avatars_dec').objectStore('avatars_dec').get(id); q.onsuccess = () => res(q.result); });
    db.close();
    return v;
}

describe('avatar display copy in the on-disk cache', () => {
    beforeEach(async () => {
        vi.resetModules();
        const g = globalThis as TestGlobal;
        g.window = g.window ?? {};
        (g.window as unknown as Record<string, unknown>).electronAPI = { getBlobCacheKey: vi.fn(async () => ({ status: 'ok' as const, keyB64: KEY_B64 })) };
        await wipeDb();
    });

    it('stores the display copy beside the original; a batch read returns the copy, the full-size read the original', async () => {
        const cache = await import('./attachmentCache');
        const orig = new Blob([JPEG(1, 400)], { type: 'image/jpeg' });
        const small = new Blob([JPEG(2, 40)], { type: 'image/jpeg' });
        await cache.putAvatarBlob('a', orig, { display: { blob: small, edge: 128 } });

        const got = await cache.readAvatarsForDisplay(['a'], 128);
        expect(got.get('a')!.display).toBe(true);
        expect(await bytes(got.get('a')!.blob)).toEqual(JPEG(2, 40));
        expect(got.get('a')!.blob.type).toBe('image/jpeg');
        expect(await bytes((await cache.getAvatarBlob('a'))!)).toEqual(JPEG(1, 400));
    });

    it('never stores either copy in the clear', async () => {
        const cache = await import('./attachmentCache');
        await cache.putAvatarBlob('a', new Blob([JPEG(1, 400)]), { display: { blob: new Blob([JPEG(2, 40)]), edge: 128 } });
        const e = await rawEntry('a');
        for (const k of ['data', 't']) {
            const b = await bytes(e[k] as Blob);
            expect(b[0]).toBe(0x01); // TAG_WRAPPED
            expect(b.length).toBeGreaterThan(1 + 12 + 16);
        }
    });

    it('no blob-cache key: nothing is written at all (the picture stays memory-only)', async () => {
        (globalThis as TestGlobal).window!.electronAPI = { getBlobCacheKey: vi.fn(async () => ({ status: 'absent' as const })) } as never;
        const cache = await import('./attachmentCache');
        await cache.putAvatarBlob('a', new Blob([JPEG(1)]), { display: { blob: new Blob([JPEG(2)]), edge: 128 } });
        expect((await cache.readAvatarsForDisplay(['a'], 128)).size).toBe(0);
    });

    it('an entry made for another pixel ratio, or from before display copies, comes back as the original to shrink', async () => {
        const cache = await import('./attachmentCache');
        await cache.putAvatarBlob('old', new Blob([JPEG(3, 300)]));
        await cache.putAvatarBlob('hidpi', new Blob([JPEG(4, 300)]), { display: { blob: new Blob([JPEG(5, 30)]), edge: 256 } });
        const got = await cache.readAvatarsForDisplay(['old', 'hidpi'], 128);
        expect(got.get('old')!.display).toBe(false);
        expect(await bytes(got.get('old')!.blob)).toEqual(JPEG(3, 300));
        expect(got.get('hidpi')!.display).toBe(false);
        expect(await bytes(got.get('hidpi')!.blob)).toEqual(JPEG(4, 300));

        // Writing the copy back makes the next read cheap, and keeps the original.
        await cache.putAvatarDisplay('old', new Blob([JPEG(6, 20)]), 128, got.get('old')!.blob);
        const again = await cache.readAvatarsForDisplay(['old'], 128);
        expect(again.get('old')!.display).toBe(true);
        expect(await bytes(again.get('old')!.blob)).toEqual(JPEG(6, 20));
        expect(await bytes((await cache.getAvatarBlob('old'))!)).toEqual(JPEG(3, 300));
    });

    it('an original that IS the display copy (small or animated) is stored once and read as ready', async () => {
        const cache = await import('./attachmentCache');
        const one = new Blob([JPEG(7, 50)]);
        await cache.putAvatarBlob('same', one, { display: { blob: one, edge: 128 } });
        expect((await rawEntry('same')).t).toBeUndefined();
        const got = await cache.readAvatarsForDisplay(['same'], 128);
        expect(got.get('same')!.display).toBe(true);
        expect(await bytes(got.get('same')!.blob)).toEqual(JPEG(7, 50));
    });

    it('a batch keeps the caller order and leaves misses out', async () => {
        const cache = await import('./attachmentCache');
        for (const id of ['x', 'y', 'z']) await cache.putAvatarBlob(id, new Blob([JPEG(1)]), { display: { blob: new Blob([JPEG(2)]), edge: 128 } });
        const got = await cache.readAvatarsForDisplay(['z', 'missing', 'x', 'y'], 128);
        expect([...got.keys()]).toEqual(['z', 'x', 'y']);
    });

    it('banners and emojis (edge null) read the original as display, and are not listed as avatars', async () => {
        const cache = await import('./attachmentCache');
        await cache.putAvatarBlob('banner', new Blob([JPEG(8, 90)]), { kind: 'banner' });
        await cache.putAvatarBlob('emoji', new Blob([JPEG(9, 20)]), { kind: 'emoji' });
        await cache.putAvatarBlob('face', new Blob([JPEG(1)]), { display: { blob: new Blob([JPEG(2)]), edge: 128 } });
        const got = await cache.readAvatarsForDisplay(['banner'], null);
        expect(got.get('banner')!.display).toBe(true);
        expect(await bytes(got.get('banner')!.blob)).toEqual(JPEG(8, 90));
        expect(await cache.listCachedAvatarIds(10)).toEqual(['face']);
    });

    it('lists avatars most recently used first, capped', async () => {
        const cache = await import('./attachmentCache');
        const now = Date.now();
        const spy = vi.spyOn(Date, 'now');
        for (const [id, t] of [['old', now - 50_000], ['new', now], ['mid', now - 10_000]] as const) {
            spy.mockReturnValue(t);
            await cache.putAvatarBlob(id, new Blob([JPEG(1)]));
        }
        spy.mockRestore();
        expect(await cache.listCachedAvatarIds(10)).toEqual(['new', 'mid', 'old']);
        expect(await cache.listCachedAvatarIds(2)).toEqual(['new', 'mid']);
    });

    it('the prune byte budget counts the display copy too', async () => {
        const cache = await import('./attachmentCache');
        await cache.putAvatarBlob('a', new Blob([JPEG(1, 1000)]), { display: { blob: new Blob([JPEG(2, 1000)]), edge: 128 } });
        await cache.putAvatarBlob('b', new Blob([JPEG(1, 1000)]), { display: { blob: new Blob([JPEG(2, 1000)]), edge: 128 } });
        // Each entry is ~2 KB with its copy: a 3 KB budget keeps one.
        await cache.pruneAvatarCache(undefined, undefined, undefined, undefined, 3000);
        expect((await cache.listCachedAvatarIds(10)).length).toBe(1);
    });
});
