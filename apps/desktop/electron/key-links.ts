/**
 * History links and invite key copies: the two locked forms of a channel key
 * the server stores for the key fast paths (apps/api/src/servers/key-fast-paths.ts,
 * docs/plans/invite-keys-pilot.md). Only standard parts, the same ones the app
 * already uses: HKDF-SHA256 to derive a wrapping key, AES-256-GCM to lock.
 * The phone core implements the SAME formats; the fixed test vectors in
 * key-links.test.ts are the contract between the two.
 *
 * History link (stored on version n+1, opens version n):
 *   wrap = HKDF-SHA256(ikm = K(n+1), salt = "", info = "cipherline/history-link/v1/<channelId>/<n>", 32)
 *   aad  = "cipherline/history-link/v1|<channelId>|<n>|<fingerprint of K(n)>"
 *   link = base64(nonce(12) || AES-256-GCM(wrap, nonce, K(n), aad))   (80 characters)
 *
 * Invite copy (newest key of a channel every member can see):
 *   wrap = HKDF-SHA256(ikm = secret(32), salt = "<invite code>", info = "cipherline/invite-key/v1", 32)
 *   aad  = "cipherline/invite-copy/v1|<code>|<channelId>|<epoch>|<fingerprint of K>"
 *   copy = base64(nonce(12) || AES-256-GCM(wrap, nonce, K, aad))       (80 characters)
 *
 * The fingerprint (SHA-256 of the key, base64) is bound in as associated data
 * AND checked against the server's arbitrated fingerprint before anything is
 * installed, so a wrong, stale or swapped item can only fail to open; it can
 * never install a different key.
 */
import { createCipheriv, createDecipheriv, createHash, hkdfSync, randomBytes } from 'crypto';

const KEY_BYTES = 32;
const NONCE_BYTES = 12;
const TAG_BYTES = 16;
export const LOCKED_B64_LENGTH = 80;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const CODE_RE = /^[A-Za-z0-9_-]{4,64}$/;

export function fingerprintOfKey(key: Buffer): string {
    return createHash('sha256').update(key).digest('base64');
}

function assertKey(key: Buffer, what: string): void {
    if (!Buffer.isBuffer(key) || key.length !== KEY_BYTES) throw new TypeError(`${what} must be ${KEY_BYTES} bytes`);
}
function assertChannel(channelId: string): void {
    if (typeof channelId !== 'string' || !UUID_RE.test(channelId)) throw new TypeError('bad channel id');
}
function assertEpoch(epoch: number): void {
    if (!Number.isSafeInteger(epoch) || epoch < 1 || epoch > 1_000_000) throw new TypeError('bad epoch');
}

function lock(wrap: Buffer, plaintext: Buffer, aad: string, nonce: Buffer = randomBytes(NONCE_BYTES)): string {
    const c = createCipheriv('aes-256-gcm', wrap, nonce);
    c.setAAD(Buffer.from(aad, 'utf8'));
    const ct = Buffer.concat([c.update(plaintext), c.final()]);
    return Buffer.concat([nonce, ct, c.getAuthTag()]).toString('base64');
}

/** null when the bytes do not open (wrong key, tampered, wrong binding) or the result is not the expected key. */
function unlock(wrap: Buffer, lockedB64: string, aad: string, expectedFingerprintB64: string): Buffer | null {
    if (typeof lockedB64 !== 'string' || lockedB64.length !== LOCKED_B64_LENGTH) return null;
    const raw = Buffer.from(lockedB64, 'base64');
    if (raw.length !== NONCE_BYTES + KEY_BYTES + TAG_BYTES) return null;
    try {
        const d = createDecipheriv('aes-256-gcm', wrap, raw.subarray(0, NONCE_BYTES));
        d.setAAD(Buffer.from(aad, 'utf8'));
        d.setAuthTag(raw.subarray(NONCE_BYTES + KEY_BYTES));
        const key = Buffer.concat([d.update(raw.subarray(NONCE_BYTES, NONCE_BYTES + KEY_BYTES)), d.final()]);
        return fingerprintOfKey(key) === expectedFingerprintB64 ? key : null;
    } catch {
        return null;
    }
}

// ── history links ────────────────────────────────────────────────────────────

function historyWrap(newerKey: Buffer, channelId: string, olderEpoch: number): Buffer {
    return Buffer.from(hkdfSync('sha256', newerKey, Buffer.alloc(0), `cipherline/history-link/v1/${channelId.toLowerCase()}/${olderEpoch}`, KEY_BYTES));
}
function historyAad(channelId: string, olderEpoch: number, olderFp: string): string {
    return `cipherline/history-link/v1|${channelId.toLowerCase()}|${olderEpoch}|${olderFp}`;
}

/** The link stored on version `olderEpoch + 1` that opens `olderEpoch`. */
export function makeHistoryLink(channelId: string, olderEpoch: number, olderKey: Buffer, newerKey: Buffer, nonce?: Buffer): string {
    assertChannel(channelId); assertEpoch(olderEpoch); assertKey(olderKey, 'older key'); assertKey(newerKey, 'newer key');
    return lock(historyWrap(newerKey, channelId, olderEpoch), olderKey, historyAad(channelId, olderEpoch, fingerprintOfKey(olderKey)), nonce);
}

/** Open a link with the newer key; the result must match the server's fingerprint for `olderEpoch`. */
export function openHistoryLink(channelId: string, olderEpoch: number, newerKey: Buffer, linkB64: string, olderFingerprintB64: string): Buffer | null {
    assertChannel(channelId); assertEpoch(olderEpoch); assertKey(newerKey, 'newer key');
    if (typeof olderFingerprintB64 !== 'string' || olderFingerprintB64.length !== 44) return null;
    return unlock(historyWrap(newerKey, channelId, olderEpoch), linkB64, historyAad(channelId, olderEpoch, olderFingerprintB64), olderFingerprintB64);
}

// ── invite copies ────────────────────────────────────────────────────────────

/** 32 random bytes as base64url (43 characters): what follows `#k=` in an invite link. */
export function newInviteSecret(): string {
    return randomBytes(KEY_BYTES).toString('base64url');
}

function inviteWrap(secretB64url: string, code: string): Buffer {
    if (typeof secretB64url !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(secretB64url)) throw new TypeError('bad invite secret');
    if (typeof code !== 'string' || !CODE_RE.test(code)) throw new TypeError('bad invite code');
    const secret = Buffer.from(secretB64url, 'base64url');
    if (secret.length !== KEY_BYTES) throw new TypeError('bad invite secret');
    return Buffer.from(hkdfSync('sha256', secret, Buffer.from(code, 'utf8'), 'cipherline/invite-key/v1', KEY_BYTES));
}
function inviteAad(code: string, channelId: string, epoch: number, fp: string): string {
    return `cipherline/invite-copy/v1|${code}|${channelId.toLowerCase()}|${epoch}|${fp}`;
}

export function makeInviteCopy(secretB64url: string, code: string, channelId: string, epoch: number, key: Buffer, nonce?: Buffer): string {
    assertChannel(channelId); assertEpoch(epoch); assertKey(key, 'channel key');
    return lock(inviteWrap(secretB64url, code), key, inviteAad(code, channelId, epoch, fingerprintOfKey(key)), nonce);
}

export function openInviteCopy(secretB64url: string, code: string, channelId: string, epoch: number, copyB64: string, fingerprintB64: string): Buffer | null {
    assertChannel(channelId); assertEpoch(epoch);
    if (typeof fingerprintB64 !== 'string' || fingerprintB64.length !== 44) return null;
    let wrap: Buffer;
    try { wrap = inviteWrap(secretB64url, code); } catch { return null; }
    return unlock(wrap, copyB64, inviteAad(code, channelId, epoch, fingerprintB64), fingerprintB64);
}
