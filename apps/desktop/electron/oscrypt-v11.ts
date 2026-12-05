/**
 * Chromium's os_crypt "v11" format on Linux (what safeStorage.encryptString
 * produces with a Secret Service or KWallet backend): the bytes "v11", then
 * AES-128-CBC (PKCS#7 padding, IV = 16 spaces) under
 * PBKDF2-HMAC-SHA1(<the keyring item's password>, "saltysalt", 1 iteration, 16 bytes).
 * Verified against real store.key files with python + openssl (worklog,
 * branch claude/linux-oscrypt-double-key).
 *
 * DECODE ONLY, and only so oscrypt-duplicate-repair.ts can tell which of
 * several keyring items a store.key was wrapped with. Nothing here wraps or
 * rewrites anything: store.key is only ever written by safeStorage itself.
 *
 * A wrong password is detected with certainty, not luck: store.key holds 64
 * hex characters, so the plaintext fills four blocks exactly and PKCS#7 adds a
 * fifth that must decrypt to sixteen 0x10 bytes (2^-128 by chance). The caller
 * checks the 64 hex characters and the vault's AES-GCM tag on top of that.
 *
 * Pure (node:crypto only). Key material and plaintext buffers are wiped.
 */
import * as crypto from 'crypto';

const PREFIX = Buffer.from('v11', 'latin1');
const SALT = Buffer.from('saltysalt', 'latin1');
const IV = Buffer.alloc(16, 0x20);

/** "v11" + a whole number of AES blocks. */
export function isV11Blob(blob: Buffer): boolean {
    return blob.length >= PREFIX.length + 16
        && (blob.length - PREFIX.length) % 16 === 0
        && blob.subarray(0, PREFIX.length).equals(PREFIX);
}

/**
 * The plaintext `blob` decrypts to under `password`, or null when it does not
 * decrypt (wrong password, not v11). The caller owns and wipes the result.
 */
export function unwrapV11(blob: Buffer, password: Uint8Array): Buffer | null {
    if (!isV11Blob(blob)) return null;
    const key = crypto.pbkdf2Sync(password, SALT, 1, 16, 'sha1');
    try {
        const d = crypto.createDecipheriv('aes-128-cbc', key, IV);
        const head = d.update(blob.subarray(PREFIX.length));
        let tail: Buffer;
        try {
            tail = d.final();
        } catch {
            head.fill(0);
            return null; // bad padding: not this password
        }
        const out = Buffer.concat([head, tail]);
        head.fill(0);
        tail.fill(0);
        return out;
    } finally {
        key.fill(0);
    }
}
