import { describe, expect, it } from 'vitest';
import crypto from 'node:crypto';
import { canonicalJson } from './canonical';
import { isValidBundlePath, verifyFileBytes, verifyReleaseRecord, computeBundleHash } from './release';
import { buildRelease, newKeypair, resign } from './__fixtures__/testkit';

const k = newKeypair();
const opts = { pubkeys: [k.pubB64] };
const code = (fn: () => unknown): string | undefined => { try { fn(); } catch (e) { return (e as { code?: string }).code; } return undefined; };

describe('canonicalJson', () => {
    it('sorts keys, drops undefined, no whitespace (pinned bytes)', () => {
        expect(canonicalJson({ b: 1, a: [true, null, 'x"y'], c: undefined, d: { z: 1, y: 2 } })).toBe('{"a":[true,null,"x\\"y"],"b":1,"d":{"y":2,"z":1}}');
    });
    it('rejects non-finite numbers', () => { expect(() => canonicalJson({ a: NaN })).toThrow(); });
});

describe('M7: only signed, hash-matching releases run', () => {
    it('accepts a good release and every file', () => {
        const { rec, files } = buildRelease(k.priv);
        expect(verifyReleaseRecord(rec, opts).app_id).toBe('cl.test');
        for (const [p, b] of files) verifyFileBytes(rec, p, b);
    });
    it('changed byte in any file', () => {
        const { rec, files } = buildRelease(k.priv);
        const b = Buffer.from(files.get('app.js')!); b[0] ^= 1;
        expect(code(() => verifyFileBytes(rec, 'app.js', b))).toBe('MINIAPP_HASH_MISMATCH');
    });
    it('changed manifest (record vs manifest.json bytes)', () => {
        const { rec } = buildRelease(k.priv);
        const forged = Buffer.from(JSON.stringify({ ...rec.manifest, name: 'Evil' }));
        const r2 = resign(k.priv, { ...rec, files: rec.files.map((f) => f.path === 'manifest.json' ? { ...f, sha256: crypto.createHash('sha256').update(forged).digest('hex'), bytes: forged.length } : f) });
        // the bundle_hash no longer matches the edited file list even though the signature is valid
        expect(code(() => verifyReleaseRecord(r2, opts))).toBe('MINIAPP_BAD_RELEASE');
    });
    it('manifest.json bytes that disagree with the signed manifest are refused', () => {
        const { rec } = buildRelease(k.priv);
        expect(code(() => verifyFileBytes({ ...rec, files: rec.files.map((f) => f) }, 'manifest.json', Buffer.from(JSON.stringify(rec.manifest) + ' ')))).toBe('MINIAPP_HASH_MISMATCH');
    });
    it('record edited after signing', () => {
        const { rec } = buildRelease(k.priv);
        expect(code(() => verifyReleaseRecord({ ...rec, version: '9.9.9', manifest: { ...rec.manifest, version: '9.9.9' } }, opts))).toBe('MINIAPP_BAD_SIGNATURE');
    });
    it('wrong signature', () => {
        const { rec } = buildRelease(k.priv);
        const sig = Buffer.from(rec.sig, 'base64'); sig[0] ^= 1;
        expect(code(() => verifyReleaseRecord({ ...rec, sig: sig.toString('base64') }, opts))).toBe('MINIAPP_BAD_SIGNATURE');
    });
    it('unknown key, and no keys at all (fails closed)', () => {
        const { rec } = buildRelease(newKeypair().priv);
        expect(code(() => verifyReleaseRecord(rec, opts))).toBe('MINIAPP_BAD_SIGNATURE');
        expect(code(() => verifyReleaseRecord(rec, { pubkeys: [] }))).toBe('MINIAPP_UNKNOWN_KEY');
    });
    it('key rotation: any listed key verifies', () => {
        const other = newKeypair();
        const { rec } = buildRelease(other.priv);
        expect(verifyReleaseRecord(rec, { pubkeys: [k.pubB64, other.pubB64] }).app_id).toBe('cl.test');
    });
    it('revoked release', () => {
        const { rec } = buildRelease(k.priv);
        expect(code(() => verifyReleaseRecord(rec, { ...opts, revoked: new Set([rec.release_id]) }))).toBe('MINIAPP_REVOKED');
    });
    it('signed but structurally bad: connected app, missing entry, id mismatch, bad path', () => {
        const { rec } = buildRelease(k.priv);
        expect(code(() => verifyReleaseRecord(resign(k.priv, { ...rec, manifest: { ...rec.manifest, kind: 'connected' } }), opts))).toBe('MINIAPP_BAD_RELEASE');
        expect(code(() => verifyReleaseRecord(resign(k.priv, { ...rec, manifest: { ...rec.manifest, entry: 'nope.html' } }), opts))).toBe('MINIAPP_BAD_RELEASE');
        expect(code(() => verifyReleaseRecord(resign(k.priv, { ...rec, app_id: 'cl.other' }), opts))).toBe('MINIAPP_BAD_RELEASE');
        const bad = { ...rec, files: [...rec.files, { path: '../x.js', sha256: 'a'.repeat(64), bytes: 1 }] };
        expect(code(() => verifyReleaseRecord(resign(k.priv, bad), opts))).toBe('MINIAPP_BAD_RELEASE');
    });
    it('bundle over 200 MB', () => {
        const { rec } = buildRelease(k.priv);
        const big = { ...rec, files: rec.files.map((f, i) => i === 0 ? { ...f, bytes: 201 * 1024 * 1024 } : f) };
        big.bundle_hash = computeBundleHash(big.files);
        expect(code(() => verifyReleaseRecord(resign(k.priv, big), opts))).toBe('MINIAPP_TOO_LARGE');
    });
    it('path rules', () => {
        for (const p of ['index.html', 'a/b.js', 'x.woff2']) expect(isValidBundlePath(p)).toBe(true);
        for (const p of ['../a.js', 'a/../b.js', '.env.js', 'a/.b.js', '/a.js', 'a//b.js', 'a.exe', 'noext', 'a b.js', 'a.js/', '__cl/prelude.js']) expect(isValidBundlePath(p), p).toBe(false);
    });
});
