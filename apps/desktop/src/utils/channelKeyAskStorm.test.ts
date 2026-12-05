import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
    KEY_PUSH_PACE_MS, estimateDeviceCount, estimateDeliveryMs, youngEpochWindowMs, youngEpochHoldMs, noteNewestSeen,
    decideYoungEpochHold, standDownTiming, planFallbackRotations, fallbackRotationAfterMs,
    ROTATION_STAND_DOWN_VERIFY_MS, ROTATION_STAND_DOWN_ROTATE_AFTER_MS, FALLBACK_ROTATION_AFTER_MS, FALLBACK_ROTATION_BUSY_AFTER_MS,
    type NewestSeen,
} from './channelKeyDistribution';
import { KEY_HANDSHAKE_MIN_INTERVAL_MS } from './keyDistributionThrottle';
import { decideRecoveryHold, recoveryDeliveryWindowMs } from './recoveryDistribution';

const MIN = 60_000;
const NOW = 1_000_000_000_000;
const BIG = estimateDeviceCount(578)!; // 723 devices

describe('sizing', () => {
    it('mirrors the real push pacing', () => { expect(KEY_PUSH_PACE_MS).toBe(KEY_HANDSHAKE_MIN_INTERVAL_MS); });
    it('estimates devices and delivery', () => {
        expect(BIG).toBe(723);
        expect(estimateDeviceCount(0)).toBeNull();
        expect(estimateDeviceCount(undefined)).toBeNull();
        expect(estimateDeliveryMs(700)).toBe(245_000);
        expect(estimateDeliveryMs(null)).toBe(0);
        expect(estimateDeliveryMs(10_000_000)).toBe(30 * MIN);
    });
    it('young window: 3 min floor, longer for a big server', () => {
        expect(youngEpochWindowMs(null)).toBe(3 * MIN);
        expect(youngEpochWindowMs(50)).toBe(3 * MIN);
        expect(youngEpochWindowMs(BIG)).toBeGreaterThan(5 * MIN);
        expect(youngEpochWindowMs(10_000_000)).toBe(15 * MIN);
    });
    it('hold is 45-120 s unscaled, scales up with size, capped at 4 min', () => {
        expect(youngEpochHoldMs(null, () => 0)).toBe(45_000);
        expect(youngEpochHoldMs(null, () => 1)).toBe(120_000);
        expect(youngEpochHoldMs(BIG, () => 1)).toBeGreaterThan(120_000);
        expect(youngEpochHoldMs(10_000_000, () => 1)).toBe(4 * MIN);
        expect(youngEpochHoldMs(BIG, () => 0)).toBe(45_000);
    });
});

describe('noteNewestSeen', () => {
    it('first sight has unknown age; a change stamps the time; a repeat keeps it', () => {
        const m = new Map<string, NewestSeen>();
        expect(noteNewestSeen(m, 'c', 5, NOW)).toEqual({ epoch: 5, firstSeenAtMs: null });
        expect(noteNewestSeen(m, 'c', 6, NOW + 10)).toEqual({ epoch: 6, firstSeenAtMs: NOW + 10 });
        expect(noteNewestSeen(m, 'c', 6, NOW + 99)).toEqual({ epoch: 6, firstSeenAtMs: NOW + 10 });
        expect(noteNewestSeen(m, 'c', 3, NOW + 99)?.epoch).toBe(6);       // never goes back
        expect(noteNewestSeen(m, 'x', 0, NOW)).toBeUndefined();
    });
});

describe('decideYoungEpochHold', () => {
    const base = { newestEpoch: 10, nowMs: NOW, heldEpochs: [9], askEpochs: [10] as number[] | undefined, rand: () => 0.5 };

    it('holds a young newest epoch for a device that holds an older key', () => {
        const d = decideYoungEpochHold({ ...base, newestCreatedAtMs: NOW - 30_000 });
        expect(d.skip).toBe(true);
        expect(d.defer).toEqual({ epoch: 10, untilMs: NOW + youngEpochHoldMs(null, () => 0.5) });
    });
    it('asks at once when the epoch is older than the window (boundary: exactly the window is old)', () => {
        expect(decideYoungEpochHold({ ...base, newestCreatedAtMs: NOW - 3 * MIN }).skip).toBe(false);
        expect(decideYoungEpochHold({ ...base, newestCreatedAtMs: NOW - 3 * MIN + 1 }).skip).toBe(true);
        expect(decideYoungEpochHold({ ...base, newestCreatedAtMs: NOW - 10 * MIN })).toEqual({ askEpochs: [10], skip: false });
    });
    it('a big server keeps an epoch young longer than a small one', () => {
        const age = NOW - 4 * MIN;
        expect(decideYoungEpochHold({ ...base, newestCreatedAtMs: age, deviceCount: 50 }).skip).toBe(false);
        expect(decideYoungEpochHold({ ...base, newestCreatedAtMs: age, deviceCount: BIG }).skip).toBe(true);
    });
    it('never holds a device with no key at all (joiner / keyless) or one that holds the newest', () => {
        expect(decideYoungEpochHold({ ...base, heldEpochs: [], newestCreatedAtMs: NOW - 1000 }).skip).toBe(false);
        expect(decideYoungEpochHold({ ...base, heldEpochs: [10], newestCreatedAtMs: NOW - 1000 }).skip).toBe(false);
    });
    it('unknown age asks as before; first-seen stands in for registration time', () => {
        expect(decideYoungEpochHold({ ...base }).skip).toBe(false);
        expect(decideYoungEpochHold({ ...base, firstSeenAtMs: null }).skip).toBe(false);
        expect(decideYoungEpochHold({ ...base, firstSeenAtMs: NOW - 5_000 }).skip).toBe(true);
    });
    it('keeps the deadline fixed per epoch: asks once it has passed, re-arms for a NEWER epoch', () => {
        const existing = { epoch: 10, untilMs: NOW - 1 };
        expect(decideYoungEpochHold({ ...base, newestCreatedAtMs: NOW - 30_000, existing }).skip).toBe(false);
        expect(decideYoungEpochHold({ ...base, newestCreatedAtMs: NOW - 30_000, existing: { epoch: 9, untilMs: NOW - 1 } }).skip).toBe(true);
        const live = decideYoungEpochHold({ ...base, newestCreatedAtMs: NOW - 30_000, existing: { epoch: 10, untilMs: NOW + 7_000 } });
        expect(live.defer?.untilMs).toBe(NOW + 7_000);
    });
    it('a named ask with older epochs goes out for those and defers only the newest', () => {
        const d = decideYoungEpochHold({ ...base, askEpochs: [7, 8, 10], newestCreatedAtMs: NOW - 1000 });
        expect(d.skip).toBe(false);
        expect(d.askEpochs).toEqual([7, 8]);
        expect(d.defer?.epoch).toBe(10);
    });
    it('an ask that does not name the newest is untouched; an unnamed ask is held whole', () => {
        expect(decideYoungEpochHold({ ...base, askEpochs: [7], newestCreatedAtMs: NOW - 1000 })).toEqual({ askEpochs: [7], skip: false });
        const d = decideYoungEpochHold({ ...base, askEpochs: undefined, newestCreatedAtMs: NOW - 1000 });
        expect(d.skip).toBe(true);
        expect(d.askEpochs).toBeUndefined();
    });
});

describe('decideRecoveryHold', () => {
    const ep = (epoch: number, ageMs: number, undistributed?: boolean) => ({ epoch, created_at: new Date(NOW - ageMs).toISOString(), ...(undistributed ? { undistributed } : {}) });
    it('holds when the epoch list could not be read', () => {
        expect(decideRecoveryHold({ epochs: null, nowMs: NOW, othersOnline: false })).toEqual({ hold: true, why: 'epochs_unknown' });
    });
    it('mints when nothing is registered, or the server says the newest was never handed out', () => {
        expect(decideRecoveryHold({ epochs: [], nowMs: NOW, othersOnline: true }).hold).toBe(false);
        expect(decideRecoveryHold({ epochs: [ep(3, 40 * MIN), ep(4, 20 * MIN, true)], nowMs: NOW, othersOnline: true }).hold).toBe(false);
    });
    it('holds while the newest epoch is still being delivered (scaled to the server)', () => {
        expect(decideRecoveryHold({ epochs: [ep(4, 2 * MIN)], nowMs: NOW, othersOnline: false })).toEqual({ hold: true, why: 'delivery_in_progress' });
        const age = recoveryDeliveryWindowMs(null) + 1;
        expect(decideRecoveryHold({ epochs: [ep(4, age)], nowMs: NOW, othersOnline: false }).hold).toBe(false);
        expect(decideRecoveryHold({ epochs: [ep(4, age)], nowMs: NOW, othersOnline: false, deviceCount: BIG })).toEqual({ hold: true, why: 'delivery_in_progress' });
    });
    it('holds when others are online and the newest was handed out; mints when nobody else is online', () => {
        expect(decideRecoveryHold({ epochs: [ep(4, 30 * MIN)], nowMs: NOW, othersOnline: true })).toEqual({ hold: true, why: 'held_by_others' });
        expect(decideRecoveryHold({ epochs: [ep(4, 30 * MIN)], nowMs: NOW, othersOnline: false }).hold).toBe(false);
    });
    it('judges by the NEWEST epoch, not the last listed', () => {
        expect(decideRecoveryHold({ epochs: [ep(9, 30 * MIN, true), ep(4, 30 * MIN)], nowMs: NOW, othersOnline: true }).hold).toBe(false);
    });
});

describe('stand-down timing', () => {
    it('unknown or small server keeps the floors', () => {
        expect(standDownTiming(null)).toEqual({ verifyMs: ROTATION_STAND_DOWN_VERIFY_MS, rotateAfterMs: ROTATION_STAND_DOWN_ROTATE_AFTER_MS });
        expect(standDownTiming(100).rotateAfterMs).toBe(ROTATION_STAND_DOWN_ROTATE_AFTER_MS);
    });
    it('a 700-device paced delivery is not mistaken for a dead winner', () => {
        const t = standDownTiming(BIG);
        expect(t.verifyMs).toBeGreaterThan(ROTATION_STAND_DOWN_VERIFY_MS);
        expect(t.rotateAfterMs).toBeGreaterThanOrEqual(2 * estimateDeliveryMs(BIG));
        expect(t.rotateAfterMs).toBeGreaterThan(t.verifyMs);
    });
    it('is capped', () => {
        const t = standDownTiming(10_000_000);
        expect(t.verifyMs).toBe(3 * MIN);
        expect(t.rotateAfterMs).toBe(30 * MIN);
    });
});

describe('fallback rotation wait scales with the server', () => {
    it('floors unchanged without a size; a big quiet server waits 3 deliveries', () => {
        expect(fallbackRotationAfterMs({ othersOnline: false })).toBe(FALLBACK_ROTATION_AFTER_MS);
        expect(fallbackRotationAfterMs({ othersOnline: true })).toBe(FALLBACK_ROTATION_BUSY_AFTER_MS);
        expect(fallbackRotationAfterMs({ othersOnline: false, deviceCount: BIG })).toBe(3 * estimateDeliveryMs(BIG));
        expect(3 * estimateDeliveryMs(BIG)).toBeGreaterThan(FALLBACK_ROTATION_AFTER_MS);
    });
    it('planFallbackRotations honours it', () => {
        const waitedMs = FALLBACK_ROTATION_AFTER_MS + 1;
        expect(planFallbackRotations([{ channelId: 'a', waitedMs, othersOnline: false }], { ownIdentityPublished: true })).toEqual(['a']);
        expect(planFallbackRotations([{ channelId: 'a', waitedMs, othersOnline: false, deviceCount: BIG }], { ownIdentityPublished: true })).toEqual([]);
    });
});

describe('wiring', () => {
    const dash = readFileSync(join(__dirname, '../components/Dashboard.tsx'), 'utf8');
    it('every ask passes the young-epoch hold in prepareKeyAsk, before the 429 check and the dedup stamp', () => {
        const fn = dash.slice(dash.indexOf('const prepareKeyAsk = useCallback('));
        const hold = fn.indexOf('decideYoungEpochHold({');
        expect(hold).toBeGreaterThan(-1);
        expect(fn.indexOf('keyAskLimiter.isBlocked()')).toBeGreaterThan(hold);
        expect(fn.indexOf('keyRequestDedupRef.current.set(channelId')).toBeGreaterThan(hold);
        expect(fn).toContain("if (hold.skip) return { skip: 'skipped' };");
    });
    it('the recovery mint consults decideRecoveryHold before the recipient preflight', () => {
        const fn = dash.slice(dash.indexOf('const attemptFallbackRotation = useCallback('));
        const hold = fn.indexOf('decideRecoveryHold({');
        expect(hold).toBeGreaterThan(-1);
        expect(fn.indexOf('decideRecoveryMint(listed,')).toBeGreaterThan(hold);
        expect(fn.indexOf('rotateChannelKey(channelId, serverLatest + 1)')).toBeGreaterThan(hold);
    });
    it('the sweep feeds the fallback planner a device count and records newest-epoch sightings', () => {
        expect(dash).toContain('deviceCount: estimateDeviceCount(members.length)');
        expect(dash).toContain('noteNewestSeen(newestSeenRef.current, c.channel_id, c.latest_epoch');
    });
});
