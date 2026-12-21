import { createPublicKey, verify } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
    bundleHash, canonicalJson, fileHash, releaseSigningBytes, validateReleaseRecord, verifyRelease, base64ToBytes, fromHex,
} from '../index';
import { b64, edKeypair, edSign, hex } from '../vectors/reference.mjs';
import vectors from '../vectors/crypto-v1.json';

const edVerify = (pub: Uint8Array, msg: Uint8Array, sig: Uint8Array) =>
    verify(null, msg, createPublicKey({ key: Buffer.concat([Buffer.from('302a300506032b6570032100', 'hex'), Buffer.from(pub)]), format: 'der', type: 'spki' }), sig);

const enc = (s: string) => new TextEncoder().encode(s);
const manifest = {
    manifest_version: 1, id: 'cl.example', name: 'Example', version: '1.0.0', description: 'd', icon: 'icon.png', age_rating: '0+',
    kind: 'on_device', bridge: 1, entry: 'index.html', platforms: ['desktop'], sessions: { shared: true }, layouts: ['center'],
    capabilities: [], actions: [],
};
const bytes: Record<string, Uint8Array> = {
    'index.html': enc('<html></html>'),
    'icon.png': Uint8Array.from([137, 80, 78, 71]),
    'manifest.json': enc(JSON.stringify(manifest)),
};
const key = edKeypair(Uint8Array.from({ length: 32 }, (_, i) => i + 1));
const files = Object.entries(bytes).map(([path, b]) => ({ path, sha256: fileHash(b), bytes: b.length }));
const unsigned = {
    release_id: '11111111-2222-4333-8444-555555555555', app_id: 'cl.example', version: '1.0.0', bundle_hash: bundleHash(files), files,
    manifest, signed_at: '2026-12-12T00:00:00.000Z',
};
const sign = (r: typeof unsigned) => ({ ...r, sig: b64(edSign(key.priv, releaseSigningBytes(r))) });
const good = sign(unsigned);
const opts = (over: Record<string, unknown> = {}) => ({
    trustedPublicKeysHex: [hex(key.pub)], verifyEd25519: edVerify, fileBytes: (p: string) => bytes[p], ...over,
});

describe('release record and verification (M7)', () => {
    it('a good release verifies with its files', () => {
        expect(validateReleaseRecord(good).ok).toBe(true);
        expect(verifyRelease(good, opts())).toEqual([]);
    });
    it('rotating keys: any trusted key may verify', () => {
        expect(verifyRelease(good, opts({ trustedPublicKeysHex: [hex(edKeypair(new Uint8Array(32).fill(9)).pub), hex(key.pub)] }))).toEqual([]);
    });
    it('unknown key', () => {
        expect(verifyRelease(good, opts({ trustedPublicKeysHex: [hex(edKeypair(new Uint8Array(32).fill(9)).pub)] })).join()).toMatch(/signature/);
        expect(verifyRelease(good, opts({ trustedPublicKeysHex: [] })).join()).toMatch(/signature/);
        expect(verifyRelease(good, opts({ trustedPublicKeysHex: ['nothex'] })).join()).toMatch(/signature/);
    });
    it('revoked', () => expect(verifyRelease(good, opts({ revoked: true }))).toEqual(['release is revoked']));
    it('signature tampering: any signed field changed after signing', () => {
        const edits: Array<(r: any) => void> = [
            (r) => { r.version = '1.0.1'; r.manifest = { ...r.manifest, version: '1.0.1' }; },
            (r) => { r.signed_at = '2026-12-13T00:00:00.000Z'; },
            (r) => { r.release_id = '11111111-2222-4333-8444-555555555556'; },
            (r) => { r.manifest = { ...r.manifest, capabilities: ['files'] }; },
            (r) => { r.manifest = { ...r.manifest, description: 'changed' }; },
            (r) => { r.files = r.files.map((f: any, i: number) => (i ? f : { ...f, bytes: f.bytes + 1 })); },
        ];
        for (const e of edits) {
            const r: any = JSON.parse(JSON.stringify(good));
            e(r);
            expect(verifyRelease(r, opts()).length, JSON.stringify(e.toString())).toBeGreaterThan(0);
        }
    });
    it('changed byte in any file', () => {
        for (const path of Object.keys(bytes)) {
            const tampered = (p: string) => { const b = bytes[p]; if (p !== path) return b; const c = Uint8Array.from(b); c[0] ^= 1; return c; };
            expect(verifyRelease(good, opts({ fileBytes: tampered })).join(), path).toMatch(/hash mismatch/);
        }
    });
    it('missing file, extra length, manifest.json differing from the signed manifest', () => {
        expect(verifyRelease(good, opts({ fileBytes: (p: string) => (p === 'icon.png' ? undefined : bytes[p]) })).join()).toMatch(/missing/);
        expect(verifyRelease(good, opts({ fileBytes: (p: string) => (p === 'icon.png' ? new Uint8Array(10) : bytes[p]) })).join()).toMatch(/size mismatch/);
        const other = { ...bytes, 'manifest.json': enc(JSON.stringify({ ...manifest, description: 'evil' })) };
        const f2 = Object.entries(other).map(([path, b]) => ({ path, sha256: fileHash(b), bytes: b.length }));
        const rel = sign({ ...unsigned, files: f2, bundle_hash: bundleHash(f2) });
        expect(verifyRelease(rel, opts({ fileBytes: (p: string) => other[p] })).join()).toMatch(/manifest.json differs/);
    });
    it('record shape errors', () => {
        const cases: Array<[string, (r: any) => void, RegExp]> = [
            ['unknown field', (r) => { r.extra = 1; }, /unknown field/],
            ['missing sig', (r) => { delete r.sig; }, /missing field "sig"/],
            ['bad bundle_hash', (r) => { r.bundle_hash = 'zz'; }, /bundle_hash/],
            ['bundle_hash not matching files', (r) => { r.bundle_hash = '0'.repeat(64); }, /does not match/],
            ['app_id vs manifest', (r) => { r.app_id = 'cl.other'; }, /app_id|manifest.id/],
            ['bad signed_at', (r) => { r.signed_at = 'yesterday'; }, /signed_at/],
            ['short sig', (r) => { r.sig = 'AAAA'; }, /sig/],
            ['no manifest.json in files', (r) => { r.files = r.files.filter((f: any) => f.path !== 'manifest.json'); r.bundle_hash = bundleHash(r.files); }, /manifest.json missing/],
            ['entry missing from bundle', (r) => { r.files = r.files.filter((f: any) => f.path !== 'index.html'); r.bundle_hash = bundleHash(r.files); }, /not in the bundle/],
            ['file entry extra key', (r) => { r.files[0].mode = 755; }, /exactly/],
            ['bad manifest', (r) => { r.manifest = { ...r.manifest, kind: 'connected' }; }, /1-8 host names/],
            ['exe in bundle', (r) => { r.files.push({ path: 'run.exe', sha256: 'a'.repeat(64), bytes: 1 }); r.bundle_hash = bundleHash(r.files); }, /not allowed/],
        ];
        for (const [name, mutate, re] of cases) {
            const r: any = JSON.parse(JSON.stringify(good));
            mutate(r);
            const v = validateReleaseRecord(r);
            expect(v.ok, name).toBe(false);
            if (!v.ok) expect(v.errors.join('\n'), name).toMatch(re);
        }
        expect(validateReleaseRecord(null).ok).toBe(false);
    });
});

describe('release signing vector (shared with both hosts)', () => {
    it('canonical signing bytes and signature verify', () => {
        const v = vectors.release_signing;
        expect(Buffer.from(enc(canonicalJson(v.record_without_sig))).toString('hex')).toBe(v.signing_bytes_hex);
        expect(edVerify(fromHex(v.public_key_hex), fromHex(v.signing_bytes_hex), base64ToBytes(v.sig_b64))).toBe(true);
        const bad = fromHex(v.signing_bytes_hex); bad[3] ^= 1;
        expect(edVerify(fromHex(v.public_key_hex), bad, base64ToBytes(v.sig_b64))).toBe(false);
    });
    it('base64 decoder agrees with Buffer', () => {
        for (let n = 0; n < 40; n++) {
            const b = Uint8Array.from({ length: n }, (_, i) => (i * 37 + n) & 0xff);
            expect(Buffer.from(base64ToBytes(Buffer.from(b).toString('base64'))).equals(Buffer.from(b))).toBe(true);
        }
    });
});
