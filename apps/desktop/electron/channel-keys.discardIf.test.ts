import { describe, it, expect, vi } from 'vitest';
import { createHash } from 'node:crypto';

const mem = new Map<string, string>();
vi.mock('./storage', () => ({
    secureStore: {
        get: (k: string) => mem.get(k) ?? null,
        set: (k: string, v: string) => { mem.set(k, v); },
        setMany: (entries: Record<string, string>) => { for (const [k, v] of Object.entries(entries)) mem.set(k, v); },
        delete: (k: string) => { mem.delete(k); },
        keysWithPrefix: (p: string) => [...mem.keys()].filter(k => k.startsWith(p)),
    },
}));

import { setChannelKey, getChannelKeyFingerprint, discardChannelKeyIfFingerprint } from './channel-keys';

const CID = '00000000-0000-4000-8000-0000000000aa';
const k = (n: number) => Buffer.alloc(32, n).toString('base64');
const rotatesAt = new Date(Date.now() + 86_400_000);

describe('discardChannelKeyIfFingerprint (rotation loser, 2026-11-28 review finding 3)', () => {
    it('discards the epoch only while it still holds the named key', () => {
        setChannelKey(CID, 5, k(1), rotatesAt);
        const mine = getChannelKeyFingerprint(CID, 5)!;
        expect(mine).toBeTruthy();
        // the winner's key was installed over ours meanwhile
        setChannelKey(CID, 5, k(2), rotatesAt, { replaceIfFingerprintB64: getFp(k(2)) });
        expect(getChannelKeyFingerprint(CID, 5)).not.toBe(mine);
        expect(discardChannelKeyIfFingerprint(CID, 5, mine)).toBe(false);
        expect(getChannelKeyFingerprint(CID, 5)).toBeTruthy(); // the winner's key survives
        const winner = getChannelKeyFingerprint(CID, 5)!;
        expect(discardChannelKeyIfFingerprint(CID, 5, winner)).toBe(true);
        expect(getChannelKeyFingerprint(CID, 5)).toBeNull();
        expect(discardChannelKeyIfFingerprint(CID, 5, winner)).toBe(false); // nothing held
    });
});

/** Same fingerprint main uses: SHA-256 of the raw key, base64. */
function getFp(keyB64: string): string {
    return createHash('sha256').update(Buffer.from(keyB64, 'base64')).digest('base64');
}
