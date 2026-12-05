import { describe, it, expect } from 'vitest';
import { isV11Blob, unwrapV11 } from './oscrypt-v11';

/**
 * Vectors made OUTSIDE this code: python hashlib.pbkdf2_hmac('sha1', pw,
 * b'saltysalt', 1, 16) for the key and `openssl enc -aes-128-cbc -iv 2020..20`
 * for the ciphertext, "v11" prepended: Chromium's os_crypt format on Linux, as
 * the worklog for claude/linux-oscrypt-double-key verified it on real files.
 */
const PW = Buffer.from('Zm9vYmFyYmF6cXV4MTIzNA==', 'latin1');
const PLAIN = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
const BLOB = Buffer.from(
    '7631316c645bb3d2335e37f8d482f12f62f38c9808e13ac9dda2d0ced92467c767f4b01348a456adb63e4cd8555431cc3da52439ac6ffd48f3af1fb2ee86b2366dbef3a0b2a4f1a92a77e01b511db88ee0cc9c',
    'hex');
/** Same plaintext under an EMPTY password. */
const BLOB_EMPTY_PW = Buffer.from(
    '763131b48e92525ff117e18feb1c183d5f0d65b952d98069261d07b14ae9ec9ccc3a4c603922fd5dac14c16cdf8a7131d5d7f2d417799bf4a4160d2b39db4f2a95d67b83812b59b8cc384ccaf04097a8f39929',
    'hex');

describe('isV11Blob', () => {
    it('accepts "v11" + whole AES blocks only', () => {
        expect(isV11Blob(BLOB)).toBe(true);
        expect(BLOB.length).toBe(3 + 80); // 64 hex chars + a full padding block
        expect(isV11Blob(Buffer.concat([Buffer.from('v10'), BLOB.subarray(3)]))).toBe(false);
        expect(isV11Blob(BLOB.subarray(0, BLOB.length - 1))).toBe(false);
        expect(isV11Blob(Buffer.from('v11'))).toBe(false);
        expect(isV11Blob(Buffer.from(PLAIN))).toBe(false); // a legacy plaintext store.key
        expect(isV11Blob(Buffer.alloc(0))).toBe(false);
    });
});

describe('unwrapV11', () => {
    it('decodes an openssl-made blob under its password', () => {
        expect(unwrapV11(BLOB, PW)?.toString('latin1')).toBe(PLAIN);
        expect(unwrapV11(BLOB_EMPTY_PW, Buffer.alloc(0))?.toString('latin1')).toBe(PLAIN);
    });

    it('a wrong password is null, never garbage (the padding block cannot survive it)', () => {
        expect(unwrapV11(BLOB, Buffer.from('Zm9vYmFyYmF6cXV4MTIzNQ=='))).toBeNull();
        expect(unwrapV11(BLOB, Buffer.alloc(0))).toBeNull();
        expect(unwrapV11(BLOB_EMPTY_PW, PW)).toBeNull();
        // Many random passwords: none ever yields a 64-byte plaintext.
        for (let i = 0; i < 300; i++) {
            const out = unwrapV11(BLOB, Buffer.from(`wrong-${i}-${Math.random()}`));
            expect(out === null || out.length !== 64).toBe(true);
        }
    });

    it('tampering, truncation and other prefixes are null', () => {
        const flipped = Buffer.from(BLOB);
        flipped[flipped.length - 1] ^= 0x01;
        expect(unwrapV11(flipped, PW)).toBeNull();
        expect(unwrapV11(BLOB.subarray(0, BLOB.length - 16), PW)?.length ?? 0).not.toBe(64);
        expect(unwrapV11(Buffer.concat([Buffer.from('v10'), BLOB.subarray(3)]), PW)).toBeNull();
        expect(unwrapV11(Buffer.from(PLAIN), PW)).toBeNull();
    });

    it('does not touch its inputs', () => {
        const blob = Buffer.from(BLOB);
        const pw = Buffer.from(PW);
        unwrapV11(blob, pw);
        expect(blob.equals(BLOB)).toBe(true);
        expect(pw.equals(PW)).toBe(true);
    });
});
