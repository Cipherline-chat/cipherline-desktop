import { describe, expect, it } from 'vitest';
import crypto from 'node:crypto';
import { buildAad, deriveAppKey, hostFacts, openRecord, sealRecord, type CryptoDeps, type RecordContext } from './crypto';
import { newKeypair } from './__fixtures__/testkit';

const chKey = Buffer.alloc(32, 9);
const dev = newKeypair();
const sign = (d: Buffer): Buffer => crypto.sign(null, d, dev.priv);
const deps = (over: Partial<CryptoDeps> = {}): CryptoDeps => ({ getChannelKey: (c, e) => (c === 'chan-1' && e === 3 ? Buffer.from(chKey) : null), signDigest: sign, ...over });
const ctx: RecordContext = { channel_id: 'chan-1', epoch: 3, install_id: 'inst-1', session_id: 'sess-1', kind: 'event', author_user_id: 'user-a', author_device_id: 'dev-a', client_event_id: 'ev-1' };
const fail = (fn: () => unknown): string | undefined => { try { fn(); } catch (e) { return (e as { code?: string }).code; } return undefined; };

describe('sealing (contract §7.3)', () => {
    it('round-trips and returns the canonical {type, body}', () => {
        const s = sealRecord(deps(), ctx, 'move', { col: 3, n: [1, 2] });
        expect(openRecord(deps(), ctx, s, dev.pubB64)).toEqual({ type: 'move', body: { col: 3, n: [1, 2] } });
    });
    it('layout check with a fixed nonce: AAD bytes, key derivation, ct||tag, signature input (P1 golden vectors replace this)', () => {
        const d = deps({ randomNonce: () => Buffer.alloc(12, 1) });
        const s = sealRecord(d, ctx, 'move', { a: 1 });
        // AAD and derived key are checked independently of sealRecord:
        expect(buildAad(ctx).toString()).toBe('{"c":"chan-1","d":"miniapp-event/v1","dv":"dev-a","e":3,"i":"inst-1","k":"event","s":"sess-1","u":"user-a","x":"ev-1"}');
        const k = Buffer.from(crypto.hkdfSync('sha256', chKey, Buffer.from('chan-1'), Buffer.from('cipherline/miniapp/v1|inst-1'), 32));
        expect(deriveAppKey(chKey, 'chan-1', 'inst-1').equals(k)).toBe(true);
        const dec = crypto.createDecipheriv('aes-256-gcm', k, Buffer.alloc(12, 1), { authTagLength: 16 });
        dec.setAAD(buildAad(ctx));
        const ct = Buffer.from(s.ciphertext_b64, 'base64');
        dec.setAuthTag(ct.subarray(ct.length - 16));
        expect(Buffer.concat([dec.update(ct.subarray(0, ct.length - 16)), dec.final()]).toString()).toBe('{"body":{"a":1},"type":"move"}');
        // signature input is SHA-256(AAD || nonce || ct)
        const digest = crypto.createHash('sha256').update(buildAad(ctx)).update(Buffer.alloc(12, 1)).update(ct).digest();
        expect(crypto.verify(null, digest, crypto.createPublicKey({ key: { kty: 'OKP', crv: 'Ed25519', x: Buffer.from(dev.pubB64, 'base64').toString('base64url') }, format: 'jwk' }), Buffer.from(s.signature_b64, 'base64'))).toBe(true);
    });
    it('uses a fresh random nonce each time', () => {
        const a = sealRecord(deps(), ctx, 't', 1), b = sealRecord(deps(), ctx, 't', 1);
        expect(a.nonce_b64).not.toBe(b.nonce_b64);
    });
    it('zeroes the channel key buffer it was handed', () => {
        const handed = Buffer.alloc(32, 9);
        sealRecord(deps({ getChannelKey: () => handed }), ctx, 't', 1);
        expect(handed.equals(Buffer.alloc(32))).toBe(true);
    });
});

describe('M3: app records and chat messages never cross-open', () => {
    it('an app record does not decrypt as a message (raw channel key, no AAD, as e2ee-engine does)', () => {
        const s = sealRecord(deps(), ctx, 't', { secret: 1 });
        const ct = Buffer.from(s.ciphertext_b64, 'base64');
        const d = crypto.createDecipheriv('aes-256-gcm', chKey, Buffer.from(s.nonce_b64, 'base64'), { authTagLength: 16 });
        d.setAuthTag(ct.subarray(ct.length - 16));
        expect(() => Buffer.concat([d.update(ct.subarray(0, ct.length - 16)), d.final()])).toThrow();
    });
    it('a chat message (sealed under the raw channel key, no AAD) does not open as an app record', () => {
        const nonce = crypto.randomBytes(12);
        const c = crypto.createCipheriv('aes-256-gcm', chKey, nonce, { authTagLength: 16 });
        const ct = Buffer.concat([c.update('{"type":"t","body":1}'), c.final(), c.getAuthTag()]);
        const digest = crypto.createHash('sha256').update(buildAad(ctx)).update(nonce).update(ct).digest();
        const forged = { nonce_b64: nonce.toString('base64'), ciphertext_b64: ct.toString('base64'), signature_b64: sign(digest).toString('base64') };
        expect(fail(() => openRecord(deps(), ctx, forged, dev.pubB64))).toBe('MINIAPP_BAD_RECORD');
    });
    it('a record sealed for one install does not open under another', () => {
        const s = sealRecord(deps(), ctx, 't', 1);
        expect(fail(() => openRecord(deps(), { ...ctx, install_id: 'inst-2' }, s, dev.pubB64))).toBeDefined();
    });
});

describe('M5: events are authenticated', () => {
    const s = sealRecord(deps(), ctx, 't', { v: 1 });
    it.each([
        ['author user', { author_user_id: 'user-b' }], ['author device', { author_device_id: 'dev-b' }], ['session', { session_id: 'sess-2' }],
        ['kind', { kind: 'snapshot' as const }], ['epoch', { epoch: 4 }], ['channel', { channel_id: 'chan-2' }], ['client_event_id (replay as another event)', { client_event_id: 'ev-2' }],
    ])('row with a different %s is refused', (_n, over) => {
        expect(fail(() => openRecord(deps({ getChannelKey: () => Buffer.from(chKey) }), { ...ctx, ...over }, s, dev.pubB64))).toBe('MINIAPP_BAD_RECORD');
    });
    it('signature by someone other than the declared author is refused', () => {
        expect(fail(() => openRecord(deps(), ctx, s, newKeypair().pubB64))).toBe('MINIAPP_BAD_RECORD');
    });
    it('flipped ciphertext, nonce, signature are refused; bad sizes and non-canonical base64 too', () => {
        const flip = (b64: string): string => { const b = Buffer.from(b64, 'base64'); b[0] ^= 1; return b.toString('base64'); };
        expect(fail(() => openRecord(deps(), ctx, { ...s, ciphertext_b64: flip(s.ciphertext_b64) }, dev.pubB64))).toBe('MINIAPP_BAD_RECORD');
        expect(fail(() => openRecord(deps(), ctx, { ...s, nonce_b64: flip(s.nonce_b64) }, dev.pubB64))).toBe('MINIAPP_BAD_RECORD');
        expect(fail(() => openRecord(deps(), ctx, { ...s, signature_b64: flip(s.signature_b64) }, dev.pubB64))).toBe('MINIAPP_BAD_RECORD');
        expect(fail(() => openRecord(deps(), ctx, { ...s, nonce_b64: Buffer.alloc(8).toString('base64') }, dev.pubB64))).toBe('MINIAPP_BAD_RECORD');
        expect(fail(() => openRecord(deps(), ctx, { ...s, ciphertext_b64: s.ciphertext_b64.replace(/=+$/, '') + '\n' }, dev.pubB64))).toBe('MINIAPP_BAD_RECORD');
    });
    it('missing key and missing identity say so; bad context is refused before any crypto', () => {
        expect(fail(() => openRecord(deps({ getChannelKey: () => null }), ctx, s, dev.pubB64))).toBe('MINIAPP_NO_KEY');
        expect(fail(() => sealRecord(deps({ signDigest: () => null }), ctx, 't', 1))).toBe('MINIAPP_NO_KEY');
        expect(fail(() => sealRecord(deps(), { ...ctx, epoch: -1 }, 't', 1))).toBe('MINIAPP_BAD_INPUT');
        expect(fail(() => sealRecord(deps(), { ...ctx, kind: 'x' as never }, 't', 1))).toBe('MINIAPP_BAD_INPUT');
        expect(fail(() => sealRecord(deps(), { ...ctx, session_id: '' }, 't', 1))).toBe('MINIAPP_BAD_INPUT');
    });
});

describe('what the host says in its own name (h)', () => {
    const a = 'b'.repeat(26);
    it('is sealed and signed with the record, and is absent when nothing was said', () => {
        expect(openRecord(deps(), ctx, sealRecord(deps(), ctx, 't', 1, { a, n: 7 }), dev.pubB64)).toEqual({ type: 't', body: 1, h: { a, n: 7 } });
        expect(openRecord(deps(), ctx, sealRecord(deps(), ctx, 't', 1), dev.pubB64)).toEqual({ type: 't', body: 1 });
    });
    it('anything a host would not write is refused; keys of a later host are left out', () => {
        expect(hostFacts({ a, n: 7, later: 1 })).toEqual({ a, n: 7 });
        for (const bad of [null, [], 'x', { a: 'short' }, { a: a.toUpperCase() }, { a: null }, { n: 0 }, { n: 1.5 }, { n: '7' }, { n: 1e300 }]) {
            expect(hostFacts(bad), JSON.stringify(bad)).toBeNull();
            expect(fail(() => sealRecord(deps(), ctx, 't', 1, bad as never))).toBe('MINIAPP_BAD_INPUT');
        }
    });
});
