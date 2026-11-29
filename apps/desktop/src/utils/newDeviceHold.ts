/**
 * C-01 — hold a DM send to a VERIFIED contact while they have a device whose
 * identity key you never verified. Mirror of the phone's `new_device_hold.rs`.
 *
 * ── The rule ────────────────────────────────────────────────────────────────
 * The recipient list the server hands back for a DM is server-authored. A
 * malicious server (or a compromised account) can add a device to a contact
 * you have Safety-Number-verified, and every later message is then wrapped to
 * the attacker's key as well, silently. So before encrypting for a DM we look
 * at every listed device of the peer: if the contact has at least one
 * VERIFIED key (the verified set = the verified records of the pin store in
 * `keyVerification.ts`, encrypted at rest and per account) and a listed device
 * presents a key that is NOT in that set, the send is HELD (nothing is
 * encrypted or posted) and the contact's warning banner is raised.
 *
 * Released by:
 *   - re-verify (the key joins the verified set; nothing to remember), or
 *   - "Dismiss this warning" in `SafetyVerificationModal`, which answers
 *     EXACTLY the keys that were held (`dismissHeld`). A third, later device
 *     presents a new key and holds again.
 *
 * ── Scope ───────────────────────────────────────────────────────────────────
 * DMs only (owner rule: identity warnings are DM-only). Groups and channels
 * are never held: the conversation must have been registered as a DM
 * (`registerDm`), and an unregistered conversation is treated as not-a-DM.
 * Unverified contacts are unchanged (nobody to compare against: TOFU).
 * Applied to message sends and to `call_key` sends.
 *
 * The warning is SESSION-scoped (never durable, never pins): it is derived
 * from the server's directory, which is free for a hostile server to produce
 * (see directoryKeyWatch.ts for why that must not reach the durable store).
 * The only thing persisted is the user's own answer (`kv_newdev_ack_v1_*`).
 */

import { secureLocalStore } from './secureLocalStore';
import { isUnrecognizedForVerifiedContact } from './keyVerification';

const ACK_PREFIX = 'kv_newdev_ack_v1_';
/** Bound on remembered answers per contact; evict-oldest fails toward re-holding. */
const MAX_ACK_PER_CONTACT = 32;

export interface HoldableDevice {
    device_id: string;
    user_id?: string;
    identity_pub_b64?: string;
    identity_key_pub_b64?: string;
    [k: string]: unknown;
}

/** Thrown instead of encrypting. The message is what the failed row shows. */
export class NewDeviceHoldError extends Error {
    readonly code = 'NEW_DEVICE_HELD';
    readonly peerUserId: string;
    readonly heldPubs: string[];
    constructor(peerUserId: string, heldPubs: string[]) {
        super('A verified contact has a new device: not sent until you review it.');
        this.name = 'NewDeviceHoldError';
        this.peerUserId = peerUserId;
        this.heldPubs = heldPubs;
    }
}

export function isNewDeviceHoldError(e: unknown): e is NewDeviceHoldError {
    return e instanceof NewDeviceHoldError
        || (typeof e === 'object' && e !== null && (e as { code?: unknown }).code === 'NEW_DEVICE_HELD');
}

// ── Session state (never persisted) ─────────────────────────────────────────
/** conversation id → the DM peer's user id. Only DMs are ever registered. */
const dmPeers = new Map<string, string>();
/** peer → keys of the hold currently showing (what Dismiss answers). */
const heldNow = new Map<string, Set<string>>();
let onHoldListener: ((peerUserId: string) => void) | null = null;

/** Dashboard feeds this from its conversation list (type === 'dm' only). */
export function registerDm(conversationId: string, peerUserId: string | null | undefined): void {
    if (!conversationId) return;
    if (peerUserId) dmPeers.set(conversationId, peerUserId);
    else dmPeers.delete(conversationId);
}

/** Dashboard raises the contact's warning banner from this. Returns an unsubscribe. */
export function setHoldListener(cb: ((peerUserId: string) => void) | null): () => void {
    onHoldListener = cb;
    return () => { if (onHoldListener === cb) onHoldListener = null; };
}

function ackKey(me: string, peer: string): string { return `${ACK_PREFIX}${me}_${peer}`; }

function readAcks(me: string, peer: string): string[] {
    try {
        const raw = secureLocalStore.getItem(ackKey(me, peer));
        if (!raw) return [];
        const parsed = JSON.parse(raw);
        return Array.isArray(parsed) ? parsed.filter((p): p is string => typeof p === 'string') : [];
    } catch { return []; }
}

function devicePub(d: HoldableDevice): string | null {
    const p = d.identity_pub_b64 ?? d.identity_key_pub_b64;
    return typeof p === 'string' && p ? p : null;
}

/**
 * The keys of `peerUserId`'s listed devices that are unverified, unanswered,
 * and listed for a contact who HAS a verified key. Pure aside from reading the
 * (encrypted) pin store and the answer ledger.
 */
export function heldKeys(myUserId: string, peerUserId: string, devices: readonly HoldableDevice[]): string[] {
    const acks = new Set(readAcks(myUserId, peerUserId));
    const out: string[] = [];
    for (const d of devices) {
        if (d.user_id !== peerUserId) continue;
        const pub = devicePub(d);
        if (!pub || out.includes(pub)) continue;
        if (acks.has(pub)) continue;
        // true only when the contact has a verified key and `pub` is none of them
        if (isUnrecognizedForVerifiedContact(myUserId, peerUserId, pub)) out.push(pub);
    }
    return out;
}

/**
 * Call before encrypting a DM message or call key. No-op for anything that is
 * not a registered DM. Throws `NewDeviceHoldError` (and raises the banner)
 * when the send must be held.
 */
export function guardDmRecipients(
    myUserId: string,
    conversationId: string,
    devices: readonly HoldableDevice[] | null | undefined,
): void {
    const peer = dmPeers.get(conversationId);
    if (!peer || !myUserId || !Array.isArray(devices)) return;
    const held = heldKeys(myUserId, peer, devices);
    if (!held.length) { heldNow.delete(peer); return; }
    heldNow.set(peer, new Set(held));
    try { onHoldListener?.(peer); } catch { /* the hold itself must still happen */ }
    throw new NewDeviceHoldError(peer, held);
}

/**
 * "Dismiss this warning": answer exactly the keys that were held for this
 * contact. Persisted (encrypted), so a restart does not re-hold them; a new
 * key later is a new fact and holds again.
 */
export function dismissHeld(myUserId: string, peerUserId: string): void {
    const keys = heldNow.get(peerUserId);
    if (!myUserId || !peerUserId || !keys?.size) return;
    const acks = readAcks(myUserId, peerUserId);
    for (const k of keys) if (!acks.includes(k)) acks.push(k);
    while (acks.length > MAX_ACK_PER_CONTACT) acks.shift();
    try { secureLocalStore.setItem(ackKey(myUserId, peerUserId), JSON.stringify(acks)); } catch { /* fails toward re-holding */ }
    heldNow.delete(peerUserId);
}

/** Test seam / account-switch hygiene (session state only; answers stay on disk). */
export function _reset(): void {
    dmPeers.clear();
    heldNow.clear();
    onHoldListener = null;
}
