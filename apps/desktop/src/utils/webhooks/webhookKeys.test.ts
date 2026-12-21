import { describe, expect, it, vi, beforeEach } from 'vitest';

const store = new Map<string, string>();
vi.mock('../secureLocalStore', () => ({
    default: {
        getItem: (k: string) => store.get(k) ?? null,
        setItem: (k: string, v: string) => { store.set(k, v); },
        removeItem: (k: string) => { store.delete(k); },
    },
}));

import { fragmentOf, makeSealedKey, savedUrl, saveUrl } from './webhookKeys';

const hex = (h: string) => Uint8Array.from(h.match(/../g)!.map((b) => parseInt(b, 16)));

describe('makeSealedKey', () => {
    it('matches the bot-protocol vector (seed → public key and #sk= fragment)', () => {
        const k = makeSealedKey(hex('0130643ff346aa49ae49da53bc23a3d39f6478d60358c0121d7811ba8922601f'));
        expect(k.signingPubB64).toBe('pGROrN1UMIOcWqqsXz7sCzzQNbdUYVOBCMFfjPFhsFg=');
        expect(k.fragment).toBe('#sk=ATBkP_NGqkmuSdpTvCOj059keNYDWMASHXgRuokiYB8');
        expect(k.seedB64Url).toBe('ATBkP_NGqkmuSdpTvCOj059keNYDWMASHXgRuokiYB8');
    });

    it('makes a fresh 32-byte key each time when no seed is given', () => {
        const a = makeSealedKey();
        const b = makeSealedKey();
        expect(a.seedB64Url).toHaveLength(43);
        expect(a.seedB64Url).not.toBe(b.seedB64Url);
        expect(atob(a.signingPubB64)).toHaveLength(32);
    });

    it('refuses a seed of the wrong length', () => {
        expect(() => makeSealedKey(new Uint8Array(31))).toThrow();
    });
});

describe('fragmentOf', () => {
    it('finds the seed fragment at the end of a Sealed URL', () => {
        const url = 'https://api.cipherline.chat/v1/webhooks/abc/tok#sk=ATBkP_NGqkmuSdpTvCOj059keNYDWMASHXgRuokiYB8';
        expect(fragmentOf(url)).toBe('#sk=ATBkP_NGqkmuSdpTvCOj059keNYDWMASHXgRuokiYB8');
    });
    it('returns null for a Plain URL, a short fragment or nothing', () => {
        expect(fragmentOf('https://x/v1/webhooks/a/b')).toBeNull();
        expect(fragmentOf('https://x/v1/webhooks/a/b#sk=short')).toBeNull();
        expect(fragmentOf(null)).toBeNull();
    });
});

describe('saved URLs', () => {
    beforeEach(() => store.clear());

    it('keeps URLs per account and per webhook, and forgets on null', () => {
        saveUrl('u1', 'w1', 'https://x/v1/webhooks/w1/t');
        expect(savedUrl('u1', 'w1')).toBe('https://x/v1/webhooks/w1/t');
        expect(savedUrl('u2', 'w1')).toBeNull();
        saveUrl('u1', 'w1', null);
        expect(savedUrl('u1', 'w1')).toBeNull();
    });

    it('ignores a missing account and junk in the store', () => {
        saveUrl(null, 'w1', 'https://x');
        expect(store.size).toBe(0);
        store.set('cipherline_webhook_urls_u1', '{not json');
        expect(savedUrl('u1', 'w1')).toBeNull();
        store.set('cipherline_webhook_urls_u1', JSON.stringify({ w1: 'javascript:alert(1)' }));
        expect(savedUrl('u1', 'w1')).toBeNull();
    });
});
