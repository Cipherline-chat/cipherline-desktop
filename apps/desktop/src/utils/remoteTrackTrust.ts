/**
 * Is a REMOTE track fit to play in an end-to-end encrypted call?
 *
 * The SFU's `trackInfo.encryption` is the PUBLISHER's own claim, relayed. A
 * modified client can set it to GCM with no cryptor behind it, or (the
 * `<uid>~share-audio` helper connection) simply publish NONE. So a track is
 * only trusted when BOTH hold:
 *
 *   1. it is labelled GCM, and
 *   2. its publisher's frames are not failing to decrypt here (see
 *      utils/remoteE2EEWatch.ts: sustained EncryptionError for that identity).
 *      livekit-client enables our decryptor from the label, so a track that
 *      lies GCM is run through it, fails, and is dropped by the worker; the
 *      failing set is what lets the UI SAY so instead of showing a silent tile.
 *
 * Applied to screen shares (video + audio, including the share-audio helper)
 * with the full test, and, since 2026-12-12 (owner: "a call must never accept
 * unencrypted media"), to microphone and camera by LABEL (`isRemoteMediaLabelledEncrypted`).
 * That reverses the older warn-only stance for mic/camera: prod's SFU showed
 * every published track GCM across JS, Swift and Android clients, so nothing
 * legitimate is lost, and a peer on a pre-E2EE build is no longer played in the clear.
 *
 * Pure (structural types only): testable without LiveKit.
 */
import { Encryption_Type } from 'livekit-client';

/** Rooms by identity-set of publishers whose frames fail to decrypt. Written by remoteE2EEWatch. */
const failingByRoom = new WeakMap<object, ReadonlySet<string>>();
const EMPTY: ReadonlySet<string> = new Set();

export function setDecryptFailingIdentities(room: object, ids: ReadonlySet<string>): void {
    if (ids.size === 0) failingByRoom.delete(room);
    else failingByRoom.set(room, ids);
}

export function decryptFailingIdentities(room: object | null | undefined): ReadonlySet<string> {
    return (room && failingByRoom.get(room)) || EMPTY;
}

/** A call room is E2EE when it was built with an encryption block (e2eeActivation fails the call otherwise). */
export function roomExpectsE2EE(room: { options?: { encryption?: unknown } } | null | undefined): boolean {
    return !!room?.options?.encryption;
}

export interface TrustablePublication {
    trackInfo?: { encryption?: number };
}

/**
 * True when `pub` (published by `identity`) may be attached/played. Outside an
 * E2EE room there is nothing to enforce. Unknown label = untrusted.
 */
export function isRemoteTrackTrusted(
    room: { options?: { encryption?: unknown } } | null | undefined,
    identity: string,
    pub: TrustablePublication | null | undefined,
): boolean {
    if (!roomExpectsE2EE(room)) return true;
    if (!pub || pub.trackInfo?.encryption !== Encryption_Type.GCM) return false;
    return !decryptFailingIdentities(room as object).has(identity);
}

/**
 * Label-only gate for mic and camera: in an E2EE room a remote track the SFU
 * does not report as GCM is never played or shown. (Decrypt failure needs no
 * extra gate: the E2EE worker drops frames it cannot decrypt, so they never
 * reach the speaker or the video element.) Outside an E2EE room nothing to enforce.
 */
export function isRemoteMediaLabelledEncrypted(
    room: { options?: { encryption?: unknown } } | null | undefined,
    pub: TrustablePublication | null | undefined,
): boolean {
    if (!roomExpectsE2EE(room)) return true;
    return !!pub && pub.trackInfo?.encryption === Encryption_Type.GCM;
}
