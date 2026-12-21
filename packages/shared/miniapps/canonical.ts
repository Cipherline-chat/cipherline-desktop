import { utf8 } from './sha256';

/**
 * Canonical JSON: object keys sorted by UTF-16 code unit, no whitespace, strings as JSON.stringify writes them.
 * Rejects undefined, NaN, Infinity and non-plain values, so two implementations cannot disagree silently.
 */
export function canonicalJson(value: unknown): string {
    if (value === null) return 'null';
    switch (typeof value) {
        case 'string': return JSON.stringify(value);
        case 'boolean': return value ? 'true' : 'false';
        case 'number':
            if (!Number.isFinite(value)) throw new Error('canonicalJson: non-finite number');
            return JSON.stringify(value);
        case 'object': {
            if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
            const proto = Object.getPrototypeOf(value);
            if (proto !== Object.prototype && proto !== null) throw new Error('canonicalJson: not a plain object');
            const o = value as Record<string, unknown>;
            const keys = Object.keys(o).sort();
            const parts: string[] = [];
            for (const k of keys) {
                if (o[k] === undefined) throw new Error(`canonicalJson: undefined at "${k}"`);
                parts.push(`${JSON.stringify(k)}:${canonicalJson(o[k])}`);
            }
            return `{${parts.join(',')}}`;
        }
        default: throw new Error(`canonicalJson: unsupported ${typeof value}`);
    }
}
export const canonicalBytes = (value: unknown): Uint8Array => utf8(canonicalJson(value));

