/**
 * Request discipline for the channel-key PULL (utils/channelKeyPull.ts) and the
 * repair sweep's key-epochs read (2026-11-28 "That was a lot at once" storm).
 *
 * ── What went wrong ─────────────────────────────────────────────────────────
 * Captured live from the throttle store on staging 0.1.7-staging.298: one user
 * tripped `key-epochs` (61 in a minute, bucket 60/60 s), `channels/:cid/viewers`
 * (21 in 10 s, bucket 20/10 s) and `key-requests` (11 in 10 s, bucket 10/10 s)
 * within one minute, and two other members of the same server tripped viewers
 * at the same second. The trigger is a key burst into a server (a rotation
 * after a member leaves, or several holders answering a re-ask): one envelope
 * per channel, each pushing `envelopes_ready`, each starting a pull. The pull
 * itself had three per-PULL costs that multiply by the number of pulls:
 *
 *  1. Epoch conflicts: the pull fetched `GET /servers/:sid/key-epochs` (EVERY
 *     epoch of EVERY channel) once per pull that met a conflicting epoch, with
 *     no memory between pulls. A burst is dozens of pulls → dozens of reads.
 *     Worse, a failed or throttled read counted as "arbitration did not pick
 *     this envelope", so three 429s in a row ACKed (destroyed) the winner's
 *     only copy — the exact loss the arbitration step exists to prevent.
 *  2. Distributor check: every pull that met a 'refresh' verdict (negative from
 *     stale viewer / roster data) started its OWN forced refresh of the roster
 *     and of every such channel's viewers, then its own re-pull. Pulls arriving
 *     ~350 ms apart re-met the same held envelopes before the first refresh had
 *     answered, so each of them fired the same refreshes again AND advanced the
 *     per-(channel, epoch, distributor) refresh counter — which, after
 *     MAX_DISTRIBUTOR_REFRESHES, installs the key 'unverified'. The counter was
 *     counting PULLS, not refreshes: a burst burned it before any fresh data
 *     arrived, silently skipping the check it bounds.
 *  3. The sweep: a failed key-epochs read (429 included) released the sweep gate
 *     at once, so every following trigger re-read straight into the block.
 *
 * ── The pieces here ─────────────────────────────────────────────────────────
 *  • RouteGate — a client-side sliding-window budget under a route's per-USER
 *    bucket, plus a Retry-After–aware back-off on 429. One per route, shared by
 *    every caller (the bucket is per user and per route, across all servers).
 *  • EpochArbitrationCache — ONE key-epochs read per server serves every pull
 *    round that begins before it lands, and reads are spaced at least
 *    ARBITRATION_REFETCH_MS apart per server. An answer is only given for a read
 *    that completed during the asking pull ("consulted"); otherwise the pull
 *    holds the envelope and pulls again. Nothing older is acted on: a claimed
 *    fingerprint is NOT immutable — the API retires a rogue newest epoch
 *    (apps/api/src/servers/epoch-retire.ts deletes its meta) and the next
 *    rotation re-mints the same epoch number with a new key — so a remembered
 *    fingerprint could install a retired key over the winner, or count the
 *    winner's envelope as "not picked". Every read REPLACES the server's map.
 *  • PullFollowups — the "refresh then pull again" step, per server: refreshes
 *    are coalesced (a target already queued or in flight is not refreshed
 *    again, and the pull does not count it again), ONE re-pull follows them,
 *    a failed refresh waits (Retry-After / back-off) before that re-pull, and
 *    re-pulls per server are capped per minute.
 *
 * Nothing here decides whether a key is accepted. The fail-closed verdicts
 * (F1 distributor identity, the distributor-access check, F6 registry check,
 * conflict arbitration) are unchanged and still run on every envelope; this
 * only changes how often the network is asked for the data they read.
 */
import { HandshakeBackoff, classifyHandshakeError, parseRetryAfterMs } from './keyDistributionThrottle';

// ── RouteGate ───────────────────────────────────────────────────────────────

/** key-epochs: the API allows 60 per 60 s per user (all devices of the account). */
export const KEY_EPOCHS_PACE_LIMIT = 45;
export const KEY_EPOCHS_PACE_WINDOW_MS = 60_000;

export class RouteGate {
    private stamps: number[] = [];
    private readonly limit: number;
    private readonly windowMs: number;
    private readonly now: () => number;
    private readonly backoff: HandshakeBackoff;

    constructor(opts: { limit: number; windowMs: number; now?: () => number; backoff?: HandshakeBackoff }) {
        this.limit = opts.limit;
        this.windowMs = opts.windowMs;
        this.now = opts.now ?? Date.now;
        this.backoff = opts.backoff ?? new HandshakeBackoff({ now: this.now, baseMs: 5_000, maxMs: 60_000 });
    }

    private prune(t: number): void {
        while (this.stamps.length && t - this.stamps[0] >= this.windowMs) this.stamps.shift();
    }

    /** ms until a request may start (0 = now). */
    waitMs(t: number = this.now()): number {
        const blocked = this.backoff.remainingMs();
        if (blocked > 0) return blocked;
        this.prune(t);
        if (this.stamps.length < this.limit) return 0;
        return Math.max(1, this.stamps[0] + this.windowMs - t);
    }

    /** Claim a slot now, or false (blocked by a 429 back-off or the window is full). Never waits. */
    tryTake(t: number = this.now()): boolean {
        if (this.waitMs(t) > 0) return false;
        this.stamps.push(t);
        return true;
    }

    /** A request through this gate failed: a 429 blocks the route (Retry-After honoured). */
    onError(e: unknown): void {
        if (classifyHandshakeError(e) === 'throttled') this.backoff.onFailure(parseRetryAfterMs(e));
    }

    onSuccess(): void {
        this.backoff.onSuccess();
    }

    inWindow(t: number = this.now()): number {
        this.prune(t);
        return this.stamps.length;
    }

    clear(): void {
        this.stamps = [];
    }
}

// ── EpochArbitrationCache ───────────────────────────────────────────────────

/** An epoch whose fingerprint the server did not know is re-read at most this often per server. */
export const ARBITRATION_REFETCH_MS = 5_000;

export interface KeyEpochsRow {
    channel_id: string;
    epochs: { epoch: number; fingerprint_b64?: string | null }[];
}

export interface ArbitrationAnswer {
    /** The arbitrated fingerprint for (channel, epoch), or null when the server has none (or none is known). */
    fingerprint: string | null;
    /** True when the server's answer for this pull is real evidence: a read completed during this pull. */
    consulted: boolean;
}

interface ServerArbitration {
    fps: Map<string, string>;
    /** Bumped by every completed read (ok or not); a pull round compares against it. */
    seq: number;
    okSeq: number;
    lastAttemptAt: number;
    inflight: Promise<boolean> | null;
}

export class EpochArbitrationCache {
    private readonly servers = new Map<string, ServerArbitration>();
    private readonly fetchRows: (serverId: string) => Promise<KeyEpochsRow[]>;
    private readonly gate: RouteGate;
    private readonly now: () => number;
    private readonly refetchMs: number;

    constructor(opts: {
        fetch: (serverId: string) => Promise<KeyEpochsRow[]>;
        gate: RouteGate;
        now?: () => number;
        refetchMs?: number;
    }) {
        this.fetchRows = opts.fetch;
        this.gate = opts.gate;
        this.now = opts.now ?? Date.now;
        this.refetchMs = opts.refetchMs ?? ARBITRATION_REFETCH_MS;
    }

    private entry(serverId: string): ServerArbitration {
        let e = this.servers.get(serverId);
        if (!e) {
            e = { fps: new Map(), seq: 0, okSeq: 0, lastAttemptAt: -Infinity, inflight: null };
            this.servers.set(serverId, e);
        }
        return e;
    }

    /** Take a FULL key-epochs answer as this server's map (replaces it: retired epochs disappear). */
    ingest(serverId: string, rows: readonly KeyEpochsRow[]): void {
        const e = this.entry(serverId);
        e.fps = new Map();
        for (const c of rows ?? []) {
            for (const ep of c?.epochs ?? []) {
                if (typeof ep?.fingerprint_b64 === 'string' && ep.fingerprint_b64) e.fps.set(`${c.channel_id}:${ep.epoch}`, ep.fingerprint_b64);
            }
        }
    }

    /** Note a read the sweep made itself, so pulls in the next moments do not repeat it. */
    noteRead(serverId: string, rows: readonly KeyEpochsRow[]): void {
        const e = this.entry(serverId);
        this.ingest(serverId, rows);
        e.seq += 1;
        e.okSeq = e.seq;
        e.lastAttemptAt = this.now();
    }

    /**
     * One pull's lookup function. "Consulted" means a read for this server
     * completed after the round began: the server's answer is fresh for this
     * pull, as the old once-per-pull read was.
     */
    round(serverId: string): (channelId: string, epoch: number) => Promise<ArbitrationAnswer> {
        const startSeq = this.entry(serverId).seq;
        return async (channelId: string, epoch: number) => {
            const e = this.entry(serverId);
            const key = `${channelId}:${epoch}`;
            if (e.inflight) await e.inflight;
            else if (e.okSeq <= startSeq) {
                const t = this.now();
                if (t - e.lastAttemptAt >= this.refetchMs && this.gate.tryTake(t)) {
                    e.lastAttemptAt = t;
                    e.inflight = (async () => {
                        try {
                            const rows = await this.fetchRows(serverId);
                            this.ingest(serverId, rows);
                            this.gate.onSuccess();
                            e.seq += 1;
                            e.okSeq = e.seq;
                            return true;
                        } catch (err) {
                            this.gate.onError(err);
                            e.seq += 1;
                            return false;
                        } finally {
                            e.inflight = null;
                        }
                    })();
                    await e.inflight;
                }
            }
            const consulted = e.okSeq > startSeq;
            // Never act on an answer older than this pull: it may name a retired epoch's key.
            return { fingerprint: consulted ? (e.fps.get(key) ?? null) : null, consulted };
        };
    }

    /** When an unconsulted lookup for this server could consult again. */
    retryInMs(serverId: string): number {
        const e = this.entry(serverId);
        const t = this.now();
        return Math.max(0, e.lastAttemptAt + this.refetchMs - t, this.gate.waitMs(t));
    }

    forget(serverId: string): void { this.servers.delete(serverId); }
    clear(): void { this.servers.clear(); }
}

// ── PullFollowups ───────────────────────────────────────────────────────────

/**
 * Re-pulls a single server may get from this scheduler per window: a safety
 * net only. What bounds them in practice is the refresh counter (two rounds per
 * channel, epoch and distributor), the conflict give-up bound, the arbitration
 * read spacing and the failed-refresh back-off; this cap stops anything those
 * miss from becoming a loop (one every 3 s on average, at most).
 */
export const REPULL_LIMIT = 20;
export const REPULL_WINDOW_MS = 60_000;
/**
 * A refresh run starts this long after the first request that queued it, so a
 * burst's envelopes (one channel every ~350 ms) share runs — and re-pulls —
 * instead of each paying for its own.
 */
export const REFRESH_COALESCE_MS = 750;
/** Back-off before the re-pull after a refresh that FAILED (doubling, capped). */
export const REFRESH_RETRY_BASE_MS = 2_000;
export const REFRESH_RETRY_MAX_MS = 30_000;

export type RefreshTarget = 'roster' | { channelId: string };
const ROSTER_TARGET = '\u0000roster';

interface FollowupState {
    queuedRoster: boolean;
    queuedChannels: Set<string>;
    inflightRoster: boolean;
    inflightChannels: Set<string>;
    running: boolean;
    startTimer: unknown;
    timer: { at: number; handle: unknown } | null;
    repullStamps: number[];
    failures: number;
    /** Start time of the latest SUCCESSFUL round per target ('roster' / channel id). */
    okStartedAt: Map<string, number>;
}

export interface PullFollowupsDeps {
    refreshRoster: (serverId: string) => Promise<unknown>;
    refreshViewers: (serverId: string, channelId: string) => Promise<unknown>;
    /**
     * Optional: refresh many channels in one call (`GET /servers/:sid/channel-viewers?ids=`,
     * utils/channelViewerCache refreshChannelViewersBatch). Must resolve to one settled
     * result per channel, in order. When absent, `refreshViewers` runs per channel.
     */
    refreshViewersMany?: (serverId: string, channelIds: string[]) => Promise<PromiseSettledResult<unknown>[]>;
    repull: (serverId: string) => unknown;
    now?: () => number;
    setTimer?: (fn: () => void, ms: number) => unknown;
    clearTimer?: (handle: unknown) => void;
}

export class PullFollowups {
    private readonly servers = new Map<string, FollowupState>();
    private readonly deps: PullFollowupsDeps;
    private readonly now: () => number;
    private readonly setTimer: (fn: () => void, ms: number) => unknown;
    private readonly clearTimer: (handle: unknown) => void;
    private generation = 0;

    constructor(deps: PullFollowupsDeps) {
        this.deps = deps;
        this.now = deps.now ?? Date.now;
        this.setTimer = deps.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
        this.clearTimer = deps.clearTimer ?? (h => clearTimeout(h as ReturnType<typeof setTimeout>));
    }

    private state(serverId: string): FollowupState {
        let s = this.servers.get(serverId);
        if (!s) {
            s = { queuedRoster: false, queuedChannels: new Set(), inflightRoster: false, inflightChannels: new Set(), running: false, startTimer: null, timer: null, repullStamps: [], failures: 0, okStartedAt: new Map() };
            this.servers.set(serverId, s);
        }
        return s;
    }

    /** A refresh of this target is queued or in flight: its re-pull will re-judge whatever waits on it. */
    isRefreshing(serverId: string, target: RefreshTarget): boolean {
        const s = this.servers.get(serverId);
        if (!s) return false;
        if (target === 'roster') return s.queuedRoster || s.inflightRoster;
        return s.queuedChannels.has(target.channelId) || s.inflightChannels.has(target.channelId);
    }

    /**
     * A refresh round for this target STARTED at or after `t` and succeeded: its
     * answer is the evidence the envelope held at `t` was waiting for — however
     * long the round then took (the viewer pacer can stretch one past the
     * roster's 10 s freshness), and whatever wall-clock age the data has now.
     */
    refreshedSince(serverId: string, target: RefreshTarget, t: number): boolean {
        const s = this.servers.get(serverId);
        const at = s?.okStartedAt.get(target === 'roster' ? ROSTER_TARGET : target.channelId);
        return at !== undefined && at >= t;
    }

    /** Refresh this data (merged with whatever is already queued), then pull the server once more. */
    request(serverId: string, what: { roster: boolean; channels: Iterable<string> }): void {
        const s = this.state(serverId);
        if (what.roster && !s.inflightRoster) s.queuedRoster = true;
        for (const c of what.channels) if (!s.inflightChannels.has(c)) s.queuedChannels.add(c);
        if (!s.running && s.startTimer === null && (s.queuedRoster || s.queuedChannels.size)) {
            const gen = this.generation;
            s.startTimer = this.setTimer(() => {
                if (gen !== this.generation) return;
                s.startTimer = null;
                void this.run(serverId, s);
            }, REFRESH_COALESCE_MS);
        }
    }

    private async run(serverId: string, s: FollowupState): Promise<void> {
        const gen = this.generation;
        s.running = true;
        try {
            while (s.queuedRoster || s.queuedChannels.size) {
                const roundStart = this.now();
                const roster = s.queuedRoster;
                const channels = [...s.queuedChannels];
                s.queuedRoster = false;
                s.queuedChannels.clear();
                s.inflightRoster = roster;
                for (const c of channels) s.inflightChannels.add(c);
                const many = this.deps.refreshViewersMany;
                const [rosterResult, channelResults] = await Promise.all([
                    Promise.allSettled([roster ? this.deps.refreshRoster(serverId) : Promise.resolve(null)]).then(r => r[0]),
                    many && channels.length
                        ? many(serverId, channels).catch((reason: unknown) => channels.map(() => ({ status: 'rejected', reason }) as PromiseRejectedResult))
                        : Promise.allSettled(channels.map(c => this.deps.refreshViewers(serverId, c))),
                ]);
                const results: PromiseSettledResult<unknown>[] = [rosterResult, ...channels.map((_, i) => channelResults[i] ?? ({ status: 'rejected', reason: new Error('no result') } as PromiseRejectedResult))];
                if (gen !== this.generation) return;
                s.inflightRoster = false;
                for (const c of channels) s.inflightChannels.delete(c);
                // Record what came back fresh, per target, by when its round began.
                if (roster && results[0].status === 'fulfilled') s.okStartedAt.set(ROSTER_TARGET, roundStart);
                channels.forEach((c, i) => { if (results[i + 1].status === 'fulfilled') s.okStartedAt.set(c, roundStart); });
                const failed = results.filter((r): r is PromiseRejectedResult => r.status === 'rejected');
                if (failed.length) {
                    s.failures += 1;
                    const exp = Math.min(REFRESH_RETRY_MAX_MS, REFRESH_RETRY_BASE_MS * 2 ** (s.failures - 1));
                    const asked = Math.max(0, ...failed.map(f => parseRetryAfterMs(f.reason) ?? 0));
                    this.repullAfter(serverId, Math.max(exp, Math.min(asked, 60_000)));
                } else {
                    s.failures = 0;
                    this.repullAfter(serverId, 0);
                }
            }
        } finally {
            if (gen === this.generation) s.running = false;
        }
    }

    /**
     * Pull the server again after `delayMs` (at the latest — an earlier
     * scheduled re-pull covers this one), never more than REPULL_LIMIT per
     * REPULL_WINDOW_MS for one server.
     */
    repullAfter(serverId: string, delayMs: number): void {
        const s = this.state(serverId);
        const t = this.now();
        while (s.repullStamps.length && t - s.repullStamps[0] >= REPULL_WINDOW_MS) s.repullStamps.shift();
        const rateWait = s.repullStamps.length >= REPULL_LIMIT ? s.repullStamps[0] + REPULL_WINDOW_MS - t : 0;
        const at = t + Math.max(0, delayMs, rateWait);
        if (s.timer && s.timer.at <= at) return;
        if (s.timer) this.clearTimer(s.timer.handle);
        const gen = this.generation;
        const handle = this.setTimer(() => {
            if (gen !== this.generation) return;
            s.timer = null;
            s.repullStamps.push(this.now());
            void Promise.resolve(this.deps.repull(serverId)).catch(() => { /* the pull reports its own errors */ });
        }, at - t);
        s.timer = { at, handle };
    }

    /** Sign-out / account switch: forget everything, cancel what is scheduled. */
    clear(): void {
        this.generation += 1;
        for (const s of this.servers.values()) {
            if (s.timer) this.clearTimer(s.timer.handle);
            if (s.startTimer !== null) this.clearTimer(s.startTimer);
        }
        this.servers.clear();
    }
}

// ── PullSpacer ──────────────────────────────────────────────────────────────

/**
 * Consecutive pulls of ONE server start at least this far apart. A key burst
 * pushes `envelopes_ready` once per envelope post (~every 350 ms per holder),
 * and the pull's single-flight already folds the pushes that land DURING a
 * pull into one trailing pull — but a pull that finishes quickly left the next
 * push its own pull, so a burst cost one pending-list GET per envelope. With
 * this spacing the pushes of the same second share a pull. The first pull of a
 * quiet server still starts at once.
 */
export const KEY_PULL_MIN_SPACING_MS = 1_000;

export class PullSpacer {
    private readonly lastStart = new Map<string, number>();
    private readonly now: () => number;
    private readonly sleep: (ms: number) => Promise<void>;
    private readonly spacingMs: number;

    constructor(opts: { now?: () => number; sleep?: (ms: number) => Promise<void>; spacingMs?: number } = {}) {
        this.now = opts.now ?? Date.now;
        this.sleep = opts.sleep ?? (ms => new Promise(r => setTimeout(r, ms)));
        this.spacingMs = opts.spacingMs ?? KEY_PULL_MIN_SPACING_MS;
    }

    /** Resolves when the next pull of this server may start, and claims that start. */
    async wait(serverId: string): Promise<void> {
        const last = this.lastStart.get(serverId);
        if (last !== undefined) {
            const w = last + this.spacingMs - this.now();
            if (w > 0) await this.sleep(w);
        }
        this.lastStart.set(serverId, this.now());
    }

    clear(): void { this.lastStart.clear(); }
}
