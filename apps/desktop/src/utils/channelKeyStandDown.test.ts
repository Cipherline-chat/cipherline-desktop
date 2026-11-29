import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
    decideStandDownCheck,
    isRetryableEpochRecordError,
    ROTATION_STAND_DOWN_VERIFY_MS,
    ROTATION_STAND_DOWN_ROTATE_AFTER_MS,
} from './channelKeyDistribution';

/**
 * 2026-11-29 rotation storm (prod, Cipherline Official: 614 rotations for 6
 * leaves in 18 h). A holder that stood down re-rotated at 20 s whenever the
 * winner's ~426-device delivery had not reached it yet. Now the 20 s check pulls
 * and asks, and only a much later check may rotate.
 */
describe('decideStandDownCheck', () => {
    it('the storm case: first check, key not here yet -> ask and wait (NOT rotate)', () => {
        expect(decideStandDownCheck({ held: 57, expectedEpoch: 58, final: false })).toBe('ask_and_wait');
    });

    it('control: the same state at the FINAL check rotates (a winner that died before delivering)', () => {
        expect(decideStandDownCheck({ held: 57, expectedEpoch: 58, final: true })).toBe('rotate');
        expect(decideStandDownCheck({ held: null, expectedEpoch: 58, final: true })).toBe('rotate');
    });

    it('holding the epoch, or newer, ends it at either check', () => {
        for (const final of [false, true]) {
            expect(decideStandDownCheck({ held: 58, expectedEpoch: 58, final })).toBe('done');
            expect(decideStandDownCheck({ held: 60, expectedEpoch: 58, final })).toBe('done');
        }
    });

    it('the server moved past the epoch (another rotation landed) -> done, never mint on top', () => {
        expect(decideStandDownCheck({ held: 57, expectedEpoch: 58, serverLatestNow: 59, final: true })).toBe('done');
        // same latest as expected: not superseded
        expect(decideStandDownCheck({ held: 57, expectedEpoch: 58, serverLatestNow: 58, final: true })).toBe('rotate');
        // unknown / non-finite server answer is not evidence
        expect(decideStandDownCheck({ held: 57, expectedEpoch: 58, serverLatestNow: null, final: true })).toBe('rotate');
        expect(decideStandDownCheck({ held: 57, expectedEpoch: 58, serverLatestNow: NaN, final: true })).toBe('rotate');
    });

    it('the final check is minutes after the first, not seconds', () => {
        expect(ROTATION_STAND_DOWN_VERIFY_MS).toBe(20_000);
        expect(ROTATION_STAND_DOWN_ROTATE_AFTER_MS).toBeGreaterThanOrEqual(3 * 60 * 1000);
        expect(ROTATION_STAND_DOWN_ROTATE_AFTER_MS).toBeGreaterThan(ROTATION_STAND_DOWN_VERIFY_MS);
    });
});

describe('isRetryableEpochRecordError', () => {
    const http = (status: number) => ({ response: { status } });
    it('retries network errors, 5xx and 429', () => {
        expect(isRetryableEpochRecordError(new Error('ECONNRESET'))).toBe(true);
        expect(isRetryableEpochRecordError(null)).toBe(true);
        for (const s of [500, 502, 503, 429]) expect(isRetryableEpochRecordError(http(s))).toBe(true);
    });
    it('does not retry a refusal (409 ROTATION_ALREADY_COVERED, 403, 400)', () => {
        for (const s of [409, 403, 400, 404]) expect(isRetryableEpochRecordError(http(s))).toBe(false);
    });
});

describe('wiring: Dashboard stand-down path', () => {
    const dash = readFileSync(join(__dirname, '../components/Dashboard.tsx'), 'utf8');
    const fn = dash.slice(dash.indexOf('const rotateCallsChannelKey = useCallback('));
    const branch = fn.slice(fn.indexOf('if (rotationAlreadyDone(serverLatest, epochAtSignal)) {'));
    const body = branch.slice(0, branch.indexOf('const target = computeRotationEpoch('));

    it('each check pulls envelopes, then decides with decideStandDownCheck', () => {
        const pull = body.indexOf('channelKeyOpsRef.current.pullChannelKeys(serverId)');
        const decide = body.indexOf('decideStandDownCheck({');
        expect(pull).toBeGreaterThan(-1);
        expect(decide).toBeGreaterThan(pull);
    });

    it('the first check asks for the epoch and arms the final one; only the final check can rotate', () => {
        expect(body).toContain("channelKeyOpsRef.current.fileKeyRequest(serverId, channelId, [serverLatest])");
        expect(body).toContain('ROTATION_STAND_DOWN_ROTATE_AFTER_MS - ROTATION_STAND_DOWN_VERIFY_MS');
        expect(body).toContain('}, ROTATION_STAND_DOWN_VERIFY_MS);');
        // the 20 s timer runs the NON-final check; only the armed follow-up is final
        expect(body).toMatch(/void standDownCheck\(false\);\s*\}, ROTATION_STAND_DOWN_VERIFY_MS\);/);
        expect(body).toContain('void standDownCheck(true); }, ROTATION_STAND_DOWN_ROTATE_AFTER_MS - ROTATION_STAND_DOWN_VERIFY_MS);');
        // the rotate branch is gated on the decision, not reached unconditionally
        const rot = body.indexOf('rotationOpsRef.current.schedule(serverId, channelId, reason);');
        const gate = body.lastIndexOf("next === 'ask_and_wait'", rot);
        expect(rot).toBeGreaterThan(-1);
        expect(gate).toBeGreaterThan(-1);
    });

    it('the epoch-record ladder stops on a non-retryable refusal', () => {
        const ladder = fn.slice(fn.indexOf('for (const delayMs of [0, 500, 1500])'));
        expect(ladder.slice(0, 1200)).toContain('if (!isRetryableEpochRecordError(e)) break;');
    });
});
