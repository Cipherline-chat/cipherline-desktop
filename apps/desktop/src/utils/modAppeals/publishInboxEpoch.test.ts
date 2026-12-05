import { describe, expect, it, vi } from 'vitest';
import { b64, deriveDropBox } from './dropBox';
import { publishInboxEpochKey, publishInboxEpochKeyWithRetry, type KeyIo } from './modInboxKeys';

const CH = '22222222-2222-4222-8222-222222222222';
const K2 = new Uint8Array(32).fill(2);
const K3 = new Uint8Array(32).fill(3);

type Io = Pick<KeyIo, 'keyB64' | 'listKeys' | 'publish'>;
const io = (o: { keys?: Record<number, Uint8Array>; published?: Array<{ epoch: number; pubB64: string }>; publish?: Io['publish']; listKeys?: Io['listKeys'] } = {}): Io & { calls: string[] } => {
    const calls: string[] = [];
    const published = o.published ?? [];
    const keys = o.keys ?? { 2: K2 };
    return {
        calls,
        keyB64: async (_c, epoch) => (keys[epoch] ? b64(keys[epoch]) : null),
        listKeys: o.listKeys ?? (async () => ({ ok: true, keys: published })),
        publish: o.publish ?? (async (epoch, pubB64) => { calls.push(`publish:${epoch}`); published.push({ epoch, pubB64 }); return { ok: true, matches: true }; }),
    };
};

describe('publishInboxEpochKey (a rotator publishes the drop box of the epoch it just minted)', () => {
    it('publishes the PUBLIC half derived from the held epoch key when nobody has', async () => {
        const x = io();
        expect(await publishInboxEpochKey(x, CH, 2)).toBe('published');
        expect(x.calls).toEqual(['publish:2']);
        const want = b64((await deriveDropBox(K2, CH, 2)).inboxPub);
        expect((await x.listKeys() as { keys: Array<{ pubB64: string }> }).keys[0].pubB64).toBe(want);
    });
    it('does not republish an epoch that is already published with our derivation', async () => {
        const box = await deriveDropBox(K2, CH, 2);
        const x = io({ published: [{ epoch: 2, pubB64: b64(box.inboxPub) }] });
        expect(await publishInboxEpochKey(x, CH, 2)).toBe('already');
        expect(x.calls).toEqual([]);
    });
    it('reports a swapped published key instead of overwriting it', async () => {
        const other = await deriveDropBox(K3, CH, 2);
        const x = io({ published: [{ epoch: 2, pubB64: b64(other.inboxPub) }] });
        expect(await publishInboxEpochKey(x, CH, 2)).toBe('mismatch');
        expect(x.calls).toEqual([]);
    });
    it('reports a first-writer-wins loss as a mismatch (the stored key is not ours)', async () => {
        const x = io({ publish: async () => ({ ok: true, matches: false }) });
        expect(await publishInboxEpochKey(x, CH, 2)).toBe('mismatch');
    });
    it('never publishes for an epoch whose key this device does not hold (no keyless state)', async () => {
        const x = io({ keys: { 1: K2 } });
        expect(await publishInboxEpochKey(x, CH, 2)).toBe('no_key');
        expect(x.calls).toEqual([]);
    });
    it('answers offline when the key list or the publish fails', async () => {
        expect(await publishInboxEpochKey(io({ listKeys: async () => ({ ok: false, code: 'NETWORK' }) }), CH, 2)).toBe('offline');
        expect(await publishInboxEpochKey(io({ publish: async () => ({ ok: false, code: 'NETWORK' }) }), CH, 2)).toBe('offline');
    });
});

describe('publishInboxEpochKeyWithRetry', () => {
    it('retries a transient failure and then publishes', async () => {
        let n = 0;
        const calls: string[] = [];
        const x = io({ publish: async (e) => { if (n++ < 1) return { ok: false, code: 'NETWORK' }; calls.push(`publish:${e}`); return { ok: true, matches: true }; } });
        const sleep = vi.fn(async () => undefined);
        expect(await publishInboxEpochKeyWithRetry(x, CH, 2, [0, 10, 20], sleep)).toBe('published');
        expect(sleep).toHaveBeenCalledTimes(1);
        expect(calls).toEqual(['publish:2']);
    });
    it('does not retry a definitive answer', async () => {
        const sleep = vi.fn(async () => undefined);
        expect(await publishInboxEpochKeyWithRetry(io({ keys: {} }), CH, 2, [0, 10, 20], sleep)).toBe('no_key');
        expect(sleep).not.toHaveBeenCalled();
    });
    it('gives up as offline after the ladder and never throws', async () => {
        const x = io({ listKeys: async () => { throw new Error('boom'); } });
        expect(await publishInboxEpochKeyWithRetry(x, CH, 2, [0, 1], async () => undefined)).toBe('offline');
    });
});
