/**
 * A tiny strict schema language for bridge payloads. Hosts validate every request with it, the SDK validates every
 * result with it, and the M1 test walks the same schemas to prove no key-like field can cross the bridge.
 * Unknown object fields are errors (contract §6.2: no silent coercion).
 */

import { plainEmojiText } from './emojitext';

export type Schema =
    | { t: 'str'; min?: number; max?: number; shown?: number; re?: RegExp; oneOf?: readonly string[] }
    | { t: 'num'; int?: boolean; min?: number; max?: number }
    | { t: 'bool' }
    | { t: 'null' }
    | { t: 'lit'; v: string | number | boolean }
    | { t: 'arr'; of: Schema; min?: number; max?: number }
    | { t: 'obj'; f: Record<string, Schema>; opt?: readonly string[] }
    | { t: 'rec'; of: Schema; max?: number; keyRe?: RegExp }
    /** Any JSON value, bounded by serialised size. `sv` requires an object body carrying integer `sv` >= 1. */
    | { t: 'json'; maxBytes: number; sv?: boolean }
    | { t: 'bytes'; max: number }
    | { t: 'any'; of: Schema[] };

export const s = {
    str: (o: { min?: number; max?: number; shown?: number; re?: RegExp; oneOf?: readonly string[] } = {}): Schema => ({ t: 'str', ...o }),
    num: (o: { int?: boolean; min?: number; max?: number } = {}): Schema => ({ t: 'num', ...o }),
    int: (min?: number, max?: number): Schema => ({ t: 'num', int: true, min, max }),
    bool: { t: 'bool' } as Schema,
    nul: { t: 'null' } as Schema,
    lit: (v: string | number | boolean): Schema => ({ t: 'lit', v }),
    arr: (of: Schema, o: { min?: number; max?: number } = {}): Schema => ({ t: 'arr', of, ...o }),
    obj: (f: Record<string, Schema>, opt: readonly string[] = []): Schema => ({ t: 'obj', f, opt }),
    rec: (of: Schema, o: { max?: number; keyRe?: RegExp } = {}): Schema => ({ t: 'rec', of, ...o }),
    json: (maxBytes: number, sv = false): Schema => ({ t: 'json', maxBytes, sv }),
    bytes: (max: number): Schema => ({ t: 'bytes', max }),
    any: (...of: Schema[]): Schema => ({ t: 'any', of }),
    empty: { t: 'obj', f: {}, opt: [] } as Schema,
};

const MAX_DEPTH = 16;

/** JSON-serialisable check plus an approximate byte size (UTF-8). Returns -1 when not plain JSON. */
export function jsonSize(v: unknown, depth = 0): number {
    if (depth > MAX_DEPTH) return -1;
    if (v === null) return 4;
    switch (typeof v) {
        case 'string': return utf8Len(v) + 2;
        case 'number': return Number.isFinite(v) ? String(v).length : -1;
        case 'boolean': return v ? 4 : 5;
        case 'object': {
            if (Array.isArray(v)) {
                let n = 2;
                for (const x of v) { const k = jsonSize(x, depth + 1); if (k < 0) return -1; n += k + 1; }
                return n;
            }
            const proto = Object.getPrototypeOf(v);
            if (proto !== Object.prototype && proto !== null) return -1;
            let n = 2;
            for (const [k, x] of Object.entries(v as object)) {
                const sz = jsonSize(x, depth + 1);
                if (sz < 0) return -1;
                n += utf8Len(k) + 3 + sz + 1;
            }
            return n;
        }
        default: return -1;
    }
}

export function utf8Len(str: string): number {
    let n = 0;
    for (let i = 0; i < str.length; i++) {
        const c = str.charCodeAt(i);
        if (c < 0x80) n += 1;
        else if (c < 0x800) n += 2;
        else if (c >= 0xd800 && c <= 0xdbff) { n += 4; i++; }
        else n += 3;
    }
    return n;
}

export function byteLength(v: unknown): number {
    if (v instanceof ArrayBuffer) return v.byteLength;
    if (ArrayBuffer.isView(v)) return v.byteLength;
    return -1;
}

/** One thing wrong with a value: where, what kind of rule, and the schema and value there (for `explain.ts`). */
export interface Issue { path: string; rule: 'type' | 'min' | 'max' | 'pattern' | 'oneOf' | 'missing' | 'unknown' | 'size' | 'key' | 'shape'; text: string; schema: Schema; value: unknown; field?: string }

/** Returns a list of error strings (empty = valid). Stops collecting after 8. */
export function validate(schema: Schema, value: unknown, path = '$'): string[] {
    return validateIssues(schema, value, path).map((i) => `${i.path}: ${i.text}`);
}

export function validateIssues(schema: Schema, value: unknown, path = '$'): Issue[] {
    const issues: Issue[] = [];
    check(schema, value, path, issues);
    return issues;
}

function check(sc: Schema, v: unknown, p: string, errs: Issue[]): void {
    if (errs.length >= 8) return;
    const bad = (text: string, rule: Issue['rule'] = 'type', field?: string) => { errs.push({ path: p, rule, text, schema: sc, value: v, ...(field === undefined ? {} : { field }) }); };
    switch (sc.t) {
        case 'str':
            if (typeof v !== 'string') return bad('expected string');
            if (sc.min !== undefined && v.length < sc.min) return bad(`shorter than ${sc.min}`, 'min');
            if (sc.max !== undefined && v.length > sc.max) return bad(`longer than ${sc.max}`, 'max');
            // Text that may hold server emojis (§21): what a person sees of it, each emoji as its `:name:`.
            if (sc.shown !== undefined && plainEmojiText(v).length > sc.shown) return bad(`longer than ${sc.shown}`, 'max');
            if (sc.re && !sc.re.test(v)) return bad('does not match the required pattern', 'pattern');
            if (sc.oneOf && !sc.oneOf.includes(v)) return bad(`must be one of ${sc.oneOf.join(', ')}`, 'oneOf');
            return;
        case 'num':
            if (typeof v !== 'number' || !Number.isFinite(v)) return bad('expected finite number');
            if (sc.int && !Number.isInteger(v)) return bad('expected integer');
            if (sc.min !== undefined && v < sc.min) return bad(`below ${sc.min}`, 'min');
            if (sc.max !== undefined && v > sc.max) return bad(`above ${sc.max}`, 'max');
            return;
        case 'bool': if (typeof v !== 'boolean') bad('expected boolean'); return;
        case 'null': if (v !== null) bad('expected null'); return;
        case 'lit': if (v !== sc.v) bad(`expected ${String(sc.v)}`, 'oneOf'); return;
        case 'arr':
            if (!Array.isArray(v)) return bad('expected array');
            if (sc.min !== undefined && v.length < sc.min) return bad(`fewer than ${sc.min} items`, 'min');
            if (sc.max !== undefined && v.length > sc.max) return bad(`more than ${sc.max} items`, 'max');
            v.forEach((x, i) => check(sc.of, x, `${p}[${i}]`, errs));
            return;
        case 'obj': {
            if (typeof v !== 'object' || v === null || Array.isArray(v)) return bad('expected object');
            const proto = Object.getPrototypeOf(v);
            if (proto !== Object.prototype && proto !== null) return bad('expected plain object');
            const o = v as Record<string, unknown>;
            for (const k of Object.keys(o)) if (!(k in sc.f)) bad(`unknown field "${k}"`, 'unknown', k);
            for (const [k, sub] of Object.entries(sc.f)) {
                if (o[k] === undefined) {
                    if (!(sc.opt ?? []).includes(k)) bad(`missing field "${k}"`, 'missing', k);
                } else check(sub, o[k], `${p}.${k}`, errs);
            }
            return;
        }
        case 'rec': {
            if (typeof v !== 'object' || v === null || Array.isArray(v)) return bad('expected object');
            const keys = Object.keys(v);
            if (sc.max !== undefined && keys.length > sc.max) return bad(`more than ${sc.max} keys`, 'max');
            for (const k of keys) {
                if (sc.keyRe && !sc.keyRe.test(k)) bad(`bad key "${k.slice(0, 20)}"`, 'key', k);
                check(sc.of, (v as Record<string, unknown>)[k], `${p}.${k}`, errs);
            }
            return;
        }
        case 'json': {
            const n = jsonSize(v);
            if (n < 0) return bad('not plain JSON');
            if (n > sc.maxBytes) return bad(`larger than ${sc.maxBytes} bytes`, 'size');
            if (sc.sv) {
                const sv = (v as { sv?: unknown } | null)?.sv;
                if (typeof v !== 'object' || v === null || Array.isArray(v) || !Number.isInteger(sv) || (sv as number) < 1) {
                    bad('must be an object with integer "sv" >= 1');
                }
            }
            return;
        }
        case 'bytes': {
            const n = byteLength(v);
            if (n < 0) return bad('expected ArrayBuffer');
            if (n > sc.max) return bad(`larger than ${sc.max} bytes`, 'size');
            return;
        }
        case 'any': {
            for (const alt of sc.of) if (validate(alt, v, p).length === 0) return;
            return bad('matches none of the allowed shapes', 'shape');
        }
    }
}

/** Every object field name reachable in a schema (used by the M1 key-leak test). */
export function collectFieldNames(sc: Schema, out = new Set<string>()): Set<string> {
    switch (sc.t) {
        case 'obj':
            for (const [k, sub] of Object.entries(sc.f)) { out.add(k); collectFieldNames(sub, out); }
            break;
        case 'arr': case 'rec': collectFieldNames(sc.of, out); break;
        case 'any': sc.of.forEach((a) => collectFieldNames(a, out)); break;
    }
    return out;
}

/** True when a schema (transitively) can carry free-form strings. Used to choose fuzz targets. */
export function hasStrings(sc: Schema): boolean {
    switch (sc.t) {
        case 'str': return true;
        case 'obj': return Object.values(sc.f).some(hasStrings);
        case 'arr': case 'rec': return hasStrings(sc.of);
        case 'any': return sc.of.some(hasStrings);
        case 'json': return true;
        default: return false;
    }
}
