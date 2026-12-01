import { describe, it, expect, beforeEach, vi } from 'vitest';

// 2026-11-28: a friend's shield read "5 of 14 devices verified" for a contact the server lists 5
// devices for, and a call to a verified-once contact never got a key. Both trace to pins for
// devices the server no longer lists, plus the new-device hold throwing out of the call path.
const mem = new Map<string, string>();
vi.mock('./secureLocalStore', () => ({
    secureLocalStore: {
        getItem: (k: string) => mem.get(k) ?? null,
        setItem: (k: string, v: string) => { mem.set(k, v); },
        keysWithPrefix: (p: string) => [...mem.keys()].filter(k => k.startsWith(p)),
    },
}));

const kv = await import('./keyVerification');
const hold = await import('./newDeviceHold');
const pub = await import('./publishedDeviceSets');
const badge = await import('./contactBadgeDevices');
const trust = await import('./contactTrust');

const ME = 'me';
const PEER = 'peer';
const DM = 'conv-dm';
const dev = (device_id: string, p: string, user_id = PEER) => ({ device_id, user_id, identity_pub_b64: p, spk_pub_b64: 's' });
const listing = (rows: { device_id: string; identity_key_pub_b64: string }[]) =>
    pub.observePublished(rows, PEER, '/v1/keys/identity_keys?user_id=peer', ME);

beforeEach(() => {
    mem.clear();
    hold._reset();
    pub._reset();
    hold.registerDm(DM, PEER);
});

describe('pin store follows the server device list', () => {
    it('the reported case: 5 active + 9 stale pins reads 5 of 5, not 5 of 14', () => {
        const active = ['a1', 'a2', 'a3', 'a4', 'a5'];
        for (const id of active) kv.markVerified(ME, PEER, `K-${id}`, id);
        for (let i = 0; i < 9; i++) kv.recordFirstSeen(ME, PEER, `OLD-${i}`, `old${i}`);
        // Before the first listing the stale pins are all there is.
        expect(badge.contactTrustDevices(ME, PEER)).toHaveLength(14);

        const users = listing(active.map(id => ({ device_id: id, identity_key_pub_b64: `K-${id}` })));
        badge.reconcileObservedPins(ME, users);

        const devices = badge.contactTrustDevices(ME, PEER);
        expect(devices).toHaveLength(5);
        const t = trust.deriveContactTrust({ devices });
        expect(t.level).toBe('verified');
        expect(`${t.verifiedCount}/${t.deviceCount}`).toBe('5/5');
        expect(Object.keys(kv.getKnownDevices(ME, PEER)).sort()).toEqual(active); // unverified stale pins deleted
    });

    it('the badge is right even before the store is rewritten (read-side filter)', () => {
        kv.markVerified(ME, PEER, 'K1', 'd1');
        kv.recordFirstSeen(ME, PEER, 'OLD', 'old');
        listing([{ device_id: 'd1', identity_key_pub_b64: 'K1' }]);
        expect(badge.contactTrustDevices(ME, PEER).map(d => d.deviceId)).toEqual(['d1']);
    });

    it('a VERIFIED stale pin is kept (marked gone) so the new-device checks still see a verified key', () => {
        kv.markVerified(ME, PEER, 'OLDK', 'oldDev');
        const r = kv.reconcileWithPublished(ME, PEER, { n1: 'NEWK' });
        expect(r).toMatchObject({ removed: 0, retired: 1 });
        expect(kv.getKnownDevices(ME, PEER).oldDev.gone_at).toBeTypeOf('number');
        expect(kv.isUnrecognizedForVerifiedContact(ME, PEER, 'NEWK')).toBe(true);
        listing([{ device_id: 'n1', identity_key_pub_b64: 'NEWK' }]);
        // ...but it is not counted: one listed, unverified device.
        const t = trust.deriveContactTrust({ devices: badge.contactTrustDevices(ME, PEER) });
        expect(`${t.verifiedCount}/${t.deviceCount}`).toBe('0/1');
    });

    it('a device that comes back with the SAME key keeps its verification', () => {
        kv.markVerified(ME, PEER, 'K', 'd1');
        kv.reconcileWithPublished(ME, PEER, { other: 'X' });
        expect(kv.getKnownDevices(ME, PEER).d1.gone_at).toBeDefined();
        const r = kv.reconcileWithPublished(ME, PEER, { other: 'X', d1: 'K' });
        expect(r.revived).toBe(1);
        const rec = kv.getKnownDevices(ME, PEER).d1;
        expect(rec.verified).toBe(true);
        expect(rec.gone_at).toBeUndefined();
    });

    it('the same device id under a DIFFERENT key is a key change, not stale: untouched', () => {
        kv.markVerified(ME, PEER, 'K', 'd1');
        const r = kv.reconcileWithPublished(ME, PEER, { d1: 'K2' });
        expect(r).toEqual({ removed: 0, retired: 0, revived: 0 });
        expect(kv.isKeyChanged(ME, PEER, 'K2', 'd1')).toBe(true);
    });

    it('a pub-bucket pin whose key is still published is kept', () => {
        kv.recordFirstSeen(ME, PEER, 'K'); // no device id: pub-bucket record
        expect(kv.reconcileWithPublished(ME, PEER, { d1: 'K' }).removed).toBe(0);
        expect(kv.reconcileWithPublished(ME, PEER, { d2: 'Z' }).removed).toBe(1);
    });

    it('an empty or missing listing changes nothing, and reconciling never verifies anything', () => {
        kv.recordFirstSeen(ME, PEER, 'K', 'd1');
        expect(kv.reconcileWithPublished(ME, PEER, {})).toEqual({ removed: 0, retired: 0, revived: 0 });
        expect(kv.reconcileWithPublished(ME, PEER, null)).toEqual({ removed: 0, retired: 0, revived: 0 });
        kv.reconcileWithPublished(ME, PEER, { d1: 'K', d9: 'NEW' });
        expect(Object.keys(kv.getKnownDevices(ME, PEER))).toEqual(['d1']); // d9 is NOT pinned from a listing
        expect(kv.getKnownDevices(ME, PEER).d1.verified).toBe(false);
    });

    it('never reconciles the account itself', () => {
        kv.recordFirstSeen(ME, ME, 'K', 'mine');
        badge.reconcileObservedPins(ME, [ME]);
        expect(Object.keys(kv.getKnownDevices(ME, ME))).toEqual(['mine']);
    });
});

describe('a call is never aborted by the new-device hold', () => {
    const verifiedThenReinstalled = () => {
        kv.markVerified(ME, PEER, 'OLD', 'oldDev'); // friend verified the owner once; that device is gone
        return [dev('n1', 'NEW1'), dev('n2', 'NEW2'), dev('mine2', 'MY2', ME)];
    };

    it('neither the message path nor the call path ever throws (owner rule 2026-11-30: verification never blocks a send)', () => {
        const devices = verifiedThenReinstalled();
        expect(() => hold.guardDmRecipients(ME, DM, devices)).not.toThrow();
        expect(hold.guardDmRecipients(ME, DM, devices).length).toBeGreaterThan(0); // still warned about
        expect(() => hold.callKeyRecipients(ME, DM, devices)).not.toThrow();
    });

    it('proactive sends leave out the held devices, keep own siblings, and raise the banner', () => {
        const raised: string[] = [];
        hold.setHoldListener(p => raised.push(p));
        const { send, skipped } = hold.callKeyRecipients(ME, DM, verifiedThenReinstalled());
        expect(send.map(d => d.device_id)).toEqual(['mine2']);
        expect(skipped).toBe(2);
        expect(raised).toEqual([PEER]);
    });

    it('the one device that asked for the key is addressed', () => {
        const { send } = hold.callKeyRecipients(ME, DM, verifiedThenReinstalled(), { allowDeviceId: 'n2' });
        expect(send.map(d => d.device_id).sort()).toEqual(['mine2', 'n2']);
    });

    it('nothing is held for an unverified contact, a verified device, or a group', () => {
        kv.recordFirstSeen(ME, PEER, 'A', 'dA');
        expect(hold.callKeyRecipients(ME, DM, [dev('dA', 'A'), dev('dB', 'B')]).skipped).toBe(0);
        kv.markVerified(ME, PEER, 'B', 'dB');
        expect(hold.callKeyRecipients(ME, DM, [dev('dB', 'B')]).skipped).toBe(0);
        expect(hold.callKeyRecipients(ME, 'some-group', [dev('x', 'X')]).skipped).toBe(0);
    });

    it('Dismiss still releases the hold for calls too', () => {
        const devices = verifiedThenReinstalled();
        hold.callKeyRecipients(ME, DM, devices);
        hold.dismissHeld(ME, PEER);
        expect(hold.callKeyRecipients(ME, DM, devices).skipped).toBe(0);
    });
});
