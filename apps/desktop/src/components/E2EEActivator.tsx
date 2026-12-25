import { useEffect, useRef } from 'react';
import { useRoomContext } from '@livekit/components-react';
import { RoomEvent, type ExternalE2EEKeyProvider, type Room } from 'livekit-client';
import { activateRoomE2EE, installE2EEKey, type E2EEActivationFailure } from '../utils/e2eeActivation';
import type { PerIdentityKeyProvider } from '../utils/botVoice/perIdentityKeyProvider';
import { isAuxCallIdentity } from '../utils/shareAudioHelper';
import { armPublishProof, type PublishProofController, type ProofRoom } from '../utils/publishProof';
import { KEYRING_ATTR, KEYRING_ATTR_VALUE, RotatingKeyProvider, allRemotesRingCapable } from '../utils/e2eeKeyRing';

/**
 * Installs the room key on the provider and turns the Room's configured E2EE
 * ON. Must live inside <LiveKitRoom> for useRoomContext, and must be the
 * FIRST thing that runs against a new Room.
 *
 * Why a child and not `onConnected`: @livekit/components-react creates the
 * Room in an effect and only then renders its children, so this effect runs
 * in the commit where the Room first exists — and React runs children's
 * effects before the parent's, i.e. BEFORE useLiveKitRoom's own effect calls
 * `room.connect()`. That ordering is what makes the very first mic track go
 * out as GCM: the wrapper starts publishing on `SignalConnected`, which is
 * before `Connected`, so an `onConnected` hook would be too late and the SDK
 * would have to unpublish/republish (a brief plaintext window plus a
 * renegotiation). See utils/e2eeActivation.ts for the whole story, and
 * docs/livekit-e2ee-activation-rollout.md for the proof it works.
 *
 * Why this component owns `setKey()` too (2026-09-08): the provider's
 * `setKey()` is async (it awaits a WebCrypto import before `getKeys()` can
 * see the key), and activation's "is there a key?" precondition used to be a
 * synchronous snapshot taken by a DIFFERENT effect in a different component.
 * That worked only because Blink settles a raw-key import within a microtask
 * — faster than React's own two-task pipeline for the commit that mounts
 * this component — and would have failed closed (`no_key`, call ended) the
 * moment it did not. Keeping both steps here, with the install effect
 * declared before the activation effect (React runs a component's effects in
 * declaration order within a commit) and the install PROMISE handed to
 * activation as `keyReady`, makes the ordering a contract instead of a
 * timing coincidence — without moving activation past `connect()`.
 *
 * Key rotation (a new `keyB64` on a live call) re-runs ONLY the install
 * effect: the provider gets the new key, the worker is told, and activation
 * — keyed on the Room alone — is untouched.
 *
 * A keyless mount (`keyB64 === ''`) is a knowingly-unencrypted call (today:
 * a DM/group join that raced its `call_key`; Calls channels are gated
 * upstream and never mount keyless) — it is logged, not failed, because
 * failing it would be a behaviour change this activation has no mandate for.
 * The rollout doc tracks closing that gap.
 *
 * Publish only after proof (utils/publishProof.ts): `onActive` below is the
 * ONLY place the proof controller is told "E2EE is on". It runs after the key
 * is installed and the worker has acknowledged, so a token that arrived with
 * canPublish:false is released (POST /calls/publish-ready) strictly after
 * encryption is live. A keyless mount returns before activation and never
 * marks active, so it never asks and stays unable to publish: with a gated
 * token that call is listen-only (it used to be a knowingly-unencrypted call
 * in which the member could talk).
 */
export const E2EEActivator = ({ keyProvider, keyB64, keyEpoch, onFailure, onActive, publishProof }: {
    keyProvider: ExternalE2EEKeyProvider | PerIdentityKeyProvider;
    /** The room key, base64; '' for a keyless (unencrypted) mount. Mirrors the gate that built the `encryption:` block. */
    keyB64: string;
    /** The call-key store's epoch for `keyB64` (DM/group calls); undefined = no known epoch → legacy index-0 install. */
    keyEpoch?: number;
    onFailure: (failure: E2EEActivationFailure) => void;
    /** Test/observability hook; CallPane leaves it unset and relies on the console line. */
    onActive?: () => void;
    /** Publish-after-proof hooks (utils/publishProof.ts). Omit and nothing is ever asked (old behaviour). */
    publishProof?: {
        postReady: (roomName: string) => Promise<{ released: boolean }>;
        onReleased: (room: Room) => void;
        onFailure: (err: unknown) => void;
    };
}) => {
    const room = useRoomContext();
    const expectEncrypted = !!keyB64;
    // Latest-value refs so a re-render of CallPane (which recreates the inline
    // callbacks) never re-runs the activation effect — that is keyed on the
    // Room alone, exactly once per Room.
    const onFailureRef = useRef(onFailure);
    const onActiveRef = useRef(onActive);
    const publishProofRef = useRef(publishProof);
    useEffect(() => { onFailureRef.current = onFailure; onActiveRef.current = onActive; publishProofRef.current = publishProof; });

    // ── 0. Publish-after-proof controller: armed per Room, told "active" only from activation's onActive ──
    const proofRef = useRef<PublishProofController | null>(null);
    useEffect(() => {
        const ctl = armPublishProof(room as unknown as ProofRoom, {
            postReady: (name) => publishProofRef.current ? publishProofRef.current.postReady(name) : Promise.resolve({ released: false }),
            onReleased: () => publishProofRef.current?.onReleased(room),
            onFailure: (err) => publishProofRef.current?.onFailure(err),
        });
        proofRef.current = ctl;
        return () => { ctl.dispose(); if (proofRef.current === ctl) proofRef.current = null; };
    }, [room]);

    // ── 1. Key install — the first key and every rotation ─────────────────
    // Declared BEFORE the activation effect on purpose: within one commit
    // React runs a component's effects in declaration order, so by the time
    // activation reads `firstKeyRef` the install has been started.
    const firstKeyRef = useRef<Promise<void> | null>(null);
    useEffect(() => {
        if (!keyB64) return;
        const install = installE2EEKey(keyProvider, keyB64, keyEpoch);
        if (firstKeyRef.current === null) {
            // Its outcome is reported through activation (`no_key`); this
            // handler only stops it surfacing as an unhandled rejection.
            firstKeyRef.current = install;
            install.catch(() => {});
        } else {
            install.catch((err) => console.error('[CallPane] E2EE key rotation failed to install — the previous key stays in force:', err));
        }
    }, [keyB64, keyEpoch, keyProvider]);

    // ── 1b. Key-ring capability (utils/e2eeKeyRing.ts) ───────────────────
    // Advertise "I hold keys by ring slot" once a key WITH an epoch is
    // installed, and send at a ring slot only while EVERY remote participant
    // advertises it too — any peer without the attribute (stable desktop,
    // mobile, an older staging build) keeps us on index 0, as before.
    useEffect(() => {
        if (!(keyProvider instanceof RotatingKeyProvider)) return;
        const ring = keyProvider;
        const publish = () => {
            if (!ring.ringCapable || room.state !== 'connected') return;
            room.localParticipant.setAttributes({ [KEYRING_ATTR]: KEYRING_ATTR_VALUE }).catch(() => { /* cosmetic: peers just stay on index 0 */ });
        };
        const roster = () => ring.setPeersCapable(allRemotesRingCapable([...(room.remoteParticipants?.values() ?? [])].filter(p => !isAuxCallIdentity(p.identity))));
        ring.onRingCapableChange(publish);
        roster();
        publish();
        room.on(RoomEvent.ParticipantConnected, roster);
        room.on(RoomEvent.ParticipantDisconnected, roster);
        room.on(RoomEvent.ParticipantAttributesChanged, roster);
        room.on(RoomEvent.Connected, publish);
        room.on(RoomEvent.Reconnected, publish);
        return () => {
            ring.onRingCapableChange(null);
            room.off(RoomEvent.ParticipantConnected, roster);
            room.off(RoomEvent.ParticipantDisconnected, roster);
            room.off(RoomEvent.ParticipantAttributesChanged, roster);
            room.off(RoomEvent.Connected, publish);
            room.off(RoomEvent.Reconnected, publish);
            ring.dispose();
        };
    }, [room, keyProvider]);

    // ── 2. Activation — once per Room ─────────────────────────────────────
    useEffect(() => {
        if (!expectEncrypted) {
            console.warn('[CallPane] this call has no room key — media is NOT end-to-end encrypted');
            return;
        }
        const keyReady = firstKeyRef.current;
        if (!keyReady) {
            // Unreachable by construction (effect 1 ran first) — but if it ever
            // were, the honest answer is the same as a missing key.
            onFailureRef.current({ kind: 'no_key' });
            return;
        }
        return activateRoomE2EE(room, keyProvider, {
            onFailure: (failure) => onFailureRef.current(failure),
            onActive: () => {
                console.log('[CallPane] E2EE active: worker acknowledged; every local publication is checked for GCM');
                onActiveRef.current?.();
                // Only reached once the key is installed and the worker acknowledged. No proof hooks: never asks.
                if (publishProofRef.current) proofRef.current?.markActive();
            },
        }, { keyReady });
    }, [room, keyProvider, expectEncrypted]);
    return null;
};
