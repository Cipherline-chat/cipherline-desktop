/**
 * Per-remote-participant encryption observation.
 *
 * `e2eeActivation.ts` polices THIS device: it refuses to let the local
 * participant publish anything that isn't GCM, and ends the call if it ever
 * does. That check is deliberately fatal, and it is deliberately local-only.
 *
 * It is also only half the story, and the missing half was invisible.
 * livekit-client enables decryption PER REMOTE PARTICIPANT, from whatever
 * encryption the SFU reports for that peer's track:
 *
 *     // livekit-client.esm.mjs
 *     room.on(RoomEvent.TrackPublished, (pub, participant) =>
 *       this.setParticipantCryptorEnabled(
 *         pub.trackInfo.encryption !== Encryption_Type.NONE, participant.identity));
 *
 * and when a participant's cryptor is disabled the E2EE worker passes their
 * frames straight through:
 *
 *     // livekit-client.e2ee.worker.mjs — decodeFunction
 *     if (!this.isEnabled() || encodedFrame.data.byteLength === 0)
 *       return controller.enqueue(encodedFrame);
 *
 * So a participant on a build that predates call E2EE (shipped in 1.0.13)
 * sends audio and video the media server can read, while everyone else in the
 * same call stays encrypted. The call does not fail; it silently becomes
 * partly plaintext. Before this module, nothing anywhere observed that — the
 * in-call padlock is derived from local key state alone, so it stayed green.
 *
 * This is an OBSERVER, never a gate. It reports; it never disconnects, never
 * blocks a publication and never reaches into the Room. That split is the
 * whole design:
 *
 *   - Local plaintext is a REGRESSION. We control our own publications, so a
 *     non-GCM local track means our own activation failed, and the honest
 *     response is to stop talking. `e2eeActivation` fails the call.
 *   - Remote plaintext is an INTEROP FACT. The peer is running software we
 *     do not control and cannot upgrade. Refusing the call would make talking
 *     to anyone on an older build impossible, which is a worse outcome than
 *     telling both people the truth — especially while our builds are
 *     unsigned and macOS auto-update cannot complete, so "they'll have
 *     updated by now" is not a safe assumption.
 *
 * Hence: warn, name who, and let the humans decide.
 *
 * NOT-PUBLISHING IS NOT UNENCRYPTED. A participant who is muted with their
 * camera off publishes nothing, and nothing is exactly what we can honestly
 * say about their build. They count as unknown, not unsafe; the moment they
 * unmute, `TrackPublished` fires and they are classified for real. Treating
 * silence as a red flag would light the warning up in every ordinary call.
 */
import { Encryption_Type, RoomEvent } from 'livekit-client';
import { setDecryptFailingIdentities } from './remoteTrackTrust';
import { shareAudioOwnerIdentity } from './shareAudioHelper';

/**
 * THE LABEL IS NOT EVIDENCE. `trackInfo.encryption` is what the publisher told
 * the SFU. A modified client can set `localParticipant.encryptionType = GCM`
 * with no cryptor and publish plaintext under that label; every label-only
 * check (including `isGcm` below) then calls it encrypted. livekit-client does
 * give us one independent signal: because our receive-side decryptor is turned
 * on from that label, a plaintext frame is run through it, fails AES-GCM, is
 * dropped by the E2EE worker and surfaces as `RoomEvent.EncryptionError`
 * (`InvalidKey` / `MissingKey`) attributed to that participant's identity.
 *
 * Measured against livekit-client 2.18.8's worker:
 *   - the error is a plain Error whose MESSAGE starts with the reason
 *     ("InvalidKey: ..."); the `.reason` property does not survive postMessage,
 *   - it is throttled to 1/s and at most 5 per 60 s per (identity, reason), and
 *     with our `failureTolerance: -1` the decryptor never gives up, so a lying
 *     publisher yields a burst of ~5 errors then silence for ~60 s.
 *
 * So the verdict is a COUNT, not a rate: DECRYPT_FAIL_THRESHOLD errors for one
 * identity with no key change in between. The grace is deliberate: a normal key
 * rotation or a late key produces a second or two of the same errors (one or
 * two events), and `setKey` on the room's key provider resets every count, so a
 * key that then arrives clears the warning at once. A verdict is also dropped
 * after DECRYPT_FAIL_CLEAR_MS without a fresh error (just past the worker's
 * 60 s suppression window, so a publisher that is still lying re-flags).
 *
 * What this cannot do: tell a lying publisher from a peer holding a different
 * key. Both are "audio/video you cannot read"; both are named.
 */
export const DECRYPT_FAIL_THRESHOLD = 3;
export const DECRYPT_FAIL_CLEAR_MS = 75_000;

/** The reason enum at the front of an EncryptionError message, when it is a key failure. */
const isKeyFailureError = (err: unknown): boolean => {
    const msg = err instanceof Error ? err.message : typeof err === 'string' ? err : '';
    return /^(InvalidKey|MissingKey)\b/.test(msg);
};

/** The slice of a remote publication this module reads. Structural so tests drive a fake. */
export interface WatchablePublication {
    trackSid: string;
    source: string;
    trackInfo?: { encryption?: number };
}

export interface WatchableParticipant {
    identity: string;
    trackPublications: Map<string, WatchablePublication>;
}

/** The slice of livekit-client's Room this module needs. */
export interface WatchableRoom {
    remoteParticipants: Map<string, WatchableParticipant>;
    on(event: string, listener: (...args: any[]) => void): unknown; // eslint-disable-line @typescript-eslint/no-explicit-any
    off(event: string, listener: (...args: any[]) => void): unknown; // eslint-disable-line @typescript-eslint/no-explicit-any
    /** Where the call's key provider lives, for the key-change reset. Optional: tests and keyless rooms omit it. */
    options?: unknown;
}

export interface RemoteEncryptionSnapshot {
    /**
     * Identities of remote participants with at least one track the SFU does
     * NOT report as GCM. LABEL evidence only: this is the one list the UI may
     * word as "not encrypted". Sorted, so equal states compare equal as strings
     * and a re-render is driven by a real change rather than by Map order.
     */
    unencryptedIdentities: string[];
    /** Convenience: `unencryptedIdentities.length > 0`. */
    anyUnencrypted: boolean;
    /**
     * Identities labelled GCM whose frames keep failing to decrypt HERE. That
     * is NOT evidence of plaintext: the peer is sending encrypted media this
     * device cannot read (key rotation or reconnect race, a different key, or a
     * lying label). Worded as "can't read", never "not encrypted" (owner
     * 2026-12-12: a banner naming a person "not encrypted" when the SFU showed
     * every track GCM was a false alarm). Disjoint from `unencryptedIdentities`.
     */
    undecryptableIdentities: string[];
    anyUndecryptable: boolean;
}

export const EMPTY_REMOTE_ENCRYPTION: RemoteEncryptionSnapshot = {
    unencryptedIdentities: [],
    anyUnencrypted: false,
    undecryptableIdentities: [],
    anyUndecryptable: false,
};

/**
 * Mirrors `e2eeActivation`'s local test exactly — GCM or it doesn't count.
 *
 * Note this is STRICTER than the SDK's own `!== NONE`. The SDK enables a
 * cryptor for anything non-NONE (including CUSTOM, which we never negotiate);
 * we only call a track encrypted if it is the cipher we actually use. Being
 * stricter can only over-report a participant as unencrypted, never under-
 * report one, which is the safe direction for a warning.
 */
const isGcm = (pub: WatchablePublication) => pub.trackInfo?.encryption === Encryption_Type.GCM;

/** True when this participant publishes at least one track and any of them isn't GCM. */
const isParticipantUnencrypted = (p: WatchableParticipant): boolean => {
    for (const pub of p.trackPublications.values()) {
        if (!isGcm(pub)) return true;
    }
    return false;
};

/** Pure: derive the snapshot from a Room's current remote roster. Exported for tests. */
export function snapshotRemoteEncryption(
    room: WatchableRoom,
    decryptFailing: ReadonlySet<string> = new Set(),
): RemoteEncryptionSnapshot {
    const unencrypted: string[] = [];
    const undecryptable: string[] = [];
    for (const p of room.remoteParticipants.values()) {
        if (isParticipantUnencrypted(p)) unencrypted.push(p.identity);
        else if (decryptFailing.has(p.identity)) undecryptable.push(p.identity);
    }
    unencrypted.sort();
    undecryptable.sort();
    return {
        unencryptedIdentities: unencrypted,
        anyUnencrypted: unencrypted.length > 0,
        undecryptableIdentities: undecryptable,
        anyUndecryptable: undecryptable.length > 0,
    };
}

const sameList = (a: string[], b: string[]) => a.length === b.length && a.every((id, i) => id === b[i]);
const sameSnapshot = (a: RemoteEncryptionSnapshot, b: RemoteEncryptionSnapshot) =>
    sameList(a.unencryptedIdentities, b.unencryptedIdentities) && sameList(a.undecryptableIdentities, b.undecryptableIdentities);

/**
 * Watch `room` and call `onChange` whenever the set of unencrypted remote
 * participants changes. Fires once immediately with the current state, so a
 * caller that joins a call already in progress is correct without waiting for
 * an event.
 *
 * Returns a dispose function; after dispose, `onChange` never fires again.
 */
export function watchRemoteE2EE(
    room: WatchableRoom,
    onChange: (snapshot: RemoteEncryptionSnapshot) => void,
): () => void {
    let disposed = false;
    let last: RemoteEncryptionSnapshot = EMPTY_REMOTE_ENCRYPTION;

    // Per-identity decrypt-failure evidence (see the header). `failing` is the
    // derived set the verdict and utils/remoteTrackTrust.ts read.
    const fails = new Map<string, { count: number; lastAt: number }>();
    let failing: ReadonlySet<string> = new Set();
    let clearTimer: ReturnType<typeof setTimeout> | undefined;
    const reevaluateFailing = () => {
        const now = Date.now();
        const next = new Set<string>();
        let soonest = Infinity;
        for (const [id, f] of fails) {
            const age = now - f.lastAt;
            if (age >= DECRYPT_FAIL_CLEAR_MS) { fails.delete(id); continue; }
            if (f.count >= DECRYPT_FAIL_THRESHOLD) { next.add(id); soonest = Math.min(soonest, DECRYPT_FAIL_CLEAR_MS - age); }
        }
        failing = next;
        setDecryptFailingIdentities(room, failing);
        if (clearTimer !== undefined) { clearTimeout(clearTimer); clearTimer = undefined; }
        if (Number.isFinite(soonest)) clearTimer = setTimeout(() => { clearTimer = undefined; recompute(); }, soonest + 5);
    };

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const listeners: Array<[string, (...args: any[]) => void]> = [];

    const recompute = () => {
        if (disposed) return;
        reevaluateFailing();
        const next = snapshotRemoteEncryption(room, failing);
        if (sameSnapshot(next, last)) return;
        last = next;
        onChange(next);
    };

    // Every event that can change who is publishing what. `TrackPublished` /
    // `TrackUnpublished` are the remote-only variants (the local ones are
    // `LocalTrackPublished` / `LocalTrackUnpublished`, which are
    // `e2eeActivation`'s business, not ours).
    for (const event of [
        RoomEvent.TrackPublished,
        RoomEvent.TrackUnpublished,
        RoomEvent.ParticipantConnected,
        RoomEvent.ParticipantDisconnected,
    ] as string[]) {
        const listener = () => recompute();
        listeners.push([event, listener]);
        room.on(event, listener);
    }

    // Decrypt failures attributed to a remote identity. An error with no
    // participant cannot be pinned on anyone and is ignored.
    const onEncryptionError = (err: unknown, participant?: { identity?: string; isLocal?: boolean }) => {
        if (disposed || !participant?.identity || participant.isLocal || !isKeyFailureError(err)) return;
        const f = fails.get(participant.identity) ?? { count: 0, lastAt: 0 };
        f.count += 1;
        f.lastAt = Date.now();
        fails.set(participant.identity, f);
        recompute();
    };
    listeners.push([RoomEvent.EncryptionError as string, onEncryptionError]);
    room.on(RoomEvent.EncryptionError as string, onEncryptionError);

    // A new key (rotation, late arrival) restarts the evidence: whatever failed
    // under the old one is not proof about the new one.
    const keyProvider = (room.options as { encryption?: { keyProvider?: { on?(e: string, l: () => void): unknown; off?(e: string, l: () => void): unknown } } } | undefined)
        ?.encryption?.keyProvider;
    const onKeyChange = () => { fails.clear(); recompute(); };
    keyProvider?.on?.('setKey', onKeyChange);

    // A participant who leaves takes their evidence with them.
    const onGone = (p?: { identity?: string }) => { if (p?.identity) { fails.delete(p.identity); recompute(); } };
    listeners.push([RoomEvent.ParticipantDisconnected as string, onGone]);
    room.on(RoomEvent.ParticipantDisconnected as string, onGone);

    // Seed from the roster as it stands right now.
    last = snapshotRemoteEncryption(room);
    onChange(last);

    return () => {
        if (disposed) return;
        disposed = true;
        for (const [event, listener] of listeners) room.off(event, listener);
        listeners.length = 0;
        keyProvider?.off?.('setKey', onKeyChange);
        if (clearTimer !== undefined) clearTimeout(clearTimer);
        setDecryptFailingIdentities(room, new Set());
    };
}

/**
 * Names for the warning pill. A real participant shows as their display name;
 * a `<uid>~share-audio` helper (never in the roster) shows as the SHARER's
 * shared audio — "Sam's shared audio" — so a plaintext helper is named, not
 * hidden. An identity with no match (already left) is dropped rather than shown raw.
 */
export function unencryptedDisplayNames(
    identities: readonly string[],
    roster: ReadonlyArray<{ identity: string; name?: string | null }>,
): string[] {
    const byId = new Map(roster.map(p => [p.identity, p]));
    const out: string[] = [];
    for (const id of identities) {
        const owner = shareAudioOwnerIdentity(id);
        if (owner !== null) {
            const o = byId.get(owner);
            if (o) out.push(`${o.name || 'Unknown'}'s shared audio`);
        } else {
            const p = byId.get(id);
            if (p) out.push(p.name || 'Unknown');
        }
    }
    return out.sort();
}
