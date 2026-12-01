/**
 * Own-device ledger: the decision table in docs/ghost-device.md §7.5, which is
 * normative for the mobile port. Every row below is one row of that table,
 * numbered to match, so a port can be checked line by line.
 *
 * Plus the storage rules the pure table cannot express: never baseline from a
 * cold store, never re-baseline over unreadable bytes, never create from a
 * partial listing.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';

const mem = new Map<string, string>();
let ready = true;
vi.mock('./secureLocalStore', () => ({
    secureLocalStore: {
        getItem: (k: string) => mem.get(k) ?? null,
        setItem: (k: string, v: string) => { mem.set(k, v); },
        isAccountReady: (uid: string) => ready && !!uid,
    },
}));

const L = await import('./ownDeviceLedger');
const { evaluateSelfSender } = await import('./selfSenderTrust');
const {
    applyObservation, assessOwnDeviceSet, applyConfirm, applyReject, applyReviewed,
    deriveAlerts, ownRowsFromDirectory, codeMayBeShown, MAX_OWN_DEVICES,
} = L;
type OwnLedger = import('./ownDeviceLedger').OwnLedger;

const S = { deviceId: 'self', pub: 'PS' };
const T0 = 1_000;
const row = (device_id: string, pub: string) => ({ device_id, pub });

function ledgerOf(entries: [string, string, string][]): OwnLedger {
    const devices: OwnLedger['devices'] = {};
    for (const [id, status, pub] of entries) {
        devices[id] = { pub, status: status as never, first_seen: T0, ...(status === 'baseline' ? { reviewed: false } : {}) };
    }
    return { v: 1, created_at: T0, devices };
}

beforeEach(() => { mem.clear(); ready = true; L._resetSession(); });

describe('§7.5 decision table', () => {
    it('#1 no ledger + complete listing → baseline, self confirmed, verdict ok', () => {
        const next = applyObservation(null, S, [row('self', 'PS'), row('b', 'PB')], true, T0)!;
        expect(next.devices.self).toMatchObject({ status: 'confirmed', pub: 'PS' });
        expect(next.devices.b).toMatchObject({ status: 'baseline', pub: 'PB', reviewed: false });
        expect(assessOwnDeviceSet(next, [row('self', 'PS'), row('b', 'PB')], S).kind).toBe('ok');
    });

    it('#2 no ledger + PARTIAL listing → no ledger is created; every non-self row is unconfirmed', () => {
        expect(applyObservation(null, S, [row('b', 'PB')], false, T0)).toBeNull();
        const v = assessOwnDeviceSet(null, [row('self', 'PS'), row('b', 'PB')], S);
        expect(v.kind).toBe('unconfirmed');
        // Positive control for the partial rule: the SAME rows, complete, do create one.
        expect(applyObservation(null, S, [row('b', 'PB')], true, T0)).not.toBeNull();
    });

    it('#3 THE GHOST: a device appearing after the baseline is pending and withholds the code', () => {
        const base = ledgerOf([['self', 'confirmed', 'PS'], ['b', 'baseline', 'PB']]);
        const rows = [row('self', 'PS'), row('b', 'PB'), row('g', 'PG')];
        const next = applyObservation(base, S, rows, true, T0 + 1)!;
        expect(next.devices.g).toMatchObject({ status: 'pending', pub: 'PG' });
        const v = assessOwnDeviceSet(next, rows, S);
        expect(v.kind).toBe('unconfirmed');
        if (v.kind === 'unconfirmed') expect(v.unconfirmed.map(d => d.device_id)).toEqual(['g']);
        expect(codeMayBeShown(v)).toBe(false);
        // Control: without the ghost row the same ledger is fine.
        expect(assessOwnDeviceSet(next, [row('self', 'PS'), row('b', 'PB')], S).kind).toBe('ok');
    });

    it('#4 the legitimate new device: one confirmation and the code is available again', () => {
        const base = ledgerOf([['self', 'confirmed', 'PS'], ['b', 'baseline', 'PB']]);
        const rows = [row('self', 'PS'), row('b', 'PB'), row('g', 'PG')];
        const seen = applyObservation(base, S, rows, true, T0 + 1)!;
        const confirmed = applyConfirm(seen, 'g', 'PG', T0 + 2);
        expect(confirmed.devices.g).toMatchObject({ status: 'confirmed', pub: 'PG', first_seen: T0 + 1 });
        expect(assessOwnDeviceSet(confirmed, rows, S).kind).toBe('ok');
    });

    it('#5 a known own device presenting a different key: pin kept, verdict own_key_changed', () => {
        const base = ledgerOf([['self', 'confirmed', 'PS'], ['b', 'baseline', 'PB']]);
        const rows = [row('self', 'PS'), row('b', 'PX')];
        const next = applyObservation(base, S, rows, true, T0 + 1)!;
        expect(next.devices.b.pub).toBe('PB');
        const v = assessOwnDeviceSet(next, rows, S);
        expect(v.kind).toBe('own_key_changed');
        if (v.kind === 'own_key_changed') expect(v.changed.map(d => d.device_id)).toEqual(['b']);
    });

    it('#6 this device listed with a key it does not hold → self_key_mismatch (the substitution variant)', () => {
        const base = ledgerOf([['self', 'confirmed', 'PS']]);
        const rows = [row('self', 'PX')];
        const next = applyObservation(base, S, rows, true, T0 + 1)!;
        expect(next.devices.self.pub).toBe('PS');
        expect(assessOwnDeviceSet(next, rows, S).kind).toBe('self_key_mismatch');
    });

    it('#7 this device missing from the listing → self_missing (code withheld)', () => {
        const base = ledgerOf([['self', 'confirmed', 'PS'], ['b', 'baseline', 'PB']]);
        const v = assessOwnDeviceSet(applyObservation(base, S, [row('b', 'PB')], true, T0 + 1), [row('b', 'PB')], S);
        expect(v.kind).toBe('self_missing');
        expect(codeMayBeShown(v)).toBe(false);
    });

    it('#8 a device dropping out of a complete listing is marked gone, not deleted', () => {
        const base = ledgerOf([['self', 'confirmed', 'PS'], ['b', 'baseline', 'PB']]);
        const next = applyObservation(base, S, [row('self', 'PS')], true, T0 + 5)!;
        expect(next.devices.b).toMatchObject({ gone_at: T0 + 5, pub: 'PB' });
        expect(assessOwnDeviceSet(next, [row('self', 'PS')], S).kind).toBe('ok');
        // Reappears: gone mark cleared, status untouched.
        const back = applyObservation(next, S, [row('self', 'PS'), row('b', 'PB')], true, T0 + 6)!;
        expect(back.devices.b.gone_at).toBeUndefined();
        expect(back.devices.b.status).toBe('baseline');
    });

    it('#9 a PARTIAL listing (own rows in /conversations/:id/devices) still records a ghost', () => {
        const base = ledgerOf([['self', 'confirmed', 'PS'], ['b', 'baseline', 'PB']]);
        const next = applyObservation(base, S, [row('b', 'PB'), row('g', 'PG')], false, T0 + 1)!;
        expect(next.devices.g).toMatchObject({ status: 'pending' });
        // Partial never marks anything gone.
        expect(next.devices.b.gone_at).toBeUndefined();
    });

    it('#10 rejected stays unconfirmed while it is still listed', () => {
        const base = ledgerOf([['self', 'confirmed', 'PS'], ['b', 'baseline', 'PB'], ['g', 'pending', 'PG']]);
        const rejected = applyReject(base, 'g', 'PG', T0 + 1);
        expect(rejected.devices.g.status).toBe('rejected');
        const v = assessOwnDeviceSet(rejected, [row('self', 'PS'), row('b', 'PB'), row('g', 'PG')], S);
        expect(v.kind).toBe('unconfirmed');
    });
});

describe('priority and edge rules', () => {
    it('self_key_mismatch outranks everything else', () => {
        const base = ledgerOf([['self', 'confirmed', 'PS'], ['b', 'baseline', 'PB']]);
        const v = assessOwnDeviceSet(base, [row('self', 'PX'), row('b', 'PBX'), row('g', 'PG')], S);
        expect(v.kind).toBe('self_key_mismatch');
    });

    it('a listing never re-pins this device, and the self record follows the LOCAL key', () => {
        const base = ledgerOf([['self', 'confirmed', 'OLD']]);
        const next = applyObservation(base, { deviceId: 'self', pub: 'NEW' }, [row('self', 'SERVER')], true, T0)!;
        expect(next.devices.self.pub).toBe('NEW');
    });

    it('duplicate and malformed rows are ignored rather than trusted', () => {
        const next = applyObservation(null, S, [
            row('self', 'PS'), row('b', 'PB'), row('b', 'PB2'),
            { device_id: '', pub: 'x' }, { device_id: 'c', pub: '' },
            null as unknown as { device_id: string; pub: string },
        ], true, T0)!;
        expect(Object.keys(next.devices).sort()).toEqual(['b', 'self']);
        expect(next.devices.b.pub).toBe('PB');
    });

    it(`the store is capped at ${MAX_OWN_DEVICES} records, and an uncapped extra still withholds the code`, () => {
        const many = Array.from({ length: MAX_OWN_DEVICES + 10 }, (_, i) => row(`d${i}`, `P${i}`));
        const base = ledgerOf([['self', 'confirmed', 'PS']]);
        const next = applyObservation(base, S, many, true, T0)!;
        expect(Object.keys(next.devices).length).toBeLessThanOrEqual(MAX_OWN_DEVICES + 1);
        const v = assessOwnDeviceSet(next, [row('self', 'PS'), ...many], S);
        expect(v.kind).toBe('unconfirmed');
    });

    it('applyReviewed marks only baseline records', () => {
        const base = ledgerOf([['self', 'confirmed', 'PS'], ['b', 'baseline', 'PB'], ['g', 'pending', 'PG']]);
        const r = applyReviewed(base);
        expect(r.devices.b.reviewed).toBe(true);
        expect(r.devices.g.reviewed).toBeUndefined();
    });
});

/**
 * Capacity: a full ledger makes room by dropping records that are GONE, and
 * only those. The bug this block pins: entries were never removed, so an
 * install whose account had churned through MAX_OWN_DEVICES devices could never
 * record a NEW own device again. `evaluateSelfSender` then called that device
 * `unattributed`, its self-fan-out was settled as `unverified_own_device`, and
 * no banner ever appeared because the device never reached the ledger as
 * `pending`.
 */
describe('capacity: a full ledger evicts gone records', () => {
    /** Ledger holding exactly MAX_OWN_DEVICES records: self + (MAX-1) others.
     *  `gone` maps an id to its gone_at; `status` overrides a record's status. */
    function fullLedger(opts: {
        gone?: Record<string, number>;
        status?: Record<string, OwnLedger['devices'][string]['status']>;
        selfGoneAt?: number;
    } = {}): { ledger: OwnLedger; ids: string[] } {
        const ids = Array.from({ length: MAX_OWN_DEVICES - 1 }, (_, i) => `d${i}`);
        const devices: OwnLedger['devices'] = {
            self: { pub: 'PS', status: 'confirmed', first_seen: T0, ...(opts.selfGoneAt !== undefined ? { gone_at: opts.selfGoneAt } : {}) },
        };
        for (const id of ids) {
            const status = opts.status?.[id] ?? 'baseline';
            devices[id] = {
                pub: `P-${id}`, status, first_seen: T0,
                ...(status === 'baseline' ? { reviewed: true } : {}),
                ...(opts.gone?.[id] !== undefined ? { gone_at: opts.gone[id] } : {}),
            };
        }
        return { ledger: { v: 1, created_at: T0, devices }, ids };
    }
    /** A complete listing of every record that is NOT gone, plus `extra` rows. */
    const listingOf = (l: OwnLedger, extra: { device_id: string; pub: string }[] = []) => [
        ...Object.entries(l.devices).filter(([, r]) => r.gone_at === undefined).map(([id, r]) => row(id, r.pub)),
        ...extra,
    ];

    it('accepts a new device as pending and evicts the OLDEST gone record', () => {
        const { ledger } = fullLedger({ gone: { d10: 300, d20: 100, d30: 200 } });
        expect(Object.keys(ledger.devices)).toHaveLength(MAX_OWN_DEVICES);

        const next = applyObservation(ledger, S, listingOf(ledger, [row('fresh', 'PF')]), true, T0 + 1_000)!;

        expect(next.devices.fresh).toMatchObject({ status: 'pending', pub: 'PF', first_seen: T0 + 1_000 });
        expect(next.devices.d20).toBeUndefined();                       // gone_at 100: the oldest
        expect(next.devices.d30).toMatchObject({ gone_at: 200 });       // the other gone records stay
        expect(next.devices.d10).toMatchObject({ gone_at: 300 });
        expect(Object.keys(next.devices)).toHaveLength(MAX_OWN_DEVICES);
        // The user is told: the new device is an alarm, and the code is withheld.
        expect(assessOwnDeviceSet(next, [row('self', 'PS'), ...listingOf(ledger), row('fresh', 'PF')], S).kind).toBe('unconfirmed');
        expect(deriveAlerts(next, S, [row('fresh', 'PF')]).alerts.map(a => a.device_id)).toEqual(['fresh']);
    });

    it('evicts only as many as it needs, and never a record that is not gone', () => {
        const { ledger, ids } = fullLedger({ gone: { d1: 10, d2: 20, d3: 30 } });
        const live = ids.filter(id => !['d1', 'd2', 'd3'].includes(id));
        const next = applyObservation(
            ledger, S, listingOf(ledger, [row('n1', 'P1'), row('n2', 'P2')]), true, T0 + 1_000,
        )!;
        expect(next.devices.n1?.status).toBe('pending');
        expect(next.devices.n2?.status).toBe('pending');
        expect(Object.keys(next.devices).filter(id => ['d1', 'd2', 'd3'].includes(id))).toEqual(['d3']);
        for (const id of live) expect(next.devices[id], id).toMatchObject({ status: 'baseline', reviewed: true });
        expect(next.devices.self).toMatchObject({ status: 'confirmed', pub: 'PS' });
    });

    it('a device that drops out of the SAME complete listing that adds the new one is evictable', () => {
        // Nothing is gone yet: the replaced phone leaves the listing in the very
        // pass that introduces its replacement.
        const { ledger } = fullLedger();
        const rows = listingOf(ledger, [row('fresh', 'PF')]).filter(r => r.device_id !== 'd5');
        const next = applyObservation(ledger, S, rows, true, T0 + 1_000)!;
        expect(next.devices.fresh).toMatchObject({ status: 'pending' });
        expect(next.devices.d5).toBeUndefined();
        expect(Object.keys(next.devices)).toHaveLength(MAX_OWN_DEVICES);
    });

    it('a full ledger with NOTHING gone still refuses the new device, leaves the ledger alone, and reports it', () => {
        const { ledger } = fullLedger();
        const rows = listingOf(ledger, [row('fresh', 'PF')]);
        const out = L.applyObservationDetailed(ledger, S, rows, true, T0 + 1_000);
        // Today's fail-closed behaviour is kept...
        expect(out.ledger!.devices.fresh).toBeUndefined();
        expect(Object.keys(out.ledger!.devices)).toHaveLength(MAX_OWN_DEVICES);
        expect(assessOwnDeviceSet(out.ledger, [row('self', 'PS'), ...rows], S).kind).toBe('unconfirmed');
        // ...but it is no longer silent.
        expect(out.refusedAtCap).toEqual(['fresh']);
        expect(out.evicted).toEqual([]);
    });

    it('a record that is not gone is never evicted, even the oldest, whatever its status and whatever kind of listing', () => {
        // One gone record makes room; the OLDEST non-gone record (by first_seen) must
        // survive it. Fails against an eviction that goes by age or by status instead
        // of by the gone mark. The PARTIAL case matters: there the listing does not name
        // the live records, so only the gone filter (not "is it listed?") protects them.
        for (const complete of [true, false]) {
            for (const status of ['baseline', 'confirmed', 'pending', 'rejected'] as const) {
                const { ledger } = fullLedger({ status: { d0: status }, gone: { d50: 900 } });
                ledger.devices.d0.first_seen = 1; // the very oldest record in the ledger
                const rows = complete ? listingOf(ledger, [row('fresh', 'PF')]) : [row('fresh', 'PF')];
                const next = applyObservation(ledger, S, rows, complete, T0 + 1_000)!;
                const tag = `${status}/${complete ? 'complete' : 'partial'}`;
                expect(next.devices.fresh?.status, tag).toBe('pending');
                expect(next.devices.d50, tag).toBeUndefined();
                expect(next.devices.d0?.status, tag).toBe(status);
                expect(next.devices.d0.first_seen, tag).toBe(1);
                expect(Object.keys(next.devices), tag).toHaveLength(MAX_OWN_DEVICES);
            }
        }
    });

    it('THIS device\'s record is never evicted, even with a (stale) gone mark and the oldest gone_at', () => {
        const { ledger } = fullLedger({ selfGoneAt: 1, gone: { d7: 500 } });
        const next = applyObservation(ledger, S, listingOf(ledger, [row('fresh', 'PF')]), true, T0 + 1_000)!;
        expect(next.devices.fresh).toMatchObject({ status: 'pending' });
        expect(next.devices.d7).toBeUndefined();                         // the only OTHER gone record
        expect(next.devices.self).toMatchObject({ status: 'confirmed', pub: 'PS' });
        expect(next.devices.self.gone_at).toBeUndefined();
    });

    it('when THIS device is the only gone-marked record, nothing is evictable: refuse and report', () => {
        const { ledger } = fullLedger({ selfGoneAt: 1 });
        const out = L.applyObservationDetailed(ledger, S, listingOf(ledger, [row('fresh', 'PF')]), true, T0 + 1_000);
        expect(out.ledger!.devices.fresh).toBeUndefined();
        expect(out.ledger!.devices.self).toMatchObject({ status: 'confirmed', pub: 'PS' });
        expect(out.refusedAtCap).toEqual(['fresh']);
        expect(out.evicted).toEqual([]);
    });

    it('an evicted device that reappears comes back PENDING, never with its old standing', () => {
        for (const old of ['baseline', 'confirmed'] as const) {
            const { ledger } = fullLedger({ gone: { d1: 100, d2: 200 }, status: { d1: old } });
            // 1. a new device evicts d1 (the oldest gone).
            const a = applyObservation(ledger, S, listingOf(ledger, [row('fresh', 'PF')]), true, T0 + 1_000)!;
            expect(a.devices.d1).toBeUndefined();
            // 2. d1 is listed again. The ledger is full again, so it evicts d2 to make room.
            const b = applyObservation(a, S, listingOf(a, [row('d1', 'P-d1')]), true, T0 + 2_000)!;
            expect(b.devices.d1, old).toMatchObject({ status: 'pending', first_seen: T0 + 2_000 });
            expect(b.devices.d1.reviewed).toBeUndefined();
            expect(b.devices.d2).toBeUndefined();
            // The old vouch did not survive eviction: the code is withheld and the alarm is up.
            const listed = [row('self', 'PS'), ...listingOf(b)];
            expect(assessOwnDeviceSet(b, listed, S).kind).toBe('unconfirmed');
            expect(deriveAlerts(b, S, listed).alerts.map(x => x.device_id)).toContain('d1');
            // Self-fan-out from it is judged `pending` (alarm up), not trusted as `ok`.
            expect(evaluateSelfSender({
                senderPub: 'P-d1', senderDeviceId: 'd1', self: S, ledger: b, directory: 'unknown',
            }).verdict).toBe('unrecognized_verified');
        }
    });

    it('an evicted device returning with a DIFFERENT key is pending under that key (its old pin is gone, and it is still an alarm)', () => {
        const { ledger } = fullLedger({ gone: { d1: 100, d2: 200 } });
        const a = applyObservation(ledger, S, listingOf(ledger, [row('fresh', 'PF')]), true, T0 + 1_000)!;
        const b = applyObservation(a, S, listingOf(a, [row('d1', 'P-OTHER')]), true, T0 + 2_000)!;
        expect(b.devices.d1).toMatchObject({ status: 'pending', pub: 'P-OTHER' });
        expect(assessOwnDeviceSet(b, [row('self', 'PS'), ...listingOf(b)], S).kind).toBe('unconfirmed');
    });

    it('a REJECTED record that is still listed is never evicted, whatever its row order or a stale gone mark', () => {
        // `r` was rejected, dropped out of a complete listing (gone_at set), and is now
        // listed again. Its stale gone mark must be cleared BEFORE any eviction is
        // decided, or a new device that sorts ahead of it in the listing would evict
        // it and then re-add it as `pending`, silently downgrading a rejection.
        for (const newDeviceFirst of [true, false]) {
            const { ledger } = fullLedger({ gone: { d3: 100 }, status: { d3: 'rejected' } });
            const base = listingOf(ledger).filter(r => r.device_id !== 'd3');
            const rows = newDeviceFirst
                ? [row('fresh', 'PF'), row('d3', 'P-d3'), ...base]
                : [...base, row('d3', 'P-d3'), row('fresh', 'PF')];
            const out = L.applyObservationDetailed(ledger, S, rows, true, T0 + 1_000);
            const next = out.ledger!;
            expect(next.devices.d3, `newDeviceFirst=${newDeviceFirst}`).toMatchObject({ status: 'rejected', pub: 'P-d3' });
            expect(next.devices.d3.gone_at).toBeUndefined();
            // Nothing else was gone, so the new device is refused (and reported).
            expect(next.devices.fresh).toBeUndefined();
            expect(out.refusedAtCap).toEqual(['fresh']);
            expect(out.evicted).toEqual([]);
            expect(deriveAlerts(next, S, rows).alerts.map(a => [a.device_id, a.kind])).toEqual([['d3', 'rejected_still_listed']]);
            expect(evaluateSelfSender({
                senderPub: 'P-d3', senderDeviceId: 'd3', self: S, ledger: next, directory: 'unknown',
            }).verdict).toBe('unattributed');
        }
    });

    it('a gone REJECTED record is evicted only after every other gone record', () => {
        // Rejected is the user's explicit "not mine": if it must go, it goes last,
        // because it comes back as merely `pending` (content no longer refused).
        const { ledger } = fullLedger({ gone: { d1: 10, d2: 20 }, status: { d1: 'rejected' } });
        const a = applyObservation(ledger, S, listingOf(ledger, [row('n1', 'P1')]), true, T0 + 1_000)!;
        expect(a.devices.d2).toBeUndefined();               // newer gone_at, but not rejected: goes first
        expect(a.devices.d1).toMatchObject({ status: 'rejected', gone_at: 10 });
        const b = applyObservation(a, S, listingOf(a, [row('n2', 'P2')]), true, T0 + 2_000)!;
        expect(b.devices.d1).toBeUndefined();               // now it is the only gone record left
        expect(b.devices.n2).toMatchObject({ status: 'pending' });
    });

    it('a PARTIAL listing can also use room freed by earlier gone records', () => {
        const { ledger } = fullLedger({ gone: { d4: 50 } });
        const next = applyObservation(ledger, S, [row('fresh', 'PF')], false, T0 + 1_000)!;
        expect(next.devices.fresh).toMatchObject({ status: 'pending' });
        expect(next.devices.d4).toBeUndefined();
        // A partial listing still never marks anything gone.
        expect(Object.values(next.devices).filter(r => r.gone_at !== undefined)).toHaveLength(0);
    });

    it('a ledger with room is unaffected: nothing is evicted, gone records are kept', () => {
        const base = ledgerOf([['self', 'confirmed', 'PS'], ['b', 'baseline', 'PB']]);
        const dropped = applyObservation(base, S, [row('self', 'PS')], true, T0 + 1)!;
        const out = L.applyObservationDetailed(dropped, S, [row('self', 'PS'), row('g', 'PG')], true, T0 + 2);
        expect(out.ledger!.devices.b).toMatchObject({ gone_at: T0 + 1 });   // kept (#8), not evicted
        expect(out.ledger!.devices.g?.status).toBe('pending');
        expect(out.evicted).toEqual([]);
        expect(out.refusedAtCap).toEqual([]);
    });

    it('churn: an install that has seen 3x the cap of devices still records every new one', () => {
        // The real-world trigger. One device alive at a time; each replaces the last.
        let ledger: OwnLedger | null = applyObservation(null, S, [row('self', 'PS'), row('d-0', 'P-0')], true, T0)!;
        for (let i = 1; i <= MAX_OWN_DEVICES * 3; i++) {
            const rows = [row('self', 'PS'), row(`d-${i}`, `P-${i}`)];
            ledger = applyObservation(ledger, S, rows, true, T0 + i)!;
            expect(ledger.devices[`d-${i}`], `device #${i}`).toMatchObject({ status: 'pending', pub: `P-${i}` });
            expect(Object.keys(ledger.devices).length).toBeLessThanOrEqual(MAX_OWN_DEVICES);
            expect(ledger.devices.self).toMatchObject({ status: 'confirmed', pub: 'PS' });
            // ...and the newest is judged pending, so its self-fan-out is not refused as unattributed.
            expect(evaluateSelfSender({
                senderPub: `P-${i}`, senderDeviceId: `d-${i}`, self: S, ledger, directory: 'unknown',
            }).verdict).toBe('unrecognized_verified');
        }
    });

    it('after eviction the user can confirm the new device and the code comes back', () => {
        const { ledger } = fullLedger({ gone: { d9: 5 } });
        const rows = [row('self', 'PS'), ...listingOf(ledger), row('fresh', 'PF')];
        const next = applyObservation(ledger, S, rows, true, T0 + 1_000)!;
        expect(next.devices.fresh?.status).toBe('pending');   // recorded by eviction, not just confirmable
        expect(codeMayBeShown(assessOwnDeviceSet(next, rows, S))).toBe(false);
        const confirmed = applyConfirm(next, 'fresh', 'PF', T0 + 2_000);
        expect(assessOwnDeviceSet(confirmed, rows, S).kind).toBe('ok');
    });
});

describe('capacity diagnostics (through the store)', () => {
    const ME = 'me-user';
    const seed = (gone: Record<string, number> = {}) => {
        const devices: OwnLedger['devices'] = { self: { pub: 'PS', status: 'confirmed', first_seen: T0 } };
        for (let i = 0; i < MAX_OWN_DEVICES - 1; i++) {
            devices[`d${i}`] = { pub: `P${i}`, status: 'baseline', first_seen: T0, reviewed: true, ...(gone[`d${i}`] !== undefined ? { gone_at: gone[`d${i}`] } : {}) };
        }
        mem.set(L.ledgerKey(ME), JSON.stringify({ v: 1, created_at: T0, devices } satisfies OwnLedger));
        return devices;
    };
    const liveRows = (devices: OwnLedger['devices']) =>
        Object.entries(devices).filter(([, r]) => r.gone_at === undefined).map(([id, r]) => row(id, r.pub));

    it('persists the eviction, counts it, and keeps the new device pending on disk', () => {
        const devices = seed({ d2: 10, d3: 20 });
        expect(L.getOwnLedgerCapDiagnostics(ME)).toEqual({ evictedGone: 0, refusedAtCap: 0 });
        expect(L.observeOwnDevices(ME, S, [...liveRows(devices), row('fresh', 'PF')], true, T0 + 1)).toBe(true);
        const stored = L.loadOwnLedger(ME)!;
        expect(stored.devices.fresh.status).toBe('pending');
        expect(stored.devices.d2).toBeUndefined();
        expect(stored.devices.d3).toMatchObject({ gone_at: 20 });
        expect(L.getOwnLedgerCapDiagnostics(ME)).toEqual({ evictedGone: 1, refusedAtCap: 0 });
    });

    it('a refusal at the cap is counted once per device, not once per observation', () => {
        const devices = seed();
        const rows = [...liveRows(devices), row('fresh', 'PF')];
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
        try {
            for (let i = 0; i < 5; i++) L.observeOwnDevices(ME, S, rows, true, T0 + 1 + i);
            expect(L.loadOwnLedger(ME)!.devices.fresh).toBeUndefined();
            expect(L.getOwnLedgerCapDiagnostics(ME)).toEqual({ evictedGone: 0, refusedAtCap: 1 });
            expect(warn).toHaveBeenCalledTimes(1);
            // The warning carries counts only: no device id leaves the ledger into a log.
            expect(String(warn.mock.calls[0].join(' '))).not.toContain('fresh');
            // A second distinct device is a second refusal.
            L.observeOwnDevices(ME, S, [...rows, row('fresh2', 'PF2')], true, T0 + 10);
            expect(L.getOwnLedgerCapDiagnostics(ME).refusedAtCap).toBe(2);
        } finally { warn.mockRestore(); }
    });

    it('diagnostics are per account and cleared by _resetSession', () => {
        const devices = seed({ d2: 10 });
        L.observeOwnDevices(ME, S, [...liveRows(devices), row('fresh', 'PF')], true, T0 + 1);
        expect(L.getOwnLedgerCapDiagnostics(ME).evictedGone).toBe(1);
        expect(L.getOwnLedgerCapDiagnostics('someone-else')).toEqual({ evictedGone: 0, refusedAtCap: 0 });
        L._resetSession();
        expect(L.getOwnLedgerCapDiagnostics(ME)).toEqual({ evictedGone: 0, refusedAtCap: 0 });
    });

    it('baseline creation beyond the cap reports the rows it could not record', () => {
        const many = Array.from({ length: MAX_OWN_DEVICES + 3 }, (_, i) => row(`d${i}`, `P${i}`));
        const out = L.applyObservationDetailed(null, S, [row('self', 'PS'), ...many], true, T0);
        expect(out.refusedAtCap).toHaveLength(3);   // 64 of the 67 non-self rows fit; self takes the +1 slot after
        expect(out.evicted).toEqual([]);
    });
});

describe('deriveAlerts (the Dashboard banner)', () => {
    it('reports new, key-changed and still-listed rejected devices; baseline only as a review', () => {
        const ledger = ledgerOf([
            ['self', 'confirmed', 'PS'], ['b', 'baseline', 'PB'], ['k', 'confirmed', 'PK'],
            ['g', 'pending', 'PG'], ['r', 'rejected', 'PR'],
        ]);
        const out = deriveAlerts(ledger, S, [row('self', 'PS'), row('b', 'PB'), row('k', 'PK2'), row('g', 'PG'), row('r', 'PR')]);
        expect(out.alerts.map(a => `${a.device_id}:${a.kind}`).sort()).toEqual(['g:new', 'k:key_changed', 'r:rejected_still_listed']);
        expect(out.unreviewedBaseline).toEqual(['b']);
        expect(out.selfKeyMismatch).toBe(false);
    });

    it('flags a self key mismatch', () => {
        const out = deriveAlerts(ledgerOf([['self', 'confirmed', 'PS']]), S, [row('self', 'PX')]);
        expect(out.selfKeyMismatch).toBe(true);
    });

    it('no ledger → nothing to say (the boot fetch has not run yet)', () => {
        expect(deriveAlerts(null, S, [row('g', 'PG')])).toEqual({ alerts: [], selfKeyMismatch: false, unreviewedBaseline: [] });
    });
});

describe('ownRowsFromDirectory', () => {
    const ME = 'me';
    it('identity_keys for me is complete', () => {
        const r = ownRowsFromDirectory([{ device_id: 'a', identity_key_pub_b64: 'PA' }], ME, '/v1/keys/identity_keys?user_id=me', ME);
        expect(r).toEqual({ rows: [{ device_id: 'a', pub: 'PA' }], complete: true });
    });
    it('identity_keys for someone else says nothing about me', () => {
        expect(ownRowsFromDirectory([{ device_id: 'a', identity_key_pub_b64: 'PA' }], 'bob', '/v1/keys/identity_keys?user_id=bob', ME)).toBeNull();
    });
    it('conversation devices: only my rows, partial', () => {
        const r = ownRowsFromDirectory([
            { user_id: ME, device_id: 'a', identity_pub_b64: 'PA' },
            { user_id: 'bob', device_id: 'b', identity_pub_b64: 'PB' },
        ], null, '/v1/conversations/c1/devices?claim_otp=1', ME);
        expect(r).toEqual({ rows: [{ device_id: 'a', pub: 'PA' }], complete: false });
    });
    it('other directory URLs are ignored', () => {
        expect(ownRowsFromDirectory([{ user_id: ME, device_id: 'a', identity_pub_b64: 'PA' }], null, '/v1/servers/s/members/me/devices', ME)).toBeNull();
    });
});

describe('storage rules', () => {
    const ME = 'me-user';

    it('a cold (not-ready) store is never baselined', () => {
        ready = false;
        expect(L.observeOwnDevices(ME, S, [row('self', 'PS'), row('g', 'PG')], true)).toBe(false);
        expect(mem.size).toBe(0);
        expect(L.loadOwnLedger(ME)).toBeUndefined();
        // Control: once ready, the same call creates it.
        ready = true;
        expect(L.observeOwnDevices(ME, S, [row('self', 'PS'), row('g', 'PG')], true)).toBe(true);
        expect(L.loadOwnLedger(ME)?.devices.g.status).toBe('baseline');
    });

    it('unreadable bytes on disk are not overwritten by a fresh baseline', () => {
        mem.set(L.ledgerKey(ME), '{not json');
        expect(L.observeOwnDevices(ME, S, [row('self', 'PS'), row('g', 'PG')], true)).toBe(false);
        expect(mem.get(L.ledgerKey(ME))).toBe('{not json');
    });

    it('end to end through the store: baseline, ghost alarm, confirm clears it', () => {
        L.observeOwnDevices(ME, S, [row('self', 'PS'), row('b', 'PB')], true, T0);
        expect(L.currentOwnAlerts(ME, S).alerts).toEqual([]);
        L.observeOwnDevices(ME, S, [row('b', 'PB'), row('g', 'PG')], false, T0 + 1);
        expect(L.currentOwnAlerts(ME, S).alerts.map(a => a.device_id)).toEqual(['g']);
        const heard: string[] = [];
        const off = L.subscribeOwnLedger(uid => heard.push(uid));
        L.confirmOwnDevice(ME, 'g', 'PG');
        off();
        expect(heard).toEqual([ME]);
        expect(L.currentOwnAlerts(ME, S).alerts).toEqual([]);
    });
});
