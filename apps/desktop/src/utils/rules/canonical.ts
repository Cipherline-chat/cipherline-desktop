/**
 * Canonical JSON for rule-set signing and hashing: a strict subset of RFC 8785, byte-for-byte what `cl-rules`
 * (`crates/cl-rules/src/canon.rs`) produces. Keys sorted by UTF-16 code unit, no whitespace, JSON.stringify string
 * escapes, integers only (|n| <= 2^53 - 1). Pinned by packages/shared/moderation/vectors/canonical.json in both engines.
 *
 * Authoring code (the Phase 3b signer) can use this directly; the WASM engine's `canonicalize` is the cross-check.
 */
const MAX_DEPTH = 32;

export class CanonicalJsonError extends Error {
    readonly code = 'non_canonical';
    constructor(message: string) {
        super(message);
        this.name = 'CanonicalJsonError';
    }
}

export function canonicalJson(value: unknown): string {
    return write(value, 0);
}

function write(v: unknown, depth: number): string {
    if (depth > MAX_DEPTH) throw new CanonicalJsonError('too deep');
    if (v === null) return 'null';
    switch (typeof v) {
        case 'boolean': return v ? 'true' : 'false';
        case 'number':
            if (!Number.isSafeInteger(v)) throw new CanonicalJsonError('numbers must be integers with |n| <= 2^53-1');
            return String(v);
        case 'string': return JSON.stringify(v);
        case 'object': {
            if (Array.isArray(v)) return '[' + v.map(x => write(x, depth + 1)).join(',') + ']';
            const o = v as Record<string, unknown>;
            // Array.prototype.sort on strings compares UTF-16 code units: exactly the canonical order.
            const keys = Object.keys(o).sort();
            const parts: string[] = [];
            for (const k of keys) {
                if (o[k] === undefined) continue; // JSON.stringify drops undefined too
                parts.push(JSON.stringify(k) + ':' + write(o[k], depth + 1));
            }
            return '{' + parts.join(',') + '}';
        }
        default: throw new CanonicalJsonError(`unsupported type ${typeof v}`);
    }
}
