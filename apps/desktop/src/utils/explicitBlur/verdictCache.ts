/**
 * In-memory verdict cache + per-session "revealed" set for the comfort filter
 * (privacy rule: see classifier.ts). NOTHING here is persisted or logged: it
 * is two Maps that die with the window. Scores are kept (not just a boolean)
 * only so flipping Standard <-> Strict re-decides without re-running the model.
 */
import type { ExplicitScores } from './classifier';

/** Bounded so a long session scrolling through thousands of images cannot grow without limit. */
export const VERDICT_CACHE_MAX = 600;

export class VerdictCache {
    private readonly done = new Map<string, ExplicitScores | null>();
    private readonly inflight = new Map<string, Promise<ExplicitScores | null>>();
    private readonly max: number;
    constructor(max = VERDICT_CACHE_MAX) { this.max = max; }

    /** Settled verdict: scores, `null` = the classifier had no answer (fail open), `undefined` = unknown yet. */
    peek(key: string): ExplicitScores | null | undefined {
        if (!this.done.has(key)) return undefined;
        const v = this.done.get(key)!;
        // LRU touch
        this.done.delete(key); this.done.set(key, v);
        return v;
    }

    /** Run `compute` at most once per key, concurrently or sequentially. */
    resolve(key: string, compute: () => Promise<ExplicitScores | null>): Promise<ExplicitScores | null> {
        if (this.done.has(key)) return Promise.resolve(this.peek(key) ?? null);
        const live = this.inflight.get(key);
        if (live) return live;
        const p = compute().then(
            v => { this.set(key, v); return v; },
            () => { this.set(key, null); return null; },
        ).finally(() => { this.inflight.delete(key); });
        this.inflight.set(key, p);
        return p;
    }

    private set(key: string, v: ExplicitScores | null): void {
        this.done.set(key, v);
        while (this.done.size > this.max) {
            const oldest = this.done.keys().next().value as string | undefined;
            if (oldest === undefined) break;
            this.done.delete(oldest);
        }
    }

    get size(): number { return this.done.size; }
    clear(): void { this.done.clear(); this.inflight.clear(); }
}

export const verdictCache = new VerdictCache();

// ── Revealed set (tap-to-reveal, this session only) ──────────────────────────

const revealed = new Set<string>();
const listeners = new Set<() => void>();
let revision = 0;

export function isRevealed(key: string): boolean { return revealed.has(key); }
export function reveal(key: string): void {
    if (revealed.has(key)) return;
    revealed.add(key); revision++;
    listeners.forEach(l => l());
}
export function subscribeReveals(l: () => void): () => void { listeners.add(l); return () => { listeners.delete(l); }; }
export function revealRevision(): number { return revision; }
export function resetRevealsForTests(): void { revealed.clear(); revision++; }
