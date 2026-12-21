/**
 * Canonical JSON for signatures and AAD (contract §3.2, §7.3): object keys sorted
 * by UTF-16 code unit, no whitespace, arrays in order. `undefined` members are
 * dropped (as JSON.stringify does); non-finite numbers and non-JSON values throw.
 *
 * P1's `packages/shared/miniapps/release.ts` owns the shared definition; the golden
 * vectors (`vectors/crypto-v1.json`) pin both hosts to it. This copy exists so the
 * host does not wait for P1; `canonical.test.ts` pins the byte output.
 */
export function canonicalJson(value: unknown): string {
    if (value === null) return 'null';
    switch (typeof value) {
        case 'string': return JSON.stringify(value);
        case 'boolean': return value ? 'true' : 'false';
        case 'number':
            if (!Number.isFinite(value)) throw new TypeError('canonicalJson: non-finite number');
            return JSON.stringify(value);
        case 'object': {
            if (Array.isArray(value)) return `[${value.map((v) => (v === undefined ? 'null' : canonicalJson(v))).join(',')}]`;
            const o = value as Record<string, unknown>;
            const keys = Object.keys(o).filter((k) => o[k] !== undefined).sort();
            return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(o[k])}`).join(',')}}`;
        }
        default:
            throw new TypeError(`canonicalJson: unsupported ${typeof value}`);
    }
}
