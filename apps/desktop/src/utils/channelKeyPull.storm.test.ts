/**
 * The 2026-11-28 key-traffic storm, reproduced by driving the REAL pull
 * (runChannelKeyPull) with mocked axios and counting requests per route.
 *
 * Scenario (one receiving member R of a server with 15 restricted channels):
 *   - A member left: every channel rotates to epoch 3. The rotation winner D
 *     distributes epoch 3, one channel every 350 ms (each post pushes
 *     `envelopes_ready` = one pull trigger).
 *   - A second holder H answers R's re-ask 2 s later with epochs 2 and 3 of
 *     every channel (same cadence).
 *   - R's cached viewer sets for those channels predate D's and H's access
 *     (cached when R last opened them; marked stale by the permission change
 *     that granted D and H). So D's and H's epoch-3 keys meet a 'refresh'
 *     verdict — a negative from stale data. The API's fresh answer includes
 *     them.
 *   - R holds a different epoch-2 key than the holders (an old split-brain
 *     nobody ever claimed: the server has no fingerprint for epoch 2), so H's
 *     epoch-2 envelopes are epoch conflicts the pull must arbitrate.
 *
 * "Legacy" is the same pull with the follow-up and arbitration behaviour the
 * code had before this change (one key-epochs read per pull that met a
 * conflict, counted whatever the read did; each pull's refresh fired on its
 * own and pulled again) — i.e. the exact request pattern of the old
 * Dashboard `pullChannelKeysOnce`. Staging .298 also had no viewer pacer
 * (added in 660ae6ca4), so the legacy run disables it.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

const axiosGet = vi.fn();
const axiosPost = vi.fn();
vi.mock('axios', () => ({ default: { get: (...a: unknown[]) => axiosGet(...a), post: (...a: unknown[]) => axiosPost(...a) } }));

import axios from 'axios';
import { runChannelKeyPull, type ChannelKeyPullDeps, type PulledDecrypt } from './channelKeyPull';
import {
    RouteGate, EpochArbitrationCache, PullFollowups, KEY_EPOCHS_PACE_LIMIT, KEY_EPOCHS_PACE_WINDOW_MS,
    REPULL_LIMIT, REPULL_WINDOW_MS, PullSpacer, type KeyEpochsRow,
} from './channelKeyPullTraffic';
import { HeldBackEnvelopes } from './channelKeyEnvelopes';
import { SingleFlight } from './keyDistributionThrottle';
import { refreshRoster, peekRoster, isRosterFresh, __resetRosterCache } from './serverRosterCache';
import {
    refreshChannelViewers, peekChannelViewers, isChannelViewersFresh, invalidateServerChannelViewers,
    __resetChannelViewerCache, __setViewerPaceLimit, VIEWER_PACE_LIMIT,
} from './channelViewerCache';
import { MAX_DISTRIBUTOR_REFRESHES } from './channelKeyDistributorCheck';

const TOKEN = 'tok';
const SID = '11111111-1111-4111-8111-111111111111';
const R = 'user-r', D = 'user-d', H = 'user-h', X = 'user-x';
const channelIds = (n: number) => Array.from({ length: n }, (_, i) => `00000000-0000-4000-8000-0000000000${String(i + 10)}`);
let CHANNELS = channelIds(15);
/** The newest epoch R's cached channel list knows (one behind while a rotation lands). */
let cachedLatest = 2;
/** Channels listed `view_scope: 'all'` (everyone can see them; only membership is checked). */
let publicChannels = new Set<string>();
const key = (n: number) => Buffer.alloc(32, n).toString('base64');
const fp = (k: string) => `fp:${k}`;
const LATENCY_MS = Number(process.env.STORM_LATENCY_MS ?? 120);

type Route = 'pending' | 'ack' | 'key-epochs' | 'viewers' | 'members' | 'roles' | 'channel-epoch' | 'other';
/** The API's buckets for the routes this loop hits (per user, fixed window, block = window). */
const BUCKETS: Partial<Record<Route, { limit: number; ttl: number }>> = {
    'key-epochs': { limit: 60, ttl: 60_000 },
    viewers: { limit: 20, ttl: 10_000 },
};

function routeOf(url: string): Route {
    if (url.endsWith('/channel-keys/pending')) return 'pending';
    if (url.endsWith('/channel-keys/ack')) return 'ack';
    if (url.endsWith('/key-epochs')) return 'key-epochs';
    if (url.endsWith('/viewers')) return 'viewers';
    if (url.endsWith('/members')) return 'members';
    if (url.endsWith('/roles')) return 'roles';
    if (/\/channels\/[^/]+\/epoch$/.test(url)) return 'channel-epoch';
    return 'other';
}

interface Env { envelope_id: string; channel_id: string; epoch: number; ciphertext_b64: string; sender_user_id: string }

class FakeApi {
    log: { route: Route; t: number }[] = [];
    throttled: { route: Route; t: number }[] = [];
    pending: Env[] = [];
    /** channel:epoch → arbitrated fingerprint (absent = nobody claimed it). */
    fps = new Map<string, string>();
    viewerIds = [R, D, H];
    maxEpoch = 3;
    enforce = false;
    /** Extra latency of the viewers route (a slow per-member resolution, or a client-side pace wait). */
    viewersExtraMs = 0;
    /** Make key-epochs answer 429 until this time. */
    keyEpochs429Until = 0;
    /** Make the viewers route answer 429 until this time. */
    viewers429Until = 0;
    memberIds = [R, D, H, X];
    private windows = new Map<Route, { start: number; count: number; blockedUntil: number }>();
    private seq = 0;

    constructor() {
        axiosGet.mockImplementation((url: string) => this.handle('get', url));
        axiosPost.mockImplementation((url: string, body: unknown) => this.handle('post', url, body));
    }

    post(sender: string, channelId: string, epoch: number, k: string): void {
        const content = JSON.stringify({ type: 'channel_key', channel_id: channelId, epoch, key_b64: k });
        const ct = Buffer.from(JSON.stringify({ sender, content, n: this.seq })).toString('base64');
        this.pending.push({ envelope_id: `env-${this.seq++}`, channel_id: channelId, epoch, ciphertext_b64: ct, sender_user_id: sender });
    }

    private charge(route: Route, t: number): boolean {
        const b = BUCKETS[route];
        if (!b || !this.enforce) return true;
        let w = this.windows.get(route);
        if (w && t < w.blockedUntil) return false;
        if (!w || t - w.start >= b.ttl) { w = { start: t, count: 0, blockedUntil: 0 }; this.windows.set(route, w); }
        w.count += 1;
        if (w.count > b.limit) { w.blockedUntil = t + b.ttl; return false; }
        return true;
    }

    urls: string[] = [];
    private handle(_method: 'get' | 'post', url: string, body?: unknown): Promise<{ data: unknown }> {
        const route = routeOf(url);
        const t = Date.now();
        this.log.push({ route, t });
        this.urls.push(`${t - 1_800_000_000_000} ${url}`);
        const ok = this.charge(route, t) && !(route === 'key-epochs' && t < this.keyEpochs429Until)
            && !(route === 'viewers' && t < this.viewers429Until);
        return new Promise((resolve, reject) => setTimeout(() => {
            if (!ok) {
                this.throttled.push({ route, t });
                reject(Object.assign(new Error('429'), { response: { status: 429, headers: { 'retry-after': '10' } } }));
                return;
            }
            if (route === 'pending') resolve({ data: this.pending.map(e => ({ ...e })) });
            else if (route === 'ack') {
                const ids = new Set((body as { envelope_ids: string[] }).envelope_ids);
                this.pending = this.pending.filter(e => !ids.has(e.envelope_id));
                resolve({ data: { acked: ids.size } });
            } else if (route === 'key-epochs') {
                const rows: KeyEpochsRow[] = CHANNELS.map(c => ({
                    channel_id: c,
                    epochs: Array.from({ length: this.maxEpoch }, (_, i) => i + 1).map(e => ({ epoch: e, fingerprint_b64: this.fps.get(`${c}:${e}`) ?? null })),
                }));
                resolve({ data: rows });
            } else if (route === 'viewers') resolve({ data: { all: false, user_ids: this.viewerIds } });
            else if (route === 'members') resolve({ data: this.memberIds.map(u => ({ user_id: u, username: u })) });
            else if (route === 'roles') resolve({ data: [] });
            else if (route === 'channel-epoch') resolve({ data: { epoch: this.maxEpoch } });
            else resolve({ data: null });
        }, LATENCY_MS + (route === 'viewers' ? this.viewersExtraMs : 0)));
    }

    count(route: Route): number { return this.log.filter(l => l.route === route).length; }
    maxInWindow(route: Route, windowMs: number): number {
        const ts = this.log.filter(l => l.route === route).map(l => l.t);
        let best = 0;
        for (let i = 0, j = 0; i < ts.length; i++) {
            while (ts[i] - ts[j] >= windowMs) j++;
            best = Math.max(best, i - j + 1);
        }
        return best;
    }
}

type Mode = 'legacy' | 'fixed';

function makeClient(mode: Mode) {
    const heldBack = new HeldBackEnvelopes<PulledDecrypt>();
    const flight = new SingleFlight();
    const keys = new Map<string, string>();
    const decrypted = new Set<string>();
    const coolOffs: string[] = [];
    // Counts installs that went ahead as 'unverified' because the refresh bound ran out:
    // the pull reads a count >= MAX_DISTRIBUTOR_REFRESHES for the key, then clears it on install.
    let unverifiedInstalls = 0;
    let exhaustedKey: string | null = null;
    const distributorRefreshCount = new (class extends Map<string, number> {
        get(k: string) { const v = super.get(k); exhaustedKey = v !== undefined && v >= MAX_DISTRIBUTOR_REFRESHES ? k : null; return v; }
        delete(k: string) { if (exhaustedKey === k) { unverifiedInstalls++; exhaustedKey = null; } return super.delete(k); }
    })();
    const envelopeFailureCount = new Map<string, number>();
    let pulls = 0;
    let followupRepulls = 0;
    const reasks: { channelId: string; epochs?: number[] }[] = [];
    const deps = {} as ChannelKeyPullDeps;
    // The fixed client spaces consecutive pulls of a server (PullSpacer), as Dashboard does.
    const spacer = mode === 'fixed' ? new PullSpacer() : null;
    const pull = (sid: string) => flight.run(sid, async () => { if (spacer) await spacer.wait(sid); pulls++; return runChannelKeyPull(deps, sid); });
    let arbitrationRound: ChannelKeyPullDeps['arbitrationRound'];
    let arbitrationRetryInMs: ChannelKeyPullDeps['arbitrationRetryInMs'];
    let followups: ChannelKeyPullDeps['followups'];
    if (mode === 'fixed') {
        const gate = new RouteGate({ limit: KEY_EPOCHS_PACE_LIMIT, windowMs: KEY_EPOCHS_PACE_WINDOW_MS });
        const cache = new EpochArbitrationCache({
            gate,
            fetch: async (sid) => (await axios.get(`/v1/servers/${sid}/key-epochs`)).data as KeyEpochsRow[],
        });
        followups = new PullFollowups({
            refreshRoster: (sid) => refreshRoster(sid, TOKEN, { force: true }),
            refreshViewers: (sid, cid) => refreshChannelViewers(sid, cid, TOKEN, { force: true }),
            repull: (sid) => { followupRepulls++; return pull(sid); },
        });
        arbitrationRound = (sid) => cache.round(sid);
        arbitrationRetryInMs = (sid) => cache.retryInMs(sid);
    } else {
        // The old pull: one read per pull that meets a conflict, its answer always
        // "consulted" (a failed read counted as "not picked"); each pull's refresh
        // fired at once, followed by its own re-pull.
        arbitrationRound = (sid) => {
            let memo: Map<string, string | null> | null = null;
            return async (c, e) => {
                if (!memo) {
                    memo = new Map();
                    try {
                        const r = await axios.get(`/v1/servers/${sid}/key-epochs`);
                        for (const row of r.data as KeyEpochsRow[]) for (const ep of row.epochs) memo.set(`${row.channel_id}:${ep.epoch}`, ep.fingerprint_b64 ?? null);
                    } catch { /* left empty */ }
                }
                return { fingerprint: memo.get(`${c}:${e}`) ?? null, consulted: true };
            };
        };
        arbitrationRetryInMs = () => 0;
        followups = {
            isRefreshing: () => false,
            refreshedSince: () => false,
            repullAfter: () => {},
            request: (sid, what) => {
                void Promise.allSettled([
                    // The old pull forced a roster refresh on EVERY 'refresh' verdict.
                    refreshRoster(sid, TOKEN, { force: true }),
                    ...[...what.channels].map(c => refreshChannelViewers(sid, c, TOKEN, { force: true })),
                ]).then(() => pull(sid));
            },
        };
    }
    Object.assign(deps, {
        token: TOKEN, deviceId: 'dev-r', userId: R,
        http: axios,
        heldBack,
        decryptMessage: async (ct: string) => {
            if (decrypted.has(ct)) throw new Error('[E2EE:REPLAY] envelope already opened');
            decrypted.add(ct);
            const o = JSON.parse(Buffer.from(ct, 'base64').toString());
            return { contentJson: o.content, senderUserId: o.sender, senderPub: `pub-${o.sender}`, senderDeviceId: `dev-${o.sender}` };
        },
        setChannelKey: async (c: string, e: number, k: string, _r: string, winner?: string) => {
            const held = keys.get(`${c}:${e}`);
            if (held === undefined) { keys.set(`${c}:${e}`, k); return 'stored'; }
            if (held === k) return 'duplicate';
            if (winner !== undefined && fp(k) === winner) { keys.set(`${c}:${e}`, k); return 'stored'; }
            return 'conflict';
        },
        listChannelEpochs: async (c: string) => [...keys.keys()].filter(x => x.startsWith(`${c}:`)).map(x => Number(x.split(':')[1])),
        ensureUserKnown: async () => {},
        refreshOwnDevicesIfUnknown: async () => {},
        pinAndDetect: () => 'ok',
        channelOf: (_s: string, c: string) => (CHANNELS.includes(c) ? { latest_epoch: cachedLatest, view_scope: publicChannels.has(c) ? 'all' as const : 'restricted' as const } : null),
        rosterFacts: (s: string) => {
            const r = peekRoster(s);
            return r ? { memberIds: new Set(r.members.map(m => m.user_id)), fresh: isRosterFresh(s) } : null;
        },
        viewerFacts: (s: string, c: string) => {
            const e = peekChannelViewers(c);
            return e && e.serverId === s ? { viewers: e.viewers, fresh: isChannelViewersFresh(c) } : null;
        },
        distributorRefreshCount,
        // Legacy: no memory of when an envelope was held - wall-clock freshness, every round counted (the old pull).
        refreshHeldAt: mode === 'legacy' ? new (class extends Map<string, number> { set() { return this; } })() : new Map<string, number>(),
        heldConflicts: new Map<string, number>(),
        envelopeFailureCount,
        arbitrationRound,
        arbitrationRetryInMs,
        followups,
        recordDelivery: () => {},
        coolOff: (c: string) => { coolOffs.push(c); },
        clearCoolOff: () => {},
        onKeyStored: () => {},
        onKeyDuplicate: () => {},
        maybeFileKeyRequest: (_s: string, channelId: string, epochs?: number[]) => { reasks.push({ channelId, epochs }); },
        afterAck: () => {},
        afterInstall: () => {},
        log: { log: () => {}, warn: () => {} },
    } satisfies Partial<ChannelKeyPullDeps>);
    return { pull, keys, coolOffs, heldBack, reasks, get pulls() { return pulls; }, get followupRepulls() { return followupRepulls; }, get unverifiedInstalls() { return unverifiedInstalls; } };
}

async function seedStaleCaches(api: FakeApi, pacer: boolean): Promise<void> {
    // R's view of the server from before D and H could see these channels
    // (cached the last time R opened them).
    __setViewerPaceLimit(Number.POSITIVE_INFINITY);
    api.viewerIds = [R, X];
    void refreshRoster(SID, TOKEN, { force: true });
    for (const c of CHANNELS) void refreshChannelViewers(SID, c, TOKEN, { force: true });
    await vi.advanceTimersByTimeAsync(LATENCY_MS * 2);
    // The permission change that granted D and H marks them stale (kept for display).
    invalidateServerChannelViewers(SID);
    api.viewerIds = [R, D, H, X];
    if (pacer) __setViewerPaceLimit(VIEWER_PACE_LIMIT);
    await vi.advanceTimersByTimeAsync(11_000); // the cached roster ages past its 10 s freshness too
    api.log = [];
}

/**
 * `bursts` rotations, 20 s apart (three permission edits in a minute, say).
 * In each, every channel rotates to the next epoch e: R raced the rotation and
 * still holds its own (losing) epoch-e key when the winner D's envelope lands
 * (a conflict the pull arbitrates; D's claim is registered just before D
 * posts), D posts one channel every 350 ms, and H re-serves e 2 s later.
 * In the first burst H also re-serves epoch 2, of which R holds a different,
 * never-claimed copy (the split-brain: arbitration has no answer).
 */
async function runBurst(mode: Mode, opts: { enforce?: boolean; channels?: number; bursts?: number; pacer?: boolean } = {}) {
    CHANNELS = channelIds(opts.channels ?? 15);
    cachedLatest = 2;
    const api = new FakeApi();
    const client = makeClient(mode);
    for (const c of CHANNELS) { client.keys.set(`${c}:1`, key(1)); client.keys.set(`${c}:2`, key(200)); }
    await seedStaleCaches(api, opts.pacer ?? true);
    api.enforce = !!opts.enforce;
    const bursts = opts.bursts ?? 1;
    const t0 = Date.now();
    for (let b = 0; b < bursts; b++) {
        const e = 3 + b;
        const at = 1_000 + b * 20_000;
        setTimeout(() => {
            cachedLatest = e - 1;
            api.maxEpoch = e;
            for (const c of CHANNELS) client.keys.set(`${c}:${e}`, key(100 + e)); // R's losing mint
        }, at - 1);
        CHANNELS.forEach((c, i) => setTimeout(() => {
            api.fps.set(`${c}:${e}`, fp(key(e)));
            api.post(D, c, e, key(e));
            void client.pull(SID);
        }, at + i * 350));
        CHANNELS.forEach((c, i) => setTimeout(() => {
            if (b === 0) api.post(H, c, 2, key(2));
            api.post(H, c, e, key(e));
            void client.pull(SID);
        }, at + 2_000 + i * 350));
    }
    await vi.advanceTimersByTimeAsync(60_000);
    return { api, client, elapsed: Date.now() - t0, lastEpoch: 2 + bursts };
}

function summary(api: FakeApi) {
    return {
        pending: api.count('pending'),
        keyEpochs: api.count('key-epochs'),
        keyEpochsPer60s: api.maxInWindow('key-epochs', 60_000),
        viewers: api.count('viewers'),
        viewersPer10s: api.maxInWindow('viewers', 10_000),
        rosterPairs: api.count('members'),
        acks: api.count('ack'),
        throttled: api.throttled.length,
    };
}

describe('channel-key pull: key-burst request storm (2026-11-28)', () => {
    beforeEach(() => {
        vi.useFakeTimers({ now: 1_800_000_000_000 });
        axiosGet.mockReset();
        axiosPost.mockReset();
        __resetRosterCache();
        __resetChannelViewerCache();
    });
    afterEach(() => {
        vi.useRealTimers();
    });

    // 25 restricted channels, three rotations in one minute.
    const BIG = { channels: 25, bursts: 3 } as const;

    it('BEFORE (staging .298): one minute of bursts trips the viewers AND key-epochs buckets', async () => {
        const { api, client } = await runBurst('legacy', { ...BIG, pacer: false });
        const s = summary(api);
        console.log('[storm] legacy', JSON.stringify({ ...s, pulls: client.pulls }));
        expect(s.viewersPer10s).toBeGreaterThan(20);    // bucket 20 / 10 s
        expect(s.keyEpochsPer60s).toBeGreaterThan(60);  // bucket 60 / 60 s: one read per pull that met a conflict
        expect(s.rosterPairs).toBeGreaterThanOrEqual(BIG.channels); // a forced roster refresh per refresh round
    });

    it('BEFORE, against a server that enforces those buckets: 429s', async () => {
        const { api } = await runBurst('legacy', { ...BIG, pacer: false, enforce: true });
        const routes = new Set(api.throttled.map(t => t.route));
        expect(routes.has('viewers')).toBe(true);
        expect(routes.has('key-epochs')).toBe(true);
    });

    it('AFTER: every bucket keeps headroom, every rotated key installs, none goes in unverified', async () => {
        const { api, client, lastEpoch } = await runBurst('fixed', BIG);
        const legacy = summary((await (async () => {
            __resetRosterCache(); __resetChannelViewerCache();
            return runBurst('legacy', { ...BIG, pacer: false });
        })()).api);
        const s = summary(api);
        console.log('[storm] fixed', JSON.stringify({ ...s, pulls: client.pulls, followupRepulls: client.followupRepulls }));
        expect(s.viewersPer10s).toBeLessThanOrEqual(16);
        expect(s.viewers).toBe(BIG.channels);                     // one refresh per channel, no repeats
        expect(s.keyEpochsPer60s).toBeLessThanOrEqual(12);        // was 78
        expect(s.rosterPairs).toBe(0);                            // the roster was never the stale part here
        expect(s.pending).toBeLessThan(legacy.pending);           // fewer pending-list GETs too
        for (const c of CHANNELS) expect(client.keys.get(`${c}:${lastEpoch}`)).toBe(key(lastEpoch));
        expect(client.unverifiedInstalls).toBe(0);
        // The split-brain epoch-2 copies were judged and given up on (bounded); R's own copy is untouched.
        for (const c of CHANNELS) expect(client.keys.get(`${c}:2`)).toBe(key(200));
        expect(api.pending).toHaveLength(0);
        expect(client.followupRepulls).toBeLessThanOrEqual(REPULL_LIMIT * Math.ceil(60_000 / REPULL_WINDOW_MS));
    });

    it('AFTER, against a server that enforces the buckets: zero 429s and the same result', async () => {
        const { api, client, lastEpoch } = await runBurst('fixed', { ...BIG, enforce: true });
        expect(api.throttled).toHaveLength(0);
        for (const c of CHANNELS) expect(client.keys.get(`${c}:${lastEpoch}`)).toBe(key(lastEpoch));
        expect(api.pending).toHaveLength(0);
    });
});

describe('channel-key pull: the security properties the storm wore down', () => {
    beforeEach(() => {
        vi.useFakeTimers({ now: 1_800_000_000_000 });
        axiosGet.mockReset();
        axiosPost.mockReset();
        __resetRosterCache();
        __resetChannelViewerCache();
        CHANNELS = channelIds(1);
        cachedLatest = 2;
    });
    afterEach(() => { vi.useRealTimers(); });

    /**
     * A distributor who is NOT a viewer of a restricted channel (fresh data says
     * so) sends its newest-epoch key while the viewer refresh is slow (a loaded
     * API, or the viewer pacer holding the request). Pull triggers keep coming.
     */
    async function nonViewerKey(mode: Mode) {
        const api = new FakeApi();
        const client = makeClient(mode);
        const [c] = CHANNELS;
        client.keys.set(`${c}:2`, key(2));
        await seedStaleCaches(api, true);
        api.viewerIds = [R, X];          // D can NOT see the channel
        api.viewersExtraMs = 3_000;
        api.maxEpoch = 3;
        api.post(D, c, 3, key(66));
        for (let i = 0; i < 8; i++) setTimeout(() => { void client.pull(SID); }, i * 350); // other envelopes_ready pushes
        await vi.advanceTimersByTimeAsync(30_000);
        return { client, c };
    }

    it('BEFORE: pulls during a slow refresh burn the refresh bound and the non-viewer\'s key goes in "unverified"', async () => {
        const { client, c } = await nonViewerKey('legacy');
        expect(client.keys.get(`${c}:3`)).toBe(key(66));
        expect(client.unverifiedInstalls).toBe(1);
    });

    it('AFTER: the pull waits for the refresh it already asked for, then rejects the key on fresh data', async () => {
        const { client, c } = await nonViewerKey('fixed');
        expect(client.keys.get(`${c}:3`)).toBeUndefined();
        expect(client.unverifiedInstalls).toBe(0);
    });

    /** The winner's envelope for a conflicted epoch arrives while key-epochs is throttled. */
    async function winnerDuringThrottle(mode: Mode) {
        const api = new FakeApi();
        const client = makeClient(mode);
        const [c] = CHANNELS;
        client.keys.set(`${c}:2`, key(200));          // R's losing copy
        api.fps.set(`${c}:2`, fp(key(2)));            // the server says D's key won
        await seedStaleCaches(api, true);
        api.keyEpochs429Until = Date.now() + 8_000;   // the account's key-epochs bucket is blocked
        api.post(D, c, 2, key(2));
        for (let i = 0; i < 6; i++) setTimeout(() => { void client.pull(SID); }, i * 1_200);
        await vi.advanceTimersByTimeAsync(40_000);
        return { api, client, c };
    }

    it('BEFORE: three throttled arbitration reads count as "not the winner" and ACK the winner\'s only copy', async () => {
        const { api, client, c } = await winnerDuringThrottle('legacy');
        expect(api.pending).toHaveLength(0);                 // acked…
        expect(client.keys.get(`${c}:2`)).toBe(key(200));    // …without installing the winner
        expect(client.coolOffs).toContain(c);
    });

    it('AFTER: a throttled read is no evidence; the envelope is held and the winner installs once the block lifts', async () => {
        const { api, client, c } = await winnerDuringThrottle('fixed');
        expect(client.keys.get(`${c}:2`)).toBe(key(2));
        expect(api.pending).toHaveLength(0);
        expect(client.coolOffs).not.toContain(c);
    });
});

describe('security review 2026-11-28 (findings 1, 2, 4)', () => {
    beforeEach(() => {
        vi.useFakeTimers({ now: 1_800_000_000_000 });
        axiosGet.mockReset();
        axiosPost.mockReset();
        __resetRosterCache();
        __resetChannelViewerCache();
        cachedLatest = 2;
        publicChannels = new Set();
    });
    afterEach(() => { vi.useRealTimers(); publicChannels = new Set(); });

    /**
     * Finding 1: D is NOT a member any more (a fresh roster says so) and sends the newest key of a PUBLIC
     * channel (only membership decides). In the same pull H - a member R's stale viewer sets predate - sends
     * keys for 60 restricted channels in two waves. Each refresh round covers the roster AND 30 viewer sets:
     * the viewer pacer (16 / 10 s) ends it ~10 s after the roster landed, past the roster's 10 s freshness.
     * Two such rounds used to reach MAX_DISTRIBUTOR_REFRESHES and install D's key 'unverified'.
     */
    it('finding 1: a refresh round whose data aged out while it ran is still the evidence - no unverified install', async () => {
        CHANNELS = channelIds(61);
        const [pub, ...restricted] = CHANNELS;
        publicChannels = new Set([pub]);
        const api = new FakeApi();
        const client = makeClient('fixed');
        api.memberIds = [R, H, X];   // D is not a member (R's cached roster never had D either)
        await seedStaleCaches(api, true);
        api.viewerIds = [R, H, X];
        api.maxEpoch = 3;
        api.post(D, pub, 3, key(66));
        // H answers in two waves, so the SECOND round (roster again + 30 more viewer sets) is just as long.
        restricted.slice(0, 30).forEach(c => api.post(H, c, 3, key(3)));
        void client.pull(SID);
        // (posted mid-round; picked up by the round's own re-pull - its push arrives late)
        setTimeout(() => { restricted.slice(30).forEach(c => api.post(H, c, 3, key(3))); }, 9_000);
        await vi.advanceTimersByTimeAsync(90_000);
        expect(client.unverifiedInstalls).toBe(0);
        expect(client.keys.get(`${pub}:3`)).toBeUndefined();
        for (const c of restricted) expect(client.keys.get(`${c}:3`)).toBe(key(3));
    });

    it('finding 1: repeated FAILED refresh rounds never end in an unverified install', async () => {
        CHANNELS = channelIds(1);
        const api = new FakeApi();
        const client = makeClient('fixed');
        await seedStaleCaches(api, true);
        api.viewerIds = [R, X];      // D can not see it
        api.viewers429Until = Date.now() + 10 * 60_000;
        api.maxEpoch = 3;
        api.post(D, CHANNELS[0], 3, key(66));
        void client.pull(SID);
        await vi.advanceTimersByTimeAsync(5 * 60_000);
        expect(client.unverifiedInstalls).toBe(0);
        expect(client.keys.get(`${CHANNELS[0]}:3`)).toBeUndefined();
    });

    /**
     * Finding 2: the server retires a rogue newest epoch (epoch-retire.ts deletes its meta) and the next
     * rotation re-mints the SAME epoch number with a new key. A cached fingerprint for it is stale.
     */
    it('finding 2: a re-minted epoch resolves against the NEW fingerprint, not a cached retired one', async () => {
        CHANNELS = channelIds(1);
        cachedLatest = 3;
        const [c] = CHANNELS;
        const api = new FakeApi();
        const client = makeClient('fixed');
        await seedStaleCaches(api, true);
        api.maxEpoch = 3;
        // Step 1: R holds its own losing mint; the (rogue) winner X arrives and is installed via arbitration.
        client.keys.set(`${c}:3`, key(200));
        api.fps.set(`${c}:3`, fp(key(77)));
        api.post(D, c, 3, key(77));
        void client.pull(SID);
        await vi.advanceTimersByTimeAsync(3_000);
        expect(client.keys.get(`${c}:3`)).toBe(key(77));
        // Step 2: epoch 3 retired and re-minted by H with key Y.
        api.fps.set(`${c}:3`, fp(key(88)));
        api.post(H, c, 3, key(88));
        for (let i = 0; i < 6; i++) setTimeout(() => { void client.pull(SID); }, i * 1_200);
        await vi.advanceTimersByTimeAsync(60_000);
        expect(client.keys.get(`${c}:3`)).toBe(key(88));
        expect(client.coolOffs).not.toContain(c);
    });

    it('2026-12-01: a key that LOST arbitration is acked on the first pull, not left on the server for days', async () => {
        CHANNELS = channelIds(1);
        cachedLatest = 3;
        const [c] = CHANNELS;
        const api = new FakeApi();
        const client = makeClient('fixed');
        await seedStaleCaches(api, true);
        api.maxEpoch = 3;
        client.keys.set(`${c}:3`, key(88));           // R holds the winner…
        api.fps.set(`${c}:3`, fp(key(88)));           // …and the server says so
        api.post(H, c, 3, key(77));                    // a storm-era LOSING copy arrives
        void client.pull(SID);
        await vi.advanceTimersByTimeAsync(5_000);
        expect(api.pending).toHaveLength(0);           // acked at once (was: held, re-served on every pull)
        expect(client.keys.get(`${c}:3`)).toBe(key(88)); // the winner is untouched
        expect(client.coolOffs).not.toContain(c);
    });

    it('finding 2: an envelope carrying the RETIRED key never overwrites the current winner', async () => {
        CHANNELS = channelIds(1);
        cachedLatest = 3;
        const [c] = CHANNELS;
        const api = new FakeApi();
        const client = makeClient('fixed');
        await seedStaleCaches(api, true);
        api.maxEpoch = 3;
        client.keys.set(`${c}:3`, key(200));
        api.fps.set(`${c}:3`, fp(key(77)));
        api.post(D, c, 3, key(77));
        void client.pull(SID);
        await vi.advanceTimersByTimeAsync(3_000);
        // Retired + re-minted: R gets the new winner Y installed (its own pull), then a late copy of X arrives.
        api.fps.set(`${c}:3`, fp(key(88)));
        client.keys.set(`${c}:3`, key(88));
        api.post(H, c, 3, key(77));
        for (let i = 0; i < 6; i++) setTimeout(() => { void client.pull(SID); }, i * 1_200);
        await vi.advanceTimersByTimeAsync(60_000);
        expect(client.keys.get(`${c}:3`)).toBe(key(88));
    });

    /**
     * Finding 4: a held conflict envelope evicted from the held-back store comes back as a REPLAY; R holds
     * ITS OWN key for the epoch, so the replay path used to ack silently - destroying the winner's copy
     * without asking anyone for it again.
     */
    it('finding 4: a held conflict envelope that is evicted is re-asked for, not silently acked', async () => {
        CHANNELS = channelIds(1);
        cachedLatest = 3;
        const [c] = CHANNELS;
        const api = new FakeApi();
        const client = makeClient('fixed');
        await seedStaleCaches(api, true);
        api.maxEpoch = 3;
        client.keys.set(`${c}:3`, key(200));         // R's own copy; nobody has claimed epoch 3 yet
        api.post(D, c, 3, key(77));
        void client.pull(SID);
        await vi.advanceTimersByTimeAsync(2_000);
        client.heldBack.clear();                     // evicted / expired
        void client.pull(SID);
        await vi.advanceTimersByTimeAsync(2_000);
        expect(client.reasks.map(r => `${r.channelId}:${r.epochs?.join(',')}`)).toContain(`${c}:3`);
    });
});

describe.runIf(process.env.STORM_TABLE)('storm table (diagnostic, STORM_TABLE=1)', () => {
    beforeEach(() => {
        vi.useFakeTimers({ now: 1_800_000_000_000 });
        __resetRosterCache();
        __resetChannelViewerCache();
    });
    afterEach(() => { vi.useRealTimers(); });
    for (const [n, bursts] of [[15, 1], [25, 1], [15, 3], [25, 3]] as const) {
        for (const [label, mode, pacer] of [['legacy .298 (no pacer)', 'legacy', false], ['legacy 660ae6ca4 (pacer)', 'legacy', true], ['fixed', 'fixed', true]] as const) {
            it(`${label}, ${n} restricted channels, ${bursts} burst(s)`, async () => {
                const { api, client, lastEpoch } = await runBurst(mode, { channels: n, bursts, pacer });
                console.log(`[table] ${label} n=${n} bursts=${bursts} latency=${LATENCY_MS}`, JSON.stringify({
                    ...summary(api), pulls: client.pulls, followupRepulls: client.followupRepulls, unverifiedInstalls: client.unverifiedInstalls, leftPending: api.pending.length,
                    newestInstalled: CHANNELS.filter(c => client.keys.get(`${c}:${lastEpoch}`) === key(lastEpoch)).length,
                }));
                if (process.env.STORM_URLS) console.log(api.urls.filter(u => /viewers|key-epochs|members/.test(u)).join('\n'));
            });
        }
    }
});
