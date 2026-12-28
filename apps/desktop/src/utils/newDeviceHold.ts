/**
 * C-01 — WARN when a VERIFIED contact has a device whose identity key you never
 * verified. Mirror of the phone's `new_device_hold.rs`.
 *
 * WARN ONLY. Owner rule 2026-11-30: "no verified contact thing should ever stop
 * you from sending messages". This used to HOLD the send (throw before
 * encrypting); a tester whose verified friend added a device could not DM them
 * from any of his devices. Now the banner is raised and the message goes out.
 *
 * ── The rule ────────────────────────────────────────────────────────────────
 * The recipient list the server hands back for a DM is server-authored. A
 * malicious server (or a compromised account) can add a device to a contact
 * you have Safety-Number-verified, and every later message is then wrapped to
 * the attacker's key as well, silently. So before encrypting for a DM we look
 * at every listed device of the peer: if the contact has at least one
 * VERIFIED key (the verified set = the verified records of the pin store in
 * `keyVerification.ts`, encrypted at rest and per account) and a listed device
 * presents a key that is NOT in that set, the contact's warning banner is
 * raised. The send is never held.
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
import { t } from '../i18n';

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
        super(t('A verified contact has a new device: not sent until you review it.'));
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
/** DM conversation id → the signed-in user, for the roster filter below. */
const dmSelves = new Map<string, string>();
/** peer → keys of the hold currently showing (what Dismiss answers). */
const heldNow = new Map<string, Set<string>>();
let onHoldListener: ((peerUserId: string) => void) | null = null;

/** Dashboard feeds this from its conversation list (type === 'dm' only). */
export function registerDm(conversationId: string, peerUserId: string | null | undefined, myUserId?: string | null): void {
    if (!conversationId) return;
    if (peerUserId) dmPeers.set(conversationId, peerUserId);
    else dmPeers.delete(conversationId);
    if (peerUserId && myUserId) dmSelves.set(conversationId, myUserId);
    else dmSelves.delete(conversationId);
}

/**
 * A DM has two accounts. The device list is server-authored and everything is
 * encrypted to ALL of it, so a row under any third user id (or none) is a
 * device that would read the DM with no warning. Drop it before any caller sees
 * the list, and raise the contact's banner. The send itself still goes out.
 */
export function filterDmRoster<T extends { user_id?: string }>(conversationId: string, devices: T[]): T[] {
    const peer = dmPeers.get(conversationId);
    const me = dmSelves.get(conversationId);
    if (!peer || !me) return devices;
    const kept = devices.filter(d => d?.user_id === peer || d?.user_id === me);
    if (kept.length === devices.length) return devices;
    console.warn(`[E2EE] ${devices.length - kept.length} device(s) that belong to neither side left out of a DM`);
    try { onHoldListener?.(peer); } catch { /* the banner is advisory */ }
    return kept;
}

const DM_ROSTER_URL = /\/conversations\/([^/?]+)\/devices(?:\?|$)/;

/**
 * One choke point for every `GET /conversations/:id/devices`: sends, call keys,
 * queued sends and any call site added later. Returns an eject function.
 */
export function installDmRosterFilter(http: {
    interceptors: { response: {
        /* eslint-disable-next-line @typescript-eslint/no-explicit-any -- structural, see deviceDirectory.InterceptorHost */
        use(onFulfilled: (res: any) => any): number;
        eject(id: number): void;
    } };
}): () => void {
    const id = http.interceptors.response.use((res: { config?: { url?: string }; data?: unknown }) => {
        const m = DM_ROSTER_URL.exec(res?.config?.url ?? '');
        if (m && Array.isArray(res.data)) res.data = filterDmRoster(decodeURIComponent(m[1]), res.data);
        return res;
    });
    return () => http.interceptors.response.eject(id);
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
 * Call before encrypting a DM message. No-op for anything that is not a
 * registered DM. Raises the contact's banner when a verified contact lists a
 * device you never verified. NEVER throws and never holds the send (owner rule
 * 2026-11-30); returns the unverified keys it warned about, for tests.
 */
export function guardDmRecipients(
    myUserId: string,
    conversationId: string,
    devices: readonly HoldableDevice[] | null | undefined,
): string[] {
    const peer = dmPeers.get(conversationId);
    if (!peer || !myUserId || !Array.isArray(devices)) return [];
    let held: string[];
    try { held = heldKeys(myUserId, peer, devices); } catch { return []; }
    if (!held.length) { heldNow.delete(peer); return []; }
    heldNow.set(peer, new Set(held));
    try { onHoldListener?.(peer); } catch { /* the banner is advisory */ }
    return held;
}

/**
 * The recipients of a CALL KEY (initial broadcast, solo mint, rotation, or the
 * answer to a late joiner's request): never an abort.
 *
 * `guardDmRecipients` throws, which is right for a message (the user can read
 * the banner and decide) and wrong for a call: nothing on the call path
 * catches the throw into anything but "call failed" (the caller had already
 * created the session), the mint/rotate/answer loops just retried it, and so a
 * contact you had verified once could not call you at all until you re-verified
 * every device, which is how a verified-once friend's call "did not work" on
 * 2026-11-28. Owner decision 2026-11-25 ("warn only, like the phones") already
 * says a call connects to a verified contact's unvouched device and says so.
 *
 * So a held device is SKIPPED, not fatal:
 *   • proactive sends (initial broadcast, mint, rotation) leave it out. A device
 *     the server merely LISTED never receives a call key it did not ask for, so
 *     a listening ghost still gets nothing;
 *   • the one device that explicitly asked (`allowDeviceId`: a `call_key_request`
 *     that passed `decideCallKeyTrust`, i.e. the directory publishes that key
 *     for that device) IS addressed, and the call panel warns about it.
 * The hold banner is still raised, and the skipped count (never an id) is logged.
 */
export function callKeyRecipients<T extends HoldableDevice>(
    myUserId: string,
    conversationId: string,
    devices: readonly T[] | null | undefined,
    opts: { allowDeviceId?: string | null } = {},
): { send: T[]; skipped: number } {
    if (!Array.isArray(devices)) return { send: [], skipped: 0 };
    const peer = dmPeers.get(conversationId);
    if (!peer || !myUserId) return { send: [...devices], skipped: 0 };
    const held = heldKeys(myUserId, peer, devices);
    if (!held.length) { heldNow.delete(peer); return { send: [...devices], skipped: 0 }; }
    heldNow.set(peer, new Set(held));
    try { onHoldListener?.(peer); } catch { /* the banner is advisory */ }
    const heldSet = new Set(held);
    const send = devices.filter(d => {
        if (d.user_id !== peer) return true;
        const pub = devicePub(d);
        if (!pub || !heldSet.has(pub)) return true;
        return !!opts.allowDeviceId && d.device_id === opts.allowDeviceId;
    });
    const skipped = devices.length - send.length;
    if (skipped) console.warn(`[CallKey] ${skipped} unverified device(s) of a verified contact left out of a call key broadcast`);
    return { send, skipped };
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
    dmSelves.clear();
    heldNow.clear();
    onHoldListener = null;
}
