/**
 * P1's golden vectors (packages/shared/miniapps/vectors/crypto-v1.json): the same file P4's Rust host passes.
 * Pins this host's sealing, AAD, derivation, signature digest, canonical JSON, bundle hash and release signature
 * to the shared contract (security-review M3, M5, M7).
 */
import { describe, expect, it } from 'vitest';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { canonicalJson } from './canonical';
import { buildAad, deriveAppKey, openRecord, sealRecord, type RecordContext } from './crypto';
import { computeBundleHash, hostForBundle, verifyReleaseRecord } from './release';

const V = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../../../../packages/shared/miniapps/vectors/crypto-v1.json'), 'utf8'));
const hex = (b: Buffer | Uint8Array): string => Buffer.from(b).toString('hex');
const priv = crypto.createPrivateKey({ key: { kty: 'OKP', crv: 'Ed25519', d: Buffer.from(V.author_device_seed_hex, 'hex').toString('base64url'), x: Buffer.from(V.author_device_public_key_hex, 'hex').toString('base64url') }, format: 'jwk' });
const pubB64 = Buffer.from(V.author_device_public_key_hex, 'hex').toString('base64');

describe('golden vectors', () => {
    for (const c of V.seal_cases) {
        it(`seal ${c.name}: every byte equals the vector`, () => {
            const deps = { getChannelKey: () => Buffer.from(V.channel_key_hex, 'hex'), signDigest: (d: Buffer) => crypto.sign(null, d, priv), randomNonce: () => Buffer.from(c.nonce_hex, 'hex') };
            const ctx = c.ctx as RecordContext;
            expect(hex(buildAad(ctx))).toBe(c.aad_hex);
            expect(hex(deriveAppKey(Buffer.from(V.channel_key_hex, 'hex'), ctx.channel_id, ctx.install_id))).toBe(c.k_app_hex);
            const s = sealRecord(deps, ctx, c.type, c.body, c.h);
            expect(hex(Buffer.from(s.ciphertext_b64, 'base64'))).toBe(c.ct_hex);
            expect(hex(Buffer.from(s.signature_b64, 'base64'))).toBe(c.sig_hex);
            expect(hex(crypto.createHash('sha256').update(Buffer.from(c.aad_hex, 'hex')).update(Buffer.from(c.nonce_hex, 'hex')).update(Buffer.from(c.ct_hex, 'hex')).digest())).toBe(c.digest_hex);
            expect(openRecord(deps, ctx, s, pubB64)).toEqual({ type: c.type, body: c.body, ...(c.h ? { h: c.h } : {}) });
        });
    }
    for (const c of V.open_cases) {
        it(`open ${c.name}: ${c.expect}`, () => {
            const ct = Buffer.from(c.ct_hex, 'hex');
            const run = (): string => {
                const d = crypto.createDecipheriv('aes-256-gcm', Buffer.from(c.key_hex, 'hex'), Buffer.from(c.nonce_hex, 'hex'), { authTagLength: 16 });
                d.setAAD(Buffer.from(c.aad_hex, 'hex')); d.setAuthTag(ct.subarray(ct.length - 16));
                return hex(Buffer.concat([d.update(ct.subarray(0, ct.length - 16)), d.final()]));
            };
            if (c.expect === 'ok') expect(run()).toBe(c.plaintext_hex); else expect(run).toThrow();
        });
    }
    for (const c of V.sig_cases) {
        it(`signature ${c.name}`, () => {
            const key = crypto.createPublicKey({ key: { kty: 'OKP', crv: 'Ed25519', x: Buffer.from(c.pub_hex, 'hex').toString('base64url') }, format: 'jwk' });
            expect(crypto.verify(null, Buffer.from(c.digest_hex, 'hex'), key, Buffer.from(c.sig_hex, 'hex'))).toBe(c.expect === 'ok');
        });
    }
    it('canonical JSON', () => { for (const c of V.canonical_json) expect(canonicalJson(c.input)).toBe(c.output); });
    it('bundle hash and clapp host', () => {
        const files = V.bundle.files.map((f: { path: string; sha256: string }) => ({ path: f.path, sha256: f.sha256 }));
        expect(computeBundleHash(files)).toBe(V.bundle.bundle_hash);
        expect(hostForBundle(V.bundle.bundle_hash)).toBe(V.bundle.bundle_host);
    });
    it('release signature: the vector record verifies under its key and not after an edit', () => {
        const r = V.release_signing;
        const rec = { ...r.record_without_sig, sig: r.sig_b64 ?? Buffer.from(r.sig_hex, 'hex').toString('base64') };
        const key = crypto.createPublicKey({ key: { kty: 'OKP', crv: 'Ed25519', x: Buffer.from(r.public_key_hex, 'hex').toString('base64url') }, format: 'jwk' });
        expect(crypto.verify(null, Buffer.from(canonicalJson(r.record_without_sig)), key, Buffer.from(rec.sig, 'base64'))).toBe(true);
        expect(() => verifyReleaseRecord({ ...rec, version: '2.0.0' }, { pubkeys: [Buffer.from(r.public_key_hex, 'hex').toString('base64')] })).toThrow();
    });
});
