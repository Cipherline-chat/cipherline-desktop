import { describe, it, expect, vi } from 'vitest';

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

import { setChannelKey, getChannelKey, listChannelEpochs, exportAllChannelKeys, installTransferredChannelKeys } from './channel-keys';

const A = '00000000-0000-4000-8000-0000000000b1';
const B = '00000000-0000-4000-8000-0000000000b2';
const C = '00000000-0000-4000-8000-0000000000b3';
const D = '00000000-0000-4000-8000-0000000000b4';
const k = (n: number) => Buffer.alloc(32, n).toString('base64');
const hex = (n: number) => Buffer.alloc(32, n).toString('hex');
const when = new Date('2026-12-27T00:00:00.000Z');

describe('own-device transfer: channel keys (keys:v1)', () => {
    it('exports every held epoch in the stored form and installs only what is missing', () => {
        setChannelKey(A, 1, k(1), when);
        setChannelKey(A, 2, k(2), when);
        const rec = exportAllChannelKeys();
        expect(Object.keys(rec[A]).sort()).toEqual(['1', '2']);
        expect(rec[A]['2']).toEqual({ keyHex: hex(2), rotatesAt: when.toISOString() });

        // The receiving device (the module caches per channel, so it is modelled by channel B): holds epoch 1 with ANOTHER key
        // (never replaced) and lacks epoch 2. Channel C is one it holds nothing of.
        setChannelKey(B, 1, k(9), when);
        const incoming = {
            [B]: { '1': rec[A]['1'], '2': rec[A]['2'] },
            [C]: { '3': { keyHex: hex(7), rotatesAt: when.toISOString() } },
        };
        const r = installTransferredChannelKeys(incoming);
        expect(r.installed).toBe(2);
        expect(r.channels.sort()).toEqual([B, C].sort());
        expect(getChannelKey(B, 1)!.toString('base64')).toBe(k(9));
        expect(listChannelEpochs(B)).toEqual([1, 2]);
        expect(listChannelEpochs(C)).toEqual([3]);
        expect(installTransferredChannelKeys(incoming).installed).toBe(0);
    });

    it('ignores anything malformed without stopping the rest', () => {
        const r = installTransferredChannelKeys({
            'not-a-uuid': { '1': { keyHex: hex(1), rotatesAt: when.toISOString() } },
            [D]: {
                '0': { keyHex: hex(1), rotatesAt: when.toISOString() },
                '2000000': { keyHex: hex(1), rotatesAt: when.toISOString() },
                '1': { keyHex: 'zz', rotatesAt: when.toISOString() },
                '2': { keyHex: hex(1), rotatesAt: 'never' },
                '4': { keyHex: hex(4), rotatesAt: when.toISOString() },
            },
        });
        expect(r).toEqual({ installed: 1, channels: [D] });
        expect(listChannelEpochs(D)).toEqual([4]);
    });
});
