/**
 * Pure helpers for the channel Sender-Key distribution / backfill protocol.
 * Extracted from Dashboard so the decision logic is unit-testable without
 * React or Electron IPC. See Dashboard's distributeChannelKeys /
 * requestMissingChannelKeys / serveKeyRequests for the effectful side.
 */

import { epochRetryAfterMs } from './epochBackfillGate';
import { Permissions } from '@cipherline/shared';

export interface ChannelKeyStatusInput {
    channel_id: string;
    kind: string;
    /** Server-side MAX(epoch) from GET /servers/:sid/channels (0 = never bootstrapped). */
    latest_epoch?: number;
}

/**
 * Channel kinds that carry a per-epoch Sender Key.
 *
 * Originally text only. Calls channels ('huddle', and the deprecated 'voice')
 * now carry one too: their LiveKit room key is DERIVED from it — see
 * utils/voiceChannelKey.ts — which is what makes server calls end-to-end
 * encrypted. Before that they joined LiveKit with an empty key, i.e. not E2EE.
 *
 * Mirrors KEYED_CHANNEL_KINDS in apps/api/src/entities/channel.entity.ts. The
 * two must agree: a kind the client thinks is keyed but the server does not
 * leaves clients waiting forever for a key nobody will distribute, and the
 * reverse silently drops a channel out of the distribution sweep.
 */
// 'policy' (moderation Phase 3b): the hidden channel whose one message holds a server's E2EE custom word lists.
// 'mod_inbox' (appeals, build 3C): the hidden moderators-only carrier of the appeals drop-box key. It was added to the API's list and never to this one,
// so rotation (which gates on this) refused it as skip_not_keyed_channel.
// 'app' (in-chat apps, contract §7.2): each installed app lives in its own app channel, keyed exactly like a text channel. API half: work package P2.
export const KEYED_CHANNEL_KINDS = ['text', 'huddle', 'voice', 'policy', 'mod_inbox', 'app'] as const;

/** True iff this channel kind carries a Sender Key. */
export function channelCarriesSenderKeys(kind: string): boolean {
    return (KEYED_CHANNEL_KINDS as readonly string[]).includes(kind);
}

/**
 * True iff this is a Calls channel (user-facing name — never show "huddle" in
 * UI). These are gated on VIEW_CHANNEL | CONNECT server-side rather than
 * VIEW_CHANNEL alone, and only ever need their CURRENT epoch: a call is live
 * media, so there is no "history" an older epoch could unlock.
 */
export function isCallsChannelKind(kind: string): boolean {
    return kind === 'huddle' || kind === 'voice';
}

/**
 * Which keyed channels (text + Calls) need a key request filed: the server has minted keys
 * (latest_epoch > 0) but this device holds nothing, or only retired epochs.
 * `localLatest` maps channel_id → highest locally-held epoch (null/absent = none).
 */
export function computeMissingKeyChannels(
    channels: ChannelKeyStatusInput[],
    localLatest: Record<string, number | null>,
): string[] {
    return channels
        .filter(c => channelCarriesSenderKeys(c.kind))
        .filter(c => (c.latest_epoch ?? 0) > 0)
        .filter(c => {
            const local = localLatest[c.channel_id];
            return local == null || local < (c.latest_epoch ?? 0);
        })
        .map(c => c.channel_id);
}

/**
 * computeMissingKeyChannels, split by what the gap actually means:
 *
 *  • `noKey` — the server has keys for the channel and this device holds NONE.
 *    It cannot encrypt at all, so this (and only this) gates the composer.
 *  • `stale` — this device holds a key, just not the server's newest epoch
 *    (a rotation or recovery epoch it was never sent). Sending still works, so
 *    this must NOT gate the composer — it is background repair: keep filing
 *    key requests, and fall back to a fresh epoch if no holder ever answers.
 *
 * The composer gate used to be raised for both while every path that LOWERS
 * it (opening the channel, the gate self-heal, envelopes-ready) asks only "is
 * any key held?". A stale channel therefore flickered "Waiting for channel
 * keys" on every server open (sweep raises, heal lowers, the 3 s follow-up
 * sweep raises again) and the fallback rotation that should repair it never
 * fired, because each lowering reset its 10-minute clock.
 */
export function splitMissingKeyChannels(
    channels: ChannelKeyStatusInput[],
    localLatest: Record<string, number | null>,
): { noKey: string[]; stale: string[] } {
    const noKey: string[] = [];
    const stale: string[] = [];
    for (const id of computeMissingKeyChannels(channels, localLatest)) {
        if (localLatest[id] == null) noKey.push(id);
        else stale.push(id);
    }
    return { noKey, stale };
}

/**
 * Keyed channels (text + Calls) that have NEVER been minted anywhere — `latest_epoch` is
 * explicitly `0` (a real "nobody has ever recorded an epoch for this
 * channel" answer from the server), not merely absent/unknown — and this
 * device holds nothing locally either. Distinct from computeMissingKeyChannels
 * (which finds channels to file a REQUEST for): a never-minted channel has
 * no holder anywhere to request from, so it needs a MINT instead, and must
 * stay invisible to the request-filing sweep to avoid an unanswerable
 * request.
 */
export function computeUnmintedChannels(
    channels: ChannelKeyStatusInput[],
    localLatest: Record<string, number | null>,
): string[] {
    return channels
        .filter(c => channelCarriesSenderKeys(c.kind))
        .filter(c => c.latest_epoch === 0)
        .filter(c => (localLatest[c.channel_id] ?? null) == null)
        .map(c => c.channel_id);
}

/**
 * May THIS member mint / record a channel's Sender-Key epoch? Mirrors the
 * server's write gate (ChannelMessagesService.epochWritePermissions): text
 * channels need SEND_MESSAGES, Calls channels need VIEW_CHANNEL | CONNECT, and the
 * moderators-only `mod_inbox` carrier needs only VIEW_CHANNEL (current inbox access).
 *
 * A member who fails it (read-only announcement channel, a mute, a role edit)
 * must never attempt a mint: rotateChannelKey installs a key LOCALLY, the
 * server then 403s the epoch record, and the member is left holding an epoch
 * the server never heard of — one that can diverge from the real epoch-1 key
 * once a sender does mint it, and that blocks the request path because
 * "local >= latest" reads as "key held". They wait for a holder's
 * distribution instead (viewing needs only VIEW_CHANNEL).
 *
 * `undefined` permissions (not loaded yet) → true, preserving prior behaviour:
 * the server stays the authority and an unknown must not strand a channel.
 */
export function canMintChannelKey(kind: string, myPermissions: bigint | undefined): boolean {
    if (myPermissions === undefined) return true;
    // The hidden mod-inbox key carrier is never posted to: anyone who can SEE it (a current inbox holder) may rotate it (decision D1,
    // 2026-11-28). The server decides; this only keeps a device from skipping a rotation it is allowed to do.
    const need = kind === 'mod_inbox'
        ? Permissions.VIEW_CHANNEL
        : isCallsChannelKind(kind)
            ? Permissions.VIEW_CHANNEL | Permissions.CONNECT
            : Permissions.SEND_MESSAGES;
    return (myPermissions & need) === need;
}

export type ChannelEntryAction = 'clear_gate' | 'mint' | 'wait';

/**
 * Mint-vs-wait decision for opening a text channel. `latestEpoch` is the
 * server's authoritative `latest_epoch` for the channel — `undefined` means
 * unknown (e.g. a fallback GET failed) and is treated the same as ">0" here:
 * waiting is always safe (closed by shouldMintAfterKeyRequest below), while
 * blind-minting on "unknown" is not — a channel that genuinely already has
 * keys would have its epoch-1 arbitration "won" by a spurious local mint,
 * forcing every real holder through discard-and-request for nothing.
 */
export function decideChannelEntryAction(params: {
    localEpoch: number | null;
    latestEpoch: number | undefined;
}): ChannelEntryAction {
    if (params.localEpoch != null) return 'clear_gate';
    if (params.latestEpoch === 0) return 'mint';
    return 'wait';
}

/**
 * After filing a key request, the API's response tells us whether the
 * request can ever be answered: `latest_epoch === 0` means nobody has ever
 * minted a key for this channel, so no holder exists to answer it — mint
 * instead of waiting. `undefined` (an older API build without this field)
 * conservatively means "keep waiting", matching prior behavior.
 */
export function shouldMintAfterKeyRequest(latestEpoch: number | undefined): boolean {
    return latestEpoch === 0;
}

/** Split into chunks of `size` (the API caps key-handshake at 20 envelopes). */
export function chunkEnvelopes<T>(items: T[], size = 20): T[][] {
    if (size < 1) throw new Error('chunk size must be >= 1');
    const out: T[][] = [];
    for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
    return out;
}

/**
 * Bots invariant I1(c): a channel key is never wrapped for an app (bot) device. The server already leaves app
 * users out of every recipient-device query (I1(a)) and refuses such an envelope (I1(b)); this is the client's
 * own check, so a server that slipped a bot device into a recipient list still gets nothing. `appUserIds` are
 * lower-cased ids of users the client knows are apps (`User.bot === true`); `appDeviceIds` are lower-cased device
 * ids from any app device list.
 * The main process enforces the same rule again on every key wrap (app-crypto-service refuseKeyWrapToAppDevice).
 */
export function withoutAppDevices<T extends { user_id?: string; device_id: string }>(
    recipients: readonly T[],
    appUserIds: ReadonlySet<string>,
    appDeviceIds: ReadonlySet<string> = new Set(),
): { keep: T[]; refused: T[] } {
    const keep: T[] = [];
    const refused: T[] = [];
    for (const r of recipients) {
        const isApp = (r.user_id !== undefined && appUserIds.has(r.user_id.toLowerCase())) || appDeviceIds.has(r.device_id.toLowerCase());
        (isApp ? refused : keep).push(r);
    }
    return { keep, refused };
}

/**
 * The `channel_key` ClientContent object wrapped inside each per-device
 * envelope. `client_msg_id` is deterministic per (channel, epoch, device) so
 * duplicate distributions dedupe naturally on the receiving side.
 */
export function buildChannelKeyContent(params: {
    channelId: string;
    epoch: number;
    keyB64: string;
    deviceId: string;
    rotationReason: string;
}) {
    return {
        client_msg_id: `ck-${params.channelId}-${params.epoch}-${params.deviceId}`,
        type: 'channel_key' as const,
        channel_id: params.channelId,
        epoch: params.epoch,
        key_b64: params.keyB64,
        rotates_at: new Date(Date.now() + 7 * 24 * 3600 * 1000).toISOString(),
        rotation_reason: params.rotationReason,
    };
}

/**
 * Whether a decrypted `channel_key` content agrees with the envelope it came
 * in. The receiver files the key under the envelope's channel_id/epoch, which
 * are server-supplied routing metadata; the content's own channel_id/epoch are
 * inside the E2EE payload, set by the distributor (buildChannelKeyContent).
 * Requiring them to agree stops a key wrapped for one channel or epoch from
 * being installed as another's (audit 21/H-5: relabel to undo a rotation or
 * to cross two channels). Both fields are REQUIRED: every producer (desktop
 * buildChannelKeyContent, mobile channel-sender-key.ts on main and shellA)
 * has always set them, so an envelope without them is not one we made.
 */
export function channelKeyContentMatchesEnvelope(
    content: { channel_id?: unknown; epoch?: unknown },
    env: { channel_id: string; epoch: number },
): boolean {
    if (typeof content.channel_id !== 'string' || content.channel_id !== env.channel_id) return false;
    if (content.epoch === undefined || content.epoch === null || Number(content.epoch) !== env.epoch) return false;
    return true;
}

// ── Install-time validation of a received channel key (F6) ────────────────
//
// The epoch, key and channel of a `channel_key` are distributor-chosen (and,
// for the routing fields, relay-chosen). getLatestEpoch is a max over what is
// held and posts go out under it, so ONE absurd epoch made a device post under
// a key no other member has, permanently. Main validates the same shape at the
// IPC boundary (electron/channel-keys.ts); this is the renderer's half plus the
// one check main cannot do: comparing against the server's epoch registry.

/** Matches the API's RecordEpochDto `@Max` and electron/channel-keys.ts. */
export const MAX_CHANNEL_EPOCH = 1_000_000;
const CHANNEL_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** Standard base64 of 32 bytes: 43 significant chars, pad optional. */
const KEY32_B64_RE = /^[A-Za-z0-9+/]{43}=?$/;

/** Why a received channel key must not be installed, or null when its shape is sound. */
export function channelKeyInstallProblem(
    content: { key_b64?: unknown },
    env: { channel_id: unknown; epoch: unknown },
): string | null {
    if (typeof env.channel_id !== 'string' || !CHANNEL_ID_RE.test(env.channel_id)) return 'invalid channel id';
    const e = env.epoch;
    if (typeof e !== 'number' || !Number.isSafeInteger(e) || e < 1 || e > MAX_CHANNEL_EPOCH) return 'epoch out of range';
    if (typeof content.key_b64 !== 'string' || !KEY32_B64_RE.test(content.key_b64)) return 'key is not 32 bytes';
    return null;
}

/**
 * Whether an incoming epoch is above what this client already knows the
 * server has registered (the channel list's `latest_epoch`) by more than the
 * one-ahead a fresh mint can be, so it must be checked against a fresh read
 * of the registry before it is installed.
 */
export function needsRegistryEpochCheck(epoch: number, cachedLatest: number | undefined | null): boolean {
    return epoch > (cachedLatest ?? 0) + 1;
}

/**
 * Whether an epoch is plausible given the server's registered latest: every
 * distributor registers an epoch before distributing it, except a bootstrap
 * mint that is at most one ahead. Anything further ahead is refused.
 */
export function epochWithinRegistry(epoch: number, registeredLatest: number): boolean {
    return epoch <= registeredLatest + 1;
}

/**
 * Jitter before answering a `server:key_requested` push (500–3500 ms). All
 * online holders receive the event; the jitter spreads their re-check of the
 * pending list so the first responder's delivery marks the request fulfilled
 * and the rest stand down instead of POSTing duplicate envelope sets.
 */
export function pickJitterMs(): number {
    return 500 + Math.floor(Math.random() * 3000);
}

// ── Split-brain epoch arbitration (server-arbitrated fingerprints) ─────────
//
// Two devices can independently mint different keys for the same epoch
// (classic case: two members opening a brand-new channel at the same
// moment). The server's recordEpoch is an atomic INSERT ... ON CONFLICT that
// makes the first POST for a given epoch the winner; every caller gets back
// `{created, fingerprint_b64}` reflecting who actually won. These two pure
// functions turn that response (and, separately, a later repair sweep's
// epoch inventory) into a decision — the effectful IPC/HTTP calls live in
// Dashboard.tsx.

export type EpochClaimOutcome = 'won' | 'lost';

/**
 * Immediately after POSTing a freshly minted key's epoch + fingerprint,
 * decide whether this device's key is the one that should be distributed.
 */
export function resolveEpochClaim(params: {
    localFingerprintB64: string;
    created: boolean;
    serverFingerprintB64: string | null;
}): EpochClaimOutcome {
    if (params.created) return 'won';
    if (params.serverFingerprintB64 === params.localFingerprintB64) return 'won';
    return 'lost';
}

/**
 * The server lets another claimant replace an epoch claim that was never followed by a hand-over once it is this old
 * (apps/api servers/epoch-claim-settle.ts EPOCH_CLAIM_SETTLE_S = 120 s; keep the two in step).
 */
export const EPOCH_CLAIM_SETTLE_MS = 120_000;
/** A claim loser waits this long (settle window + slack) for the winner's envelope before it claims again. */
export const LOSER_REARBITRATE_AFTER_MS = EPOCH_CLAIM_SETTLE_MS + 15_000;
/** Re-claims per channel after a loss; past this the channel is left to the normal repair/recovery paths. */
export const LOSER_REARBITRATE_MAX_ATTEMPTS = 3;

/**
 * After losing an epoch claim and waiting out the settle window: does the loser claim again?
 * A winner who never hands its key over (a random fingerprint claimed by a member who holds no key) leaves the loser
 * waiting forever; once the server would accept a superseding claim, mint and claim again. Holding ANY key for the
 * epoch (the winner's envelope arrived, or something else installed one) ends it.
 */
export function decideLoserRearbitration(p: { heldFingerprintB64: string | null; attempt: number }): 'done' | 'rearbitrate' | 'give_up' {
    if (p.heldFingerprintB64 !== null) return 'done';
    return p.attempt >= LOSER_REARBITRATE_MAX_ATTEMPTS ? 'give_up' : 'rearbitrate';
}

/** Runs one re-arbitration step (the caller schedules it LOSER_REARBITRATE_AFTER_MS after the loss). Returns the decision taken. */
export async function runLoserRearbitration(p: {
    attempt: number;
    getHeldFingerprint: () => Promise<string | null>;
    /** Mint and claim again (the same path that lost). */
    remint: () => Promise<void>;
}): Promise<'done' | 'rearbitrate' | 'give_up'> {
    let held: string | null = null;
    try { held = await p.getHeldFingerprint(); } catch { /* unknown: treated as not held */ }
    const d = decideLoserRearbitration({ heldFingerprintB64: held, attempt: p.attempt });
    if (d === 'rearbitrate') await p.remint();
    return d;
}

export interface ServerEpochInfo {
    epoch: number;
    fingerprint_b64: string | null;
    created_at: string;
    /**
     * Set by `GET /servers/:sid/key-epochs` (packages/shared KeyEpochEntry) on an
     * epoch no device was ever handed and nothing is encrypted under. It can
     * never be supplied and could decrypt nothing, so it is never asked for and
     * is not a history gap. Absent on older APIs (everything is asked, as before).
     */
    undistributed?: boolean;
}

export type EpochRepairAction = 'keep' | 'claim' | 'discard_and_request';

/**
 * Repair-sweep decision for ONE epoch this device already holds a key for,
 * given the server's arbitrated record (if any) for that same epoch.
 *   - No server row yet, or a null fingerprint → 'claim': POST our
 *     fingerprint so a divergence gets arbitrated instead of staying silent.
 *   - Server fingerprint matches ours → 'keep': nothing to do.
 *   - Server fingerprint differs → 'discard_and_request': we lost a race we
 *     never observed (e.g. offline when the winner claimed it, or the
 *     divergence predates this repair mechanism) — discard the local key
 *     and file a key request for the winner's.
 */
export function resolveEpochDivergence(
    localFingerprintB64: string,
    serverEpoch: ServerEpochInfo | undefined,
): EpochRepairAction {
    if (!serverEpoch || serverEpoch.fingerprint_b64 == null) return 'claim';
    return serverEpoch.fingerprint_b64 === localFingerprintB64 ? 'keep' : 'discard_and_request';
}

// Drop epoch gaps older than this — matches channel-keys.ts's pruneOldKeys
// horizon. Past this point, no holder keeps the key anymore either, so
// requesting it is a guaranteed-forever no-op that just spams the protocol.
const EPOCH_PRUNE_HORIZON_MS = 30 * 24 * 60 * 60 * 1000;

/**
 * The newest epochs a holder keeps whatever their age (electron/channel-keys.ts
 * RETAIN_NEWEST_COUNT; a test pins the two together). The 30-day rule above is
 * therefore NOT "nobody keeps it after 30 days": a holder also keeps the newest
 * 50 epochs of a channel and every pinned epoch, however old.
 */
export const HOLDER_RETAIN_NEWEST_COUNT = 50;

/**
 * Is this epoch past EVERYTHING a holder keeps - older than the prune horizon,
 * outside the newest HOLDER_RETAIN_NEWEST_COUNT epochs, and not pinned? Then no
 * device can serve it and asking is a guaranteed no-op that wakes every holder.
 * Unknown age (no registry entry) is never "past": ask as before.
 */
export function epochPastHolderBound(o: {
    epoch: number;
    latestEpoch: number;
    createdAtMs: number | undefined;
    pinned?: boolean;
    nowMs: number;
}): boolean {
    if (o.pinned) return false;
    if (o.createdAtMs === undefined || !Number.isFinite(o.createdAtMs)) return false;
    if (o.nowMs - o.createdAtMs < EPOCH_PRUNE_HORIZON_MS) return false;
    return o.epoch <= o.latestEpoch - HOLDER_RETAIN_NEWEST_COUNT;
}

export interface EpochGapResult {
    /** Server-known epochs (within the prune horizon) this device doesn't hold. */
    missingEpochs: number[];
    /** True iff the channel's highest-numbered epoch is among missingEpochs —
     *  the ONLY case that should gate the composer. A device missing old
     *  history but holding the current epoch can still send. */
    missingLatest: boolean;
}

/**
 * Full-set missing-epoch detection for ONE channel — unlike
 * computeMissingKeyChannels (which only compares the highest epoch number),
 * this flags a device holding epoch 5 but not 1–4: "can't read old
 * messages" would otherwise persist forever with the composer fully enabled
 * and no request ever filed for the gap.
 */
// ── Event-burst coalescing ──────────────────────────────────────────────────
//
// useRealtime queues server:key_requested / server:channel_key_envelopes_ready
// as append-only arrays rather than a single nullable slot — a distributor or
// requester firing several of these in a loop can land more than one in the
// same React batch, and a single-slot setState only keeps the last, silently
// dropping every earlier one. These two pure functions turn a drained batch
// into "what to actually do" so the Dashboard effects stay thin.

/**
 * Which servers need a serveKeyRequests() call for this batch of
 * server:key_requested events, excluding the caller's own asks (their other
 * devices don't need to answer their own device's request).
 */
export function coalesceKeyRequestEvents(
    events: { server_id: string; requester_device_id: string }[],
    ownDeviceId: string | null,
): string[] {
    const serverIds = new Set(
        events
            .filter(e => e.requester_device_id !== ownDeviceId)
            .map(e => e.server_id),
    );
    return [...serverIds];
}

export interface EnvelopesReadyBatch {
    /** Distinct servers to pull pending envelopes from (pulling is server-wide). */
    serverIds: string[];
    /** Distinct channels to clear the composer gate for / invalidate the cache of. */
    channelIds: string[];
}

/**
 * Groups a batch of server:channel_key_envelopes_ready events into the
 * distinct servers to pull and channels to reconcile — every channel in the
 * batch, not just the last one a single-slot version would have kept.
 */
export function coalesceEnvelopesReadyEvents(
    events: { server_id: string; channel_id: string }[],
): EnvelopesReadyBatch {
    return {
        serverIds: [...new Set(events.map(e => e.server_id))],
        channelIds: [...new Set(events.map(e => e.channel_id))],
    };
}

export type EnvelopesReadyAction = 'ignore' | 'refetch';

export interface EnvelopesReadyChannelState {
    /** Did this device hold ANY key for the channel before pullChannelKeys ran? */
    heldKeyBefore: boolean;
    /** Does it hold one now, after the pull? */
    heldKeyAfter: boolean;
    /** Does the locally cached thread still contain "couldn't decrypt"
     *  placeholders that a re-fetch could now resolve? */
    hasUndecryptableCached: boolean;
}

/**
 * What a `server:channel_key_envelopes_ready` push means for ONE channel on
 * THIS device.
 *
 * The server addresses envelopes to specific devices but notifies the
 * recipient USER — gateway.notifyChannelKeyEnvelopesReady →
 * broadcastToUsers([recipient_user_id]) — so every one of that user's sockets
 * is woken for envelopes addressed to a single sibling device. Verified live
 * against the dev API: a device that already held the key, was not in the
 * envelope list, and had a fully decrypted thread on screen still received
 * the frame.
 *
 * That made the old handler's unconditional `delete channelMessages[id]` fire
 * on devices with nothing wrong: the thread rendered empty (the loading flag
 * is only armed on a channel's FIRST visit), then repopulated when the
 * catch-up fetch landed. Because a served key request stays `fulfilled_at IS
 * NULL` until the recipient ACKs, holders re-serve it on every retry tick and
 * every reconnect, so the wipe/refill repeated — the reported flicker.
 *
 * Rules:
 *   - Gained a key we didn't have → 'refetch': history that was undecryptable
 *     may decrypt now.
 *   - Still holding placeholders → 'refetch': a re-serve may have delivered a
 *     missing older epoch.
 *   - Otherwise → 'ignore': the envelopes were for a different device and this
 *     device's cache is already correct. Touching it can only cause flicker.
 *
 * Note what is NOT here: dropping cached rows. The catch-up merge upgrades an
 * undecryptable placeholder in place once the row decrypts, so invalidating
 * the cache was never needed to heal one — and it actively lost messages
 * older than the API's 50-row window, which a re-fetch cannot bring back.
 */
export function decideEnvelopesReadyAction(
    state: EnvelopesReadyChannelState,
): EnvelopesReadyAction {
    if (!state.heldKeyBefore && state.heldKeyAfter) return 'refetch';
    if (state.hasUndecryptableCached) return 'refetch';
    return 'ignore';
}

export function computeMissingEpochsForChannel(
    serverEpochs: ServerEpochInfo[],
    localEpochs: number[],
    nowMs: number,
    pinnedEpochs?: ReadonlySet<number>,
): EpochGapResult {
    const localSet = new Set(localEpochs);
    const latestEpoch = serverEpochs.length ? Math.max(...serverEpochs.map(e => e.epoch)) : 0;
    const missingEpochs = serverEpochs
        // Not "younger than 30 days": a holder keeps the newest 50 epochs and every pinned/saved epoch at any
        // age (epochPastHolderBound), so those are still obtainable and must be asked for.
        .filter(e => !epochPastHolderBound({
            epoch: e.epoch, latestEpoch, createdAtMs: Date.parse(e.created_at),
            pinned: pinnedEpochs?.has(e.epoch), nowMs,
        }))
        // Never-distributed epochs are not a gap (the newest is never written off).
        .filter(e => !(e.undistributed === true && e.epoch !== latestEpoch))
        .map(e => e.epoch)
        .filter(epoch => !localSet.has(epoch));
    return {
        missingEpochs,
        missingLatest: latestEpoch > 0 && missingEpochs.includes(latestEpoch),
    };
}

/**
 * The epochs a row-driven ask names (Dashboard askForRowEpochs): the epochs of
 * the rows waiting on a key, PLUS the channel's newest registered epoch, minus
 * whatever is held or should not be asked for (`skip`: past the holder bound,
 * or flagged `undistributed`).
 *
 * Why the newest (2026-11-29 sign-in report, same fix as the phone's
 * `ask_for_row_epochs`): rows on screen named only their own epoch (#10).
 * Holding #10 then made the channel "not keyless", the sweep's 60 s dedup
 * skipped it, and the newest (#66) was never asked for. Sending and the live
 * feed need the newest.
 */
export function rowAskEpochs(
    rowEpochs: readonly number[],
    held: ReadonlySet<number>,
    opts: { newestEpoch?: number | null; skip?: (epoch: number) => boolean } = {},
): number[] {
    const skip = opts.skip ?? (() => false);
    const want = new Set<number>();
    for (const e of rowEpochs) if (!held.has(e) && !skip(e)) want.add(e);
    const newest = opts.newestEpoch ?? 0;
    if (Number.isInteger(newest) && newest > 0 && !held.has(newest) && !skip(newest)) want.add(newest);
    return [...want].sort((a, b) => a - b);
}

// ── History-gap re-asks (repair sweep) ──────────────────────────────────────
//
// The repair sweep asks for every server-registered epoch this device does not
// hold. Some of those epochs can NEVER be supplied: minted (and registered) by
// a device that is gone, or never distributed, so no online holder has them
// (14 of 23 channels in the 2026-10-14 new-member report, one orphan epoch
// each, 0 messages encrypted under them). Asking again can never help, but
// every ask makes EVERY online holder re-send EVERY epoch it holds — so a
// joiner re-asked about those channels every 75 s and received ~200 envelopes a
// minute, for as long as the app stayed open (~2,000 in ten minutes from six
// holders), the same shape as the 2026-10-07 stale-channel storm.
//
// So the question "is it worth asking again?" depends on whether the gap
// CHANGED: the same (or a smaller) gap that an earlier ask already put in
// front of every online holder is re-asked only on an exponential back-off —
// long enough that a holder who was offline can come back and be asked, short
// enough that nothing is stuck for good. A gap that GREW (a new epoch we do not
// hold) is asked about at once. The newest-epoch path (computeMissingKeyChannels)
// is NOT subject to this: a channel the device cannot send in is always asked.

/** First re-ask of an unchanged history gap. */
export const GAP_REASK_BASE_MS = 5 * 60 * 1000;
/** …doubling, never beyond this. */
export const GAP_REASK_MAX_MS = 2 * 60 * 60 * 1000;

export interface GapAsk {
    /** The epochs that were missing at the last ask (sorted). */
    epochs: number[];
    /** When this gap was last put to the holders. */
    askedAt: number;
    /** Asks made about this gap so far (>= 1). */
    count: number;
}

export function gapReaskDelayMs(count: number): number {
    const n = Math.max(1, Math.floor(count));
    return Math.min(GAP_REASK_MAX_MS, GAP_REASK_BASE_MS * 2 ** (n - 1));
}

/**
 * Decide whether the repair sweep should file a key request for a channel's
 * history gap, and what to remember. `prev` is what was remembered for the
 * channel (undefined = never asked). Pure: the caller always stores `next`
 * (`undefined` = the gap healed, forget the channel). When `ask` is false,
 * `next` keeps the old clock, so a smaller gap is not asked about sooner.
 */
export function decideGapReask(
    missingEpochs: readonly number[],
    prev: GapAsk | undefined,
    nowMs: number,
): { ask: boolean; next: GapAsk | undefined } {
    if (missingEpochs.length === 0) return { ask: false, next: undefined };   // healed: forget
    const epochs = [...new Set(missingEpochs)].sort((a, b) => a - b);
    const fresh: GapAsk = { epochs, askedAt: nowMs, count: 1 };
    if (!prev) return { ask: true, next: fresh };
    const known = new Set(prev.epochs);
    if (epochs.some(e => !known.has(e))) return { ask: true, next: fresh };    // grew: a new gap
    // Same gap, or part of it was filled in since: the earlier ask already
    // reached every online holder. A shrunken gap restarts the back-off (it is
    // evidently being served) but keeps the clock, so it is not asked sooner.
    const count = epochs.length < prev.epochs.length ? 1 : prev.count;
    if (nowMs - prev.askedAt < gapReaskDelayMs(count)) {
        return { ask: false, next: { epochs, askedAt: prev.askedAt, count } };
    }
    return { ask: true, next: { epochs, askedAt: nowMs, count: count + 1 } };
}

// ── Phase 4c: idempotent-envelope retry bound (RC-8) ────────────────────────
//
// Server-side, submitHandshake now upserts (see channel-key-handshakes.
// service.ts) so envelope_id survives redistribution instead of churning on
// every retry — the give-up counter below can actually converge. Keying it
// on (channel_id, epoch) rather than envelope_id is a defensive extra on top
// of that server fix, not a replacement for it: what the client is really
// bounding is "attempts to install THIS epoch for THIS channel", which is
// the meaningful unit even in the (now much rarer) case of a genuinely new
// envelope_id turning up for the same epoch.

/** Attempts before pullChannelKeys gives up on installing a specific
 *  (channel, epoch) and starts cooling off instead of retrying forever. */
export const CHANNEL_KEY_RETRY_LIMIT = 3;

/** How long to suppress re-filing a key request for a channel after giving
 *  up on it — long enough for an unrelated redistribution (a different
 *  member coming online, a permission change) to land and be tried fresh,
 *  short enough the user isn't stuck indefinitely if it's genuinely broken. */
export const CHANNEL_KEY_COOL_OFF_MS = 10 * 60 * 1000;

/** Natural key for the per-envelope retry counter. */
export function channelEpochKey(channelId: string, epoch: number): string {
    return `${channelId}:${epoch}`;
}

export function shouldGiveUpOnChannelKey(failCount: number): boolean {
    return failCount >= CHANNEL_KEY_RETRY_LIMIT;
}

/** Longest a channel's give-up cool-off grows to. */
export const CHANNEL_KEY_COOL_OFF_MAX_MS = 2 * 60 * 60 * 1000;

/**
 * `giveUps` = how many times in a row this channel has given up with no key
 * ever installed in between: the cool-off doubles each time (10 min, 20, 40 ...
 * capped at 2 h). A distributor whose keys are always refused (2026-11-25: one
 * device's recovery keys, "unattributed") otherwise got a fresh ask every 10 min
 * from every device forever.
 */
export function computeCoolOffUntil(nowMs: number, giveUps = 1): number {
    const n = Math.max(1, Math.min(Math.floor(giveUps) || 1, 16));
    return nowMs + Math.min(CHANNEL_KEY_COOL_OFF_MS * 2 ** (n - 1), CHANNEL_KEY_COOL_OFF_MAX_MS);
}

/**
 * Per-(channel, epoch) give-up cool-off. Giving up on one epoch's poisoned
 * envelope used to silence EVERY ask for the channel (including "Ask again" and
 * the newest epoch) for 10 min to 2 h. The map is keyed by channelEpochKey.
 */
export function coolingOffEpochs(
    coolOff: Readonly<Record<string, number>>, channelId: string, nowMs: number,
): Set<number> {
    const out = new Set<number>();
    const prefix = `${channelId}:`;
    for (const [k, until] of Object.entries(coolOff)) {
        if (!k.startsWith(prefix) || !isCoolingOff(until, nowMs)) continue;
        const epoch = Number(k.slice(prefix.length));
        if (Number.isInteger(epoch)) out.add(epoch);
    }
    return out;
}

/**
 * What a key ask may still name once cooled-off epochs are removed. Never
 * strips the channel's newest epoch (sending and the live feed need it).
 * `skip`: nothing is left to ask. An ask that names nothing ("every epoch")
 * is not tied to any one epoch and goes through.
 */
export function stripCooledEpochs(
    epochs: readonly number[] | undefined, cooled: ReadonlySet<number>, newestEpoch: number,
): { skip: boolean; epochs: number[] | undefined } {
    if (!epochs) return { skip: false, epochs: undefined };
    const kept = epochs.filter(e => e === newestEpoch || !cooled.has(e));
    if (!kept.length) return { skip: true, epochs: undefined };
    return { skip: false, epochs: kept };
}

/** True while a channel is within its post-give-up cool-off window. */
export function isCoolingOff(coolOffUntilMs: number | undefined, nowMs: number): boolean {
    return coolOffUntilMs != null && nowMs < coolOffUntilMs;
}

// ── RC-10: pinned / historical epoch distribution ──────────────────────────
//
// member_joined and serveKeyRequests distribute every epoch this device
// holds locally (electron/e2ee-engine's listChannelEpochs) — a pinned epoch
// is covered automatically IF this device still holds it. The gap is a
// pinned epoch NEITHER this device nor (as far as it can tell) anyone else
// still holds, typically because pruneOldKeys dropped it before the
// protected_epochs mechanism existed, or before this device ever learned it
// was pinned. This can't be fixed by distributing something we don't have —
// the fix is visibility (log it) plus channelKeyDistribution's actual
// prevention (setProtectedEpochs stops the drop happening again).

export interface EpochDistributionPlan {
    /** Epochs to actually send — bounded by what we hold; we can't distribute a key we don't have. */
    toDistribute: number[];
    /** Required epochs (pinned, plus the channel's latest if known) NOT in `held` —
     *  nobody can serve these from this device; log at error level. */
    unservable: number[];
}

/**
 * `held` — this device's full local epoch set for the channel.
 * `pinned` — epochs GET /pinned-epochs says are referenced by an active pin.
 * `latest` — the channel's current epoch, if known (undefined when unknown —
 *   e.g. the caller didn't fetch it for this call). Included in the
 *   required set because a missing latest epoch is at least as serious as a
 *   missing pinned one (it blocks current messages, not just history).
 */
export function computeEpochsToDistribute(
    held: number[],
    pinned: number[],
    latest: number | undefined,
): EpochDistributionPlan {
    const heldSet = new Set(held);
    const required = new Set(pinned);
    if (latest != null) required.add(latest);
    const unservable = [...required].filter(e => !heldSet.has(e)).sort((a, b) => a - b);
    return {
        toDistribute: [...held].sort((a, b) => a - b),
        unservable,
    };
}

// ── Calls-channel Sender-Key rotation (server:channel_key_rotation_needed) ──
//
// The server pushes this when a member LOSES access to a Calls channel
// (kind 'huddle' / legacy 'voice'): a role edit, a channel/category override, a
// kick, a ban, or a leave. See gateway.notifyCallsChannelKeyRotationNeeded and
// channel-key-handshakes.service's signalRotationForLostAccess.
//
// Why the CLIENT does the rotation: a Calls channel's Sender Key DERIVES the
// LiveKit room key (utils/voiceChannelKey.ts), and the server never sees key
// material — it can only detect the demotion and signal. Remaining holders mint
// the next epoch, register it, and redistribute to the post-change authorized
// set. That set excludes the demoted member because getChannelRecipientDevices
// filters through viewersOf → requiredKeyPermissions → VIEW_CHANNEL|CONNECT for
// Calls channels (verified against the resolver, not assumed).
//
// What rotation does and does NOT buy: the load-bearing control is that the
// server independently refuses a demoted member a LiveKit token, so they cannot
// join. Rotation BOUNDS the key material they retain — without it they keep a
// working room key for the current epoch indefinitely and could decrypt
// captured media. It cannot un-see anything they already decrypted.
//
// Everything below is pure, so the decisions are unit-testable without React,
// Electron IPC, or a live gateway. The effectful half is Dashboard's
// rotateCallsChannelKey.

export interface ChannelKeyRotationEvent {
    server_id: string;
    channel_id: string;
    /** 'permission_change' | 'member_removed' | 'periodic', or (kick / ban) the refined 'member_kicked' |
     *  'member_banned' (refineRotationReason). */
    reason: string;
    /** The channel's latest registered epoch when the access change happened
     *  (API ≥ 2026-10-20; absent from older APIs). See rotationAlreadyDone. */
    epoch_at_signal?: number;
}

/** The `epoch_at_signal` of a raw WS payload, or undefined if absent/invalid. */
export function parseEpochAtSignal(raw: unknown): number | undefined {
    return typeof raw === 'number' && Number.isSafeInteger(raw) && raw >= 0 ? raw : undefined;
}

/**
 * Two rotation signals for one channel → the one rotation that answers both.
 * The LATER access change is the one a rotation must come after, so the
 * higher epoch wins; a signal without the field (older API) makes the result
 * unknown, which rotates unconditionally — never the other way round.
 */
export function mergeEpochAtSignal(a: number | undefined, b: number | undefined): number | undefined {
    if (a === undefined || b === undefined) return undefined;
    return Math.max(a, b);
}

/**
 * Another remaining holder already rotated in answer to this access change:
 * the server's latest epoch is past the one current when the change happened.
 * Every remaining holder receives the signal and rotates after a 0.5-3.5 s
 * jitter, and each one that fired after another's registration used to mint
 * on top of it (2026-10-20, member_left: up to three epochs per channel in
 * 3 s). An epoch registered after the change was minted by a holder that read
 * its recipient list after the change too, so it already excludes whoever
 * lost access. Unknown (`undefined`) → false: rotate, as before.
 */
/** A holder that stood down (rotationAlreadyDone) checks this long later that
 *  it actually received the other holder's new epoch, and rotates itself if
 *  not (that holder may have registered the epoch and never distributed it). */
export const ROTATION_STAND_DOWN_VERIFY_MS = 20_000;

/**
 * …and only this long after standing down may it rotate itself.
 *
 * 2026-11-29 (prod, Cipherline Official): 6 members leaving cost 614 rotations in
 * 18 h. On a ~426-device server the winner's paced delivery takes far longer
 * than ROTATION_STAND_DOWN_VERIFY_MS, so every holder that stood down found
 * "not held yet" at 20 s and minted again, and each new epoch restarted the
 * race. At 20 s a holder now only pulls its waiting envelopes and asks for the
 * epoch (decideStandDownCheck). It rotates only if the key still has not arrived
 * by this point. A winner that really died before delivering (the case this
 * check exists for) then costs a few minutes on the old key instead of 20 s.
 */
export const ROTATION_STAND_DOWN_ROTATE_AFTER_MS = 4 * 60 * 1000;

export type StandDownCheck = 'done' | 'refused_here' | 'ask_and_wait' | 'rotate';

// ── Keys this device refused ────────────────────────────────────────────────
//
// 2026-11-29 (prod): the owner's PC re-linked with its OLD local state, so its
// own-device ledger listed his laptop and newer phones as 'pending'. Key
// material from a pending own device is refused by design (ghost-device
// protection, selfSenderTrust.ts). So the PC refused the #37 key his laptop
// delivered, and 20 s later its stand-down check, seeing "not held", minted #38,
// a key only it held. A device that REFUSED an epoch's key will never "receive"
// it, so waiting longer cannot help, and minting a replacement orphans a key
// for everyone else. That device must stand down and leave the channel on
// the key everyone else has (the user resolves the trust question in the
// "A device on your account needs your attention" banner).

/** How long a refusal is remembered (re-asks within it re-send the same refused key). */
export const REFUSED_KEY_TTL_MS = 6 * 60 * 60 * 1000;
/** Channels remembered at most (oldest dropped first). */
export const REFUSED_KEY_MAX_CHANNELS = 500;

/** Which (channel, epoch) keys this install refused (KEY_DISTRIBUTOR_REJECTED / _NOT_AUTHORIZED). Memory only. */
export class RefusedKeyLedger {
    private readonly byChannel = new Map<string, Map<number, number>>();
    private readonly now: () => number;
    constructor(now: () => number = Date.now) { this.now = now; }

    note(channelId: string, epoch: number): void {
        if (!channelId || !Number.isInteger(epoch) || epoch < 1) return;
        let m = this.byChannel.get(channelId);
        if (m) this.byChannel.delete(channelId); else m = new Map();
        m.set(epoch, this.now());
        this.byChannel.set(channelId, m);   // most recent last
        while (this.byChannel.size > REFUSED_KEY_MAX_CHANNELS) {
            const oldest = this.byChannel.keys().next().value as string;
            this.byChannel.delete(oldest);
        }
    }

    private live(channelId: string): Map<number, number> | undefined {
        const m = this.byChannel.get(channelId);
        if (!m) return undefined;
        const t = this.now();
        for (const [e, at] of m) if (t - at >= REFUSED_KEY_TTL_MS) m.delete(e);
        if (!m.size) { this.byChannel.delete(channelId); return undefined; }
        return m;
    }

    /** This install refused `epoch` of `channelId` recently. */
    refused(channelId: string, epoch: number): boolean {
        return this.live(channelId)?.has(epoch) ?? false;
    }

    /** This install refused any key of `channelId` recently. */
    refusedAny(channelId: string): boolean {
        return this.live(channelId) !== undefined;
    }

    clear(): void { this.byChannel.clear(); }
}

/** A pull error that means "this device refused the key" (not a transient failure). */
export function isKeyRefusalError(err: unknown): boolean {
    const msg = err instanceof Error ? err.message : String(err ?? '');
    return msg.includes('[E2EE:KEY_DISTRIBUTOR_REJECTED]') || msg.includes('[E2EE:KEY_DISTRIBUTOR_NOT_AUTHORIZED]');
}

/**
 * What a holder that stood down does when it re-checks (see the two constants
 * above). `held` is its newest local epoch after a pull, `expectedEpoch` the
 * epoch it stood down for, and `serverLatestNow` a fresh server read when one was
 * made (null otherwise). `final` is false at the first check and true at the
 * last one.
 *  - holds the epoch (or newer) -> done;
 *  - this install REFUSED that epoch's key -> refused_here: stand down for good
 *    (no ask, no rotation); see RefusedKeyLedger;
 *  - the server has moved PAST it (another rotation landed since) -> done:
 *    that rotation is covered by its own minter, and the ordinary missing-key
 *    asks fetch it. Minting on top of it would be one more storm step;
 *  - first check -> ask for the epoch and wait for the final check;
 *  - final check, still nothing -> rotate.
 */
export function decideStandDownCheck(p: {
    held: number | null | undefined;
    expectedEpoch: number;
    serverLatestNow?: number | null;
    final: boolean;
    /** This install refused the expected epoch's key (RefusedKeyLedger). */
    refusedHere?: boolean;
}): StandDownCheck {
    if (p.held != null && p.held >= p.expectedEpoch) return 'done';
    // We were handed the key and refused it: asking again re-sends the same
    // refused key, and rotating would mint one only we hold (2026-11-29).
    if (p.refusedHere) return 'refused_here';
    if (p.serverLatestNow != null && Number.isFinite(p.serverLatestNow) && p.serverLatestNow > p.expectedEpoch) return 'done';
    return p.final ? 'rotate' : 'ask_and_wait';
}

/**
 * Whether a failed `POST /channels/:cid/epoch` is worth retrying on the 0/500/1500
 * ladder. Network errors, 5xx and a 429 asking for a short wait may succeed later. Any other 4xx is a
 * refusal that will not change: 409 ROTATION_ALREADY_COVERED (the server's
 * rotation-storm guard), 403 (no permission) or 400. Retrying those only adds load.
 */
export function isRetryableEpochRecordError(err: unknown): boolean {
    const status = (err as { response?: { status?: number } } | null)?.response?.status;
    if (typeof status !== 'number') return true;
    if (status === 429) {
        // The epoch budget answers retry_after_s of an hour or more: retrying 0.5 s and 1.5 s later only spends more of it.
        const wait = epochRetryAfterMs(err);
        return wait === null || wait <= EPOCH_RECORD_LADDER_MAX_WAIT_MS;
    }
    return status >= 500;
}

/** The longest server-requested wait the 0/500/1500 ladder still honours by retrying. */
export const EPOCH_RECORD_LADDER_MAX_WAIT_MS = 2_000;

/** The server answered and said no (any 4xx: 409 ROTATION_ALREADY_COVERED / EPOCH_RETIRED, 403, 400, 429). Nothing was committed. */
export function isExplicitEpochRefusal(err: unknown): boolean {
    const status = (err as { response?: { status?: number } } | null)?.response?.status;
    return typeof status === 'number' && status >= 400 && status < 500;
}

export type UnregisteredMintFate = 'keep' | 'discard';

/**
 * A key was minted and installed LOCALLY before its epoch was registered. If the registration
 * did not cleanly succeed, decide whether the local epoch may stay. getLatestEpoch = highest held,
 * so a kept-but-unregistered epoch is what the device sends under next: messages nobody else can
 * decrypt. Only ever keep it when the server demonstrably holds exactly OUR epoch + fingerprint.
 *   - error === null (registered): 'keep' (the caller still runs resolveEpochClaim for arbitration).
 *   - explicit 4xx refusal: 'discard' always (nothing was committed).
 *   - network / timeout / 5xx (ambiguous, the commit may have landed): 'keep' only when the
 *     re-read server latest has our epoch AND our fingerprint; unreadable/other/none: 'discard'.
 */
export function decideUnregisteredMintFate(params: {
    error: unknown | null;
    localEpoch: number;
    localFingerprintB64: string;
    serverLatest: { epoch: number; fingerprint_b64: string | null } | null;
}): UnregisteredMintFate {
    if (params.error === null || params.error === undefined) return 'keep';
    if (isExplicitEpochRefusal(params.error)) return 'discard';
    const s = params.serverLatest;
    if (s && s.epoch === params.localEpoch && s.fingerprint_b64 === params.localFingerprintB64) return 'keep';
    return 'discard';
}

export function rotationAlreadyDone(serverLatest: number, epochAtSignal: number | undefined): boolean {
    return epochAtSignal !== undefined && Number.isFinite(serverLatest) && serverLatest > epochAtSignal;
}

/** Reasons the API actually emits (signalRotationForLostAccess's default, plus
 *  the kick/ban/leave callers). Anything else is a newer or malformed server
 *  build: normalize rather than write an unrecognized string into the
 *  `rotation_reason` column. */
export const ROTATION_REASONS = ['permission_change', 'member_removed', 'periodic'] as const;

export function normalizeRotationReason(reason: string | null | undefined): string {
    // `member_kicked` / `member_banned` are this client's REFINEMENT of `member_removed` (see
    // refineRotationReason). The reason that travels inside the encrypted channel_key content stays in the
    // vocabulary every shipped client understands, so a kick/ban rotates exactly like a removal.
    if (reason === 'member_kicked' || reason === 'member_banned') return 'member_removed';
    return (ROTATION_REASONS as readonly string[]).includes(reason ?? '')
        ? (reason as string)
        : 'permission_change';
}

/**
 * The API signals a removal as reason `member_removed` plus, since 2026-11-27, a `cause`: 'kick' | 'ban'
 * (additive: an older API omits it and an older client ignores it). Fold the two into ONE reason string
 * that flows through the existing rotation pipeline unchanged: `member_kicked` / `member_banned`.
 * Anything else (a voluntary leave carries no cause, a role change is a different reason) is returned as is.
 */
export function refineRotationReason(reason: unknown, cause: unknown): string {
    const r = typeof reason === 'string' ? reason : '';
    if (r === 'member_removed' && cause === 'kick') return 'member_kicked';
    if (r === 'member_removed' && cause === 'ban') return 'member_banned';
    return r;
}

/**
 * The `rotation_reason` to RECORD with the server for a lost-access rotation.
 * The signal's own vocabulary (`permission_change` / `member_removed`, kept in
 * the encrypted channel_key content) is NOT in RecordEpochDto's allowlist
 * (apps/api/src/servers/dto/server.dto.ts), so posting it 400'd on every
 * attempt and the desktop discarded the new key — desktop never completed a
 * lost-access rotation. Same mapping mobile uses (epochReasonForRotationSignal
 * in cipherline-mobile's channelKeys/decisions.ts).
 */
export function epochReasonForRotationSignal(reason: string | null | undefined): 'role_perm_changed' | 'member_left' | 'member_kicked' | 'member_banned' | 'periodic' {
    // A kick / ban is RECORDED as such (RecordEpochDto allows member_kicked / member_banned); it used to
    // collapse to member_left, so the server could not tell a ban rotation from a voluntary leave.
    if (reason === 'member_kicked' || reason === 'member_banned') return reason;
    const r = normalizeRotationReason(reason);
    if (r === 'member_removed') return 'member_left';
    if (r === 'periodic') return 'periodic'; // in RecordEpochDto's allowlist
    return 'role_perm_changed';
}

// ── Periodic rotation ──────────────────────────────────────────────────────
//
// One key covers a whole epoch, so a key leaked from any member's device reads
// every message in that epoch, past and future, until the epoch changes. Before
// this, epochs changed ONLY on lost access (leave/kick/ban/role edit): a server
// where nobody left kept one key forever, although every key has always been
// stamped `rotates_at = +7 days` and the shared contract promised a 7-day
// rotation. Nothing ever read the stamp.
//
// Mechanism: a low-frequency sweep finds channels whose CURRENT epoch is past
// its rotates_at and hands them to the existing lost-access rotation path with
// reason 'periodic' — same jitter, same server arbitration (POST /epoch picks
// one winner, losers discard and fetch it), same fresh recipient list. Holders
// see different rotates_at values (it is stamped at DISTRIBUTION time), so the
// earliest holder fires first rather than everyone at once.

/** How often the sweep runs while connected. */
export const PERIODIC_ROTATION_SWEEP_MS = 30 * 60 * 1000;
/** First sweep after connect — late enough not to compete with boot work. */
export const PERIODIC_ROTATION_FIRST_SWEEP_MS = 3 * 60 * 1000;
/** Cap per sweep, so a long-offline device does not mint a storm at once. */
export const PERIODIC_ROTATION_MAX_PER_SWEEP = 5;

/**
 * Whether this device should start a periodic rotation of a channel.
 *
 *  - rotatesAt must parse and be in the past;
 *  - we must hold a key (nothing to rotate from otherwise);
 *  - the server's latest epoch must be KNOWN and not ahead of ours: a device
 *    that is behind has not received the current epoch yet and must not
 *    judge its age (that is the other holders' job).
 */
export function isEpochDueForPeriodicRotation(params: {
    rotatesAtIso: string | null | undefined;
    nowMs: number;
    localLatest: number | null | undefined;
    serverLatest: number | null | undefined;
}): boolean {
    const { rotatesAtIso, nowMs, localLatest, serverLatest } = params;
    if (localLatest == null || !Number.isSafeInteger(localLatest) || localLatest < 1) return false;
    if (serverLatest == null || !Number.isSafeInteger(serverLatest) || serverLatest < 1) return false;
    if (localLatest < serverLatest) return false;
    if (typeof rotatesAtIso !== 'string') return false;
    const due = Date.parse(rotatesAtIso);
    if (!Number.isFinite(due)) return false;
    return nowMs >= due;
}

/**
 * For a periodic rotation, "another holder already rotated" is the END of the
 * job: there is no departed member whose access must be cut, so the lost-access
 * path's "verify in 20 s and rotate anyway" fallback would only mint a second,
 * pointless epoch for a device that is merely behind.
 */
export function shouldVerifyAfterStandDown(reason: string | null | undefined): boolean {
    return normalizeRotationReason(reason) !== 'periodic';
}

/**
 * One entry per CHANNEL for a drained batch. An admin editing several roles in
 * a row — or one role deletion that demotes many members at once — produces a
 * storm of these for the same channel. Rotating per event would mint an epoch
 * per event and re-run the whole member×device fan-out each time for no extra
 * security: only the last rotation matters.
 *
 * Last-wins on the reason — a later event is the more current cause.
 */
export function coalesceRotationEvents<T extends ChannelKeyRotationEvent>(events: T[]): T[] {
    const byChannel = new Map<string, T>();
    for (const e of events) {
        const prev = byChannel.get(e.channel_id);
        if (!prev) { byChannel.set(e.channel_id, e); continue; }
        // Last-wins on everything but the epoch, which must answer BOTH changes.
        const epoch = mergeEpochAtSignal(prev.epoch_at_signal, e.epoch_at_signal);
        const merged = { ...e } as T;
        if (epoch === undefined) delete merged.epoch_at_signal; else merged.epoch_at_signal = epoch;
        byChannel.set(e.channel_id, merged);
    }
    return [...byChannel.values()];
}

/**
 * The queue after a drain pass: everything EXCEPT the entries that pass handled (by identity). A drain effect must use this inside a
 * functional `setState`, never `setState([])`: an entry appended after the effect's render snapshot but before the clear is applied is in
 * the queue by then, and an unconditional clear drops it unhandled (React applies updates in call order, and the append was queued first).
 */
export function withoutHandledEvents<T>(queue: readonly T[], handled: readonly T[]): T[] {
    if (handled.length === 0) return queue.slice();
    const done = new Set<T>(handled);
    return queue.filter(e => !done.has(e));
}

export type RotationDecision =
    /** Mint + register + redistribute the next epoch. */
    | 'rotate'
    /** Not in this device's loaded channel list: we can't confirm it's a Calls
     *  channel, and in the common case we can't see it at all. Some other
     *  member of the (server-filtered) audience covers it. */
    | 'skip_unknown_channel'
    /** Known, but not a keyed channel at all (no Sender Key exists for it), so
     *  there is nothing to rotate. Text and Calls channels BOTH rotate as of
     *  C6 — see decideRotationAction. */
    | 'skip_not_keyed_channel'
    /** We hold no key for this channel: nothing to rotate from, nothing to
     *  distribute. Another holder in the audience does. */
    | 'skip_no_local_key';

/**
 * `channelKind` is the kind from this device's loaded channel list, or
 * null/undefined when the channel isn't in it.
 *
 * C6 — this used to refuse anything that was not a Calls channel. That mirrored
 * a server that only ever signalled Calls channels, and it is HALF of why text
 * channels never rotated: even once the server started asking, an un-updated
 * client would answer `skip_not_calls_channel`. The gate is now "does this kind
 * carry a Sender Key at all", which admits text.
 *
 * The check is still not merely trusting the server — it is the same
 * defence-in-depth as before, just at the correct boundary. A signal naming a
 * channel that carries no key, or one this device does not know, is still
 * refused rather than acted on.
 */
export function decideRotationAction(state: {
    channelKind: string | null | undefined;
    holdsLocalKey: boolean;
}): RotationDecision {
    if (state.channelKind == null) return 'skip_unknown_channel';
    if (!channelCarriesSenderKeys(state.channelKind)) return 'skip_not_keyed_channel';
    if (!state.holdsLocalKey) return 'skip_no_local_key';
    return 'rotate';
}

export type RotationScheduleAction =
    /** Nothing pending for this channel — arm a jittered timer. */
    | 'arm'
    /** A timer is already armed; this event rides it (no second rotation). */
    | 'ride'
    /** A rotation is mid-flight and cannot possibly account for this event's
     *  demotion. Queue exactly ONE follow-up for when it finishes. */
    | 'queue_followup';

/**
 * Why 'queue_followup' exists rather than dropping an event that lands during
 * an in-flight rotation: that rotation snapshotted its recipient list BEFORE
 * this event's demotion was applied, so the member demoted by THIS event may
 * have just been handed the brand-new epoch. Dropping it would leave the
 * last-demoted member holding a live key — exactly the gap this mechanism
 * exists to close. One trailing rotation suffices however many events land.
 */
export function decideRotationScheduling(state: {
    armed: boolean;
    inFlight: boolean;
}): RotationScheduleAction {
    if (state.inFlight) return 'queue_followup';
    if (state.armed) return 'ride';
    return 'arm';
}

/**
 * The epoch to mint, or null to stand down.
 *
 * Takes the max of the server's arbitrated latest and our local latest:
 * (localLatest + 1) alone loses to a rotation that already landed server-side
 * but whose envelopes haven't reached us; (serverLatest + 1) alone can re-mint
 * a number we already hold.
 *
 * `serverLatest === 0` means the channel was never bootstrapped anywhere.
 * Holding a local key for a channel the server says has no epochs is an
 * inconsistent state owned by the bootstrap/repair sweep, not by rotation —
 * stand down rather than mint into it.
 */
export function computeRotationEpoch(
    serverLatest: number,
    localLatest: number | null,
): number | null {
    if (localLatest == null) return null;
    if (serverLatest < 1) return null;
    return Math.max(serverLatest, localLatest) + 1;
}

export type RotationOutcome =
    /** We own this epoch — hand it to the post-change recipient set. */
    | 'distribute'
    /** Another holder minted this epoch first: drop ours, ask for theirs. */
    | 'discard_and_request'
    /** recordEpoch never succeeded, so nobody but us knows this key exists. */
    | 'discard_only';

/**
 * Unlike the bootstrap mint — which KEEPS an unregistered key, because no other
 * key exists and it's still usable for our own sends — a rotation that fails to
 * register must DISCARD. The previous epoch is still valid and still in use by
 * everyone else; an unregistered higher epoch would make useCallsChannelKey
 * publish under material no other participant has or can ever request, leaving
 * us undecryptable to the whole call until a repair sweep noticed. Falling back
 * to the pre-existing key is exactly today's behaviour: a no-op, not a
 * regression.
 */
export function resolveRotationClaim(params: {
    claim: { created: boolean; fingerprint_b64: string | null } | null;
    localFingerprintB64: string;
}): RotationOutcome {
    if (!params.claim) return 'discard_only';
    return resolveEpochClaim({
        localFingerprintB64: params.localFingerprintB64,
        created: params.claim.created,
        serverFingerprintB64: params.claim.fingerprint_b64,
    }) === 'won'
        ? 'distribute'
        : 'discard_and_request';
}

// ── Fallback-rotation (recovery re-key) pacing ─────────────────────────────
//
// 2026-11-25: one device that had sat gated for 10+ minutes re-keyed 139 channels
// in 12 servers within 5 seconds; every other member then needed a key only that
// device held, and its identity claim was refused by every desktop, which ended in
// a request storm. The recovery re-key is a last resort for "no holder is coming
// back": it must be paced, must not run from an install whose own identity is not
// the one the server publishes (its keys would be refused anyway), and must wait
// longer while anybody else in the server is online (they can answer).

/** Channels one 75 s sweep may fallback-rotate. */
export const FALLBACK_ROTATION_MAX_PER_SWEEP = 3;
/** Gated this long, a channel may be re-keyed when no other member is online. */
export const FALLBACK_ROTATION_AFTER_MS = 10 * 60 * 1000;
/** …and this long when another member of the server is online (they may still answer). */
export const FALLBACK_ROTATION_BUSY_AFTER_MS = 60 * 60 * 1000;

export interface FallbackRotationCandidate {
    channelId: string;
    /** ms since the key request for this gated channel was first filed. */
    waitedMs: number;
    /** Another member of the channel's server is online right now. */
    othersOnline: boolean;
    /** Estimated devices in the server, when known: the wait scales with a paced delivery to that many. */
    deviceCount?: number | null;
}

/** How long this candidate must have waited: the floors above, or 3 paced deliveries to the whole server if longer. */
export function fallbackRotationAfterMs(c: Pick<FallbackRotationCandidate, 'othersOnline' | 'deviceCount'>): number {
    const floor = c.othersOnline ? FALLBACK_ROTATION_BUSY_AFTER_MS : FALLBACK_ROTATION_AFTER_MS;
    return Math.max(floor, 3 * estimateDeliveryMs(c.deviceCount));
}

/**
 * Which gated channels this sweep may re-key: longest-waiting first, at most
 * `max`. `ownIdentityPublished` false (this install's identity key is NOT the one
 * the server lists for this device) re-keys nothing.
 */
export function planFallbackRotations(
    candidates: readonly FallbackRotationCandidate[],
    opts: { ownIdentityPublished: boolean; max?: number },
): string[] {
    if (!opts.ownIdentityPublished) return [];
    const max = opts.max ?? FALLBACK_ROTATION_MAX_PER_SWEEP;
    return candidates
        .filter(c => c.waitedMs >= fallbackRotationAfterMs(c))
        .sort((a, b) => b.waitedMs - a.waitedMs)
        .slice(0, Math.max(0, max))
        .map(c => c.channelId);
}

/**
 * Hidden keyed channels (`mod_inbox`, `policy`) are never in `GET /servers/:id/channels`, so a rotation signal for one of them
 * cannot learn its kind from the channel list and used to answer skip_unknown_channel on every client: the key NEVER rotated
 * on member removal (leave, kick, ban) or demotion. This resolves the signalled channel id against the two server endpoints
 * that name those channels. Each fetcher resolves to the hidden channel's id (or null/undefined); a rejection means "not
 * available to this caller" and counts as no match. Returns the kind on a match, else null (stays unknown, skipped).
 */
export async function resolveHiddenKeyedChannelKind(
    channelId: string,
    fetchers: {
        modInboxChannelId: () => Promise<string | null | undefined>;
        policyChannelId: () => Promise<string | null | undefined>;
    },
): Promise<'mod_inbox' | 'policy' | null> {
    try { if ((await fetchers.modInboxChannelId()) === channelId) return 'mod_inbox'; } catch { /* not a moderator / no inbox */ }
    try { if ((await fetchers.policyChannelId()) === channelId) return 'policy'; } catch { /* no ruleset access */ }
    return null;
}

// ── Rotation loser: what to do with our minted key and the winner's ────────
//
// Every remaining holder mints the next epoch after a rotation signal; one
// wins the server's arbitration. Two things went wrong for the losers
// (2026-11-28 key-traffic storm, owner's diagnostics: one device served 44 key
// requests / 125 epochs in a session):
//
//  • The loser discarded "its" key by (channel, epoch) — unconditionally. When
//    the winner's envelope had already arrived (its pull hit the conflict,
//    asked arbitration and installed the WINNER's key over ours), that discard
//    deleted the winner's key, and the loser had to ask for it again.
//  • The loser asked for the winner's epoch AT ONCE. The winner is already
//    pushing that epoch to every remaining viewer's devices — the loser is one
//    of them — but its distribution is paced (one POST per ~350 ms, channel by
//    channel), while a routed holder answers a request within its 0.5–3.5 s
//    serve jitter. So nearly every loser's request was answered with a second
//    copy, by a holder, for every rotated channel: (holders − 1) × channels
//    requests per rotation, each pushing `envelopes_ready` and a pull.

/** The loser waits this long for the winner's own distribution before asking for it. */
export const ROTATION_LOSER_ASK_DELAY_MS = 6_000;

/** Discard the losing key only if the slot still holds OUR mint (not a winner's key installed over it). */
export function shouldDiscardLosingRotationKey(heldFingerprintB64: string | null, localFingerprintB64: string): boolean {
    return heldFingerprintB64 === localFingerprintB64;
}

/** After the delay: ask only if the winner's epoch is still not held. */
export function loserStillNeedsWinnerKey(heldFingerprintB64: string | null, winnerFingerprintB64: string | null): boolean {
    if (heldFingerprintB64 === null) return true;
    // Holding a key other than the winner's (or with no winner known) is not having it.
    return !(winnerFingerprintB64 && heldFingerprintB64 === winnerFingerprintB64);
}

// ── A NEW epoch must not cause an ask storm (2026-12-04/05, 578-member server) ──
//
// Every new epoch on the biggest server made ~140 online devices per channel
// file a key request within 1-2 minutes, although the minter's paced push
// (one POST per ~350 ms, so minutes for ~700 devices) was already on its way
// to each of them. Each ask costs the server routing + pushes + every holder
// answering. Devices that then waited "too long" recovery-minted a second
// epoch, and the losers of a rotation race re-rotated at 20 s because the
// winner's paced delivery had not reached them yet. All three come from one
// mistake: treating "the newest epoch has not reached me yet" as "nobody is
// delivering it to me" while the epoch is only minutes old.

/** Mirror of KEY_HANDSHAKE_MIN_INTERVAL_MS (keyDistributionThrottle.ts imports THIS file, so it is copied; a test pins them equal). */
export const KEY_PUSH_PACE_MS = 350;
/** Devices per member on the biggest server (724 devices / 578 members), rounded up. */
export const DEVICES_PER_MEMBER = 1.25;
/** Estimated time for a paced push of one channel's epoch to reach every device: the worst case of one POST each. Capped. */
export const KEY_DELIVERY_ESTIMATE_CAP_MS = 30 * 60 * 1000;

/** Member count -> estimated device count. null = unknown. */
export function estimateDeviceCount(memberCount: number | null | undefined): number | null {
    if (typeof memberCount !== 'number' || !Number.isFinite(memberCount) || memberCount <= 0) return null;
    return Math.ceil(memberCount * DEVICES_PER_MEMBER);
}

/** How long a paced delivery to `deviceCount` devices takes (0 when the size is unknown). */
export function estimateDeliveryMs(deviceCount: number | null | undefined): number {
    if (typeof deviceCount !== 'number' || !Number.isFinite(deviceCount) || deviceCount <= 0) return 0;
    return Math.min(KEY_DELIVERY_ESTIMATE_CAP_MS, Math.round(deviceCount * KEY_PUSH_PACE_MS));
}

/** An epoch registered less than this long ago is "young": its minter's push is presumably still running. */
export const YOUNG_EPOCH_MIN_WINDOW_MS = 3 * 60 * 1000;
export const YOUNG_EPOCH_MAX_WINDOW_MS = 15 * 60 * 1000;
/** A device holding an older key waits this long (jittered) for the minter's push before it asks. */
export const YOUNG_EPOCH_HOLD_MIN_MS = 45_000;
export const YOUNG_EPOCH_HOLD_BASE_MAX_MS = 120_000;
export const YOUNG_EPOCH_HOLD_CAP_MS = 4 * 60 * 1000;

/** Epoch age below which it counts as young: 3 min, longer when the server is big enough that a delivery outlasts that. */
export function youngEpochWindowMs(deviceCount: number | null | undefined): number {
    const est = estimateDeliveryMs(deviceCount);
    return Math.min(YOUNG_EPOCH_MAX_WINDOW_MS, Math.max(YOUNG_EPOCH_MIN_WINDOW_MS, Math.round(est * 1.25)));
}

/** Jittered wait before asking for a young epoch: 45-120 s, the top scaling with the delivery estimate (capped at 4 min). */
export function youngEpochHoldMs(deviceCount: number | null | undefined, rand: () => number = Math.random): number {
    const hi = Math.min(YOUNG_EPOCH_HOLD_CAP_MS, Math.max(YOUNG_EPOCH_HOLD_BASE_MAX_MS, Math.round(estimateDeliveryMs(deviceCount) / 2)));
    const r = Math.min(1, Math.max(0, rand()));
    return Math.round(YOUNG_EPOCH_HOLD_MIN_MS + r * (hi - YOUNG_EPOCH_HOLD_MIN_MS));
}

/** What this device remembers per channel: the newest epoch it has seen the server name, and WHEN it first saw it
 *  (null = it was already the newest on first sight, so its age is unknown here). */
export interface NewestSeen { epoch: number; firstSeenAtMs: number | null }

/** Record an observation of a channel's newest epoch. A CHANGE on a channel already seen stamps the time. Returns the entry. */
export function noteNewestSeen(
    seen: Map<string, NewestSeen>,
    channelId: string,
    newestEpoch: number,
    nowMs: number,
): NewestSeen | undefined {
    if (!Number.isInteger(newestEpoch) || newestEpoch <= 0) return seen.get(channelId);
    const prev = seen.get(channelId);
    if (!prev) { const e = { epoch: newestEpoch, firstSeenAtMs: null }; seen.set(channelId, e); return e; }
    if (newestEpoch > prev.epoch) { const e = { epoch: newestEpoch, firstSeenAtMs: nowMs }; seen.set(channelId, e); return e; }
    return prev;
}

export interface YoungEpochHold { epoch: number; untilMs: number }

export interface YoungEpochDecision {
    /** The epochs the ask should name now (undefined = the unnamed "everything" ask). */
    askEpochs: number[] | undefined;
    /** true = send nothing now. */
    skip: boolean;
    /** The newest epoch is being waited for: re-ask at `untilMs` (when `skip`, or alongside the rest of a named ask). */
    defer?: YoungEpochHold;
}

/**
 * Should an ask for a channel's NEWEST epoch wait for the minter's push first?
 *
 * Waits only when ALL hold: this device already holds some key for the channel (a joiner or a keyless
 * device asks at once - nobody is delivering to it), it does not hold the newest epoch, the ask names
 * it (or names nothing), and the epoch is young (registered, or first seen here, less than
 * youngEpochWindowMs ago). The wait is fixed per (channel, epoch) by the caller (`existing`), so
 * every retry trigger sees the same deadline instead of re-arming it.
 *
 * A named ask that also names OLDER epochs goes out at once for those and defers only the newest.
 * An older epoch is never held: its minter's push is long over.
 */
export function decideYoungEpochHold(p: {
    newestEpoch: number;
    /** Registered at (key-epochs created_at), when known. */
    newestCreatedAtMs?: number | null;
    /** First seen here as a change (noteNewestSeen), when known. */
    firstSeenAtMs?: number | null;
    nowMs: number;
    heldEpochs: readonly number[];
    askEpochs: readonly number[] | undefined;
    deviceCount?: number | null;
    /** The deadline already fixed for this (channel, epoch), if any. */
    existing?: YoungEpochHold | null;
    rand?: () => number;
}): YoungEpochDecision {
    const unchanged: YoungEpochDecision = { askEpochs: p.askEpochs ? [...p.askEpochs] : undefined, skip: false };
    const newest = p.newestEpoch;
    if (!Number.isInteger(newest) || newest <= 0) return unchanged;
    if (p.heldEpochs.length === 0) return unchanged;                 // no key at all: ask at once
    if (p.heldEpochs.includes(newest)) return unchanged;
    if (p.askEpochs && !p.askEpochs.includes(newest)) return unchanged;
    const ageFrom = Number.isFinite(p.newestCreatedAtMs as number) ? (p.newestCreatedAtMs as number)
        : Number.isFinite(p.firstSeenAtMs as number) ? (p.firstSeenAtMs as number) : null;
    if (ageFrom === null) return unchanged;                          // age unknown: ask as before
    if (p.nowMs - ageFrom >= youngEpochWindowMs(p.deviceCount)) return unchanged;
    const fixed = p.existing && p.existing.epoch === newest ? p.existing : null;
    const untilMs = fixed ? fixed.untilMs : p.nowMs + youngEpochHoldMs(p.deviceCount, p.rand);
    if (p.nowMs >= untilMs) return unchanged;                        // waited long enough: ask now
    const defer = { epoch: newest, untilMs };
    const rest = p.askEpochs ? p.askEpochs.filter(e => e !== newest) : [];
    if (p.askEpochs && rest.length) return { askEpochs: rest, skip: false, defer };
    return { askEpochs: p.askEpochs ? [] : undefined, skip: true, defer };
}

/**
 * Stand-down timing for a rotation loser (see ROTATION_STAND_DOWN_VERIFY_MS / _ROTATE_AFTER_MS, the floors).
 * The winner's paced delivery to N devices takes ~N x 350 ms; the 20 s / 4 min floors were set on a
 * 426-device server. Scaled: the check waits half a delivery, and the loser may re-rotate only after
 * two deliveries plus a minute. Unknown size -> the floors.
 */
export function standDownTiming(deviceCount: number | null | undefined): { verifyMs: number; rotateAfterMs: number } {
    const est = estimateDeliveryMs(deviceCount);
    const verifyMs = Math.min(3 * 60 * 1000, Math.max(ROTATION_STAND_DOWN_VERIFY_MS, Math.round(est / 2)));
    const rotateAfterMs = Math.min(KEY_DELIVERY_ESTIMATE_CAP_MS, Math.max(ROTATION_STAND_DOWN_ROTATE_AFTER_MS, 2 * est + 60_000));
    return { verifyMs, rotateAfterMs: Math.max(rotateAfterMs, verifyMs + 1_000) };
}
