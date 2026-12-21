/**
 * One session's event log as the host sees it (contract §7): sealed records arrive from `GET .../events?after=` and
 * the `miniapp:event` WS push, out of order and sometimes twice. This puts them in seq order, each number once, with no
 * gap (a gap asks for a refetch instead of skipping ahead). `EventReader` opens them; the app gets one event per number.
 *
 * Whether the author HELD the action for that event type is checked by every client's reducer wrapper (SDK
 * `createStore`), from the action table the host supplies (`members.actions` / `ActionHistory` below).
 */
import type { AppUserId } from '../contract';
import type { OpenedEvent, SealedEvent } from './eventReader';

export interface SessionLogDeps {
    read: (e: SealedEvent) => Promise<OpenedEvent>;
    deliver: (e: OpenedEvent) => void;
    /** A gap: fetch everything after `seq` (the reconnect path, contract §7.7) and hand it to `fetched`. */
    refetchAfter: (seq: number) => void;
}

/** More records than this waiting behind a gap means the server or the socket is misbehaving; the refetch brings them again. */
const PENDING_MAX = 10_000;

export class SessionLog {
    private head: number;
    private pending = new Map<number, SealedEvent>();
    private busy = false;
    /** The gap that was already asked about: asking again at once would go round in circles when the server has nothing either. */
    private asked = -1;

    private readonly deps: SessionLogDeps;
    constructor(deps: SessionLogDeps, startAfterSeq = 0) {
        this.deps = deps;
        this.head = startAfterSeq;
    }

    get headSeq(): number { return this.head; }

    /** The app loaded the log up to `seq` itself (`state.load`): never deliver those again. */
    advanceTo(seq: number): void {
        if (!Number.isSafeInteger(seq) || seq <= this.head) return;
        this.head = seq;
        for (const k of [...this.pending.keys()]) if (k <= seq) this.pending.delete(k);
        void this.drain();
    }

    /** Feed live records; delivery happens in seq order. A gap that is still open is asked about again. */
    async push(records: SealedEvent[]): Promise<void> {
        this.asked = -1;
        await this.fetched(records);
    }

    /** Feed the answer to `refetchAfter`. */
    async fetched(records: SealedEvent[]): Promise<void> {
        for (const r of records) {
            if (!Number.isSafeInteger(r.seq) || r.seq <= this.head) continue;
            if (this.pending.size >= PENDING_MAX && r.seq !== this.head + 1) continue;
            this.pending.set(r.seq, r);
        }
        await this.drain();
    }

    private async drain(): Promise<void> {
        if (this.busy) return;
        this.busy = true;
        try {
            for (;;) {
                const next = this.pending.get(this.head + 1);
                if (!next) {
                    if (this.pending.size && this.asked !== this.head) { this.asked = this.head; this.deps.refetchAfter(this.head); }
                    return;
                }
                this.pending.delete(next.seq);
                this.head = next.seq;
                this.deps.deliver(await this.deps.read(next));
            }
        } finally {
            this.busy = false;
        }
    }
}

/**
 * Who held which app actions, over time (contract §5.2: a client rejects an event "whose author lacked the needed
 * action at that event's seq"). Grants change between events, so each member keeps a list of
 * (from_seq, actions) segments; `heldAt` answers for a given seq.
 */
export class ActionHistory {
    private segs = new Map<AppUserId, Array<{ from: number; actions: ReadonlySet<string> }>>();

    /** Record that from `fromSeq` on, `user` holds exactly `actions`. */
    set(user: AppUserId, actions: readonly string[], fromSeq: number): void {
        const list = this.segs.get(user) ?? [];
        while (list.length && list[list.length - 1].from >= fromSeq) list.pop();
        list.push({ from: fromSeq, actions: new Set(actions) });
        this.segs.set(user, list);
    }

    heldAt(user: AppUserId, action: string, seq: number): boolean {
        const list = this.segs.get(user);
        if (!list) return false;
        for (let i = list.length - 1; i >= 0; i--) if (list[i].from <= seq) return list[i].actions.has(action);
        return false;
    }
}
