import { describe, expect, it } from 'vitest';
import { randomBytes, webcrypto } from 'crypto';
import {
    fingerprintOfKey, makeHistoryLink, makeInviteCopy, newInviteSecret, openHistoryLink, openInviteCopy,
} from './key-links';

const K1 = Buffer.alloc(32, 0x11);
const K2 = Buffer.alloc(32, 0x22);
const N = Buffer.alloc(12, 0x07);
const CH = '0b4f5c1e-8d2a-4c3b-9e7f-1a2b3c4d5e6f';
const SECRET = 'MzMzMzMzMzMzMzMzMzMzMzMzMzMzMzMzMzMzMzMzMzM'; // 32 x 0x33, base64url
const CODE = 'zKKaUldlWXo';

// GOLDEN VECTORS: literals on purpose (see the kv-crypto note in .claude/rules/desktop.md).
// The phone core (cl-sync) must produce and open exactly these bytes.
const FP1 = 'AtRJox+7JnyPNS6ZaKeePl/JXBu+qlAv1kVOveWkvtw=';
const FP2 = 'n3LqDPSVNuPGbHh/cFGG35pDeAg3U66VNtZbOtf83cQ=';
const LINK_1_UNDER_2 = 'BwcHBwcHBwcHBwcHvxWeKkwWSFaDs6csZLnra3NOxKyaWeodbMZ2U7La+wVhfw3XAe3/r4rf1JG5d95b';
const COPY_2 = 'BwcHBwcHBwcHBwcHHL1cxrunz1nb9G5bOEyOg6IzUrI94p7WA0y5dYE55fzYusev3/Hd8nc303utY2dA';

describe('key links: golden vectors', () => {
    it('fingerprints', () => {
        expect(fingerprintOfKey(K1)).toBe(FP1);
        expect(fingerprintOfKey(K2)).toBe(FP2);
    });
    it('history link bytes are fixed', () => {
        expect(makeHistoryLink(CH, 1, K1, K2, N)).toBe(LINK_1_UNDER_2);
        expect(openHistoryLink(CH, 1, K2, LINK_1_UNDER_2, FP1)?.equals(K1)).toBe(true);
    });
    it('invite copy bytes are fixed', () => {
        expect(makeInviteCopy(SECRET, CODE, CH, 2, K2, N)).toBe(COPY_2);
        expect(openInviteCopy(SECRET, CODE, CH, 2, COPY_2, FP2)?.equals(K2)).toBe(true);
    });
    it('an independent WebCrypto implementation of the written format opens the history link', async () => {
        const s = webcrypto.subtle;
        const ikm = await s.importKey('raw', K2, 'HKDF', false, ['deriveKey']);
        const wrap = await s.deriveKey(
            { name: 'HKDF', hash: 'SHA-256', salt: new Uint8Array(0), info: new TextEncoder().encode(`cipherline/history-link/v1/${CH}/1`) },
            ikm, { name: 'AES-GCM', length: 256 }, false, ['decrypt'],
        );
        const raw = Buffer.from(LINK_1_UNDER_2, 'base64');
        const pt = await s.decrypt(
            { name: 'AES-GCM', iv: raw.subarray(0, 12), additionalData: new TextEncoder().encode(`cipherline/history-link/v1|${CH}|1|${FP1}`) },
            wrap, raw.subarray(12),
        );
        expect(Buffer.from(pt).equals(K1)).toBe(true);
    });
    it('an independent WebCrypto implementation opens the invite copy', async () => {
        const s = webcrypto.subtle;
        const ikm = await s.importKey('raw', Buffer.from(SECRET, 'base64url'), 'HKDF', false, ['deriveKey']);
        const wrap = await s.deriveKey(
            { name: 'HKDF', hash: 'SHA-256', salt: new TextEncoder().encode(CODE), info: new TextEncoder().encode('cipherline/invite-key/v1') },
            ikm, { name: 'AES-GCM', length: 256 }, false, ['decrypt'],
        );
        const raw = Buffer.from(COPY_2, 'base64');
        const pt = await s.decrypt(
            { name: 'AES-GCM', iv: raw.subarray(0, 12), additionalData: new TextEncoder().encode(`cipherline/invite-copy/v1|${CODE}|${CH}|2|${FP2}`) },
            wrap, raw.subarray(12),
        );
        expect(Buffer.from(pt).equals(K2)).toBe(true);
    });
});

describe('key links: nothing wrong ever opens', () => {
    const link = makeHistoryLink(CH, 4, K1, K2);
    const copy = makeInviteCopy(SECRET, CODE, CH, 5, K2);

    it('a fresh nonce every time, 80 characters', () => {
        expect(makeHistoryLink(CH, 4, K1, K2)).not.toBe(link);
        expect(link).toHaveLength(80);
        expect(copy).toHaveLength(80);
        expect(newInviteSecret()).toMatch(/^[A-Za-z0-9_-]{43}$/);
    });
    it('wrong newer key, wrong channel, wrong version, wrong fingerprint', () => {
        expect(openHistoryLink(CH, 4, randomBytes(32), link, FP1)).toBeNull();
        expect(openHistoryLink('0b4f5c1e-8d2a-4c3b-9e7f-1a2b3c4d5e60', 4, K2, link, FP1)).toBeNull();
        expect(openHistoryLink(CH, 3, K2, link, FP1)).toBeNull();
        expect(openHistoryLink(CH, 4, K2, link, FP2)).toBeNull();
    });
    it('tampered bytes or wrong length', () => {
        const b = Buffer.from(link, 'base64'); b[20] ^= 1;
        expect(openHistoryLink(CH, 4, K2, b.toString('base64'), FP1)).toBeNull();
        expect(openHistoryLink(CH, 4, K2, link.slice(0, 76), FP1)).toBeNull();
    });
    it('invite copy: wrong secret, wrong code, wrong channel/version, malformed secret', () => {
        expect(openInviteCopy(newInviteSecret(), CODE, CH, 5, copy, FP2)).toBeNull();
        expect(openInviteCopy(SECRET, 'OtherCode', CH, 5, copy, FP2)).toBeNull();
        expect(openInviteCopy(SECRET, CODE, CH, 6, copy, FP2)).toBeNull();
        expect(openInviteCopy('not-a-secret', CODE, CH, 5, copy, FP2)).toBeNull();
        expect(openInviteCopy(SECRET, CODE, CH, 5, copy, FP2)?.equals(K2)).toBe(true);
    });
    it('a history link made for one version is not an invite copy and vice versa', () => {
        expect(openInviteCopy(SECRET, CODE, CH, 4, link, FP1)).toBeNull();
        expect(openHistoryLink(CH, 4, K2, copy, FP2)).toBeNull();
    });
});
