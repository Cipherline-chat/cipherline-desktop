import { describe, expect, it } from 'vitest';
import { webcrypto } from 'crypto';
import { fingerprintOfKey } from './key-links';
import {
    deriveChannelKey, deriveFromAnchor, makeInviteAnchor, newInviteSecret, openInviteAnchor, serverKeyFromAnchor, makeServerKeyInviteCopy, makeServerKeyLink, newServerKey, openServerKeyInviteCopy, openServerKeyLink,
} from './server-key';

const S1 = Buffer.alloc(32, 0x11);
const S2 = Buffer.alloc(32, 0x22);
const N = Buffer.alloc(12, 0x07);
const SRV = '5c1e9a70-3b2d-4f6a-8e1c-0d9b7a6f5e43';
const CH = '0b4f5c1e-8d2a-4c3b-9e7f-1a2b3c4d5e6f';
const SECRET = 'MzMzMzMzMzMzMzMzMzMzMzMzMzMzMzMzMzMzMzMzMzM';
const CODE = 'zKKaUldlWXo';

// GOLDEN VECTORS (literals on purpose): apps/desktop-host/src/server_key.rs and the phone core must match.
const FP1 = 'AtRJox+7JnyPNS6ZaKeePl/JXBu+qlAv1kVOveWkvtw=';
const FP2 = 'n3LqDPSVNuPGbHh/cFGG35pDeAg3U66VNtZbOtf83cQ=';
const DERIVED_HEX = '9584b953b2b53daefd8f25171ebe128f3fc20732614b5fe61faf92eb437d5c08'; // K(CH, 3) from S2
const DERIVED_FP = 'vnA9PtsT96CtKzzrQPEDbzlyggWule8h5NWsTPrhOb8=';
const LINK_1_UNDER_2 = 'BwcHBwcHBwcHBwcHVTnmtO/KShvK7RQbyR7pit7z2XYzEdLamayIO6wpBiT/7Am5v1rUNKN2kqOIZQVh';
const COPY_2 = 'BwcHBwcHBwcHBwcHx5m3Cd/yvA4E+5A1HtbnmBBis2+oD0jhbjibGAMFIyJOyQ+t1Bn5DYIr/6MJxA5S';

describe('server key: golden vectors', () => {
    it('derived channel key bytes are fixed', () => {
        const d = deriveChannelKey(S2, CH, 3);
        expect(d.toString('hex')).toBe(DERIVED_HEX);
        expect(fingerprintOfKey(d)).toBe(DERIVED_FP);
        expect(deriveChannelKey(S2, CH.toUpperCase(), 3).equals(d)).toBe(true);
    });
    it('an independent WebCrypto HKDF of the written format gives the same derived key', async () => {
        const s = webcrypto.subtle;
        const ikm = await s.importKey('raw', S2, 'HKDF', false, ['deriveBits']);
        const bits = await s.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt: new TextEncoder().encode(CH), info: new TextEncoder().encode('cipherline/server-key/v1/channel/3') }, ikm, 256);
        expect(Buffer.from(bits).toString('hex')).toBe(DERIVED_HEX);
    });
    it('different channel, epoch or server key never derive the same key', () => {
        const d = deriveChannelKey(S2, CH, 3);
        expect(deriveChannelKey(S2, CH, 4).equals(d)).toBe(false);
        expect(deriveChannelKey(S2, '0b4f5c1e-8d2a-4c3b-9e7f-1a2b3c4d5e60', 3).equals(d)).toBe(false);
        expect(deriveChannelKey(S1, CH, 3).equals(d)).toBe(false);
    });
    it('backward link bytes are fixed', () => {
        expect(makeServerKeyLink(SRV, 1, S1, S2, N)).toBe(LINK_1_UNDER_2);
        expect(openServerKeyLink(SRV, 1, S2, LINK_1_UNDER_2, FP1)?.equals(S1)).toBe(true);
    });
    it('invite copy bytes are fixed', () => {
        expect(makeServerKeyInviteCopy(SECRET, CODE, SRV, 2, S2, N)).toBe(COPY_2);
        expect(openServerKeyInviteCopy(SECRET, CODE, SRV, 2, COPY_2, FP2)?.equals(S2)).toBe(true);
    });
});

describe('server key: nothing wrong ever opens', () => {
    const link = makeServerKeyLink(SRV, 4, S1, S2);
    const copy = makeServerKeyInviteCopy(SECRET, CODE, SRV, 5, S2);
    it('links', () => {
        expect(link.length).toBe(80);
        expect(openServerKeyLink(SRV, 4, Buffer.alloc(32, 0x44), link, FP1)).toBeNull();
        expect(openServerKeyLink('5c1e9a70-3b2d-4f6a-8e1c-0d9b7a6f5e44', 4, S2, link, FP1)).toBeNull();
        expect(openServerKeyLink(SRV, 3, S2, link, FP1)).toBeNull();
        expect(openServerKeyLink(SRV, 4, S2, link, FP2)).toBeNull();
        expect(openServerKeyLink(SRV, 4, S2, link.slice(0, 79), FP1)).toBeNull();
        for (const i of [0, 20, 40, 79]) {
            const b = Buffer.from(link); b[i] = b[i] === 0x41 ? 0x42 : 0x41;
            expect(openServerKeyLink(SRV, 4, S2, b.toString(), FP1)).toBeNull();
        }
        expect(openServerKeyLink(SRV, 4, S2, link, FP1)?.equals(S1)).toBe(true);
    });
    it('invite copies', () => {
        expect(openServerKeyInviteCopy('N'.repeat(43), CODE, SRV, 5, copy, FP2)).toBeNull();
        expect(openServerKeyInviteCopy(SECRET, 'otherCode', SRV, 5, copy, FP2)).toBeNull();
        expect(openServerKeyInviteCopy(SECRET, CODE, SRV, 6, copy, FP2)).toBeNull();
        expect(openServerKeyInviteCopy(SECRET, CODE, SRV, 5, copy, FP1)).toBeNull();
        expect(openServerKeyInviteCopy('short', CODE, SRV, 5, copy, FP2)).toBeNull();
        expect(openServerKeyInviteCopy(SECRET, CODE, SRV, 5, copy, FP2)?.equals(S2)).toBe(true);
    });
    it('a server key link does not open as a channel history link shape (domain separation)', () => {
        expect(newServerKey().length).toBe(32);
        expect(() => makeServerKeyLink('nope', 1, S1, S2)).toThrow();
        expect(() => deriveChannelKey(S1, CH, 0)).toThrow();
    });
});

// Anchor root and invite anchor. Literals on purpose: the Rust host and the phone core must produce the same bytes.
const ANCHOR_KEY = Buffer.alloc(32, 0x33);
const ANCHOR_CH = '7a1d2c3b-4e5f-4a6b-8c7d-9e0f1a2b3c4d';
const SK_FROM_ANCHOR_HEX = '070f5365f0ee631faac3c473c9422d7a9597c2c83fe34c67d4a446b7e58d797f';
const DERIVED_FROM_ANCHOR_HEX = 'df1cd024239381d4a37a02bc91e284afd0574cf89b74c92ef975e77e6bd63798';
const DERIVED_FROM_ANCHOR_FP = 'DMNYXCcKy9j5fNu/YkNsQ5lidebXnoxwnLZuhOo9b+M=';
const INVITE_ANCHOR = 'BwcHBwcHBwcHBwcH9orAM4/AwNJIOs6J+qSq5OyaaSdkxcFnQ+ryv6dSkEuOfbOM2v6KCsp9B8iMo/96';

describe('server key from the anchor channel key: golden vectors', () => {
    it('root and derived channel key bytes are fixed', () => {
        expect(serverKeyFromAnchor(ANCHOR_KEY, SRV).toString('hex')).toBe(SK_FROM_ANCHOR_HEX);
        const d = deriveFromAnchor(ANCHOR_KEY, SRV, CH, 3);
        expect(d.toString('hex')).toBe(DERIVED_FROM_ANCHOR_HEX);
        expect(fingerprintOfKey(d)).toBe(DERIVED_FROM_ANCHOR_FP);
        // the root feeds the unchanged v1 channel derivation
        expect(deriveChannelKey(serverKeyFromAnchor(ANCHOR_KEY, SRV), CH, 3).equals(d)).toBe(true);
    });
    it('another anchor key, server, channel or epoch never gives the same key', () => {
        const d = deriveFromAnchor(ANCHOR_KEY, SRV, CH, 3);
        expect(deriveFromAnchor(Buffer.alloc(32, 0x34), SRV, CH, 3).equals(d)).toBe(false);
        expect(deriveFromAnchor(ANCHOR_KEY, '5c1e9a70-3b2d-4f6a-8e1c-0d9b7a6f5e44', CH, 3).equals(d)).toBe(false);
        expect(deriveFromAnchor(ANCHOR_KEY, SRV, ANCHOR_CH, 3).equals(d)).toBe(false);
        expect(deriveFromAnchor(ANCHOR_KEY, SRV, CH, 4).equals(d)).toBe(false);
    });
    it('invite anchor bytes are fixed and the secret comes back', () => {
        expect(makeInviteAnchor(SECRET, CODE, SRV, ANCHOR_CH, 2, ANCHOR_KEY, N)).toBe(INVITE_ANCHOR);
        expect(openInviteAnchor(CODE, SRV, ANCHOR_CH, 2, ANCHOR_KEY, INVITE_ANCHOR)).toBe(SECRET);
    });
    it('a wrong key, code, server, channel, epoch or a flipped byte never opens an invite anchor', () => {
        expect(openInviteAnchor(CODE, SRV, ANCHOR_CH, 2, Buffer.alloc(32, 0x34), INVITE_ANCHOR)).toBeNull();
        expect(openInviteAnchor('zKKaUldlWXp', SRV, ANCHOR_CH, 2, ANCHOR_KEY, INVITE_ANCHOR)).toBeNull();
        expect(openInviteAnchor(CODE, '5c1e9a70-3b2d-4f6a-8e1c-0d9b7a6f5e44', ANCHOR_CH, 2, ANCHOR_KEY, INVITE_ANCHOR)).toBeNull();
        expect(openInviteAnchor(CODE, SRV, CH, 2, ANCHOR_KEY, INVITE_ANCHOR)).toBeNull();
        expect(openInviteAnchor(CODE, SRV, ANCHOR_CH, 3, ANCHOR_KEY, INVITE_ANCHOR)).toBeNull();
        const raw = Buffer.from(INVITE_ANCHOR, 'base64'); raw[20] ^= 1;
        expect(openInviteAnchor(CODE, SRV, ANCHOR_CH, 2, ANCHOR_KEY, raw.toString('base64'))).toBeNull();
        expect(openInviteAnchor(CODE, SRV, ANCHOR_CH, 2, ANCHOR_KEY, 'short')).toBeNull();
    });
    it('domain separation: an invite anchor never opens as a server key invite copy, nor the reverse', () => {
        expect(openServerKeyInviteCopy(SECRET, CODE, SRV, 2, INVITE_ANCHOR, FP2)).toBeNull();
        expect(openInviteAnchor(CODE, SRV, ANCHOR_CH, 2, S2, COPY_2)).toBeNull();
    });
    it('fresh invite secrets are 43 base64url characters and differ', () => {
        const a = newInviteSecret();
        expect(a).toMatch(/^[A-Za-z0-9_-]{43}$/);
        expect(newInviteSecret()).not.toBe(a);
    });
});
