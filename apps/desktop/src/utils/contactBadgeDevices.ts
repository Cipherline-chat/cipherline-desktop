/**
 * The device list every contact trust badge is derived from: the pin store,
 * plus any device the directory currently publishes for the contact that the
 * pins have never recorded (counted as unverified). See `addUnpinnedPublished`
 * in contactTrust.ts and docs/ghost-device.md §2.4.
 *
 * One helper so the chat-header shield and the incoming-call badge cannot
 * disagree about which devices a contact has.
 */
import { activePins, getKnownDevices, reconcileWithPublished } from './keyVerification';
import { addUnpinnedPublished, pinsToTrustDevices, type DeviceTrust } from './contactTrust';
import { publishedDevicesFor } from './publishedDeviceSets';

export function contactTrustDevices(myUserId: string, theirUserId: string): DeviceTrust[] {
    const published = publishedDevicesFor(theirUserId);
    // Only devices the contact still HAS: a reinstalled or re-registered machine
    // leaves one dead pin per old device id, and counting them is how a contact
    // with 5 devices read "5 of 14 verified".
    const known = activePins(getKnownDevices(myUserId, theirUserId), published);
    return addUnpinnedPublished(
        pinsToTrustDevices(known),
        Object.values(known).map(r => r.pub),
        published,
    );
}

/**
 * Bring the pin store in line with the complete device sets the directory just
 * delivered (`publishedDeviceSets.observePublished` returns which users). The
 * caller must not call this before the account's secure store is readable: a
 * cold read looks empty and would reconcile nothing, but a write path must
 * never run against it.
 */
export function reconcileObservedPins(myUserId: string, userIds: readonly string[]): void {
    if (!myUserId) return;
    for (const uid of userIds) {
        if (!uid || uid === myUserId) continue;
        try { reconcileWithPublished(myUserId, uid, publishedDevicesFor(uid)); } catch { /* bookkeeping must never break a response */ }
    }
}
