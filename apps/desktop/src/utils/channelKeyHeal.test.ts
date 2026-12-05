import { describe, it, expect, vi } from 'vitest';
import {
    healInstalledEpochs, healCandidateIds, epochsToAskForPage, HEAL_PAGE_SIZE,
} from './channelKeyHeal';
import { runChannelKeyPull, type ChannelKeyPullDeps, type PulledDecrypt } from './channelKeyPull';
import { HeldBackEnvelopes } from './channelKeyEnvelopes';
import {
    computeMissingEpochsForChannel, coolingOffEpochs, stripCooledEpochs, channelEpochKey,
    computeCoolOffUntil, epochPastHolderBound, rowAskEpochs,
} from './channelKeyDistribution';
import { channelPlaceholderContent } from './channelDecryptFailure';

const EPOCH_PRUNE_HORIZON_MS = 30 * 24 * 60 * 60 * 1000;
const CH = 'c0000000-0000-4000-8000-000000000001';
const KEY = Buffer.alloc(32, 7).toString('base64');
const ph = (id: string, epoch: number) => ({ id, content: channelPlaceholderContent('key_missing', epoch) });

/** One pull that installs `epoch` for CH, with afterInstall wired to the heal exactly as Dashboard wires it. */
async function pullInstalling(epoch: number, rows: { id: string; content?: unknown }[], held: number[]) {
    const env = { envelope_id: 'e1', channel_id: CH, epoch, ciphertext_b64: 'ct', sender_user_id: 'me' };
    const http = {
        get: vi.fn(async (url: string) => (url.includes('/channel-keys/pending') ? { data: [env] } : { data: { epoch } })),
        post: vi.fn(async () => ({ data: {} })),
    };
    const fetched: string[][] = [];
    let healing: Promise<unknown> = Promise.resolve();
    const heal = vi.fn((...args: unknown[]) => { healing = (async () => {
        const installedEpochs = args[2] as ReadonlyMap<string, ReadonlySet<number>> | undefined;
        await healInstalledEpochs({
            getRows: () => rows,
            getHeldEpochs: async () => held,
            getPurged: () => new Set<string>(),
            loadById: async (_s, _c, ids) => { fetched.push(ids); },
        }, 's1', installedEpochs ?? new Map());
    })(); });
    const deps = {
        token: 't', deviceId: 'pc', userId: 'me', http,
        heldBack: new HeldBackEnvelopes<PulledDecrypt>(),
        decryptMessage: async () => ({
            contentJson: JSON.stringify({ type: 'channel_key', channel_id: CH, epoch, key_b64: KEY, rotates_at: '2026-12-06T00:00:00Z' }),
            senderUserId: 'me', senderPub: 'pub', senderDeviceId: 'laptop',
        }),
        setChannelKey: async () => 'stored',
        listChannelEpochs: async () => [],
        ensureUserKnown: async () => undefined,
        refreshOwnDevicesIfUnknown: async () => undefined,
        pinAndDetect: () => 'ok',
        channelOf: () => ({ latest_epoch: epoch, view_scope: 'all' as const }),
        rosterFacts: () => null,
        viewerFacts: () => null,
        distributorRefreshCount: new Map(), refreshHeldAt: new Map(), heldConflicts: new Map(), envelopeFailureCount: new Map(),
        arbitrationRound: () => async () => ({ fingerprint: null, consulted: true }),
        arbitrationRetryInMs: () => 0,
        followups: { isRefreshing: () => false, refreshedSince: () => false, request: () => {}, repullAfter: () => {} },
        recordDelivery: () => undefined,
        coolOff: () => {}, clearCoolOff: () => {}, onKeyStored: () => {}, onKeyDuplicate: () => {},
        maybeFileKeyRequest: () => undefined,
        afterAck: () => {}, afterInstall: heal,
        log: { log: () => {}, warn: () => {} },
    } as unknown as ChannelKeyPullDeps;
    await runChannelKeyPull(deps, 's1');
    await healing; // Dashboard does not await it either; the test needs it done
    return { fetched, heal };
}

describe('(1) heal after ANY install, every matching placeholder', () => {
    it('a pull that installs epoch E (no WS event, channel not open) re-fetches ALL 250 placeholders under E', async () => {
        const rows = Array.from({ length: 250 }, (_, i) => ph(`m${i}`, 5));
        const { fetched } = await pullInstalling(5, rows, [5]);
        expect(fetched.flat()).toHaveLength(250);
        expect(new Set(fetched.flat()).size).toBe(250);
        expect(fetched.every(page => page.length <= HEAL_PAGE_SIZE)).toBe(true);
    });

    it('control: placeholders under a still-missing epoch are not fetched, only the installed epoch\'s', async () => {
        const rows = [...Array.from({ length: 120 }, (_, i) => ph(`a${i}`, 5)), ...Array.from({ length: 30 }, (_, i) => ph(`b${i}`, 9))];
        const { fetched } = await pullInstalling(5, rows, [5]);
        expect(fetched.flat()).toHaveLength(120);
        expect(fetched.flat().some(id => id.startsWith('b'))).toBe(false);
    });

    it('a still-missing epoch is skipped even when it is among the rows of an "all epochs" heal', () => {
        const rows = [ph('x', 5), ph('y', 9)];
        expect(healCandidateIds(rows, { held: new Set([5]) })).toEqual(['x']);
    });
});

describe('(2) a loaded page asks for its placeholders\' epochs, only those still obtainable', () => {
    const page = [ph('p1', 7), ph('p2', 7), { id: 'ok', content: { type: 'text', text: 'hi' } }];
    it('an older page with placeholders under E queues one precise ask for E', () => {
        const ask = epochsToAskForPage(page, new Set());
        expect(ask).toEqual({ epochs: [7] });
        const queued = rowAskEpochs(ask!.epochs!, new Set<number>(), { newestEpoch: 0, skip: () => false });
        expect(queued).toEqual([7]);
    });
    it('a past-bound E queues none (askForRowEpochs\'s own filter, unchanged)', () => {
        const now = Date.now();
        const pastBound = (e: number) => epochPastHolderBound({ epoch: e, latestEpoch: 80, createdAtMs: now - EPOCH_PRUNE_HORIZON_MS - 1, nowMs: now });
        const ask = epochsToAskForPage(page, new Set());
        expect(rowAskEpochs(ask!.epochs!, new Set<number>(), { newestEpoch: 0, skip: pastBound })).toEqual([]);
    });
    it('a page with nothing waiting on a key asks for nothing', () => {
        expect(epochsToAskForPage([{ id: 'ok', content: { type: 'text', text: 'hi' } }], new Set())).toBeNull();
    });
});

describe('(3) the give-up cool-off is per (channel, epoch)', () => {
    const now = 1_000_000;
    const coolOff = { [channelEpochKey('C', 3)]: computeCoolOffUntil(now) };
    it('after giving up on (C, 3) an ask for (C, [5]) still goes out', () => {
        const cooled = coolingOffEpochs(coolOff, 'C', now);
        expect([...cooled]).toEqual([3]);
        expect(stripCooledEpochs([5], cooled, 5)).toEqual({ skip: false, epochs: [5] });
    });
    it('an ask for the cooled epoch alone is skipped; mixed asks lose only the cooled one', () => {
        const cooled = coolingOffEpochs(coolOff, 'C', now);
        expect(stripCooledEpochs([3], cooled, 9).skip).toBe(true);
        expect(stripCooledEpochs([3, 5], cooled, 9)).toEqual({ skip: false, epochs: [5] });
    });
    it('never blocks the channel\'s newest epoch, and another channel is untouched', () => {
        const cooled = coolingOffEpochs(coolOff, 'C', now);
        expect(stripCooledEpochs([3], cooled, 3)).toEqual({ skip: false, epochs: [3] });
        expect(coolingOffEpochs(coolOff, 'D', now).size).toBe(0);
    });
    it('expires', () => {
        expect(coolingOffEpochs(coolOff, 'C', computeCoolOffUntil(now) + 1).size).toBe(0);
    });
});

describe('(4) the repair sweep asks for every epoch a holder still keeps', () => {
    const NOW = Date.parse('2026-12-03T00:00:00Z');
    const old = new Date(NOW - EPOCH_PRUNE_HORIZON_MS - 86_400_000).toISOString();
    const e = (epoch: number) => ({ epoch, fingerprint_b64: null, created_at: old });
    it('a pinned epoch older than 30 days, inside the holder bound, is asked for', () => {
        const eps = [e(3), e(4), e(5)];
        expect(computeMissingEpochsForChannel(eps, [5], NOW, new Set([3])).missingEpochs).toEqual([3, 4]);
    });
    it('control: an old epoch inside the newest 50 is asked for even unpinned; past the 50 and unpinned it is not', () => {
        const eps = [e(1), e(60)];
        expect(computeMissingEpochsForChannel(eps, [60], NOW).missingEpochs).toEqual([]);
        expect(computeMissingEpochsForChannel(eps, [60], NOW, new Set([1])).missingEpochs).toEqual([1]);
    });
});
