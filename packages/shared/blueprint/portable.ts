// Described form -> portable form (plan 4.3). The API export speaks the DESCRIBED form: every object carries its `ref` and its `id`, and the server-run
// documents inside it (automations, role menus, moderation, onboarding) still hold ids. `normalizeDescribed` rewrites those inner ids as refs, keeping
// the objects' own ids so a diff can match and update them. `toPortable` then removes every id, so what is saved to a file names nothing that exists on
// a server. An item that points at a role or channel that no longer exists is OMITTED with a warning, never exported half-broken.

import type { BlueprintV1 } from './types';
import { BLUEPRINT_SCHEMA } from './types';
import { EVERYONE_REF, isUuid, mapRefFields } from './refs';
import { isCallsChannelKind, listKindOfCategoryKind, mergeTopLevel } from '../channel-layout';

export interface PortableResult { doc: BlueprintV1; warnings: string[] }

const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v));

export function normalizeDescribed(bp: BlueprintV1): PortableResult {
    const doc = clone(bp);
    const warnings: string[] = [];
    const role = new Map<string, string>(), channel = new Map<string, string>(), menu = new Map<string, string>();
    for (const r of doc.structure?.roles ?? []) if (r.id) role.set(r.id.toLowerCase(), r.ref);
    for (const c of doc.structure?.channels ?? []) if (c.id) channel.set(c.id.toLowerCase(), c.ref);
    for (const m of doc.role_menus ?? []) if (m.id) menu.set(m.id.toLowerCase(), m.ref);

    let dangling = false;
    const conv = (s: string, k: 'role' | 'channel' | 'menu'): string => {
        if (!isUuid(s)) return s; // already a ref (or empty)
        const hit = (k === 'role' ? role : k === 'channel' ? channel : menu).get(s.toLowerCase());
        if (hit) return hit;
        dangling = true;
        return s;
    };
    const fixed = <T>(v: T, what: string): T | null => {
        dangling = false;
        const out = mapRefFields(v, conv);
        if (dangling) { warnings.push(`${what} points at something that no longer exists, so it was left out.`); return null; }
        return out;
    };

    if (doc.automations) doc.automations = doc.automations.flatMap((a) => { const d = fixed(a.doc, `The automation "${String((a.doc as { name?: string }).name ?? a.ref)}"`); return d ? [{ ...a, doc: d }] : []; });
    if (doc.role_menus) doc.role_menus = doc.role_menus.flatMap((m) => { const d = fixed(m.menu, `The role picker "${String((m.menu as { name?: string }).name ?? m.ref)}"`); return d ? [{ ...m, menu: d }] : []; });
    if (doc.moderation) { const d = fixed(doc.moderation, 'A moderation setting'); if (d) doc.moderation = d; else delete doc.moderation; }
    if (doc.welcome?.onboarding) {
        const o = fixed(doc.welcome.onboarding, 'The join questions');
        if (o) { const { version: _v, ...rest } = o as Record<string, unknown>; void _v; doc.welcome.onboarding = rest; } else delete doc.welcome.onboarding;
    }
    return { doc, warnings };
}

/**
 * A server's own position numbers mean nothing outside it: at the top level they also say where loose items sit between the categories
 * (channel-layout.ts TOP_BAND_BASE). A file numbers what the channel list DRAWS, top to bottom, text and calls categories in one order.
 */
function topPositions(s: NonNullable<BlueprintV1['structure']>): Map<string, number> {
    const refs = new Set(s.categories.map((c) => c.ref));
    const order = mergeTopLevel(
        s.channels.filter((c) => !c.category || !refs.has(c.category)).map((c) => ({ kind: 'channel' as const, id: c.ref, position: c.position, calls: isCallsChannelKind(c.kind) })),
        s.categories.filter((c) => !c.parent).map((c) => ({ id: c.ref, position: c.position, calls: listKindOfCategoryKind(c.kind) === 'calls' })),
    );
    const out = new Map<string, number>();
    for (const type of ['leaf', 'category'] as const) order.filter((e) => e.type === type).forEach((e, i) => out.set(e.item.id, (i + 1) * 1000));
    return out;
}

export function toPortable(bp: BlueprintV1): PortableResult {
    const { doc, warnings } = normalizeDescribed(bp);
    const out: BlueprintV1 = { ...doc, meta: { ...doc.meta } };
    if (out.structure) {
        const top = topPositions(out.structure);
        out.structure = {
            ...out.structure,
            roles: out.structure.roles.filter((r) => r.ref !== EVERYONE_REF).map(({ id: _i, ...r }) => (void _i, r)),
            categories: out.structure.categories.map(({ id: _i, ...c }) => (void _i, { ...c, position: top.get(c.ref) ?? c.position })),
            channels: out.structure.channels.map(({ id: _i, ...c }) => (void _i, { ...c, position: top.get(c.ref) ?? c.position })),
            ...(out.structure.dividers ? { dividers: out.structure.dividers.map(({ id: _i, position: _p, ...d }) => (void _i, void _p, d)) } : {}),
        };
    }
    if (out.automations) out.automations = out.automations.map(({ id: _i, ...a }) => (void _i, a));
    if (out.role_menus) out.role_menus = out.role_menus.map(({ id: _i, ...m }) => (void _i, m));
    // The log channel is carried once, by `logs`; the same id inside `moderation.logs` would be a duplicate that could disagree.
    if (out.logs && out.moderation && 'logs' in (out.moderation as Record<string, unknown>)) { const { logs: _l, ...rest } = out.moderation as Record<string, unknown>; void _l; out.moderation = rest; }
    out.schema = BLUEPRINT_SCHEMA;
    return { doc: out, warnings };
}

/** Deterministic JSON (sorted keys): the basis for fingerprints and for comparing two documents. */
export function canonicalJson(v: unknown): string {
    const sort = (x: unknown): unknown => {
        if (Array.isArray(x)) return x.map(sort);
        if (x && typeof x === 'object') return Object.fromEntries(Object.keys(x as object).sort().map((k) => [k, sort((x as Record<string, unknown>)[k])]));
        return x;
    };
    return JSON.stringify(sort(v));
}
