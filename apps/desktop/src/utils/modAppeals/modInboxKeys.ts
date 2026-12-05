/**
 * A moderator's device getting the drop box ready (docs/plans/mod-ux-build3c-api.md):
 *   1. make sure the hidden `mod_inbox` channel exists (server side) and this device holds its sender key (the ordinary key machinery: only
 *      moderators are ever sent it),
 *   2. derive the drop box of the newest epoch from that key,
 *   3. publish its PUBLIC half if nobody has, or CHECK the published one against our own derivation (a mismatch means someone swapped it).
 *
 * Pure orchestration over injected IO so it is unit-tested without Electron or a network. Never throws: the answer says what is wrong.
 */
import { type DropBoxKeys, DropBoxError, b64, deriveDropBox, dropBoxMatches, unb64 } from './dropBox';

export interface KeyIo {
    ensureChannel(): Promise<{ ok: true; channelId: string } | { ok: false; code: string }>;
    /** Mint or fetch the channel's sender key on this device. Rejects while the keys are still syncing. */
    ensureKey(channelId: string): Promise<void>;
    latestEpoch(channelId: string): Promise<number | null>;
    keyB64(channelId: string, epoch: number): Promise<string | null>;
    listKeys(): Promise<{ ok: true; keys: Array<{ epoch: number; pubB64: string }> } | { ok: false; code: string }>;
    publish(epoch: number, pubB64: string): Promise<{ ok: true; matches: boolean } | { ok: false; code: string }>;
}

export type ReadyResult =
    | { ok: true; channelId: string; epoch: number; keys: DropBoxKeys; published: boolean }
    | { ok: false; reason: 'not_allowed' | 'syncing' | 'offline' | 'mismatch' };

export async function ensureDropBoxReady(io: KeyIo): Promise<ReadyResult> {
    const ch = await io.ensureChannel();
    if (!ch.ok) return { ok: false, reason: ch.code === 'FORBIDDEN' ? 'not_allowed' : 'offline' };
    try { await io.ensureKey(ch.channelId); } catch { return { ok: false, reason: 'syncing' }; }
    const epoch = await io.latestEpoch(ch.channelId);
    if (epoch == null) return { ok: false, reason: 'syncing' };
    const keys = await deriveForEpoch(io, ch.channelId, epoch);
    if (!keys) return { ok: false, reason: 'syncing' };
    const list = await io.listKeys();
    if (!list.ok) return { ok: false, reason: 'offline' };
    const have = list.keys.find((k) => k.epoch === epoch);
    if (have) return dropBoxMatches(have.pubB64, keys) ? { ok: true, channelId: ch.channelId, epoch, keys, published: false } : { ok: false, reason: 'mismatch' };
    const pub = await io.publish(epoch, b64(keys.inboxPub));
    if (!pub.ok) return { ok: false, reason: 'offline' };
    // First writer wins: if another moderator published in the same instant, the stored key must still be ours.
    return pub.matches ? { ok: true, channelId: ch.channelId, epoch, keys, published: true } : { ok: false, reason: 'mismatch' };
}

/** The drop box of one epoch, from the key this device holds. Null when the device does not hold that epoch's key. */
export async function deriveForEpoch(io: Pick<KeyIo, 'keyB64'>, channelId: string, epoch: number): Promise<DropBoxKeys | null> {
    const kb = await io.keyB64(channelId, epoch);
    if (!kb) return null;
    try {
        const key = unb64(kb);
        const out = await deriveDropBox(key, channelId, epoch);
        key.fill(0);
        return out;
    } catch (e) { if (e instanceof DropBoxError) return null; throw e; }
}

export type PublishEpochResult = 'published' | 'already' | 'no_key' | 'mismatch' | 'offline';

/**
 * Publish the drop-box PUBLIC key of one epoch this device ALREADY holds, with no channel/ensure round trips: the rotation path
 * (Dashboard `rotateCallsChannelKey`) has just minted and registered the epoch, so everything needed is local.
 *
 * Why this exists apart from `ensureDropBoxReady`: that runs only when a moderator OPENS the Mod inbox (or flips the Appeals switch).
 * A rotation signalled while nobody has the inbox open (the owner offline, the other moderators idle) minted the new channel epoch
 * but never published its drop-box key, so the server answered INBOX_STALE to every appellant until some moderator happened to open
 * the pane. First writer wins server-side; a second moderator gets `already` (stored key matches ours) or `mismatch`.
 */
export async function publishInboxEpochKey(
    io: Pick<KeyIo, 'keyB64' | 'listKeys' | 'publish'>,
    channelId: string,
    epoch: number,
): Promise<PublishEpochResult> {
    const keys = await deriveForEpoch(io, channelId, epoch);
    if (!keys) return 'no_key';
    const list = await io.listKeys();
    if (!list.ok) return 'offline';
    const have = list.keys.find((k) => k.epoch === epoch);
    if (have) return dropBoxMatches(have.pubB64, keys) ? 'already' : 'mismatch';
    const pub = await io.publish(epoch, b64(keys.inboxPub));
    if (!pub.ok) return 'offline';
    return pub.matches ? 'published' : 'mismatch';
}

/** `publishInboxEpochKey` with a short retry ladder for a transient network failure (the epoch is registered; nothing else can be lost). */
export async function publishInboxEpochKeyWithRetry(
    io: Pick<KeyIo, 'keyB64' | 'listKeys' | 'publish'>,
    channelId: string,
    epoch: number,
    delaysMs: readonly number[] = [0, 1500, 5000],
    sleep: (ms: number) => Promise<void> = (ms) => new Promise((r) => setTimeout(r, ms)),
): Promise<PublishEpochResult> {
    let last: PublishEpochResult = 'offline';
    for (const d of delaysMs) {
        if (d) await sleep(d);
        try { last = await publishInboxEpochKey(io, channelId, epoch); } catch { last = 'offline'; }
        if (last !== 'offline') return last;
    }
    return last;
}
