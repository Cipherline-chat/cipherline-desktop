/**
 * Channel key store for Sender Keys E2EE.
 *
 * Each text channel has a shared symmetric AES-256-GCM key (one per epoch).
 * Keys are received via per-recipient envelopes (the existing E2EE pipeline)
 * on initial channel join and on every rotation event. They are stored here,
 * wrapped by SecureStore (DPAPI / Keychain / libsecret), and expired after
 * 30 days to bound local storage growth.
 *
 * The server never sees key bytes — only rotation metadata (epoch, reason).
 */

import * as crypto from 'crypto';
import { secureStore } from './storage';

// Drop keys older than 30 days (keeps history decryptable for that window).
const PRUNE_AFTER_MS = 30 * 24 * 60 * 60 * 1000;

// RC-10: age-based pruning alone can drop an epoch that's numerically recent
// but still older than PRUNE_AFTER_MS in wall-clock terms (a quiet channel
// that hasn't rotated in a while). Retaining the newest N regardless of age
// is a cheap backstop against exactly that — bounded local storage growth,
// but a much wider safety margin than "keep only the single latest epoch".
const RETAIN_NEWEST_COUNT = 50;

interface ChannelKeyEntry {
    /** 32-byte key as lowercase hex (avoids Base64 padding ambiguity in JSON). */
    keyHex: string;
    /** ISO8601 — when this key epoch should next rotate. */
    rotatesAt: string;
}

/**
 * Highest epoch a channel key may carry. Matches the API's RecordEpochDto
 * `@Max(1_000_000)`: an epoch the server will never register is never
 * legitimately distributed, and accepting one made it this device's "latest"
 * forever (`getLatestEpoch` is a max), so every later post went out under an
 * epoch no other member holds.
 */
export const MAX_CHANNEL_EPOCH = 1_000_000;
/** Channel keys are AES-256 keys: exactly 32 bytes. */
export const CHANNEL_KEY_BYTES = 32;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** Standard-alphabet base64 of 32 bytes: 43 chars, pad optional (other
 *  clients' encoders differ on padding; the decoded length is what matters). */
const KEY32_B64_RE = /^[A-Za-z0-9+/]{43}=?$/;

export function isValidChannelId(channelId: unknown): channelId is string {
    return typeof channelId === 'string' && UUID_RE.test(channelId);
}

export function isValidChannelEpoch(epoch: unknown): epoch is number {
    return typeof epoch === 'number' && Number.isSafeInteger(epoch) && epoch >= 1 && epoch <= MAX_CHANNEL_EPOCH;
}

export function isValidChannelKeyB64(keyB64: unknown): keyB64 is string {
    return typeof keyB64 === 'string' && KEY32_B64_RE.test(keyB64)
        && Buffer.from(keyB64, 'base64').length === CHANNEL_KEY_BYTES;
}

/** Throws on a malformed (channel, epoch, key) triple — the IPC trust boundary. */
function assertValidInstall(channelId: unknown, epoch: unknown, keyB64?: unknown): void {
    if (!isValidChannelId(channelId)) throw new TypeError('[ChannelKeys] invalid channel id');
    if (!isValidChannelEpoch(epoch)) throw new TypeError(`[ChannelKeys] invalid epoch for channel ${channelId}`);
    if (keyB64 !== undefined && !isValidChannelKeyB64(keyB64)) {
        throw new TypeError(`[ChannelKeys] channel key for ${channelId} epoch ${epoch} is not a 32-byte key`);
    }
}

// Hot cache in main-process memory: channelId → epoch → entry
const cache = new Map<string, Map<number, ChannelKeyEntry>>();

// ---------------------------------------------------------------------------
// SecureStore keys
// ---------------------------------------------------------------------------

function storeKey(channelId: string): string {
    return `channel_keys:${channelId}`;
}

function protectedEpochsKey(channelId: string): string {
    return `protected_epochs:${channelId}`;
}

function loadFromStore(channelId: string): Map<number, ChannelKeyEntry> {
    const m = new Map<number, ChannelKeyEntry>();
    const raw = secureStore.get(storeKey(channelId));
    if (!raw) return m;
    try {
        const parsed = JSON.parse(raw) as Record<string, ChannelKeyEntry>;
        for (const [epochStr, entry] of Object.entries(parsed)) {
            const epoch = parseInt(epochStr, 10);
            // Out-of-range epochs and wrong-length keys can only have been
            // installed before validation existed, and either one poisons the
            // channel (see MAX_CHANNEL_EPOCH). Skip them on load so a device
            // that took one heals; they drop from disk on the next save.
            if (!isValidChannelEpoch(epoch) || typeof entry?.keyHex !== 'string' || !entry.rotatesAt) continue;
            if (!/^[0-9a-f]{64}$/i.test(entry.keyHex)) {
                console.warn(`[ChannelKeys] Ignoring malformed stored key for channel ${channelId} epoch ${epoch}`);
                continue;
            }
            m.set(epoch, entry);
        }
    } catch (err) {
        console.error('[ChannelKeys] Failed to parse stored keys for channel', channelId, err);
    }
    return m;
}

function serializeEpochs(m: Map<number, ChannelKeyEntry>): string {
    const obj: Record<string, ChannelKeyEntry> = {};
    for (const [epoch, entry] of m.entries()) {
        obj[epoch.toString()] = entry;
    }
    return JSON.stringify(obj);
}

function saveToStore(channelId: string, m: Map<number, ChannelKeyEntry>): void {
    secureStore.set(storeKey(channelId), serializeEpochs(m));
}

function getOrLoad(channelId: string): Map<number, ChannelKeyEntry> {
    if (!cache.has(channelId)) {
        cache.set(channelId, loadFromStore(channelId));
    }
    return cache.get(channelId)!;
}

/** SHA-256 of the raw key bytes, base64 — opaque metadata safe to send the server. */
function fingerprintOf(keyHex: string): string {
    return crypto.createHash('sha256').update(Buffer.from(keyHex, 'hex')).digest('base64');
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

/**
 * Store a channel key received from a `channel_key` envelope.
 * @param keyB64 Raw 32-byte AES key, base64-encoded.
 * @param opts.replaceIfFingerprintB64 If a conflicting key already exists for
 *   this epoch, replace it anyway when the INCOMING key's fingerprint matches
 *   this value — used only for split-brain repair, where the caller fetched
 *   the server-arbitrated winning fingerprint and confirmed this envelope is
 *   the winner's key before calling. Never bypasses the conflict guard for
 *   an unverified key.
 * @returns 'stored' (new epoch or verified replacement), 'duplicate' (same
 *   key already held, no-op), or 'conflict' (refused — caller should not
 *   treat this key as installed).
 */
export function setChannelKey(
    channelId: string,
    epoch: number,
    keyB64: string,
    rotatesAt: Date,
    opts?: { replaceIfFingerprintB64?: string },
): 'stored' | 'duplicate' | 'conflict' {
    assertValidInstall(channelId, epoch, keyB64);
    if (!(rotatesAt instanceof Date) || Number.isNaN(rotatesAt.getTime())) {
        throw new TypeError(`[ChannelKeys] invalid rotatesAt for channel ${channelId}`);
    }
    const m = getOrLoad(channelId);
    const incomingHex = Buffer.from(keyB64, 'base64').toString('hex');
    const existing = m.get(epoch);
    if (existing) {
        if (existing.keyHex !== incomingHex) {
            // Two different keys for the same epoch — possible concurrent rotation.
            // Refuse to overwrite by default (first writer wins, P2-ELEC-9) UNLESS
            // the caller proves this incoming key is the server-arbitrated winner.
            if (opts?.replaceIfFingerprintB64 && opts.replaceIfFingerprintB64 === fingerprintOf(incomingHex)) {
                m.set(epoch, { keyHex: incomingHex, rotatesAt: rotatesAt.toISOString() });
                saveToStore(channelId, m);
                console.warn(`[ChannelKeys] Epoch ${epoch} conflict on channel ${channelId}: replacing with server-arbitrated winner`);
                return 'stored';
            }
            console.warn(`[ChannelKeys] Epoch ${epoch} conflict on channel ${channelId}: refusing overwrite`);
            return 'conflict';
        }
        return 'duplicate'; // same key already stored, no-op
    }
    m.set(epoch, { keyHex: incomingHex, rotatesAt: rotatesAt.toISOString() });
    saveToStore(channelId, m);
    return 'stored';
}

/** Every channel key this device holds, in the stored form (`channel_keys:<id>`): the own-device transfer's `keys:v1` record. */
export function exportAllChannelKeys(): Record<string, Record<string, { keyHex: string; rotatesAt: string }>> {
    const out: Record<string, Record<string, { keyHex: string; rotatesAt: string }>> = {};
    const PREFIX = 'channel_keys:';
    for (const storeKeyStr of secureStore.keysWithPrefix(PREFIX)) {
        const channelId = storeKeyStr.slice(PREFIX.length);
        if (!isValidChannelId(channelId)) continue;
        const m = getOrLoad(channelId);
        if (m.size === 0) continue;
        const byEpoch: Record<string, { keyHex: string; rotatesAt: string }> = {};
        for (const [epoch, entry] of m.entries()) byEpoch[String(epoch)] = { keyHex: entry.keyHex, rotatesAt: entry.rotatesAt };
        out[channelId] = byEpoch;
    }
    return out;
}

/**
 * Install the epochs of a received `keys:v1` record that this device lacks. An epoch already held (same or different key) is left
 * alone: the registry's arbitration, not a transfer, decides a conflict. Returns the channels that gained at least one epoch.
 */
export function installTransferredChannelKeys(
    channels: Record<string, Record<string, { keyHex?: unknown; rotatesAt?: unknown }>>,
): { installed: number; channels: string[] } {
    const gained: string[] = [];
    let installed = 0;
    for (const [channelId, epochs] of Object.entries(channels ?? {}).slice(0, 20_000)) {
        if (!isValidChannelId(channelId) || !epochs || typeof epochs !== 'object') continue;
        let n = 0;
        for (const [epochStr, entry] of Object.entries(epochs).slice(0, 1_000)) {
            const epoch = Number(epochStr);
            if (!isValidChannelEpoch(epoch) || typeof entry?.keyHex !== 'string' || !/^[0-9a-f]{64}$/i.test(entry.keyHex)) continue;
            const when = new Date(typeof entry.rotatesAt === 'string' ? entry.rotatesAt : NaN);
            if (Number.isNaN(when.getTime())) continue;
            try {
                if (setChannelKey(channelId, epoch, Buffer.from(entry.keyHex, 'hex').toString('base64'), when) === 'stored') n++;
            } catch { /* one bad entry never stops the rest */ }
        }
        if (n > 0) { installed += n; gained.push(channelId); }
    }
    return { installed, channels: gained };
}

/** SHA-256 fingerprint (base64) of the key we hold for this epoch, or null. */
export function getChannelKeyFingerprint(channelId: string, epoch: number): string | null {
    const entry = getOrLoad(channelId).get(epoch);
    return entry ? fingerprintOf(entry.keyHex) : null;
}

/** epoch → fingerprint for every epoch this device holds for the channel. */
export function listChannelEpochFingerprints(channelId: string): Record<number, string> {
    const m = getOrLoad(channelId);
    const out: Record<number, string> = {};
    for (const [epoch, entry] of m.entries()) out[epoch] = fingerprintOf(entry.keyHex);
    return out;
}

/**
 * Discard a locally held epoch key — used by split-brain repair when this
 * device's key for an epoch doesn't match the server-arbitrated fingerprint
 * (it lost the recordEpoch race) and must re-request the winner's key.
 */
export function discardChannelKey(channelId: string, epoch: number): void {
    const m = getOrLoad(channelId);
    if (!m.delete(epoch)) return;
    saveToStore(channelId, m);
    console.log(`[ChannelKeys] Discarded epoch ${epoch} for channel ${channelId} (lost arbitration)`);
}

/**
 * Discard an epoch key ONLY if the key held for it still has this fingerprint,
 * in one step. A rotation loser discards its own losing mint; by then the
 * winner's envelope may already have been installed over it (the pull asked
 * arbitration and replaced ours), and a separate "read fingerprint, then
 * discard" from the renderer could delete the WINNER's key in between.
 * Returns true when something was discarded.
 */
export function discardChannelKeyIfFingerprint(channelId: string, epoch: number, fingerprintB64: string): boolean {
    const m = getOrLoad(channelId);
    const entry = m.get(epoch);
    if (!entry || fingerprintOf(entry.keyHex) !== fingerprintB64) return false;
    m.delete(epoch);
    saveToStore(channelId, m);
    console.log(`[ChannelKeys] Discarded epoch ${epoch} for channel ${channelId} (lost arbitration, own key)`);
    return true;
}

/**
 * Retrieve a channel key Buffer for decryption.
 * Returns null if the key is not in local storage (needs a rotation re-send).
 */
export function getChannelKey(channelId: string, epoch: number): Buffer | null {
    const entry = getOrLoad(channelId).get(epoch);
    if (!entry) return null;
    return Buffer.from(entry.keyHex, 'hex');
}

/**
 * Highest epoch we have a key for in this channel. Null if none.
 */
export function getLatestEpoch(channelId: string): number | null {
    const m = getOrLoad(channelId);
    if (m.size === 0) return null;
    return Math.max(...m.keys());
}

/**
 * `rotatesAt` (ISO) of the highest epoch we hold for this channel, or null if
 * none. Drives periodic rotation (src/utils/channelKeyDistribution.ts
 * isEpochDueForPeriodicRotation). It is the distributor-supplied value from
 * the channel_key content (or our own mint time + 7 days), so a holder that
 * received the key later sees a later date — the earliest holder triggers
 * first, which is what spreads the rotation instead of every member firing.
 */
export function getLatestEpochRotatesAt(channelId: string): string | null {
    const m = getOrLoad(channelId);
    if (m.size === 0) return null;
    return m.get(Math.max(...m.keys()))?.rotatesAt ?? null;
}

/**
 * All epoch numbers we hold a key for in this channel, ascending. Used by
 * distribution flows that back-fill FULL history to a keyless member (a
 * new joiner / newly-permitted device), not just the latest epoch.
 */
export function listChannelEpochs(channelId: string): number[] {
    return [...getOrLoad(channelId).keys()].sort((a, b) => a - b);
}

/**
 * Generate a new epoch key for this channel (called by the rotation actor —
 * the admin/owner who initiates a key rotation, or the create-time minter).
 * Stores the new key locally and returns it for distribution to other
 * members via per-recipient envelopes.
 *
 * @param atEpoch Explicit target epoch, used only by fallback recovery
 *   rotation (mint at `serverLatest + 1` when no key-holder ever came
 *   online). Defaults to one past whatever this device currently holds.
 * @returns { epoch, keyB64 } — the new key ready to be wrapped and sent.
 */
export function rotateChannelKey(
    channelId: string,
    atEpoch?: number,
    /** Server key: supply the key for the new epoch instead of 32 random bytes (derived from the anchor channel key). */
    makeKey?: (epoch: number) => Buffer,
): { epoch: number; keyB64: string; rotatesAt: Date } {
    const currentEpoch = getLatestEpoch(channelId) ?? 0;
    const newEpoch = atEpoch ?? (currentEpoch + 1);
    assertValidInstall(channelId, newEpoch);
    const key = makeKey ? makeKey(newEpoch) : crypto.randomBytes(32);
    if (key.length !== CHANNEL_KEY_BYTES) throw new Error('rotateChannelKey: key must be 32 bytes');
    const keyB64 = key.toString('base64');
    // Default rotation schedule: 7 days from now
    const rotatesAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);
    const result = setChannelKey(channelId, newEpoch, keyB64, rotatesAt);
    if (result === 'conflict') {
        // A concurrent caller (only reachable via the `atEpoch` fallback-
        // rotation path — normal epoch-1 minting always targets a fresh
        // epoch) already stored a DIFFERENT key for this epoch, and it won
        // — setChannelKey refused to overwrite it. Returning the freshly
        // generated (unstored) key here would silently break the contract
        // "the returned key equals what's actually stored": every caller
        // (fingerprinting, distribution) would then operate on a key nobody
        // holds. Read back what's really stored instead.
        const stored = getOrLoad(channelId).get(newEpoch)!;
        console.warn(`[ChannelKeys] rotateChannelKey lost a conflict for channel ${channelId} epoch ${newEpoch} — returning the already-stored key instead`);
        return { epoch: newEpoch, keyB64: Buffer.from(stored.keyHex, 'hex').toString('base64'), rotatesAt: new Date(stored.rotatesAt) };
    }
    console.log(`[ChannelKeys] Rotated channel ${channelId}: epoch ${currentEpoch} → ${newEpoch}`);
    return { epoch: newEpoch, keyB64, rotatesAt };
}

/**
 * RC-10: epochs a pin in this channel references, refreshed by the renderer
 * from GET /servers/:sid/pinned-epochs (server open + hourly — see
 * Dashboard.tsx's refreshProtectedEpochs) and consulted here so pruneOldKeys
 * never deletes the only local copy of a key a pinned message needs.
 * Wholesale-replaces the set on every call — the caller always sends the
 * server's current authoritative list, not a delta.
 */
export function setProtectedEpochs(channelId: string, epochs: number[]): void {
    const clean = [...new Set(epochs.filter(e => Number.isInteger(e)))].sort((a, b) => a - b);
    secureStore.set(protectedEpochsKey(channelId), JSON.stringify(clean));
}

function loadProtectedEpochs(channelId: string): Set<number> {
    const raw = secureStore.get(protectedEpochsKey(channelId));
    if (!raw) return new Set();
    try {
        const arr = JSON.parse(raw) as unknown;
        return new Set(Array.isArray(arr) ? arr.filter((n): n is number => Number.isInteger(n)) : []);
    } catch {
        return new Set();
    }
}

/**
 * Drop key epochs older than PRUNE_AFTER_MS (30 days). Enumerates all
 * channel_keys:* entries from SecureStore directly so it works at startup
 * before the cache is warm (P2-ELEC-9: iterating the empty cache was a no-op).
 * The highest epoch per channel is NEVER pruned regardless of age, so current
 * messages always decrypt (P2-ELEC-9: age heuristic could delete the live epoch).
 * RC-10: neither are the RETAIN_NEWEST_COUNT most recent epochs, nor any
 * epoch a pin in this channel references (setProtectedEpochs) — a pruned
 * epoch a pin needs is permanently unreadable for anyone who joins after,
 * since there is then no holder left to redistribute it from.
 *
 * Runs in slices (yielding the event loop every PRUNE_SLICE_MS): it decrypts
 * and parses every channel's key set, and a long-lived install has hundreds.
 * Because the channel cache is live while it yields, each changed channel is
 * serialised from the cache at the END, so a key stored mid-prune is kept.
 */
const PRUNE_SLICE_MS = 8;

export async function pruneOldKeys(): Promise<void> {
    const cutoff = Date.now() - PRUNE_AFTER_MS;
    const PREFIX = 'channel_keys:';
    let sliceStart = performance.now();

    // Collected here and written in ONE `setMany` at the end rather than a
    // `set()` per channel. Every set() used to re-serialise the ENTIRE vault
    // with a writeFileSync + renameSync — so the old shape was N full-vault
    // rewrites, serially, on the Electron main process's UI thread, before
    // `createWindow()` has even run. (SecureStore now writes asynchronously,
    // but one write is still cheaper than N.) Batching also keeps the prune
    // atomic on disk: all channels pruned in the same vault write.
    const changedChannels = new Set<string>();

    // The prefix index, not a scan of every key in the vault.
    for (const storeKeyStr of secureStore.keysWithPrefix(PREFIX)) {
        if (!storeKeyStr.startsWith(PREFIX)) continue;
        if (performance.now() - sliceStart > PRUNE_SLICE_MS) {
            await new Promise<void>((resolve) => setImmediate(resolve));
            sliceStart = performance.now();
        }
        const channelId = storeKeyStr.slice(PREFIX.length);

        const m = getOrLoad(channelId);
        if (m.size === 0) continue;

        const highestEpoch = Math.max(...m.keys());
        const protectedEpochs = loadProtectedEpochs(channelId);
        const retainedByRecency = new Set(
            [...m.keys()].sort((a, b) => b - a).slice(0, RETAIN_NEWEST_COUNT),
        );
        let changed = false;

        for (const [epoch, entry] of m.entries()) {
            if (epoch === highestEpoch) continue; // always keep the latest epoch
            if (retainedByRecency.has(epoch)) continue;
            if (protectedEpochs.has(epoch)) continue; // pinned — see setProtectedEpochs
            const createdApprox = new Date(entry.rotatesAt).getTime() - 7 * 24 * 60 * 60 * 1000;
            if (createdApprox < cutoff) {
                m.delete(epoch);
                changed = true;
                console.log(`[ChannelKeys] Pruned epoch ${epoch} for channel ${channelId}`);
            }
        }
        if (changed) changedChannels.add(channelId);
    }

    if (changedChannels.size === 0) return;
    const pending: Record<string, string> = {};
    for (const channelId of changedChannels) pending[storeKey(channelId)] = serializeEpochs(getOrLoad(channelId));
    secureStore.setMany(pending);
}
