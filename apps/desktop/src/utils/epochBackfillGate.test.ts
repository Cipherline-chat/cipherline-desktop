import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
    EpochBackfillGate, epochRetryAfterMs, EPOCH_BACKFILL_WINDOW_MAX, EPOCH_BACKFILL_WINDOW_MS, EPOCH_BACKFILL_RETRY_MS, EPOCH_BACKFILL_DEFAULT_PAUSE_MS,
} from './epochBackfillGate';
import { isRetryableEpochRecordError } from './channelKeyDistribution';

const err = (status: number, data?: unknown, headers?: Record<string, unknown>) => ({ response: { status, data, headers } });
const rateLimited = (s: number) => err(429, { code: 'EPOCH_REGISTRATION_RATE_LIMITED', retry_after_s: s });

describe('epochRetryAfterMs', () => {
    it('reads retry_after_s, retry_after_ms and a Retry-After header; null when there is none', () => {
        expect(epochRetryAfterMs(rateLimited(3600))).toBe(3_600_000);
        expect(epochRetryAfterMs(err(429, { retry_after_ms: 1500 }))).toBe(1500);
        expect(epochRetryAfterMs(err(429, {}, { 'retry-after': '7' }))).toBe(7000);
        expect(epochRetryAfterMs(err(429))).toBeNull();
        expect(epochRetryAfterMs(new Error('network'))).toBeNull();
    });
});

describe('EpochBackfillGate', () => {
    it('one claim per epoch at a time, then a cooldown once it is answered', () => {
        const g = new EpochBackfillGate();
        expect(g.tryClaim('c', 5, 9, 0)).toBe(true);
        expect(g.tryClaim('c', 5, 9, 1)).toBe(false);          // still in flight
        g.settle('c', 5, null, 100);
        expect(g.tryClaim('c', 5, 9, 200)).toBe(false);        // answered moments ago
        expect(g.tryClaim('c', 5, 9, 100 + EPOCH_BACKFILL_RETRY_MS)).toBe(true);
    });

    it('a 429 pauses EVERY backfill for as long as the server asks (the budget is per user)', () => {
        const g = new EpochBackfillGate();
        expect(g.tryClaim('c', 5, 9, 0)).toBe(true);
        g.settle('c', 5, rateLimited(3600), 10);
        expect(g.tryClaim('other', 2, 3, 20)).toBe(false);
        expect(g.tryClaim('c', 6, 9, 10 + 3_599_999)).toBe(false);
        expect(g.tryClaim('c', 6, 9, 10 + 3_600_000)).toBe(true);
    });

    it('a 429 with no retry-after still pauses for the default time', () => {
        const g = new EpochBackfillGate();
        g.tryClaim('c', 5, 9, 0);
        g.settle('c', 5, err(429), 0);
        expect(g.tryClaim('c', 6, 9, EPOCH_BACKFILL_DEFAULT_PAUSE_MS - 1)).toBe(false);
        expect(g.tryClaim('c', 6, 9, EPOCH_BACKFILL_DEFAULT_PAUSE_MS)).toBe(true);
    });

    it('a rotation refused with 429 pauses backfills too', () => {
        const g = new EpochBackfillGate();
        g.notePause(rateLimited(60), 0);
        expect(g.tryClaim('c', 5, 9, 59_999)).toBe(false);
        expect(g.tryClaim('c', 5, 9, 60_000)).toBe(true);
    });

    it('409 BACKFILL_ABOVE_LATEST is not sent again while the channel newest epoch is unchanged, but is once it moves', () => {
        const g = new EpochBackfillGate();
        expect(g.tryClaim('c', 12, 9, 0)).toBe(true);
        g.settle('c', 12, err(409, { code: 'BACKFILL_ABOVE_LATEST' }), 1);
        expect(g.tryClaim('c', 12, 9, 10 * EPOCH_BACKFILL_RETRY_MS)).toBe(false);
        expect(g.tryClaim('c', 12, 13, 10 * EPOCH_BACKFILL_RETRY_MS)).toBe(true);
    });

    it('400 and 404 count as refusals; 403 (permissions can come back) and 5xx only wait', () => {
        const g = new EpochBackfillGate();
        for (const [ep, status] of [[1, 400], [2, 404], [3, 403], [4, 500]] as const) {
            expect(g.tryClaim('c', ep, 9, 0)).toBe(true);
            g.settle('c', ep, err(status), 0);
        }
        const later = EPOCH_BACKFILL_RETRY_MS;
        expect(g.tryClaim('c', 1, 9, later)).toBe(false);
        expect(g.tryClaim('c', 2, 9, later)).toBe(false);
        expect(g.tryClaim('c', 3, 9, later)).toBe(true);
        expect(g.tryClaim('c', 4, 9, later)).toBe(true);
    });

    it('at most WINDOW_MAX claims per window overall, so many unrecorded epochs go a few at a time', () => {
        const g = new EpochBackfillGate();
        let sent = 0;
        for (let e = 1; e <= 154; e++) if (g.tryClaim('c', e, 200, 0)) sent++;
        expect(sent).toBe(EPOCH_BACKFILL_WINDOW_MAX);
        expect(g.tryClaim('c', 200, 200, EPOCH_BACKFILL_WINDOW_MS - 1)).toBe(false);
        expect(g.tryClaim('c', 200, 200, EPOCH_BACKFILL_WINDOW_MS)).toBe(true);
    });

    it('the re-test burst: 154 unrecorded epochs, sweeps every 100 ms for 16.5 s, server answering 429 for an hour: at most a handful of POSTs', () => {
        const g = new EpochBackfillGate();
        let posts = 0;
        for (let t = 0; t <= 16_500; t += 100) {
            for (let e = 1; e <= 154; e++) {
                if (!g.tryClaim('mod-chat', e, 200, t)) continue;
                posts++;
                g.settle('mod-chat', e, rateLimited(3600), t + 50);
            }
        }
        expect(posts).toBeLessThanOrEqual(EPOCH_BACKFILL_WINDOW_MAX);
    });

    it('clear() forgets everything (account switch)', () => {
        const g = new EpochBackfillGate();
        g.tryClaim('c', 1, 9, 0);
        g.settle('c', 1, rateLimited(3600), 0);
        g.clear();
        expect(g.tryClaim('c', 1, 9, 1)).toBe(true);
    });
});

describe('isRetryableEpochRecordError: the rotation ladder (0 / 500 / 1500 ms)', () => {
    it('retries network errors, 5xx and a short 429; stops on a 429 asking for longer than the ladder waits, and on refusals', () => {
        expect(isRetryableEpochRecordError(new Error('network'))).toBe(true);
        expect(isRetryableEpochRecordError(err(503))).toBe(true);
        expect(isRetryableEpochRecordError(err(429))).toBe(true);
        expect(isRetryableEpochRecordError(err(429, {}, { 'retry-after': '1' }))).toBe(true);
        expect(isRetryableEpochRecordError(rateLimited(3600))).toBe(false);
        expect(isRetryableEpochRecordError(err(409, { code: 'ROTATION_ALREADY_COVERED' }))).toBe(false);
        expect(isRetryableEpochRecordError(err(403))).toBe(false);
    });
});

describe('Dashboard wiring', () => {
    const src = readFileSync(join(__dirname, '../components/Dashboard.tsx'), 'utf8');
    it('every backfill claim goes through the gate and reports its result', () => {
        const at = src.indexOf("rotation_reason: 'backfill'");
        const block = src.slice(src.lastIndexOf('for (const epoch of heldEpochs)', at), at + 400);
        expect(block).toContain('epochBackfillGate.tryClaim(c.channel_id, epoch, serverLatestHere, Date.now())');
        expect(block).toContain('epochBackfillGate.settle(c.channel_id, epoch, null, Date.now())');
        expect(block).toContain('epochBackfillGate.settle(c.channel_id, epoch, e, Date.now())');
        expect(src.match(/rotation_reason: 'backfill'/g)?.length).toBe(1);
    });
    it('a rotation answered 429 pauses backfills, and the gate is cleared on account switch', () => {
        expect(src).toMatch(/status === 429\) epochBackfillGate\.notePause\(e, Date\.now\(\)\)/);
        expect(src).toMatch(/epochBackfillGate\.clear\(\); \}, \[userId/);
    });
});
