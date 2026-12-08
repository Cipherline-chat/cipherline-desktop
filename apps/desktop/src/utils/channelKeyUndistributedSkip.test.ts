import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
    askableEpochRange,
    undistributedSkip,
    planKeyPrefetch,
    PrefetchLedger,
    type EpochRegistryView,
} from './channelKeyPrefetch';
import { Permissions } from '@cipherline/shared';

/**
 * Stale-channel asks skip never-handed-out epochs (2026-12-05).
 *
 * Prod, read-only, 2026-12-05: 471 of 607 open key asks from online devices
 * named an epoch no device was ever handed, and nothing was stored under it.
 * key-epochs already flags those `undistributed`, and the row asks and the gap
 * sweep skip them, but the stale-channel prefetch asked for the whole range
 * heldNewest+1..latest. The API now drops them too (ask-filter rule D); this
 * stops desktop sending them at all, with the same guard: only below a later
 * epoch that reached someone, so the required write epoch is never left out.
 */

const VIEW = Permissions.VIEW_CHANNEL.toString();

/** A key-epochs read: `epochs` registered, newest = max, `flagged` undistributed. */
function reg(epochs: number[], flagged: number[]): EpochRegistryView {
    return {
        latest: Math.max(...epochs),
        createdAt: new Map(epochs.map(e => [e, 0])),
        undistributed: new Set(flagged),
    };
}

describe('undistributedSkip', () => {
    it('skips flagged epochs below a later unflagged, non-newest epoch', () => {
        // 18, 19 flagged; 20 reached someone; 21 newest.
        const skip = undistributedSkip(reg([17, 18, 19, 20, 21], [18, 19]))!;
        expect(skip).toBeDefined();
        expect(askableEpochRange(17, 21, skip)).toEqual([20, 21]);
    });

    it('positive control: without the skip the same range asks for every epoch', () => {
        expect(askableEpochRange(17, 21)).toEqual([18, 19, 20, 21]);
        expect(askableEpochRange(17, 21, undefined)).toEqual([18, 19, 20, 21]);
    });

    it('never skips the newest of the ask, even if a predicate would', () => {
        expect(askableEpochRange(17, 21, () => true)).toEqual([21]);
        expect(askableEpochRange(20, 21, () => true)).toEqual([21]);
    });

    it('keeps a flagged epoch when nothing above it is known to have reached anyone (required write epoch)', () => {
        // 19 flagged (e.g. an old revocation epoch whose acked envelopes were pruned),
        // only the newest 20 above it: an unflagged newest proves nothing.
        // (18 is unflagged but BELOW 19, so it vouches for nothing above it.)
        expect(undistributedSkip(reg([18, 19, 20], [19]))?.(19)).toBe(false);
        expect(askableEpochRange(18, 20, undistributedSkip(reg([18, 19, 20], [19])))).toEqual([19, 20]);
    });

    it('keeps a flagged epoch ABOVE the highest reached one', () => {
        // 16 reached; 17, 18 flagged; 19 newest. 17 and 18 have nothing reached above them.
        const skip = undistributedSkip(reg([15, 16, 17, 18, 19], [15, 17, 18]))!;
        expect(skip(15)).toBe(true);
        expect(skip(17)).toBe(false);
        expect(skip(18)).toBe(false);
        expect(askableEpochRange(14, 19, skip)).toEqual([16, 17, 18, 19]);
    });

    it('an epoch registered since the read is unknown: neither skipped nor evidence', () => {
        // Read saw 18..20 (20 newest then, 19 flagged). Channel list now says 22.
        const r = reg([18, 19, 20], [19]);
        expect(undistributedSkip(r)?.(19)).toBe(false);
        expect(askableEpochRange(18, 22, undistributedSkip(r))).toEqual([19, 20, 21, 22]);
    });

    it('the read`s newest is not evidence even after the channel moved on', () => {
        // 20 was the newest at the read (never flagged BECAUSE it was newest), so it cannot
        // vouch for 19 although the channel's newest is now 22.
        const r = reg([18, 19, 20], [19]);
        expect(askableEpochRange(18, 22, undistributedSkip(r))).toContain(19);
    });

    it('nothing to skip: no read, no flags, empty flag set', () => {
        expect(undistributedSkip(undefined)).toBeUndefined();
        expect(undistributedSkip({ latest: 21, createdAt: new Map([[20, 0], [21, 0]]) })).toBeUndefined();
        expect(undistributedSkip(reg([19, 20, 21], []))).toBeUndefined();
    });

    it('only flagged epochs are skipped, unflagged gaps stay asked for', () => {
        const skip = undistributedSkip(reg([10, 11, 12, 13, 14], [11]))!;
        expect(askableEpochRange(9, 14, skip)).toEqual([10, 12, 13, 14]);
    });

    it('a flag for an epoch the read never registered is still honoured below a reached epoch', () => {
        // The server can flag only registered epochs; the predicate just mirrors its set.
        const skip = undistributedSkip({ latest: 21, createdAt: new Map([[20, 0], [21, 0]]), undistributed: new Set([19]) })!;
        expect(askableEpochRange(18, 21, skip)).toEqual([20, 21]);
    });
});

describe('planKeyPrefetch passes the registry through', () => {
    const plan = (epochRegistry?: (cid: string) => EpochRegistryView | undefined) => planKeyPrefetch({
        serverId: 's',
        channels: [
            { channel_id: 'stale', kind: 'text', latest_epoch: 21, my_permissions: VIEW },
            { channel_id: 'keyless', kind: 'text', latest_epoch: 21, my_permissions: VIEW },
        ],
        held: { stale: 17, keyless: null },
        ledger: new PrefetchLedger(),
        lastAskedAt: () => undefined,
        isQueued: () => false,
        now: 10_000_000,
        mode: 'event',
        ...(epochRegistry ? { epochRegistry } : {}),
    });

    it('a stale channel leaves out flagged epochs below a reached one', () => {
        const r = reg([17, 18, 19, 20, 21], [18, 19]);
        const ask = plan((cid) => (cid === 'stale' ? r : undefined)).asks.find(a => a.channelId === 'stale')!;
        expect(ask.epochs).toEqual([20, 21]);
        expect(ask.targetEpoch).toBe(21);
    });

    it('no registry (first sweep after launch): the whole range, as before', () => {
        const ask = plan().asks.find(a => a.channelId === 'stale')!;
        expect(ask.epochs).toEqual([18, 19, 20, 21]);
    });

    it('a keyless channel still asks for everything (no epoch list)', () => {
        const r = reg([17, 18, 19, 20, 21], [18, 19]);
        const ask = plan(() => r).asks.find(a => a.channelId === 'keyless')!;
        expect(ask.epochs).toBeUndefined();
    });
});

describe('Dashboard wiring', () => {
    const dash = readFileSync(join(__dirname, '../components/Dashboard.tsx'), 'utf8');
    it('the prefetch planner gets the epoch registry', () => {
        const call = dash.slice(dash.indexOf('const plan = planKeyPrefetch({'));
        expect(call.slice(0, call.indexOf('});'))).toContain('epochRegistry: (cid) => epochRegistryRef.current.get(cid),');
    });
    it('opening a stale channel asks with the same skip', () => {
        expect(dash).toContain('askableEpochRange(existingEpoch, latestEpoch, undistributedSkip(epochRegistryRef.current.get(channel.channel_id)))');
    });
    it('no other call builds a stale range without the skip', () => {
        const calls = dash.match(/askableEpochRange\([^)]*\)/g) ?? [];
        expect(calls.length).toBeGreaterThan(0);
        for (const c of dash.split('askableEpochRange(').slice(1)) expect(c.startsWith('existingEpoch, latestEpoch, undistributedSkip(')).toBe(true);
    });
});
