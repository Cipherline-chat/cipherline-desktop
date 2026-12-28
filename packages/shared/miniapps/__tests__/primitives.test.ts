import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
    APP_ID_RE, APP_USER_ID_RE, bundleHash, canonicalJson, compareSemver, fileHash, isBundlePath, sha256Hex, validateBundleFiles,
} from '../index';
import vectors from '../vectors/crypto-v1.json';

describe('sha256', () => {
    it('matches node:crypto for many lengths (padding edges)', () => {
        for (const n of [0, 1, 3, 55, 56, 57, 63, 64, 65, 119, 120, 128, 1000, 70000]) {
            const buf = Uint8Array.from({ length: n }, (_, i) => (i * 31 + 7) & 0xff);
            expect(sha256Hex(buf)).toBe(createHash('sha256').update(buf).digest('hex'));
        }
        expect(sha256Hex('abc')).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
    });
});

describe('ids', () => {
    it.each(['cl.watchparty', 'cl.calendar', 'cl.boardnight', 'cl.soundboard', 'acme.my-app', 'acme.my-app.v2'])('accepts app id %s', (id) => {
        expect(APP_ID_RE.test(id)).toBe(true);
    });
    it.each(['', 'watchparty', 'CL.Watch', 'cl.', 'cl.a', '1cl.watch', 'cl.watch party', 'cl..x', 'cl.watch.a.b', 'averyveryverylongprefix.app'])('rejects app id %j', (id) => {
        expect(APP_ID_RE.test(id)).toBe(false);
    });
    it('AppUserId pattern', () => {
        for (const c of vectors.app_user_id.cases) expect(APP_USER_ID_RE.test(c.expected)).toBe(true);
        expect(APP_USER_ID_RE.test('A'.repeat(26))).toBe(false);
        expect(APP_USER_ID_RE.test('a'.repeat(25))).toBe(false);
        expect(APP_USER_ID_RE.test('1'.repeat(26))).toBe(false);
    });
    it('semver compare', () => {
        expect(compareSemver('1.2.3', '1.2.4')).toBeLessThan(0);
        expect(compareSemver('2.0.0', '1.9.9')).toBeGreaterThan(0);
        expect(compareSemver('1.0.0', '1.0.0')).toBe(0);
        expect(compareSemver('1.0', '1.0.0')).toBeNaN();
        expect(compareSemver('01.0.0', '1.0.0')).toBeNaN();
    });
});

describe('canonical JSON and bundle hash vectors', () => {
    it('canonical vectors', () => {
        for (const c of vectors.canonical_json) expect(canonicalJson(c.input)).toBe(c.output);
    });
    it('rejects undefined, NaN, non-plain objects', () => {
        expect(() => canonicalJson({ a: undefined })).toThrow();
        expect(() => canonicalJson({ a: NaN })).toThrow();
        expect(() => canonicalJson(new Date())).toThrow();
        expect(() => canonicalJson(() => 1)).toThrow();
    });
    it('bundle hash vector, and order independence', () => {
        const enc = new TextEncoder();
        const files = vectors.bundle.files.map((f) => ({ path: f.path, sha256: fileHash(enc.encode(f.content_utf8)) }));
        expect(files.map((f) => f.sha256)).toEqual(vectors.bundle.files.map((f) => f.sha256));
        expect(bundleHash(files)).toBe(vectors.bundle.bundle_hash);
        expect(bundleHash([...files].reverse())).toBe(vectors.bundle.bundle_hash);
        const changed = files.map((f, i) => (i === 0 ? { ...f, path: 'other.html' } : f));
        expect(bundleHash(changed)).not.toBe(vectors.bundle.bundle_hash);
    });
});

describe('bundle file rules (contract 3.1)', () => {
    const ok = { path: 'a.js', bytes: 10, sha256: 'a'.repeat(64) };
    it.each([
        ['/abs.js'], ['../up.js'], ['a/../b.js'], ['.hidden.js'], ['dir/.env.js'], ['a b.js'], ['a//b.js'], ['dir/'], [''], ['x'.repeat(129) + '.js'],
    ])('rejects path %j', (p) => {
        expect(isBundlePath(p)).toBe(false);
        expect(validateBundleFiles([{ ...ok, path: p }]).length).toBeGreaterThan(0);
    });
    it.each([['run.exe'], ['a.php'], ['a.sh'], ['noext'], ['a.html.exe'], ['a.bat'], ['x.dll']])('rejects type %s', (p) => {
        expect(validateBundleFiles([{ ...ok, path: p }]).length).toBeGreaterThan(0);
    });
    it('accepts the allowed types', () => {
        for (const ext of ['html', 'js', 'mjs', 'css', 'json', 'wasm', 'png', 'jpg', 'webp', 'avif', 'gif', 'svg', 'woff2', 'opus', 'ogg', 'mp3', 'webm']) {
            expect(validateBundleFiles([{ ...ok, path: `f.${ext}` }])).toEqual([]);
        }
    });
    it('limits: count, total size, duplicates, case clashes, empty, bad size/hash', () => {
        expect(validateBundleFiles(Array.from({ length: 2001 }, (_, i) => ({ ...ok, path: `f${i}.js` }))).join()).toMatch(/more than 2000/);
        expect(validateBundleFiles([{ ...ok, bytes: 200 * 1024 * 1024 + 1 }]).join()).toMatch(/larger/);
        expect(validateBundleFiles([ok, ok]).join()).toMatch(/duplicate/);
        expect(validateBundleFiles([ok, { ...ok, path: 'A.js' }]).join()).toMatch(/case/);
        expect(validateBundleFiles([]).length).toBe(1);
        expect(validateBundleFiles([{ ...ok, bytes: -1 }]).length).toBe(1);
        expect(validateBundleFiles([{ ...ok, bytes: 1.5 }]).length).toBe(1);
        expect(validateBundleFiles([{ ...ok, sha256: 'xyz' }]).length).toBe(1);
        expect(validateBundleFiles(Array.from({ length: 400 }, (_, i) => ({ ...ok, path: `f${i}.js` })))).toEqual([]);
    });
});
