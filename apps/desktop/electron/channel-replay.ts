import * as crypto from 'crypto';
import { secureStore } from './storage';
import * as path from 'path';
import * as fs from 'fs';
import { SEG_SIZE, SegWriter, buildJob, loadDir, quarantineFiles, moveAsideDir, fsyncDirSync, type Sealer } from './replay-segments';

/**
 * G4: replay ledger for server-channel messages.
 *
 * A channel message is encrypted once under the channel's shared epoch key and
 * the server assigns its id. A malicious server can therefore take a genuine
 * row and re-insert it under a NEW id (and a new `created_at`): the signature
 * still verifies (it covers the ciphertext only) and the key still decrypts
 * it. Before this ledger, nothing on the client noticed. The id-based dedupe in
 * `foldChannelHistory` could not (the id is new), the live path's
 * `client_msg_id` dedupe caught it only while the original was still resident
 * in memory, and edit / reaction envelopes were re-applied with no dedupe at
 * all (a replayed "add reaction" re-adds one the user has since removed, and a
 * replayed "edit" rolls the text back).
 *
 * The ledger key is the AES-GCM nonce, scoped to the channel. The nonce is 96
 * random bits chosen by the sender for every message; a genuine sender never
 * repeats one under the same key (doing so would already break GCM), and the
 * server cannot change it without breaking the GCM tag. So "same channel, same
 * nonce, different server id" is a replay of an existing ciphertext, for
 * legacy (unbound) and bound messages alike. The value is a tag of the server
 * id the nonce was first accepted under, so re-reading the SAME row (every
 * history refresh re-decrypts the newest page) stays accepted.
 *
 * Persistence mirrors the DM replay set in e2ee-engine.ts, including its
 * load-state gate: the in-memory map starts empty, and writing it back before
 * the on-disk copy has been read would replace a real history with nothing.
 * Only a successful load (or a genuinely absent entry) enables writes; an
 * unreadable entry is left on disk untouched.
 *
 * Bounded FIFO. An entry evicted from the ledger is a message whose replay
 * would be admitted again, so the cap is sized well above a normal device's
 * 30-day channel volume (the server's channel retention) rather than tightly.
 */

/** The ledger used to live in the vault under this key. It now lives in segment files beside the vault
 *  (replay-segments.ts); an entry found here is imported once and then dropped. */
const LEDGER_PERSIST_KEY = '__chan_replay__';
export const CHANNEL_REPLAY_DIR = 'channel-replay-electron';
/** Vault entry holding this ledger's random id (the anchor). The id is part of every segment's sealed name, so a folder
 *  written under an earlier master key or an earlier ledger (factory reset, lost key file, ...) is recognised (anchor
 *  missing) and moved aside instead of blocking the ledger for good. */
const LEDGER_ANCHOR_KEY = '__chan_replay_seg__';
export const CHANNEL_REPLAY_LEDGER_MAX = 30_000;

type LoadState = 'pending' | 'loaded' | 'failed';

const ledger = new Map<string, string>();
let loadState: LoadState = 'pending';
let loadInProgress = false;
let persistTimer: ReturnType<typeof setTimeout> | null = null;
/** True when the ledger holds entries not yet written — so a quit after a
 *  session that recorded nothing does not rewrite the whole vault. */
let dirty = false;

// Segment files (see replay-segments.ts). `baseG` numbers ledger entry 0; `writer.confirmedG` is how far the disk is.
let baseG = 0;
let writer: SegWriter | null = null;
let genCounter = 0;
let legacyPresent = false;
let retryMs = 0;
let injectedDir: string | null = null;
/** This ledger's id (from the anchor); null until loaded. */
let ledgerId: string | null = null;
/** The anchor was created this session and may not be on disk yet: it must be durable before the first segment lands. */
let anchorPending = false;
const dirName = (): string => `${CHANNEL_REPLAY_DIR}/${ledgerId}`;

const sealer: Sealer = {
    seal: (name, plain) => secureStore.sealBlob(name, plain),
    open: (name, text) => secureStore.openBlob(name, text),
};
function segDir(): string {
    return injectedDir ?? path.join(secureStore.profileDir(), CHANNEL_REPLAY_DIR);
}

function b64(buf: Buffer): string {
    return buf.toString('base64').replace(/=+$/, '');
}

/** 128-bit, domain-separated. Channel id and nonce are length-prefixed by the
 *  NUL separator (neither can contain one: a UUID and base64). */
function ledgerKey(channelId: string, nonceB64: string): string {
    return b64(crypto.createHash('sha256')
        .update(`cl-chan-replay-v1\0${channelId}\0${nonceB64}`, 'utf8')
        .digest()
        .subarray(0, 16));
}

/** 96-bit tag of the server message id — enough to tell two ids apart, and it
 *  keeps the persisted ledger compact (it is re-serialised on every write). */
/** Ledger key that also commits to the ciphertext (see classifyChannelNonce). */
function ledgerKeyCt(channelId: string, nonceB64: string, ctDigestB64: string): string {
    return b64(crypto.createHash('sha256')
        .update(`cl-chan-replay-v2\0${channelId}\0${nonceB64}\0${ctDigestB64}`, 'utf8')
        .digest()
        .subarray(0, 16));
}

/** Digest of the ciphertext row (body || GCM tag) a nonce was used with. */
export function ciphertextDigest(ciphertext: Buffer): string {
    return crypto.createHash('sha256').update(ciphertext).digest('base64');
}

function idTag(messageId: string): string {
    return b64(crypto.createHash('sha256').update(`cl-chan-msgid-v1\0${messageId}`, 'utf8').digest().subarray(0, 12));
}

function markFailed(reason: string): void {
    loadState = 'failed';
    console.error(
        `[E2EE:CHANNEL_REPLAY] Persisted channel replay ledger unreadable — ${reason}. ` +
        'Cross-restart channel replay protection is degraded to this session only; the on-disk ' +
        'ledger is being LEFT INTACT rather than overwritten.',
    );
}

function ensureLoaded(): void {
    if (loadState !== 'pending' || loadInProgress) return;
    loadInProgress = true;
    try {
        let raw: string | null;
        try {
            raw = secureStore.get(LEDGER_PERSIST_KEY);
            if (raw === null && secureStore.keys().includes(LEDGER_PERSIST_KEY)) {
                markFailed('the persisted entry exists but could not be decrypted');
                return;
            }
        } catch (err) {
            // Store not initialised yet — transient, retry on the next message.
            console.error('[E2EE:CHANNEL_REPLAY] Could not read the persisted ledger (store not ready?):', err);
            return;
        }
        let legacy: [string, string][] = [];
        if (raw !== null) {
            let parsed: unknown;
            try { parsed = JSON.parse(raw); } catch { markFailed('not valid JSON'); return; }
            if (!Array.isArray(parsed) || parsed.some(e =>
                !Array.isArray(e) || e.length !== 2 || typeof e[0] !== 'string' || typeof e[1] !== 'string')) {
                markFailed('not an array of [key, id] string pairs');
                return;
            }
            legacy = parsed as [string, string][];
        }
        legacyPresent = raw !== null;

        // The anchor: which ledger the files in the folder belong to. Missing = every file there was sealed under an
        // earlier key / ledger and can never open: move the folder aside and start a fresh ledger.
        let anchor: string | null;
        try {
            anchor = secureStore.get(LEDGER_ANCHOR_KEY);
            if (anchor === null && secureStore.keys().includes(LEDGER_ANCHOR_KEY)) { markFailed('the ledger anchor exists but could not be decrypted'); return; }
            if (anchor === null) {
                let hasFiles = false;
                try { hasFiles = fs.readdirSync(segDir()).some(n => /^seg-\d{10}\.json$/.test(n)); } catch { /* no folder */ }
                if (hasFiles) {
                    if (!moveAsideDir(segDir(), Date.now())) { markFailed('a ledger folder from an earlier key could not be moved aside'); return; }
                    console.error('[E2EE:CHANNEL_REPLAY] Ledger files from an earlier vault key were found and moved aside; starting a fresh ledger.');
                }
                anchor = b64(crypto.randomBytes(16));
                secureStore.set(LEDGER_ANCHOR_KEY, anchor);
                anchorPending = true;
            }
        } catch (err) {
            console.error('[E2EE:CHANNEL_REPLAY] Could not read or write the ledger anchor (store not ready?):', err);
            return;
        }
        ledgerId = anchor;

        const l = loadDir(segDir(), dirName(), sealer);
        if (l.failed) { markFailed('a ledger segment file could not be read'); return; }
        if (l.bad.length > 0) {
            // The key is the right one (the anchor opened), so these files are damaged or from another ledger: they can
            // never open. Set them aside and keep going; the rest of the ledger loads and is rewritten.
            if (!quarantineFiles(segDir(), l.bad, Date.now())) { markFailed('unreadable ledger segment files could not be set aside'); return; }
            console.error(`[E2EE:CHANNEL_REPLAY] ${l.bad.length} unreadable ledger segment file(s) set aside (${l.bad.join(', ')}); the ledger is rewritten from the rest.`);
        }
        let entries = l.entries;
        let repair = l.messy;
        let base = l.baseG;
        if (legacy.length > 0) {
            // From before the segments (or from an older build that kept writing the old entry): keep both.
            const have = new Set(entries.map(e => e[0]));
            const extra = legacy.filter(e => !have.has(e[0]));
            if (extra.length > 0) { entries = entries.concat(extra); repair = true; }
        }
        if (repair || entries.length >= CHANNEL_REPLAY_LEDGER_MAX + SEG_SIZE) {
            if (repair) { base = 0; entries = entries.slice(-CHANNEL_REPLAY_LEDGER_MAX); }
            else {
                // Whole segments only, so entry numbers keep matching their files.
                let drop = 0;
                while (entries.length - drop >= CHANNEL_REPLAY_LEDGER_MAX + SEG_SIZE) drop += SEG_SIZE;
                entries = entries.slice(drop);
                base += drop;
            }
        }
        // Entries recorded this session before the load landed are newer than anything on disk, so they are
        // re-appended after the disk copy.
        const sessionEntries = [...ledger.entries()];
        ledger.clear();
        baseG = base;
        for (const [k, v] of entries) ledger.set(k, v);
        const loadedEnd = baseG + ledger.size;
        const hadSession = sessionEntries.length > 0;
        for (const [k, v] of sessionEntries) { ledger.delete(k); ledger.set(k, v); }
        writer = new SegWriter(repair ? 0 : loadedEnd);
        trim();
        loadState = 'loaded';
        if (hadSession || repair) { dirty = true; schedulePersist(); }
        else dropLegacyIfSafe();
    } finally {
        loadInProgress = false;
    }
}

function trim(): void {
    while (ledger.size > CHANNEL_REPLAY_LEDGER_MAX) {
        const oldest = ledger.keys().next().value;
        if (oldest === undefined) break;
        ledger.delete(oldest);
        baseG++;
    }
}

/** The old vault entry goes once every entry it held is safe in the segment files. */
function dropLegacyIfSafe(): void {
    if (!legacyPresent || !writer || writer.confirmedG < baseG + ledger.size) return;
    // The new files' directory entries must survive power loss BEFORE the old entry goes (security review S3).
    fsyncDirSync(segDir());
    try { secureStore.deleteDeferred(LEDGER_PERSIST_KEY); legacyPresent = false; } catch { /* retried on the next save */ }
}

function takeJob() {
    if (loadState !== 'loaded' || !writer) return null;
    return buildJob({
        dir: segDir(), dirName: dirName(), sealer, entries: [...ledger.entries()], baseG,
        confirmedG: writer.confirmedG, gen: ++genCounter, cap: CHANNEL_REPLAY_LEDGER_MAX,
    });
}

function schedulePersist(): void {
    if (loadState !== 'loaded') return;
    // One write per window, counted from the FIRST unsaved message (not restarted by each new one): a busy channel
    // used to push the write back forever and then pay for it all at once, and the stringify of up to 30,000
    // entries (23-111 ms) ran on every quiet half-second. Next flushes on the same 2 s beat; quit flushes at once
    // (`flushChannelReplayLedger`), so the longest a crash can lose is 2 s of seen-message records, on both clients.
    if (persistTimer) return;
    persistTimer = setTimeout(() => {
        persistTimer = null;
        try {
            // One small sealed file per 1,000 entries, written off the main loop (replay-segments.ts); only the newest
            // file is rewritten for a new message. The old whole-ledger vault entry is dropped once these are safe.
            const job = takeJob();
            if (!job) { dirty = false; dropLegacyIfSafe(); return; }
            // The anchor reaches disk before the first segment does (a crash between would make the files look stale).
            const w = writer!;
            const go = anchorPending
                ? secureStore.whenDurable().then(() => { anchorPending = false; }).catch(() => { /* retried by the check below */ }).then(() => (anchorPending ? undefined : w.runAsync(job)))
                : w.runAsync(job);
            void go.then(() => {
                if (w !== writer) return; // reset by a factory reset meanwhile
                if (writer!.confirmedG >= baseG + ledger.size) { dirty = false; retryMs = 0; dropLegacyIfSafe(); }
                else { retryMs = Math.min(retryMs ? retryMs * 2 : 5000, 60_000); setTimeout(schedulePersist, retryMs).unref?.(); }
            });
        } catch (err) {
            console.error('[E2EE:CHANNEL_REPLAY] Failed to persist the ledger:', err);
        }
    }, 2000);
}

export type ChannelReplayVerdict = 'new' | 'same' | 'replay';

/**
 * Classify a (channel, nonce) pair against the ledger WITHOUT recording it.
 * 'same' = this exact server row was accepted before; 'replay' = this
 * ciphertext was already accepted under a DIFFERENT server id.
 */
export function classifyChannelNonce(channelId: string, nonceB64: string, messageId: string, ctDigestB64?: string): ChannelReplayVerdict {
    ensureLoaded();
    const tag = idTag(messageId);
    if (ctDigestB64 !== undefined) {
        // v2: the key commits to the ciphertext, so a member who re-posts DIFFERENT
        // content under a copied nonce (nonce squatting) can no longer make the
        // genuine row read as a replay on a device that decrypts his row first.
        // A replay is the SAME ciphertext under a different server id.
        const seenCt = ledger.get(ledgerKeyCt(channelId, nonceB64, ctDigestB64));
        if (seenCt !== undefined) return seenCt === tag ? 'same' : 'replay';
    }
    // Legacy entries (recorded before v2, keyed by nonce alone) keep their old
    // meaning. When the caller supplies a digest and the legacy entry belongs to
    // another id we cannot tell squat from replay, so it stays a replay (fails
    // toward the pre-existing protection).
    const seen = ledger.get(ledgerKey(channelId, nonceB64));
    if (seen === undefined) return 'new';
    return seen === tag ? 'same' : 'replay';
}

/** Record an accepted message. Call ONLY after every check has passed, so a
 *  row that failed for another reason is never misfiled as the original. */
export function recordChannelNonce(channelId: string, nonceB64: string, messageId: string, ctDigestB64?: string): void {
    ensureLoaded();
    const k = ctDigestB64 !== undefined ? ledgerKeyCt(channelId, nonceB64, ctDigestB64) : ledgerKey(channelId, nonceB64);
    if (ledger.has(k)) return;
    ledger.set(k, idTag(messageId));
    trim();
    dirty = true;
    schedulePersist();
}

/** Flush immediately (before-quit). A no-op unless the on-disk ledger loaded. */
export function flushChannelReplayLedger(): void {
    if (persistTimer) { clearTimeout(persistTimer); persistTimer = null; }
    if (loadState !== 'loaded' || !dirty || !writer) return;
    try {
        if (anchorPending) { secureStore.flush(); anchorPending = secureStore.hasPendingWrites(); if (anchorPending) return; }
        const job = takeJob();
        if (job) writer.runSync(job);
        dirty = false;
        dropLegacyIfSafe();
    } catch (err) {
        console.error('[E2EE:CHANNEL_REPLAY] Failed to flush the ledger on shutdown:', err);
    }
}

/**
 * The vault was re-keyed ("Start fresh"): the old ledger can never open again. Stop anything queued or in flight,
 * forget the in-memory ledger and delete the folder, so a writer from before the reset cannot keep adding files under
 * the new key and the next message starts a fresh ledger with a fresh anchor.
 */
export function resetChannelReplayForNewKey(): void {
    resetState();
    try { fs.rmSync(segDir(), { recursive: true, force: true }); } catch (err) {
        // The anchor is gone with the old vault, so a folder that survives is moved aside at the next load anyway.
        console.error('[E2EE:CHANNEL_REPLAY] Could not delete the old ledger folder after the reset:', err);
    }
}

function resetState(): void {
    if (persistTimer) { clearTimeout(persistTimer); persistTimer = null; }
    writer?.cancel();
    ledger.clear(); loadState = 'pending'; loadInProgress = false; dirty = false;
    baseG = 0; writer = null; genCounter = 0; legacyPresent = false; retryMs = 0; ledgerId = null; anchorPending = false;
}

/** Test seams: a temp folder for the segments, and a clean slate (as after a restart). */
export const __testing = {
    useDir(dir: string | null): void { injectedDir = dir; },
    reset(): void { resetState(); },
    state: () => ({ loadState, size: ledger.size, baseG, confirmedG: writer?.confirmedG ?? -1, legacyPresent, dirty }),
    /** Await the in-flight background write. */
    settle: async (): Promise<void> => { await writer?.runAsync({ dir: '', writes: [], keep: [0, 0], gen: 0, endG: 0 }); },
};
