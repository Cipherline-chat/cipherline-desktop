import { estimateDeliveryMs, youngEpochWindowMs } from './channelKeyDistribution';

/**
 * C-07 guard (mirror of the phones' `key_fallback.rs`): what a RECOVERY
 * rotation may push, and to whom.
 *
 * A recovery mint runs when this device has been gated on a channel key for a
 * long time. The member/device list that follows it is server-authored, so:
 *
 *   - epochs: ONLY the epoch this device just minted. Never "every locally held
 *     epoch": older history keys are not ours to hand to whatever the server
 *     lists. Members who want them ask, and the key-serve path judges each
 *     requester.
 *   - recipients: ONLY devices pinned (TOFU / verified, `keyVerification.ts`)
 *     with exactly the identity key the server lists for them now. A device the
 *     server lists that we never pinned, or whose listed key differs from the
 *     pin, is skipped; it must ask for the key instead (slower first delivery,
 *     never a loss).
 */
export interface RecoveryRecipient {
    user_id: string;
    device_id: string;
    identity_pub_b64: string;
}

/** Recovery pushes only the epoch minted here. */
export function recoveryEpochs(mintedEpoch: number): number[] {
    return Number.isInteger(mintedEpoch) && mintedEpoch > 0 ? [mintedEpoch] : [];
}

/** Keep only devices pinned with exactly the key the server lists now. */
export function pinnedRecoveryRecipients<T extends RecoveryRecipient>(
    recipients: readonly T[] | null | undefined,
    pinnedPub: (userId: string, deviceId: string) => string | null,
): T[] {
    if (!Array.isArray(recipients)) return [];
    return recipients.filter(r => {
        if (!r?.user_id || !r.device_id || !r.identity_pub_b64) return false;
        let pinned: string | null = null;
        try { pinned = pinnedPub(r.user_id, r.device_id); } catch { return false; }
        return pinned === r.identity_pub_b64;
    });
}

/**
 * Whether a recovery mint may go ahead, decided BEFORE anything is minted or
 * registered. The delivery plan comes first.
 *
 * Why (2026-11-19, prod): a freshly linked device sat gated on 38 channels in
 * 6 servers for 10+ minutes, minted and REGISTERED a recovery epoch for each,
 * and only then looked for recipients. It had pinned nobody, so the pinned
 * list was empty and nothing was pushed. Each epoch was registered with its
 * only holder being that install. When the device was revoked, those epochs
 * became holes that every new device asks about forever (228 requests still
 * open ten days later).
 *
 * `recipients` is `GET .../recipient-devices` (it never lists the caller's own
 * device), or null when it could not be read.
 *  - unreadable list -> skip (we cannot know who would get the key);
 *  - nobody else listed -> mint (alone in the channel: nobody can be orphaned);
 *  - someone else listed, at least one pinned -> mint, and push to the pinned;
 *  - someone else listed, none pinned -> skip. The epoch would have exactly one
 *    holder, this install. The channel stays gated and keeps asking.
 */
export type RecoveryMintDecision<T> =
    | { mint: true; recipients: T[] }
    | { mint: false; why: 'recipients_unknown' | 'no_pinned_recipient' };

export function decideRecoveryMint<T extends RecoveryRecipient>(
    recipients: readonly T[] | null | undefined,
    pinnedPub: (userId: string, deviceId: string) => string | null,
): RecoveryMintDecision<T> {
    if (!Array.isArray(recipients)) return { mint: false, why: 'recipients_unknown' };
    if (recipients.length === 0) return { mint: true, recipients: [] };
    const pinned = pinnedRecoveryRecipients(recipients, pinnedPub);
    return pinned.length ? { mint: true, recipients: pinned } : { mint: false, why: 'no_pinned_recipient' };
}

/**
 * Whether a recovery mint must NOT happen because the channel still has a usable holder, decided
 * BEFORE the recipient preflight and the mint (2026-12-04/05: 27 recovery mints in 10 min on a
 * 578-member server, each reaching only its pinned devices, drove new asks from 56/min to 1,011/min;
 * the newest epoch was held by 10-25 online members the whole time).
 *
 * The server's `GET /servers/:sid/key-epochs` is what the client has. Its `undistributed` flag on
 * the NEWEST epoch is the server's own "no device was ever handed this" verdict, so:
 *  - list unreadable -> hold (cannot tell; the channel stays gated and keeps asking);
 *  - nothing registered -> mint is fine (nothing can be orphaned);
 *  - newest epoch flagged undistributed -> mint is fine (no holder exists);
 *  - newest epoch younger than a paced delivery to the whole server (x2, and at least the
 *    young-epoch window) -> hold: the minter's push is still reaching devices;
 *  - otherwise, another member of the server is online -> hold: the newest epoch was handed out and
 *    they can serve it (the ask this device already filed reaches them);
 *  - otherwise nobody else is online -> no usable holder -> mint is fine.
 */
export interface RecoveryEpochView { epoch: number; created_at: string; undistributed?: boolean }

export type RecoveryHold =
    | { hold: false }
    | { hold: true; why: 'epochs_unknown' | 'delivery_in_progress' | 'held_by_others' };

export function recoveryDeliveryWindowMs(deviceCount: number | null | undefined): number {
    return Math.max(youngEpochWindowMs(deviceCount), 2 * estimateDeliveryMs(deviceCount) + 60_000);
}

export function decideRecoveryHold(p: {
    epochs: readonly RecoveryEpochView[] | null | undefined;
    nowMs: number;
    othersOnline: boolean;
    deviceCount?: number | null;
}): RecoveryHold {
    if (!Array.isArray(p.epochs)) return { hold: true, why: 'epochs_unknown' };
    if (p.epochs.length === 0) return { hold: false };
    const newest = p.epochs.reduce((a, b) => (b.epoch > a.epoch ? b : a));
    if (newest.undistributed === true) return { hold: false };
    const createdAt = Date.parse(newest.created_at);
    if (Number.isFinite(createdAt) && p.nowMs - createdAt < recoveryDeliveryWindowMs(p.deviceCount)) {
        return { hold: true, why: 'delivery_in_progress' };
    }
    return p.othersOnline ? { hold: true, why: 'held_by_others' } : { hold: false };
}
