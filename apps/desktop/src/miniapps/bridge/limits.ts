/**
 * Small, pure helpers for the bridge limits (contract §4.4, §9.4, §9.5). No timers: every check takes `now` so tests
 * drive time.
 */

/** Token bucket: `ratePerSec` sustained, up to `burst` at once. */
export class TokenBucket {
    private tokens: number;
    private last: number;
    private readonly ratePerSec: number;
    private readonly burst: number;
    constructor(ratePerSec: number, burst: number, now: number) {
        this.ratePerSec = ratePerSec;
        this.burst = burst;
        this.tokens = burst;
        this.last = now;
    }
    take(now: number, n = 1): boolean {
        const dt = Math.max(0, now - this.last) / 1000;
        this.last = Math.max(this.last, now);
        this.tokens = Math.min(this.burst, this.tokens + dt * this.ratePerSec);
        if (this.tokens < n) return false;
        this.tokens -= n;
        return true;
    }
}

/**
 * User activation, as the HOST saw it: the host forwards a pointer-down inside the frame's rectangle (the frame cannot
 * fake one, because the host listens on its own overlay, not on frame messages). `within(ms)` answers whether one
 * happened recently enough. Consuming it prevents one click from posting two cards.
 */
export class ActivationTracker {
    private lastPointer = -Infinity;
    note(now: number): void { this.lastPointer = now; }
    within(now: number, ms: number): boolean { return now - this.lastPointer <= ms && now >= this.lastPointer; }
    consume(): void { this.lastPointer = -Infinity; }
}

/**
 * Approximate wire size in bytes of a JSON-like value. ArrayBuffers and typed arrays count zero: they travel as
 * transfers and are capped by the file shelf, not by the 256 KB message cap (contract §4.4). Throws on cycles, so
 * a value that cannot be cloned is refused instead of measured.
 */
export function wireBytes(value: unknown, seen: Set<object> = new Set()): number {
    if (value === null || value === undefined) return 4;
    switch (typeof value) {
        case 'string': return utf8Length(value) + 2;
        case 'number': return 8;
        case 'boolean': return 5;
        case 'object': {
            if (value instanceof ArrayBuffer || ArrayBuffer.isView(value)) return 0;
            if (seen.has(value)) throw new Error('cycle');
            seen.add(value);
            let n = 2;
            if (Array.isArray(value)) for (const v of value) n += wireBytes(v, seen) + 1;
            else for (const [k, v] of Object.entries(value)) n += utf8Length(k) + 3 + wireBytes(v, seen) + 1;
            seen.delete(value);
            return n;
        }
        default: throw new Error('not serializable');
    }
}

function utf8Length(s: string): number {
    let n = 0;
    for (let i = 0; i < s.length; i++) {
        const c = s.charCodeAt(i);
        if (c < 0x80) n += 1;
        else if (c < 0x800) n += 2;
        else if (c >= 0xd800 && c <= 0xdbff) { n += 4; i++; }
        else n += 3;
    }
    return n;
}

/** True when some string (or key) in `value` could hold a `#k=` style fragment, so only those pay for stripping. */
export function mayHoldKeyFragment(value: unknown): boolean {
    if (typeof value === 'string') return value.includes('#') || /%23/i.test(value);
    if (value === null || typeof value !== 'object') return false;
    if (value instanceof ArrayBuffer || ArrayBuffer.isView(value)) return false;
    if (Array.isArray(value)) return value.some(mayHoldKeyFragment);
    return Object.entries(value).some(([k, v]) => mayHoldKeyFragment(k) || mayHoldKeyFragment(v));
}
