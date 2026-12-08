/**
 * Receive-side enforcement of the conversation binding (`cv`) in a v:3 envelope.
 *
 * The sender seals the conversation id into the signed wrapper so the relay
 * cannot re-post the same ciphertext under a different conversation. Desktop
 * builds before this change (and some older phones) send no `cv`, so a missing
 * `cv` cannot be rejected outright yet. The staged rule:
 *
 *   - a PRESENT `cv` that differs from the conversation the envelope was
 *     delivered under  -> reject ('mismatch'), always;
 *   - a MISSING `cv` -> accept, unless this sender DEVICE has already sent a
 *     `cv`-bound envelope to us -> reject ('unbound_after_bound'). A device that
 *     once bound never legitimately goes back, so this closes the strip-the-cv
 *     downgrade for every device that has shown it can bind, while old senders
 *     keep working.
 *
 * The record is trust state: kept in secureLocalStore (AES-256-GCM at rest),
 * per account, never exported in a backup (services/backupRegistry.ts). A fresh
 * install therefore starts permissive and re-learns - the safe direction.
 *
 * Follow-up: once the client version floor passes this release, reject a missing
 * `cv` outright and drop this record.
 */

import { secureLocalStore } from './secureLocalStore';
import { conversationBindingMismatch } from './dmInbound';

export type ConversationBindingVerdict = 'ok' | 'mismatch' | 'unbound_after_bound';

const KEY_PREFIX = 'kv_cvbound_v1_';
/** Far above any account's real device population; beyond it the oldest is dropped. */
const MAX_ENTRIES = 5000;

const storeKey = (myUserId: string) => `${KEY_PREFIX}${myUserId}`;
const deviceKey = (senderUserId: string, senderDeviceId: string) => `${senderUserId}:${senderDeviceId}`;

function load(myUserId: string): Record<string, number> {
    try {
        const raw = secureLocalStore.getItem(storeKey(myUserId));
        if (!raw) return {};
        const parsed: unknown = JSON.parse(raw);
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
        const out: Record<string, number> = {};
        for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) if (typeof v === 'number') out[k] = v;
        return out;
    } catch { return {}; }
}

/** True when this sender device has ever sent us a `cv`-bound envelope. */
export function senderDeviceHasBound(myUserId: string, senderUserId: string, senderDeviceId: string): boolean {
    return deviceKey(senderUserId, senderDeviceId) in load(myUserId);
}

/**
 * Judge an envelope's binding. Only reads the record; write it AFTER the sender
 * has been bound to the conversation (`noteSenderDeviceBound`), so a forged
 * `su`/`sd` cannot pollute it.
 */
export function judgeConversationBinding(args: {
    myUserId: string;
    bound: string | null | undefined;
    deliveredConversationId: string | null | undefined;
    senderUserId: string | null | undefined;
    senderDeviceId: string | null | undefined;
}): ConversationBindingVerdict {
    if (conversationBindingMismatch(args.bound, args.deliveredConversationId)) return 'mismatch';
    const isBound = typeof args.bound === 'string' && args.bound.length > 0;
    if (isBound) return 'ok';
    if (args.senderUserId && args.senderDeviceId && senderDeviceHasBound(args.myUserId, args.senderUserId, args.senderDeviceId)) {
        return 'unbound_after_bound';
    }
    return 'ok';
}

/** Remember that this sender device sends `cv`-bound envelopes. Idempotent. */
export function noteSenderDeviceBound(myUserId: string, senderUserId: string, senderDeviceId: string): void {
    try {
        const rec = load(myUserId);
        const k = deviceKey(senderUserId, senderDeviceId);
        if (k in rec) return;
        rec[k] = Date.now();
        const keys = Object.keys(rec);
        if (keys.length > MAX_ENTRIES) {
            keys.sort((a, b) => rec[a] - rec[b]);
            for (const old of keys.slice(0, keys.length - MAX_ENTRIES)) delete rec[old];
        }
        secureLocalStore.setItem(storeKey(myUserId), JSON.stringify(rec));
    } catch { /* a failed write leaves the device unrecorded: permissive, never a false reject */ }
}
