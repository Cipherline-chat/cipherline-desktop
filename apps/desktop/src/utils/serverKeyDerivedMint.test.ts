import { describe, it, expect, beforeEach, vi } from 'vitest';
import { randomBytes, randomUUID } from 'crypto';

// A derived mint through the real channel-keys store: same epoch rules as a random mint, key = derive(anchor).
const store = new Map<string, string>();
vi.mock('../../electron/storage', () => ({
    secureStore: {
        get: (k: string) => store.get(k) ?? null,
        set: (k: string, v: string) => { store.set(k, v); },
        setDeferred: (k: string, v: string) => { store.set(k, v); },
        setMany: (entries: Record<string, string>) => { for (const [k, v] of Object.entries(entries)) store.set(k, v); },
        delete: (k: string) => { store.delete(k); },
        deleteDeferred: (k: string) => { store.delete(k); },
        batch: <T>(fn: () => T): T => fn(),
        keys: () => [...store.keys()],
        keysWithPrefix: (p: string) => [...store.keys()].filter(k => k.startsWith(p)),
        whenDurable: async () => {},
    },
}));

const keys = await import('../../electron/channel-keys');
const { deriveFromAnchor } = await import('../../electron/server-key');
const { fingerprintOfKey } = await import('../../electron/key-links');
beforeEach(() => store.clear());

describe('rotateChannelKey with a derived key', () => {
    const srv = randomUUID(); const ch = randomUUID(); const anchor = randomBytes(32);
    it('installs exactly the key a joiner derives, at the next epoch', () => {
        keys.setChannelKey(ch, 1, randomBytes(32).toString('base64'), new Date(Date.now() + 1e9));
        const r = keys.rotateChannelKey(ch, undefined, (e) => deriveFromAnchor(anchor, srv, ch, e));
        expect(r.epoch).toBe(2);
        const joiner = deriveFromAnchor(anchor, srv, ch, 2);
        expect(r.keyB64).toBe(joiner.toString('base64'));
        expect(keys.getChannelKeyFingerprint(ch, 2)).toBe(fingerprintOfKey(joiner));
    });
    it('a second device deriving the same epoch gets the same key (no conflict)', () => {
        const a = keys.rotateChannelKey(ch, 5, (e) => deriveFromAnchor(anchor, srv, ch, e));
        const b = deriveFromAnchor(anchor, srv, ch, 5);
        expect(keys.setChannelKey(ch, 5, b.toString('base64'), new Date(Date.now() + 1e9))).toBe('duplicate');
        expect(a.keyB64).toBe(b.toString('base64'));
    });
    it('refuses a key of the wrong size', () => {
        expect(() => keys.rotateChannelKey(ch, 7, () => Buffer.alloc(16))).toThrow();
    });
    it('different anchor key = different channel key (a removed member cannot derive the new epoch)', () => {
        const other = randomBytes(32);
        expect(deriveFromAnchor(other, srv, ch, 9).equals(deriveFromAnchor(anchor, srv, ch, 9))).toBe(false);
    });
});
