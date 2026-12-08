// Refs: the portable way a blueprint names a role, category, channel, automation, role menu or card (plan 4.3). A ref is NEVER a server id.
// Docs that the server runs (automations, role menus, mod config, rule definitions, onboarding) keep their normal shape; the fields that
// hold a role or channel id hold a ref in a portable blueprint, and an id in the described form. `mapRefFields` converts between the two.

export const REF_RE = /^[rkcamid]:[a-z0-9][a-z0-9-]{0,63}$/;
export const EVERYONE_REF = 'r:everyone';
export type RefKind = 'role' | 'category' | 'channel' | 'automation' | 'menu' | 'card' | 'divider';
const PREFIX: Record<string, RefKind> = { r: 'role', k: 'category', c: 'channel', a: 'automation', m: 'menu', i: 'card', d: 'divider' };
export const REF_PREFIX_OF: Record<RefKind, string> = { role: 'r', category: 'k', channel: 'c', automation: 'a', menu: 'm', card: 'i', divider: 'd' };

export const isRef = (v: unknown): v is string => typeof v === 'string' && REF_RE.test(v);
export const refKind = (v: string): RefKind | null => PREFIX[v.slice(0, 1)] ?? null;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isUuid = (v: unknown): v is string => typeof v === 'string' && UUID_RE.test(v);

/** Field names that hold a role / channel / menu reference inside a server-run document. */
const ROLE_KEYS = new Set(['role_id', 'role_ids', 'to_role_id', 'required_role_id', 'blocked_role_ids', 'also_remove_role_ids', 'exempt_roles']);
const CHANNEL_KEYS = new Set(['channel_id', 'channel_ids', 'excluded_channel_ids', 'mod_log_channel_id']);
const MENU_KEYS = new Set(['menu_id']);
const PROTECTED_ROLES_PARENT = 'protected_roles';

export type FieldKind = 'role' | 'channel' | 'menu';
const kindOfKey = (key: string | undefined, parent: string | undefined): FieldKind | null => {
    if (!key) return null;
    if (ROLE_KEYS.has(key) || parent === PROTECTED_ROLES_PARENT) return 'role';
    if (CHANNEL_KEYS.has(key)) return 'channel';
    if (MENU_KEYS.has(key)) return 'menu';
    return null;
};

/** Deep-clone `v`, replacing every role / channel / menu reference field's string with `f(value, kind)`. Everything else is copied untouched. */
export function mapRefFields<T>(v: T, f: (s: string, kind: FieldKind) => string): T {
    const walk = (x: unknown, key?: string, parent?: string): unknown => {
        if (Array.isArray(x)) {
            const k = kindOfKey(key, parent);
            return x.map((e) => (typeof e === 'string' && k ? f(e, k) : walk(e, undefined, key)));
        }
        if (x && typeof x === 'object') {
            const out: Record<string, unknown> = {};
            for (const [k, val] of Object.entries(x as Record<string, unknown>)) out[k] = walk(val, k, key);
            return out;
        }
        if (typeof x === 'string') {
            const k = kindOfKey(key, parent);
            return k ? f(x, k) : x;
        }
        return x;
    };
    return walk(v) as T;
}

/** Every reference field value found in `v`, with its field kind and a JSON path (for error messages). */
export function collectRefFields(v: unknown, base = ''): Array<{ value: string; kind: FieldKind; path: string }> {
    const out: Array<{ value: string; kind: FieldKind; path: string }> = [];
    const walk = (x: unknown, path: string, key?: string, parent?: string): void => {
        if (Array.isArray(x)) {
            const k = kindOfKey(key, parent);
            x.forEach((e, i) => { if (typeof e === 'string' && k) out.push({ value: e, kind: k, path: `${path}[${i}]` }); else walk(e, `${path}[${i}]`, undefined, key); });
        } else if (x && typeof x === 'object') {
            for (const [k, val] of Object.entries(x as Record<string, unknown>)) walk(val, path ? `${path}.${k}` : k, k, key);
        } else if (typeof x === 'string') {
            const k = kindOfKey(key, parent);
            if (k) out.push({ value: x, kind: k, path });
        }
    };
    walk(v, base);
    return out;
}

/** A deterministic, well-formed UUID for a ref: used ONLY to run the id-shaped server validators over a portable document. Never stored. */
export function fakeUuid(ref: string): string {
    const h = (seed: number): string => {
        let x = (0x811c9dc5 ^ seed) >>> 0;
        for (let i = 0; i < ref.length; i++) { x ^= ref.charCodeAt(i); x = Math.imul(x, 0x01000193) >>> 0; }
        return x.toString(16).padStart(8, '0');
    };
    const a = h(1) + h(2) + h(3) + h(4);
    return `${a.slice(0, 8)}-${a.slice(8, 12)}-4${a.slice(13, 16)}-8${a.slice(17, 20)}-${a.slice(20, 32)}`;
}

/**
 * A human-readable ref from a name: "Looking for group" -> "c:looking-for-group".
 * The first replace leaves at most ONE dash at each end, so the trims need no `-+` (a `-+$` there is polynomial on
 * long dash runs: CodeQL js/polynomial-redos).
 */
export function refFromName(prefix: string, name: string, used: Set<string>): string {
    const base = `${prefix}:${name.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-/, '').replace(/-$/, '').slice(0, 40) || 'item'}`;
    let r = base, i = 2;
    while (used.has(r)) r = `${base}-${i++}`;
    used.add(r);
    return r;
}
