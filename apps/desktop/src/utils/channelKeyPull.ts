/**
 * One channel-key PULL for one server: fetch the pending Sender Key envelopes,
 * judge each one, install what passes, ACK what is done with.
 *
 * Moved out of Dashboard.tsx (where it was `pullChannelKeysOnce`) unchanged in
 * every accept/reject decision, so that it can run under vitest against a
 * mocked API — the 2026-11-28 key-traffic storm was a property of how this
 * loop and its follow-ups multiply requests, and only driving the loop itself
 * shows that (channelKeyPull.storm.test.ts). Dashboard supplies the effects
 * (IPC, React state, the shared caches) through ChannelKeyPullDeps.
 *
 * What changed with the move (see utils/channelKeyPullTraffic.ts):
 *   - conflict arbitration reads come from an EpochArbitrationCache shared
 *     across pulls, and a conflict counts toward its give-up bound only when
 *     the server was actually consulted in this pull;
 *   - a 'refresh' verdict whose refresh is already queued or in flight holds
 *     the envelope WITHOUT advancing the refresh counter or asking again, and
 *     the refresh + single re-pull go through PullFollowups;
 *   - only the cached data that gave the stale negative is refreshed: the
 *     roster, the channel's viewer set, or both (distributorRefreshNeeds) —
 *     it used to be a forced roster refresh plus a viewer refresh every time;
 *   - consecutive pulls of a server are spaced (PullSpacer, in the caller).
 * Every verdict — F1 distributor identity, the distributor-access check, F6
 * registry check, content/envelope match, conflict arbitration — still runs
 * on every envelope, and still fails closed.
 */
import { notifyChannelKeyStored } from './channelKeyEvents';
import { apiUrl } from './apiPath';
import { ackInBatches, decideReplayEnvelope, isEnvelopeReplay, orderEnvelopesForInstall, type HeldBackEnvelopes } from './channelKeyEnvelopes';
import {
    channelKeyContentMatchesEnvelope, channelKeyInstallProblem, needsRegistryEpochCheck, epochWithinRegistry,
    channelEpochKey, shouldGiveUpOnChannelKey, isKeyRefusalError,
} from './channelKeyDistribution';
import {
    judgeKeyDistributor, resolveRefreshVerdict, distributorRefreshKey, isHistoricalEpoch, distributorRefreshNeeds,
    type DistributorVerdict, type DistributorCheckInput,
} from './channelKeyDistributorCheck';
import { type SenderVerdict } from './senderTrust';
import { decideKeyMaterialTrust } from './callKeyTrust';
import type { DirectoryStatus } from './deviceDirectory';
import type { ArbitrationAnswer, RefreshTarget } from './channelKeyPullTraffic';

export interface PendingKeyEnvelope {
    envelope_id: string;
    channel_id: string;
    epoch: number;
    ciphertext_b64: string;
    sender_user_id: string;
}

export interface PulledDecrypt {
    contentJson: string;
    senderPub?: string;
    senderUserId?: string;
    senderDeviceId?: string;
}

interface HttpLike {
    get: (url: string, config?: { headers?: Record<string, string>; params?: Record<string, unknown> }) => Promise<{ data: unknown }>;
    post: (url: string, body: unknown, config?: { headers?: Record<string, string> }) => Promise<{ data: unknown }>;
}

export interface ChannelKeyPullDeps {
    token: string;
    deviceId: string;
    userId: string | null | undefined;
    http: HttpLike;
    /** Decrypted-but-not-installed envelopes (a second decrypt would be a REPLAY). */
    heldBack: HeldBackEnvelopes<PulledDecrypt>;
    decryptMessage: (ciphertextB64: string, deviceId: string) => Promise<PulledDecrypt>;
    setChannelKey: (channelId: string, epoch: number, keyB64: string, rotatesAt: string, winnerFingerprint?: string) => Promise<string>;
    listChannelEpochs?: (channelId: string) => Promise<number[]>;
    /** F1: warm the device directory for a distributor before judging it. */
    ensureUserKnown: (userId: string) => Promise<unknown>;
    refreshOwnDevicesIfUnknown: (userId?: string | null, pub?: string | null, deviceId?: string | null) => Promise<void>;
    /** C2 + F1: pin the distributor's identity (TOFU) / flag a change. */
    pinAndDetect: (userId?: string | null, pub?: string | null, deviceId?: string | null) => SenderVerdict | null;
    /** `deviceDirectory.status(userId, pub, deviceId)` — read after `ensureUserKnown`. Lets a verified contact's
     *  unverified-but-published device's key be accepted (decideKeyMaterialTrust). Absent = 'unknown' (fails closed). */
    directoryStatus?: (userId: string, pub: string, deviceId?: string) => DirectoryStatus;
    /** The channel as listed by GET /servers/:sid/channels (cached), or null. */
    channelOf: (serverId: string, channelId: string) => { latest_epoch?: number; view_scope?: 'all' | 'restricted' } | null;
    /** Cached roster facts for the distributor check (null = no roster cached). */
    rosterFacts: (serverId: string) => DistributorCheckInput['roster'];
    /** Cached viewer facts for a restricted channel (null = none cached for this server). */
    viewerFacts: (serverId: string, channelId: string) => DistributorCheckInput['viewers'];
    /** Per-(channel, epoch, distributor) refresh rounds. */
    distributorRefreshCount: Map<string, number>;
    /** Per-(channel, epoch, distributor): when the envelope was held for the round it now waits on. */
    refreshHeldAt: Map<string, number>;
    /** envelope_id → when it was held back on an unresolved epoch conflict. */
    heldConflicts: Map<string, number>;
    /** Per-(channel, epoch) failed-install attempts. */
    envelopeFailureCount: Map<string, number>;
    /** One pull's arbitration lookup (EpochArbitrationCache.round). */
    arbitrationRound: (serverId: string) => (channelId: string, epoch: number) => Promise<ArbitrationAnswer>;
    /** When an unconsulted arbitration could consult again. */
    arbitrationRetryInMs: (serverId: string) => number;
    /** PullFollowups (refresh-then-re-pull, coalesced per server). */
    followups: {
        isRefreshing: (serverId: string, target: RefreshTarget) => boolean;
        refreshedSince: (serverId: string, target: RefreshTarget, t: number) => boolean;
        request: (serverId: string, what: { roster: boolean; channels: Iterable<string> }) => void;
        repullAfter: (serverId: string, delayMs: number) => void;
    };
    recordDelivery: (kind: 'channel_key_decrypt' | 'channel_key_pull', error: unknown, meta: Record<string, string | number | undefined>) => unknown;
    /** Give up on one (channel, epoch) for now: enter its (growing) cool-off. */
    coolOff: (channelId: string, epoch: number) => void;
    /** A key installed for this (channel, epoch): drop its cool-off. */
    clearCoolOff: (channelId: string, epoch: number) => void;
    /** A NEW key was stored for this channel. */
    onKeyStored: (channelId: string) => void;
    /** A copy of a key already held arrived (a holder answered). */
    onKeyDuplicate: (channelId: string) => void;
    /** This device refused a delivered key (distributor not attributable / not authorized). Optional. */
    onKeyRefused?: (channelId: string, epoch: number) => void;
    /** Re-ask the channel's holders (60 s per-channel dedup inside). */
    maybeFileKeyRequest: (serverId: string, channelId: string, epochs?: number[]) => unknown;
    /** Something was ACKed (keys may have been installed). */
    afterAck: (serverId: string) => void;
    /** The pull finished; `installed` = channels that gained a NEW key, `installedEpochs` = which epochs. */
    afterInstall: (serverId: string, installed: ReadonlySet<string>, installedEpochs: ReadonlyMap<string, ReadonlySet<number>>) => void;
    now?: () => number;
    log?: Pick<Console, 'log' | 'warn'>;
}

/** Held-conflict envelope ids remembered (for their REPLAY) at most this many / this long. */
export const HELD_CONFLICT_MAX = 2_000;
export const HELD_CONFLICT_TTL_MS = 30 * 60_000;

/** A held epoch conflict is pulled again no sooner than this (the arbitration read decides the real spacing). */
export const CONFLICT_REPULL_MIN_MS = 1_000;

export async function runChannelKeyPull(d: ChannelKeyPullDeps, serverId: string): Promise<void> {
    const { token, deviceId, userId } = d;
    const now = d.now ?? Date.now;
    const log = d.log ?? console;
    try {
        const res = await d.http.get(apiUrl`/servers/${serverId}/channel-keys/pending`, {
            headers: { Authorization: `Bearer ${token}`, 'x-device-id': deviceId }
        });
        const envelopes: PendingKeyEnvelope[] = (res.data as PendingKeyEnvelope[] | null) ?? [];
        if (!envelopes.length) return;

        const ackIds: string[] = [];
        const noteHeldConflict = (envelopeId: string) => {
            const t = now();
            if (d.heldConflicts.size >= HELD_CONFLICT_MAX) {
                for (const [id, at] of d.heldConflicts) if (t - at > HELD_CONFLICT_TTL_MS) d.heldConflicts.delete(id);
                while (d.heldConflicts.size >= HELD_CONFLICT_MAX) {
                    const oldest = d.heldConflicts.keys().next().value;
                    if (oldest === undefined) break;
                    d.heldConflicts.delete(oldest);
                }
            }
            d.heldConflicts.delete(envelopeId);
            d.heldConflicts.set(envelopeId, t);
        };
        // Arbitrated fingerprints, shared across pulls (EpochArbitrationCache):
        // read only when a conflict shows up, at most every few seconds per
        // server, and known fingerprints never re-read (they cannot change).
        const arbitratedFingerprint = d.arbitrationRound(serverId);
        let arbitrationPending = false;

        // F6: the server's registered latest epoch per channel, read at most
        // once per pull and only for an epoch above the cached channel list.
        const registeredLatest = new Map<string, number | null>();
        const registeredLatestEpoch = async (channelId: string): Promise<number | null> => {
            if (!registeredLatest.has(channelId)) {
                try {
                    const r = await d.http.get(apiUrl`/channels/${channelId}/epoch`, {
                        headers: { Authorization: `Bearer ${token}` },
                    });
                    const n = Number((r.data as { epoch?: unknown } | null)?.epoch ?? 0);
                    registeredLatest.set(channelId, Number.isSafeInteger(n) && n >= 0 ? n : null);
                } catch {
                    registeredLatest.set(channelId, null);
                }
            }
            return registeredLatest.get(channelId) ?? null;
        };

        // Distributor authorization (utils/channelKeyDistributorCheck.ts):
        // defence in depth on top of the API's own sender check, from
        // cached data only. The roster's member set is built once per pull.
        let rosterIds: DistributorCheckInput['roster'] | undefined;
        const rosterFacts = () => {
            if (rosterIds === undefined) rosterIds = d.rosterFacts(serverId);
            return rosterIds;
        };
        let refreshRosterAfter = false;
        const refreshViewersAfter = new Set<string>();

        // Epochs this device holds, per channel, looked up lazily and only for a REPLAY.
        const heldEpochsByChannel = new Map<string, Set<number>>();
        // Channels that gained a NEW key in this pull (see the serve re-run below).
        const installedChannels = new Set<string>();
        const installedEpochs = new Map<string, Set<number>>();
        const postAcks = (batch: string[]) => d.http.post(
            apiUrl`/servers/${serverId}/channel-keys/ack`,
            { envelope_ids: batch },
            { headers: { Authorization: `Bearer ${token}` } }
        );
        // Every channel's newest epoch first, acked before any history, so
        // each request closes as soon as the channel is usable and the
        // holders that have not answered it yet stand down
        // (orderEnvelopesForInstall).
        const { ordered, newestCount } = orderEnvelopesForInstall(envelopes);
        let ackedEarly = false;
        for (let envIdx = 0; envIdx < ordered.length; envIdx++) {
            const env = ordered[envIdx];
            if (envIdx === newestCount && ackIds.length) {
                await ackInBatches(ackIds.splice(0, ackIds.length), postAcks);
                ackedEarly = true;
            }
            try {
                // An envelope held back by an earlier pass was ALREADY decrypted (which
                // spent its ephemeral key), so decrypting it again would be a REPLAY.
                // Reuse that result — only for this exact ciphertext, once.
                const heldDecrypt = d.heldBack.take(env.envelope_id, env.ciphertext_b64, now());
                const decrypted = heldDecrypt ?? await d.decryptMessage(env.ciphertext_b64, deviceId);
                const { contentJson: ckContentJson, senderUserId: ckSenderUserId, senderPub: ckSenderPub, senderDeviceId: ckSenderDeviceId } = decrypted;
                // F1: channel_key is key material — warm the directory before
                // judging it, for the same reason as call_key. The distributor
                // is already known to the server here (it routed the
                // handshake), so this costs no sealed-sender property.
                if (ckSenderUserId && ckSenderUserId !== userId) {
                    await d.ensureUserKnown(ckSenderUserId);
                }
                await d.refreshOwnDevicesIfUnknown(ckSenderUserId, ckSenderPub, ckSenderDeviceId);
                // C2 + F1: pin the key distributor's identity (TOFU) / flag a change.
                const ckVerdict = d.pinAndDetect(ckSenderUserId, ckSenderPub, ckSenderDeviceId);
                const content = JSON.parse(ckContentJson);
                if (content?.type === 'channel_key' && content.key_b64) {
                    // The key is filed under the envelope's (server-supplied)
                    // channel/epoch; the encrypted content must say the same.
                    if (!channelKeyContentMatchesEnvelope(content, env)) {
                        throw new Error('[E2EE:KEY_ENVELOPE_MISMATCH] channel key content does not match its envelope');
                    }
                    // R3 / RC-7 / F1: refuse an epoch key from a distributor whose
                    // identity is not attributable — a swapped distributor key lets
                    // the server poison the channel's symmetric key (read/forge).
                    // First contact for a device is allowed, and so is any other
                    // device of an already-known distributor (every device has its
                    // own identity key). Fail closed on any verdict that is not
                    // 'ok'/'first_contact' — including keys "from myself", which
                    // must come from one of my known devices (selfSenderTrust.ts).
                    // Throwing routes to the catch below, which ACKs to avoid replay.
                    // 2026-12-01: verification state alone never refuses a key (decideKeyMaterialTrust): a verified
                    // contact's device you never verified is accepted when the server publishes exactly that key for it.
                    const ckTrust = decideKeyMaterialTrust({
                        verdict: ckVerdict,
                        senderUserId: ckSenderUserId,
                        selfUserId: userId,
                        senderDeviceId: ckSenderDeviceId,
                        directory: ckSenderUserId && ckSenderPub && d.directoryStatus
                            ? d.directoryStatus(ckSenderUserId, ckSenderPub, ckSenderDeviceId ?? undefined)
                            : 'unknown',
                    });
                    if (ckTrust === 'reject') {
                        throw new Error(`[E2EE:KEY_DISTRIBUTOR_REJECTED] epoch key rejected: distributor identity not attributable (${ckVerdict})`);
                    }
                    // The distributor must be a current member who can see
                    // this channel. Missing data installs (the server already
                    // checked); a negative from possibly-stale data refreshes
                    // and re-pulls WITHOUT counting a failure; only a negative
                    // from fresh data rejects, through the bounded-failure
                    // path below, which also re-asks the channel's holders.
                    const ckChannel = d.channelOf(serverId, env.channel_id);
                    const refreshKey = ckSenderUserId ? distributorRefreshKey(env.channel_id, env.epoch, ckSenderUserId) : '';
                    // Freshness of the data this envelope was held for is judged against the
                    // refresh ROUND it waited on, not the wall clock: a round that started after
                    // the hold and succeeded is the evidence, however long it took (the viewer
                    // pacer can stretch a round past the roster's 10 s freshness, and an aged-out
                    // answer used to read as "stale" again - a second round, then 'unverified').
                    const heldAt = refreshKey ? d.refreshHeldAt.get(refreshKey) : undefined;
                    let rosterIn = rosterFacts();
                    let viewersIn = d.viewerFacts(serverId, env.channel_id);
                    if (heldAt !== undefined) {
                        if (rosterIn && !rosterIn.fresh && d.followups.refreshedSince(serverId, 'roster', heldAt)) rosterIn = { ...rosterIn, fresh: true };
                        if (viewersIn && !viewersIn.fresh && d.followups.refreshedSince(serverId, { channelId: env.channel_id }, heldAt)) viewersIn = { ...viewersIn, fresh: true };
                    }
                    const checkInput: DistributorCheckInput = {
                        distributorUserId: ckSenderUserId,
                        selfUserId: userId,
                        channel: ckChannel,
                        historicalEpoch: isHistoricalEpoch(env.epoch, ckChannel?.latest_epoch),
                        roster: rosterIn,
                        viewers: viewersIn,
                    };
                    let verdict: DistributorVerdict = judgeKeyDistributor(checkInput);
                    if (verdict !== 'refresh' && refreshKey) d.refreshHeldAt.delete(refreshKey);
                    if (verdict === 'refresh') {
                        // Exactly the data that gave the stale negative: the roster,
                        // this channel's viewer set, or both.
                        const exact = distributorRefreshNeeds(checkInput);
                        // (Never neither — that is not a 'refresh' — but if it were, refresh both as before.)
                        const needs = exact.roster || exact.viewers ? exact : { roster: true, viewers: ckChannel?.view_scope === 'restricted' };
                        // A refresh that answers this is already queued or in flight:
                        // wait for its re-pull. Neither asked again nor counted — the
                        // bound is on refresh ROUNDS, and pulls arriving while one
                        // round is on its way used to burn it before any fresh data
                        // came back (installing 'unverified' without a real check).
                        if ((!needs.roster || d.followups.isRefreshing(serverId, 'roster'))
                            && (!needs.viewers || d.followups.isRefreshing(serverId, { channelId: env.channel_id }))) {
                            if (refreshKey && heldAt === undefined) d.refreshHeldAt.set(refreshKey, now());
                            d.heldBack.hold(env.envelope_id, env.ciphertext_b64, decrypted, now());
                            continue;
                        }
                        // A new round. Only the FIRST counts: once a round succeeds its data
                        // decides (above), so asking again means the earlier round FAILED -
                        // no evidence either way, and never a step toward 'unverified'.
                        // The envelope stays held (un-ACKed server side), retried with back-off.
                        const n = d.distributorRefreshCount.get(refreshKey) ?? 0;
                        verdict = resolveRefreshVerdict(n);
                        if (verdict === 'refresh') {
                            if (heldAt === undefined) d.distributorRefreshCount.set(refreshKey, n + 1);
                            // The round requested now starts after this moment.
                            if (refreshKey) d.refreshHeldAt.set(refreshKey, now());
                            if (needs.roster) refreshRosterAfter = true;
                            if (needs.viewers) refreshViewersAfter.add(env.channel_id);
                            d.heldBack.hold(env.envelope_id, env.ciphertext_b64, decrypted, now());
                            continue;
                        }
                    }
                    if (verdict === 'reject') {
                        throw new Error('[E2EE:KEY_DISTRIBUTOR_NOT_AUTHORIZED] epoch key rejected: distributor is not a current viewer of this channel');
                    }
                    if (refreshKey) d.distributorRefreshCount.delete(refreshKey);
                    // F6: shape (channel id, epoch range, 32-byte key), then an
                    // epoch above the cached registry is checked against a fresh
                    // read of it. A refusal takes the bounded-failure path below.
                    const installProblem = channelKeyInstallProblem(content, env);
                    if (installProblem) throw new Error(`[E2EE:KEY_MALFORMED] channel key refused: ${installProblem}`);
                    if (needsRegistryEpochCheck(env.epoch, ckChannel?.latest_epoch)) {
                        const registered = await registeredLatestEpoch(env.channel_id);
                        if (registered === null || !epochWithinRegistry(env.epoch, registered)) {
                            throw new Error(`[E2EE:EPOCH_IMPLAUSIBLE] epoch ${env.epoch} is ahead of the server's registered latest (${registered ?? 'unknown'})`);
                        }
                    }
                    const rotatesAt = content.rotates_at
                        ? content.rotates_at
                        : new Date(now() + 7 * 24 * 3600 * 1000).toISOString();
                    let stored = await d.setChannelKey(env.channel_id, env.epoch, content.key_b64, rotatesAt);
                    if (stored === 'conflict') {
                        // We hold a DIFFERENT key for this epoch. Ask the server
                        // who won arbitration and, if this envelope carries the
                        // winner, install it over ours. (ACKing without storing
                        // would soft-delete the winner's envelope server side —
                        // possibly the only copy.)
                        const answer = await arbitratedFingerprint(env.channel_id, env.epoch);
                        if (answer.consulted && answer.fingerprint) {
                            stored = await d.setChannelKey(
                                env.channel_id, env.epoch, content.key_b64, rotatesAt, answer.fingerprint,
                            );
                            if (stored === 'conflict') {
                                // The server HAS arbitrated this epoch and this envelope's key is not the winner
                                // (setChannelKey installs a winner over ours, so 'conflict' here can only mean the
                                // envelope carries a LOSING key). It can never become valid: ACK it now. Leaving it
                                // unacked (as before 2026-12-01) kept every 2026-11-29 storm loser on the server for
                                // days, re-served on every pull, because the give-up count resets on each restart.
                                ackIds.push(env.envelope_id);
                                d.heldConflicts.delete(env.envelope_id);
                                d.heldBack.drop(env.envelope_id);
                                d.envelopeFailureCount.delete(channelEpochKey(env.channel_id, env.epoch));
                                log.log(`[Channels] Epoch ${env.epoch} key for channel ${env.channel_id} lost arbitration — acked`);
                                continue;
                            }
                        } else if (!answer.consulted) {
                            // The server was not asked in this pull (it was asked a
                            // moment ago, or the read is throttled / failed). That is
                            // no evidence arbitration passed this envelope over, so it
                            // does not count toward the give-up bound — counting it is
                            // how three 429s used to ACK the winner's only copy.
                            // Held, and pulled again once a read is allowed.
                            d.heldBack.hold(env.envelope_id, env.ciphertext_b64, decrypted, now());
                            noteHeldConflict(env.envelope_id);
                            arbitrationPending = true;
                            continue;
                        }
                    }
                    if (stored === 'stored') notifyChannelKeyStored(env.channel_id);
                    if (stored === 'conflict') {
                        // Either the server has no arbitrated fingerprint yet or
                        // OUR key is the winner. Leave the envelope unacked so a
                        // later pull can install it if the repair sweep decides we
                        // lost; the poison bound below stops it replaying forever.
                        // Keyed on (channel, epoch), not envelope_id.
                        const key = channelEpochKey(env.channel_id, env.epoch);
                        const n = (d.envelopeFailureCount.get(key) ?? 0) + 1;
                        d.envelopeFailureCount.set(key, n);
                        log.warn(`[Channels] Epoch ${env.epoch} conflict for channel ${env.channel_id} — unresolved (attempt ${n})`);
                        d.recordDelivery('channel_key_decrypt', new Error('[E2EE:EPOCH_CONFLICT] held a different key for this epoch; arbitration did not pick this envelope'), {
                            envelope_id: env.envelope_id, channel_id: env.channel_id, epoch: env.epoch, attempt: n,
                        });
                        if (shouldGiveUpOnChannelKey(n)) {
                            ackIds.push(env.envelope_id);
                            d.heldConflicts.delete(env.envelope_id);
                            d.envelopeFailureCount.delete(key);
                            d.coolOff(env.channel_id, env.epoch);
                        } else {
                            // Left for a later pull — which must not have to decrypt it again.
                            // That pull is scheduled (below): with arbitration reads spaced
                            // out, a burst can end before the bound is reached, and the
                            // envelope must not wait for an unrelated trigger.
                            d.heldBack.hold(env.envelope_id, env.ciphertext_b64, decrypted, now());
                            noteHeldConflict(env.envelope_id);
                            arbitrationPending = true;
                        }
                        continue;
                    }
                    log.log(`[Channels] Received epoch ${env.epoch} key for channel ${env.channel_id} (${stored})`);
                    // Only a NEW key is progress. A 'duplicate' (a copy of a key
                    // already held — several holders answer one ask) changes
                    // nothing on screen (2026-10-20: the key-wait banner kept
                    // flipping for every copy).
                    if (stored === 'stored') {
                        d.onKeyStored(env.channel_id);
                        installedChannels.add(env.channel_id);
                        const eps = installedEpochs.get(env.channel_id) ?? new Set<number>();
                        eps.add(env.epoch);
                        installedEpochs.set(env.channel_id, eps);
                    } else {
                        d.onKeyDuplicate(env.channel_id);
                    }
                }
                ackIds.push(env.envelope_id);
                d.heldConflicts.delete(env.envelope_id);
                d.envelopeFailureCount.delete(channelEpochKey(env.channel_id, env.epoch));
                // A successful install clears any prior give-up cool-off for
                // this channel — whatever was wrong resolved itself.
                d.clearCoolOff(env.channel_id, env.epoch);
            } catch (e) {
                // REPLAY: this very envelope was decrypted before (its ephemeral key is
                // spent), so no number of retries can open it. Ack it now — acking only
                // stops the server serving dead ciphertext, it accepts no key. If the
                // epoch is NOT held after all, that is a real loss: report it and ask
                // the holders again.
                if (isEnvelopeReplay(e)) {
                    let heldEpochs = heldEpochsByChannel.get(env.channel_id);
                    if (!heldEpochs) {
                        heldEpochs = new Set<number>((await d.listChannelEpochs?.(env.channel_id).catch(() => [] as number[])) ?? []);
                        heldEpochsByChannel.set(env.channel_id, heldEpochs);
                    }
                    const replayKey = channelEpochKey(env.channel_id, env.epoch);
                    const priorFailures = d.envelopeFailureCount.get(replayKey) ?? 0;
                    // An envelope held back on an epoch CONFLICT and then lost from the held
                    // store (evicted / expired): "we hold this epoch" is OUR key, not the one
                    // this envelope carried, so it is not satisfied - ack the dead ciphertext
                    // and ask for the winner's again, instead of acking it silently.
                    const wasHeldConflict = d.heldConflicts.delete(env.envelope_id);
                    const replay = decideReplayEnvelope(heldEpochs.has(env.epoch) && !wasHeldConflict, priorFailures);
                    ackIds.push(env.envelope_id);
                    d.heldBack.drop(env.envelope_id);
                    if (replay.report) {
                        d.recordDelivery('channel_key_decrypt', e, { envelope_id: env.envelope_id, channel_id: env.channel_id, epoch: env.epoch });
                        log.warn('[Channels] Key envelope replayed but the epoch is not held:', env.channel_id, env.epoch);
                    }
                    if (replay.continuesFailure) {
                        // The same refused envelope seen again: it counts toward the give-up
                        // bound instead of resetting it (see decideReplayEnvelope).
                        const n = priorFailures + 1;
                        if (shouldGiveUpOnChannelKey(n)) {
                            d.envelopeFailureCount.delete(replayKey);
                            d.coolOff(env.channel_id, env.epoch);
                        } else {
                            d.envelopeFailureCount.set(replayKey, n);
                            void d.maybeFileKeyRequest(serverId, env.channel_id, [env.epoch]);
                        }
                        continue;
                    }
                    d.envelopeFailureCount.delete(replayKey);
                    if (replay.reask) void d.maybeFileKeyRequest(serverId, env.channel_id, [env.epoch]);
                    continue;
                }
                d.recordDelivery('channel_key_decrypt', e, { envelope_id: env.envelope_id, channel_id: env.channel_id, epoch: env.epoch });
                log.warn('[Channels] Failed to process key envelope:', e);
                // Remembered so a stand-down / recovery never mints a replacement
                // for a key we were handed and refused (RefusedKeyLedger).
                if (isKeyRefusalError(e)) d.onKeyRefused?.(env.channel_id, env.epoch);
                // Poison-envelope bound: retry up to CHANNEL_KEY_RETRY_LIMIT pulls
                // before giving up and entering a cool-off (ACKing on the first
                // failure destroyed keys that merely hit a transient error; never
                // ACKing replays a corrupted envelope forever).
                const key = channelEpochKey(env.channel_id, env.epoch);
                const failCount = (d.envelopeFailureCount.get(key) ?? 0) + 1;
                if (shouldGiveUpOnChannelKey(failCount)) {
                    ackIds.push(env.envelope_id);
                    d.envelopeFailureCount.delete(key);
                    d.coolOff(env.channel_id, env.epoch);
                } else {
                    d.envelopeFailureCount.set(key, failCount);
                    // Re-ask NOW (60 s per-channel dedup): a holder answering wraps
                    // to the CURRENT bundle and the API replaces the unusable
                    // envelope (2026-10-09: participants on different epochs).
                    void d.maybeFileKeyRequest(serverId, env.channel_id, [env.epoch]);
                }
            }
        }

        if (refreshRosterAfter || refreshViewersAfter.size) {
            // Some envelope was held back on possibly-stale data: refresh exactly
            // that data, then pull again — coalesced per server (PullFollowups),
            // bounded per channel, epoch and distributor by MAX_DISTRIBUTOR_REFRESHES.
            d.followups.request(serverId, { roster: refreshRosterAfter, channels: refreshViewersAfter });
        }
        if (arbitrationPending) {
            d.followups.repullAfter(serverId, Math.max(CONFLICT_REPULL_MIN_MS, d.arbitrationRetryInMs(serverId)));
        }

        if (ackIds.length || ackedEarly) {
            // In batches the API accepts (200); a failed batch stays unacked and
            // is retried by the next pull, the others still land.
            await ackInBatches(ackIds, postAcks);
            d.afterAck(serverId);
        }
        d.afterInstall(serverId, installedChannels, installedEpochs);
    } catch (e) {
        // Non-fatal — new members will get keys on the next pull.
        log.warn('[Channels] pullChannelKeys failed:', e);
        d.recordDelivery('channel_key_pull', e, { server_id: serverId });
    }
}
