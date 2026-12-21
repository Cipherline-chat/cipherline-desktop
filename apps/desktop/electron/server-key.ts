/**
 * Server key (Stage B, docs/plans/server-key-stage-b.md): ONE 32-byte key line per server for the channels every
 * member can see. A channel's key is DERIVED from it, so it is never delivered per channel. Only standard parts
 * (HKDF-SHA256, AES-256-GCM), the same ones key-links.ts uses. The Rust host (apps/desktop-host/src/server_key.rs)
 * and the phone core implement the SAME bytes; the literal vectors in server-key.test.ts are the contract.
 *
 * Derived channel key (channel c at its epoch e, server key version v):
 *   K(c,e) = HKDF-SHA256(ikm = SK(v), salt = "<channelId lower case>", info = "cipherline/server-key/v1/channel/<e>", 32)
 *
 * Backward link (stored on server key version v+1, opens version v):
 *   wrap = HKDF-SHA256(ikm = SK(v+1), salt = "", info = "cipherline/server-key/v1/link/<serverId>/<v>", 32)
 *   aad  = "cipherline/server-key/v1/link|<serverId>|<v>|<fingerprint of SK(v)>"
 *   link = base64(nonce(12) || AES-256-GCM(wrap, nonce, SK(v), aad))     (80 characters)
 *
 * Invite copy (newest server key, carried by an invite like the channel copies in key-links.ts):
 *   wrap = HKDF-SHA256(ikm = secret(32), salt = "<invite code>", info = "cipherline/server-key/v1/invite", 32)
 *   aad  = "cipherline/server-key/v1/invite|<code>|<serverId>|<v>|<fingerprint of SK(v)>"
 *
 * A derived channel key is always checked against the server's arbitrated channel-key fingerprint (key-epochs)
 * before it is installed, so a wrong server key can only fail to match; it can never install a different key.
 */
import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from 'crypto';
import { fingerprintOfKey } from './key-links';

const KEY_BYTES = 32;
const NONCE_BYTES = 12;
const TAG_BYTES = 16;
export const SERVER_KEY_LOCKED_B64_LENGTH = 80;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const CODE_RE = /^[A-Za-z0-9_-]{4,64}$/;
const MAX_VERSION = 1_000_000;

function assertKey(key: Buffer, what: string): void {
    if (!Buffer.isBuffer(key) || key.length !== KEY_BYTES) throw new TypeError(`${what} must be ${KEY_BYTES} bytes`);
}
function assertId(id: string, what: string): void {
    if (typeof id !== 'string' || !UUID_RE.test(id)) throw new TypeError(`bad ${what}`);
}
function assertNum(n: number, what: string): void {
    if (!Number.isSafeInteger(n) || n < 1 || n > MAX_VERSION) throw new TypeError(`bad ${what}`);
}

export function newServerKey(): Buffer {
    return randomBytes(KEY_BYTES);
}

/** The key of `channelId` at `epoch`, derived from server key `sk`. Same input, same output, on every device. */
export function deriveChannelKey(sk: Buffer, channelId: string, epoch: number): Buffer {
    assertKey(sk, 'server key'); assertId(channelId, 'channel id'); assertNum(epoch, 'epoch');
    return Buffer.from(hkdfSync('sha256', sk, Buffer.from(channelId.toLowerCase(), 'utf8'), `cipherline/server-key/v1/channel/${epoch}`, KEY_BYTES));
}

function lock(wrap: Buffer, plaintext: Buffer, aad: string, nonce: Buffer = randomBytes(NONCE_BYTES)): string {
    const c = createCipheriv('aes-256-gcm', wrap, nonce);
    c.setAAD(Buffer.from(aad, 'utf8'));
    const ct = Buffer.concat([c.update(plaintext), c.final()]);
    return Buffer.concat([nonce, ct, c.getAuthTag()]).toString('base64');
}

function unlock(wrap: Buffer, lockedB64: string, aad: string, expectedFp: string): Buffer | null {
    if (typeof lockedB64 !== 'string' || lockedB64.length !== SERVER_KEY_LOCKED_B64_LENGTH) return null;
    if (typeof expectedFp !== 'string' || expectedFp.length !== 44) return null;
    const raw = Buffer.from(lockedB64, 'base64');
    if (raw.length !== NONCE_BYTES + KEY_BYTES + TAG_BYTES) return null;
    try {
        const d = createDecipheriv('aes-256-gcm', wrap, raw.subarray(0, NONCE_BYTES));
        d.setAAD(Buffer.from(aad, 'utf8'));
        d.setAuthTag(raw.subarray(NONCE_BYTES + KEY_BYTES));
        const key = Buffer.concat([d.update(raw.subarray(NONCE_BYTES, NONCE_BYTES + KEY_BYTES)), d.final()]);
        return fingerprintOfKey(key) === expectedFp ? key : null;
    } catch {
        return null;
    }
}

// ── backward links ───────────────────────────────────────────────────────────

function linkWrap(newer: Buffer, serverId: string, olderVersion: number): Buffer {
    return Buffer.from(hkdfSync('sha256', newer, Buffer.alloc(0), `cipherline/server-key/v1/link/${serverId.toLowerCase()}/${olderVersion}`, KEY_BYTES));
}
function linkAad(serverId: string, olderVersion: number, fp: string): string {
    return `cipherline/server-key/v1/link|${serverId.toLowerCase()}|${olderVersion}|${fp}`;
}

/** Stored on server key version `olderVersion + 1`; opens `olderVersion`. */
export function makeServerKeyLink(serverId: string, olderVersion: number, older: Buffer, newer: Buffer, nonce?: Buffer): string {
    assertId(serverId, 'server id'); assertNum(olderVersion, 'version'); assertKey(older, 'older server key'); assertKey(newer, 'newer server key');
    return lock(linkWrap(newer, serverId, olderVersion), older, linkAad(serverId, olderVersion, fingerprintOfKey(older)), nonce);
}

export function openServerKeyLink(serverId: string, olderVersion: number, newer: Buffer, linkB64: string, olderFingerprintB64: string): Buffer | null {
    assertId(serverId, 'server id'); assertNum(olderVersion, 'version'); assertKey(newer, 'newer server key');
    return unlock(linkWrap(newer, serverId, olderVersion), linkB64, linkAad(serverId, olderVersion, olderFingerprintB64), olderFingerprintB64);
}

// ── invite copies ────────────────────────────────────────────────────────────

function inviteWrap(secretB64url: string, code: string): Buffer {
    if (typeof secretB64url !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(secretB64url)) throw new TypeError('bad invite secret');
    if (typeof code !== 'string' || !CODE_RE.test(code)) throw new TypeError('bad invite code');
    const secret = Buffer.from(secretB64url, 'base64url');
    if (secret.length !== KEY_BYTES) throw new TypeError('bad invite secret');
    return Buffer.from(hkdfSync('sha256', secret, Buffer.from(code, 'utf8'), 'cipherline/server-key/v1/invite', KEY_BYTES));
}
function inviteAad(code: string, serverId: string, version: number, fp: string): string {
    return `cipherline/server-key/v1/invite|${code}|${serverId.toLowerCase()}|${version}|${fp}`;
}

export function makeServerKeyInviteCopy(secretB64url: string, code: string, serverId: string, version: number, sk: Buffer, nonce?: Buffer): string {
    assertId(serverId, 'server id'); assertNum(version, 'version'); assertKey(sk, 'server key');
    return lock(inviteWrap(secretB64url, code), sk, inviteAad(code, serverId, version, fingerprintOfKey(sk)), nonce);
}

export function openServerKeyInviteCopy(secretB64url: string, code: string, serverId: string, version: number, copyB64: string, fingerprintB64: string): Buffer | null {
    assertId(serverId, 'server id'); assertNum(version, 'version');
    let wrap: Buffer;
    try { wrap = inviteWrap(secretB64url, code); } catch { return null; }
    return unlock(wrap, copyB64, inviteAad(code, serverId, version, fingerprintB64), fingerprintB64);
}

// ── anchor root and invite anchor (docs/plans/server-key-build.md) ────────────

/**
 * The server key is not a stored object: it is the anchor channel's own key at one epoch, expanded for the server.
 * Every member who holds the anchor channel's key (delivered by the existing channel key paths) therefore already has
 * it, and the anchor rotates with the ordinary channel key rotation (a ban rotates it like any channel).
 *   SK = HKDF-SHA256(ikm = anchorChannelKey, salt = "<serverId lower case>", info = "cipherline/server-key/v2/root", 32)
 * Derived channel keys then use deriveChannelKey(SK, channelId, epoch) above, unchanged.
 */
export function serverKeyFromAnchor(anchorKey: Buffer, serverId: string): Buffer {
    assertKey(anchorKey, 'anchor channel key'); assertId(serverId, 'server id');
    return Buffer.from(hkdfSync('sha256', anchorKey, Buffer.from(serverId.toLowerCase(), 'utf8'), 'cipherline/server-key/v2/root', KEY_BYTES));
}

/** The key of `channelId` at `epoch`, straight from the anchor channel key (what both minter and joiner call). */
export function deriveFromAnchor(anchorKey: Buffer, serverId: string, channelId: string, epoch: number): Buffer {
    const sk = serverKeyFromAnchor(anchorKey, serverId);
    try { return deriveChannelKey(sk, channelId, epoch); } finally { sk.fill(0); }
}

/**
 * The invite's `#k=` secret locked under the anchor channel's key, so any member can refresh the invite's key copies
 * after a key change (security review F2). Bound to code, server, anchor channel, epoch and the anchor key fingerprint.
 *   wrap = HKDF-SHA256(ikm = anchorKey, salt = "<invite code>", info = "cipherline/invite-anchor/v1", 32)
 *   aad  = "cipherline/invite-anchor/v1|<code>|<serverId>|<anchorChannelId>|<epoch>|<fingerprint of anchorKey>"
 */
function anchorWrap(anchorKey: Buffer, code: string): Buffer {
    if (typeof code !== 'string' || !CODE_RE.test(code)) throw new TypeError('bad invite code');
    return Buffer.from(hkdfSync('sha256', anchorKey, Buffer.from(code, 'utf8'), 'cipherline/invite-anchor/v1', KEY_BYTES));
}
function anchorAad(code: string, serverId: string, anchorChannelId: string, epoch: number, anchorFp: string): string {
    return `cipherline/invite-anchor/v1|${code}|${serverId.toLowerCase()}|${anchorChannelId.toLowerCase()}|${epoch}|${anchorFp}`;
}

export function makeInviteAnchor(secretB64url: string, code: string, serverId: string, anchorChannelId: string, epoch: number, anchorKey: Buffer, nonce?: Buffer): string {
    assertId(serverId, 'server id'); assertId(anchorChannelId, 'anchor channel id'); assertNum(epoch, 'epoch'); assertKey(anchorKey, 'anchor key');
    if (typeof secretB64url !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(secretB64url)) throw new TypeError('bad invite secret');
    const secret = Buffer.from(secretB64url, 'base64url');
    if (secret.length !== KEY_BYTES) throw new TypeError('bad invite secret');
    try {
        return lock(anchorWrap(anchorKey, code), secret, anchorAad(code, serverId, anchorChannelId, epoch, fingerprintOfKey(anchorKey)), nonce);
    } finally { secret.fill(0); }
}

/** The invite secret (base64url) or null. GCM + the AAD above are the check; there is no second fingerprint to compare. */
export function openInviteAnchor(code: string, serverId: string, anchorChannelId: string, epoch: number, anchorKey: Buffer, lockedB64: string): string | null {
    assertId(serverId, 'server id'); assertId(anchorChannelId, 'anchor channel id'); assertNum(epoch, 'epoch'); assertKey(anchorKey, 'anchor key');
    if (typeof lockedB64 !== 'string' || lockedB64.length !== SERVER_KEY_LOCKED_B64_LENGTH) return null;
    const raw = Buffer.from(lockedB64, 'base64');
    if (raw.length !== NONCE_BYTES + KEY_BYTES + TAG_BYTES) return null;
    try {
        const d = createDecipheriv('aes-256-gcm', anchorWrap(anchorKey, code), raw.subarray(0, NONCE_BYTES));
        d.setAAD(Buffer.from(anchorAad(code, serverId, anchorChannelId, epoch, fingerprintOfKey(anchorKey)), 'utf8'));
        d.setAuthTag(raw.subarray(NONCE_BYTES + KEY_BYTES));
        const secret = Buffer.concat([d.update(raw.subarray(NONCE_BYTES, NONCE_BYTES + KEY_BYTES)), d.final()]);
        const out = secret.toString('base64url');
        secret.fill(0);
        return out;
    } catch {
        return null;
    }
}

/** A fresh invite secret: 32 random bytes from the platform CSPRNG, base64url (43 characters). */
export function newInviteSecret(): string {
    return randomBytes(KEY_BYTES).toString('base64url');
}
