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
