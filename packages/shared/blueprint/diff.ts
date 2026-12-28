// The diff engine (plan 4.7): `diffBlueprint(current, desired, opts)` is a PURE function. The API's plan endpoint runs it against the live state, the
// desktop review sheet renders its result, import and templates share it. It NEVER emits a delete (decision 4): what the server has and the
// blueprint does not is reported under `left_alone`. Properties tested: diff(x, x) is empty; ops are ordered so a ref exists before it is used
// (roles, categories, channels, overrides, then settings, then the parts a device signs or posts).

import { stripHiddenCharacters } from '../display-name';
import type { BlueprintV1, OverrideBp, PermName } from './types';
import { EVERYONE_REF, mapRefFields } from './refs';

export const BLUEPRINT_PARTS = ['structure', 'safety', 'rules', 'moderation', 'welcome', 'automations'] as const;
export type BlueprintPart = (typeof BLUEPRINT_PARTS)[number];

export type Resolution = 'keep_mine' | 'use_template';
export interface MergePolicy {
    /** Protection: 'keep_stronger' = per knob the stricter of the two wins (never weakens); 'use_template' = the template's value, weakenings shown red. */
    safety: 'keep_stronger' | 'use_template';
    /** An existing object (matched by name) whose settings differ from the template's. */
    objects: Resolution;
}
export const DEFAULT_MERGE: MergePolicy = { safety: 'keep_stronger', objects: 'keep_mine' };

export interface DiffOpts {
    parts?: readonly BlueprintPart[];
    merge?: Partial<MergePolicy>;
    /** Per-object choices from the review sheet, keyed by the DESIRED ref ("r:mods"): overrides `merge.objects` for that one object. */
    choices?: Record<string, Resolution>;
    /** Effective safety settings (level + overrides folded into every knob). Injected because the preset table lives in the API. Absent = level-only comparison. */
    resolveSafety?: (level: string, overrides: unknown) => Record<string, unknown>;
}

export interface FieldChange { field: string; from: unknown; to: unknown }
export interface SafetyChange { knob: string; from: unknown; to: unknown; kind: 'stronger' | 'weaker'; applied: boolean }

export type Op =
    | { op: 'create_role'; ref: string; name: string }
    | { op: 'update_role'; ref: string; id: string; name: string; fields: FieldChange[] }
    | { op: 'set_everyone_permissions'; add: PermName[]; remove: PermName[]; applied: boolean }
    | { op: 'create_category'; ref: string; name: string; kind: string }
    | { op: 'create_channel'; ref: string; name: string; kind: string; category: string | null }
    | { op: 'create_divider'; ref: string; name: string; style: string; category: string | null }
    | { op: 'update_channel'; ref: string; id: string; name: string; fields: FieldChange[] }
    | { op: 'set_overrides'; target: 'channel' | 'category'; ref: string; id: string | null; name: string; add: OverrideBp[]; change: OverrideBp[]; applied_change: boolean }
    | { op: 'set_safety'; level: { from: string | null; to: string; applied: string }; changes: SafetyChange[]; rules_text: boolean; rules_gate: boolean | null }
    | { op: 'set_moderation'; sections: string[] }
    | { op: 'publish_rules'; rule_ids: string[]; list_ids: string[] }
    | { op: 'create_automation'; ref: string; name: string }
    | { op: 'create_role_menu'; ref: string; name: string }
    | { op: 'set_welcome'; channel: string | null; starting_roles: string[]; after: string }
    | { op: 'set_onboarding'; questions: number }
    | { op: 'set_logs'; mod_log_channel: string | null }
    | { op: 'set_sticky_roles' }
    | { op: 'set_activity'; enabled: boolean }
    | { op: 'post_info_card'; ref: string; channel: string; pin: 'top' | 'bottom' | null }
    | { op: 'conflict'; kind: 'role' | 'channel' | 'category' | 'welcome' | 'moderation' | 'ambiguous'; ref: string; name: string; message: string; fields: FieldChange[]; resolution: Resolution }
    | { op: 'blocked'; ref: string | null; reason: string };

export interface LeftAlone { kind: 'role' | 'category' | 'channel' | 'automation' | 'role_menu'; id?: string; name: string }
export interface Plan {
    ops: Op[];
    left_alone: LeftAlone[];
    /** desired ref -> the id of the EXISTING object it matched (the apply reuses it instead of creating). */
    matched: { roles: Record<string, string>; categories: Record<string, string>; channels: Record<string, string>; menus: Record<string, string>; automations: Record<string, string> };
    counts: { new_roles: number; new_categories: number; new_channels: number; new_dividers: number; new_automations: number; new_role_menus: number; changed: number; conflicts: number; blocked: number };
    warnings: string[];
}

const fold = (s: string): string => stripHiddenCharacters(s).normalize('NFKC').trim().toLowerCase();
const same = (a: unknown, b: unknown): boolean => JSON.stringify(canon(a)) === JSON.stringify(canon(b));

/**
 * The `logs` section compared the way a template author means it: a log CATEGORY the bundle does not name is "no opinion", not "off". Build 3A added
 * the `settings` category after the shipped templates were written; without this an export of a server created from such a template (which carries
 * the new category at its default) re-plans as a change forever.
 */
const logsSame = (d: unknown, c: unknown): boolean => {
    const { categories: dc, ...dRest } = (d ?? {}) as { categories?: Record<string, boolean> };
    const { categories: cc, ...cRest } = (c ?? {}) as { categories?: Record<string, boolean> };
    if (!same(dRest, cRest)) return false;
    return Object.entries(dc ?? {}).every(([k, v]) => (cc ?? {})[k] === v);
};
function canon(v: unknown): unknown {
    if (Array.isArray(v)) return v.map(canon);
    if (v && typeof v === 'object') return Object.fromEntries(Object.keys(v as object).sort().map((k) => [k, canon((v as Record<string, unknown>)[k])]));
    return v;
}
const sortedSet = (a: readonly string[] | undefined): string[] => [...(a ?? [])].sort();

// ---------------------------------------------------------------- protection: knobs and "stronger"

const ORDER: Record<string, readonly string[]> = {
    'join.approval': ['off', 'lockdown_only', 'failing_gate', 'always'], 'raid.mode': ['off', 'alert', 'lockdown'], 'antinuke.mode': ['alert', 'freeze', 'strip'],
    invites: ['as_set', 'mods_only', 'paused'], 'lockdown.join_mode': ['queue', 'pause'],
};
const HIGHER = new Set(['join.min_account_age_hours', 'join.pow_difficulty', 'raid.lockdown_minutes', 'dm.friend_request_min_days', 'lockdown.slowmode_seconds']);
const LOWER = (k: string): boolean => k === 'raid.joins_per_minute' || k.startsWith('antinuke.budgets.');
const TRUE_STRONGER = new Set(['join.require_verified_email', 'dm.pause_in_lockdown', 'lockdown.quarantine_recent']);
export const PROTECTION_LEVEL_ORDER = ['off', 'relaxed', 'balanced', 'strict'] as const;

/** > 0 when `a` is the stricter value, < 0 when `b` is, 0 when equal or not comparable. */
export function knobStrength(knob: string, a: unknown, b: unknown): number {
    if (same(a, b)) return 0;
    const ord = ORDER[knob];
    if (ord) return Math.sign(ord.indexOf(String(a)) - ord.indexOf(String(b)));
    if (typeof a === 'number' && typeof b === 'number') return HIGHER.has(knob) ? Math.sign(a - b) : LOWER(knob) ? Math.sign(b - a) : 0;
    if (typeof a === 'boolean' && typeof b === 'boolean' && TRUE_STRONGER.has(knob)) return a === b ? 0 : a ? 1 : -1;
    return 0;
}

export function flattenKnobs(o: unknown, prefix = ''): Record<string, unknown> {
    const out: Record<string, unknown> = {};
    if (o && typeof o === 'object' && !Array.isArray(o)) for (const [k, v] of Object.entries(o as Record<string, unknown>)) {
        if (v && typeof v === 'object' && !Array.isArray(v)) Object.assign(out, flattenKnobs(v, `${prefix}${k}.`)); else out[`${prefix}${k}`] = v;
    }
    return out;
}
export function unflattenKnobs(flat: Record<string, unknown>): Record<string, unknown> {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(flat)) {
        const parts = k.split('.');
        let cur = out;
        parts.slice(0, -1).forEach((p) => { cur = (cur[p] = (cur[p] as Record<string, unknown>) ?? {}) as Record<string, unknown>; });
        cur[parts[parts.length - 1]] = v;
    }
    return out;
}

/** Merge two EFFECTIVE settings knob by knob under `policy`. Returns the merged knobs and one change row per knob that differs. */
export function mergeSafety(current: Record<string, unknown>, desired: Record<string, unknown>, policy: MergePolicy['safety']): { merged: Record<string, unknown>; changes: SafetyChange[] } {
    const cur = flattenKnobs(current), want = flattenKnobs(desired), merged: Record<string, unknown> = { ...cur }, changes: SafetyChange[] = [];
    for (const [k, to] of Object.entries(want)) {
        const from = cur[k];
        if (same(from, to)) continue;
        const s = knobStrength(k, to, from);
        const kind: SafetyChange['kind'] = s >= 0 ? 'stronger' : 'weaker';
        const applied = policy === 'use_template' || s > 0 || from === undefined || s === 0;
        if (applied) merged[k] = to;
        changes.push({ knob: k, from, to, kind, applied });
    }
    return { merged, changes };
}

// ---------------------------------------------------------------- matching

const pickRoleFields = (r: { color?: string | null; hoisted?: boolean; mentionable?: boolean; permissions?: string[]; icon_emoji?: string | null }) =>
    ({ color: r.color ?? null, hoisted: !!r.hoisted, mentionable: !!r.mentionable, permissions: sortedSet(r.permissions), icon_emoji: r.icon_emoji ?? null });

function ovMap(list: OverrideBp[] | undefined, refToCur: (ref: string) => string | undefined): Map<string, OverrideBp> {
    const m = new Map<string, OverrideBp>();
    for (const o of list ?? []) m.set(refToCur(o.subject) ?? o.subject, o);
    return m;
}

export function diffBlueprint(current: BlueprintV1 | null, desired: BlueprintV1, opts: DiffOpts = {}): Plan {
    const parts = new Set(opts.parts ?? BLUEPRINT_PARTS);
    const policy: MergePolicy = { ...DEFAULT_MERGE, ...(opts.merge ?? {}) };
    const choice = (ref: string): Resolution => opts.choices?.[ref] ?? policy.objects;
    const ops: Op[] = [];
    const left: LeftAlone[] = [];
    const warnings: string[] = [];
    const matched: Plan['matched'] = { roles: {}, categories: {}, channels: {}, menus: {}, automations: {} };
    const curS = current?.structure;
    const dS = desired.structure;

    // desired ref -> current ref (for overrides, which are keyed by the role they name)
    const roleCur = new Map<string, string>(); // desired role ref -> current role ref
    const catCur = new Map<string, string>();
    const chCur = new Map<string, string>();
    roleCur.set(EVERYONE_REF, EVERYONE_REF);

    // ================================================================ structure
    if (parts.has('structure') && dS) {
        // ---- roles
        const curRoles = (curS?.roles ?? []).filter((r) => r.ref !== EVERYONE_REF);
        const claimed = new Set<string>();
        for (const r of dS.roles) {
            const hits = curRoles.filter((c) => (r.id && c.id === r.id) || (!r.id && fold(c.name) === fold(r.name)));
            if (hits.length > 1) { ops.push({ op: 'conflict', kind: 'ambiguous', ref: r.ref, name: r.name, message: `Which "${r.name}"? Your server has ${hits.length} roles with that name.`, fields: [], resolution: 'keep_mine' }); continue; }
            const c = hits[0];
            if (!c) { ops.push({ op: 'create_role', ref: r.ref, name: r.name }); continue; }
            claimed.add(c.ref);
            roleCur.set(r.ref, c.ref);
            if (c.id) matched.roles[r.ref] = c.id;
            const a = pickRoleFields(c), b = pickRoleFields(r);
            const fields: FieldChange[] = (Object.keys(a) as Array<keyof typeof a>).filter((k) => !same(a[k], b[k])).map((k) => ({ field: k, from: a[k], to: b[k] }));
            if (!fields.length) continue;
            if (choice(r.ref) === 'use_template') ops.push({ op: 'update_role', ref: r.ref, id: c.id ?? '', name: r.name, fields });
            else ops.push({ op: 'conflict', kind: 'role', ref: r.ref, name: r.name, message: `A role named "${r.name}" already exists with different settings.`, fields, resolution: 'keep_mine' });
        }
        for (const c of curRoles) if (!claimed.has(c.ref)) left.push({ kind: 'role', id: c.id, name: c.name });

        // ---- @everyone
        if (dS.everyone_permissions) {
            const have = sortedSet(curS?.everyone_permissions), want = sortedSet(dS.everyone_permissions);
            if (!same(have, want)) {
                const add = want.filter((p) => !have.includes(p)) as PermName[], remove = have.filter((p) => !want.includes(p)) as PermName[];
                ops.push({ op: 'set_everyone_permissions', add, remove, applied: policy.objects === 'use_template' || !current });
            }
        }

        // ---- categories
        const curCats = curS?.categories ?? [];
        const catClaimed = new Set<string>();
        for (const k of dS.categories) {
            const hits = curCats.filter((c) => (k.id && c.id === k.id) || (!k.id && fold(c.name) === fold(k.name) && c.kind === k.kind));
            if (hits.length > 1) { ops.push({ op: 'conflict', kind: 'ambiguous', ref: k.ref, name: k.name, message: `Which "${k.name}"? Your server has ${hits.length} categories with that name.`, fields: [], resolution: 'keep_mine' }); continue; }
            const c = hits[0];
            if (!c) { ops.push({ op: 'create_category', ref: k.ref, name: k.name, kind: k.kind }); continue; }
            catClaimed.add(c.ref);
            catCur.set(k.ref, c.ref);
            if (c.id) matched.categories[k.ref] = c.id;
            pushOverrides('category', k.ref, c.id ?? null, k.name, k.overrides, c.overrides);
        }
        for (const c of curCats) if (!catClaimed.has(c.ref)) left.push({ kind: 'category', id: c.id, name: c.name });

        // ---- channels (matched by name AND category, plan 4.3)
        const curCh = curS?.channels ?? [];
        const chClaimed = new Set<string>();
        for (const ch of dS.channels) {
            const wantCat = ch.category ? catCur.get(ch.category) ?? null : null;
            const hits = curCh.filter((c) => (ch.id && c.id === ch.id) || (!ch.id && fold(c.name) === fold(ch.name) && c.kind === ch.kind && (ch.category === null ? c.category === null : (wantCat ? c.category === wantCat : false))));
            if (hits.length > 1) { ops.push({ op: 'conflict', kind: 'ambiguous', ref: ch.ref, name: ch.name, message: `Which #${ch.name}? Your server has ${hits.length} of them.`, fields: [], resolution: 'keep_mine' }); continue; }
            const c = hits[0];
            if (!c) { ops.push({ op: 'create_channel', ref: ch.ref, name: ch.name, kind: ch.kind, category: ch.category }); continue; }
            chClaimed.add(c.ref);
            chCur.set(ch.ref, c.ref);
            if (c.id) matched.channels[ch.ref] = c.id;
            const fields: FieldChange[] = [];
            for (const f of ['topic', 'slowmode_seconds', 'age_restricted', 'member_limit'] as const) {
                const a = f === 'slowmode_seconds' ? (c[f] ?? 0) : f === 'age_restricted' ? !!c[f] : (c[f] ?? null);
                const b = f === 'slowmode_seconds' ? (ch[f] ?? 0) : f === 'age_restricted' ? !!ch[f] : (ch[f] ?? null);
                if (!same(a, b)) fields.push({ field: f, from: a, to: b });
            }
            if (fields.length) {
                if (choice(ch.ref) === 'use_template') ops.push({ op: 'update_channel', ref: ch.ref, id: c.id ?? '', name: ch.name, fields });
                else ops.push({ op: 'conflict', kind: 'channel', ref: ch.ref, name: ch.name, message: `#${ch.name} already exists with different settings.`, fields, resolution: 'keep_mine' });
            }
            pushOverrides('channel', ch.ref, c.id ?? null, ch.name, ch.overrides, c.overrides);
        }
        for (const c of curCh) if (!chClaimed.has(c.ref)) left.push({ kind: 'channel', id: c.id, name: c.name });

        // ---- dividers (matched by place, style and text, so applying the same setup twice adds nothing)
        const curDiv = [...(curS?.dividers ?? [])];
        for (const d of dS.dividers ?? []) {
            const wantCat = d.category ? catCur.get(d.category) ?? null : null;
            const at = curDiv.findIndex((c) => (d.id && c.id === d.id) || (!d.id && c.style === d.style && fold(c.label ?? '') === fold(d.label ?? '') && (d.category ? !!wantCat && c.category === wantCat : c.category === null)));
            if (at >= 0) curDiv.splice(at, 1);
            else ops.push({ op: 'create_divider', ref: d.ref, name: d.label ?? '', style: d.style, category: d.category });
        }
    }

    function pushOverrides(target: 'channel' | 'category', ref: string, id: string | null, name: string, want: OverrideBp[], have: OverrideBp[] | undefined): void {
        const haveBy = ovMap(have, (x) => x);
        const add: OverrideBp[] = [], change: OverrideBp[] = [];
        for (const o of want) {
            const cur = haveBy.get(roleCur.get(o.subject) ?? o.subject);
            if (!cur) add.push(o);
            else if (!same({ a: sortedSet(cur.allow), d: sortedSet(cur.deny) }, { a: sortedSet(o.allow), d: sortedSet(o.deny) })) change.push(o);
        }
        if (add.length || change.length) ops.push({ op: 'set_overrides', target, ref, id, name, add, change, applied_change: choice(ref) === 'use_template' });
    }

    // For a NEW object, set_overrides is implied by its creation: only matched objects produced ops above.
    // ================================================================ safety (protection + the rules text)
    if (parts.has('safety') && desired.safety) {
        const d = desired.safety, c = current?.safety;
        const fromLevel = c?.level ?? null;
        const curEff = opts.resolveSafety && c ? opts.resolveSafety(c.level, c.overrides ?? {}) : {};
        const wantEff = opts.resolveSafety ? opts.resolveSafety(d.level, d.overrides ?? {}) : {};
        const { changes } = opts.resolveSafety ? mergeSafety(c ? curEff : opts.resolveSafety('relaxed', {}), wantEff, policy.safety) : { changes: [] as SafetyChange[] };
        const lvlStronger = fromLevel === null || PROTECTION_LEVEL_ORDER.indexOf(d.level) >= PROTECTION_LEVEL_ORDER.indexOf(fromLevel as (typeof PROTECTION_LEVEL_ORDER)[number]);
        const applied = policy.safety === 'use_template' || lvlStronger ? d.level : (fromLevel as string);
        const curRules = JSON.stringify(c?.rules ?? []);
        const rulesText = !!d.rules?.length && JSON.stringify(d.rules) !== curRules && (curRules === '[]' || policy.objects === 'use_template');
        // The accept-the-rules gate is only ever turned ON by a template (never off: that would weaken the server) unless the human chose the template's settings.
        const gate = d.rules_gate !== undefined && (d.rules_gate === true || policy.safety === 'use_template') ? d.rules_gate : null;
        if (applied !== fromLevel || changes.some((x) => x.applied) || rulesText || (gate !== null && gate !== (c?.rules_gate ?? false))) {
            ops.push({ op: 'set_safety', level: { from: fromLevel, to: d.level, applied }, changes, rules_text: rulesText, rules_gate: gate });
        }
    }

    // ================================================================ moderation (the warn ladder, mod settings) + logs
    if (parts.has('moderation')) {
        if (desired.moderation) {
            const cm = (current?.moderation ?? {}) as Record<string, Record<string, unknown>>;
            // the template's refs, spoken in the server's own refs, so "same setting" really compares equal
            const toCur = (v: unknown) => mapRefFields(v, (r, k) => (k === 'role' ? roleCur.get(r) : k === 'channel' ? chCur.get(r) : undefined) ?? r);
            const dm = toCur(desired.moderation) as Record<string, Record<string, unknown>>;
            const sections: string[] = [];
            // `automod.allow_kick_ban` is owner-only and never applied from a file, so it is not a difference either.
            const applied = (s: string, v: Record<string, unknown> | undefined) => {
                if (s !== 'automod' || !v) return v;
                const { allow_kick_ban: _ownerOnly, ...rest } = v;
                return rest;
            };
            for (const s of Object.keys(dm)) {
                // The API's export leaves `automod` out while it is the default.
                const cur = applied(s, cm[s] ?? (s === 'automod' ? EMPTY_SECTION.automod as Record<string, unknown> : undefined));
                const want = applied(s, dm[s]);
                const untouched = !cur || same(cur, applied(s, EMPTY_SECTION[s] as Record<string, unknown> | undefined) ?? {}) || (s === 'ladder' && !(cur as { enabled?: boolean }).enabled) || s === 'logs';
                if (!current || untouched) { if (!same(cur, want)) sections.push(s); }
                // An existing section is only replaced on an EXPLICIT per-section choice from the review ("Use the template's"), never by
                // `merge.objects` alone: an assistant's batch plans with objects: 'use_template' and must still ask before overwriting these.
                else if (!same(cur, want) && opts.choices?.[`moderation.${s}`] === 'use_template') sections.push(s);
                else if (!same(cur, want)) ops.push({ op: 'conflict', kind: 'moderation', ref: `moderation.${s}`, name: s, message: `Your ${MOD_SECTION_LABEL[s] ?? `${s.replace(/_/g, ' ')} settings are`} already set up differently.`, fields: [], resolution: 'keep_mine' });
            }
            if (sections.length) ops.push({ op: 'set_moderation', sections });
        }
        if (desired.logs?.mod_log_channel !== undefined && desired.logs.mod_log_channel && (!current?.logs?.mod_log_channel)) ops.push({ op: 'set_logs', mod_log_channel: desired.logs.mod_log_channel });
        else if (desired.logs?.mod_log_copy || desired.logs?.categories) if (!logsSame(desired.logs, current?.logs)) ops.push({ op: 'set_logs', mod_log_channel: desired.logs.mod_log_channel ?? null });
    }

    // ================================================================ rules (a device signs and publishes them: the API only lists them)
    if (parts.has('rules') && desired.rules && (desired.rules.rules.length || desired.rules.lists.length)) {
        ops.push({ op: 'publish_rules', rule_ids: (desired.rules.rules as Array<{ id: string }>).map((r) => r.id), list_ids: (desired.rules.lists as Array<{ id: string }>).map((l) => l.id) });
    }

    // ================================================================ automations, role menus
    if (parts.has('automations')) {
        const curA = current?.automations ?? [];
        for (const a of desired.automations ?? []) {
            const name = String((a.doc as { name?: string }).name ?? a.ref);
            const hit = curA.find((x) => fold(String((x.doc as { name?: string }).name ?? '')) === fold(name));
            if (hit) { if (hit.id) matched.automations[a.ref] = hit.id; continue; }
            ops.push({ op: 'create_automation', ref: a.ref, name });
        }
        const curM = current?.role_menus ?? [];
        for (const m of desired.role_menus ?? []) {
            const name = String((m.menu as { name?: string }).name ?? m.ref);
            const hit = curM.find((x) => fold(String((x.menu as { name?: string }).name ?? '')) === fold(name));
            if (hit) { if (hit.id) matched.menus[m.ref] = hit.id; continue; }
            ops.push({ op: 'create_role_menu', ref: m.ref, name });
        }
        for (const a of curA) if (!(desired.automations ?? []).some((d) => fold(String((d.doc as { name?: string }).name ?? '')) === fold(String((a.doc as { name?: string }).name ?? '')))) left.push({ kind: 'automation', id: a.id, name: String((a.doc as { name?: string }).name ?? a.ref) });
        for (const m of curM) if (!(desired.role_menus ?? []).some((d) => fold(String((d.menu as { name?: string }).name ?? '')) === fold(String((m.menu as { name?: string }).name ?? '')))) left.push({ kind: 'role_menu', id: m.id, name: String((m.menu as { name?: string }).name ?? m.ref) });
        if (desired.sticky_roles && !same(desired.sticky_roles, current?.sticky_roles ?? null) && !current?.sticky_roles?.enabled) ops.push({ op: 'set_sticky_roles' });
        if (desired.activity && !same(desired.activity, current?.activity ?? null) && !current?.activity?.enabled) ops.push({ op: 'set_activity', enabled: desired.activity.enabled });
    }

    // ================================================================ welcome + onboarding
    if (parts.has('welcome') && desired.welcome) {
        const w = desired.welcome, cw = current?.welcome;
        const wantW = { channel: w.channel ? chCur.get(w.channel) ?? w.channel : null, starting_roles: sortedSet((w.starting_roles ?? []).map((r) => roleCur.get(r) ?? r)), after: w.after ?? 'join' };
        const haveW = { channel: cw?.channel ?? null, starting_roles: sortedSet(cw?.starting_roles), after: cw?.after ?? 'join' };
        const curOn = !!(cw && (cw.channel || (cw.starting_roles ?? []).length || cw.notice === false));
        const hasWelcome = w.channel !== undefined || (w.starting_roles ?? []).length > 0 || w.after !== undefined || w.card_text !== undefined;
        if (hasWelcome && !same(wantW, haveW)) {
            if (!curOn || !current || opts.choices?.welcome === 'use_template') ops.push({ op: 'set_welcome', channel: w.channel ?? null, starting_roles: w.starting_roles ?? [], after: w.after ?? 'join' });
            else ops.push({ op: 'conflict', kind: 'welcome', ref: 'welcome', name: 'Welcome', message: 'Your welcome setup is already in place.', fields: [], resolution: 'keep_mine' });
        }
        const qs = (w.onboarding as { enabled?: boolean; questions?: unknown[] } | undefined);
        if (qs?.enabled && !(cw?.onboarding as { enabled?: boolean } | undefined)?.enabled) ops.push({ op: 'set_onboarding', questions: qs.questions?.length ?? 0 });
    }

    // ================================================================ info cards (a device posts them; the plan only says where)
    if (parts.has('welcome')) for (const c of desired.info_cards ?? []) ops.push({ op: 'post_info_card', ref: c.ref, channel: c.channel, pin: c.pin ?? null });

    return finish(ops, left, matched, warnings);
}

/** Plain names for the moderation sections in a conflict message ("Your spam protection is already set up differently."). */
const MOD_SECTION_LABEL: Record<string, string> = {
    ladder: 'warning steps are', honeypot: 'trap channel is', protected_roles: 'list of protected roles is', landing: 'landing channel is', mod_settings: 'moderator settings are',
    join_checks: 'join checks are', logs: 'moderator log is', spam: 'spam protection is', automod: 'automatic moderation is', ai_changes: 'AI changes setting is',
};

/** What "never touched" looks like for a moderation section: the API's defaults, so a template may fill them without a conflict. */
const EMPTY_SECTION: Record<string, unknown> = {
    protected_roles: { all: [], kick: [], ban: [], timeout: [], warn: [] },
    landing: { channel_id: null },
    automod: { allow_kick_ban: false, bypass_action: 'delete_timeout', bypass_timeout_s: 3600 },
};

function finish(ops: Op[], left: LeftAlone[], matched: Plan['matched'], warnings: string[]): Plan {
    const c = { new_roles: 0, new_categories: 0, new_channels: 0, new_dividers: 0, new_automations: 0, new_role_menus: 0, changed: 0, conflicts: 0, blocked: 0 };
    for (const o of ops) {
        if (o.op === 'create_role') c.new_roles++;
        else if (o.op === 'create_category') c.new_categories++;
        else if (o.op === 'create_channel') c.new_channels++;
        else if (o.op === 'create_divider') c.new_dividers++;
        else if (o.op === 'create_automation') c.new_automations++;
        else if (o.op === 'create_role_menu') c.new_role_menus++;
        else if (o.op === 'conflict') c.conflicts++;
        else if (o.op === 'blocked') c.blocked++;
        else if (o.op.startsWith('update_') || o.op.startsWith('set_')) c.changed++;
    }
    return { ops, left_alone: left, matched, counts: c, warnings };
}

/** True when applying `plan` would change nothing. */
export const planIsEmpty = (p: Plan): boolean => p.ops.every((o) => o.op === 'conflict' && o.resolution === 'keep_mine');

/** Plain-language one-liner for a review row. */
export function describeOp(o: Op): string {
    switch (o.op) {
        case 'create_role': return `Add the role ${o.name}`;
        case 'update_role': return `Change the role ${o.name} (${o.fields.map((f) => f.field).join(', ')})`;
        case 'set_everyone_permissions': return `Change what everyone can do (${o.add.length} added${o.remove.length ? `, ${o.remove.length} removed` : ''})`;
        case 'create_category': return `Add the category ${o.name}`;
        case 'create_divider': return o.name ? `Add the divider ${o.name}` : 'Add a divider';
        case 'create_channel': return o.kind === 'huddle' ? `Add the call channel ${o.name}` : `Add #${o.name}`;
        case 'update_channel': return `Change #${o.name} (${o.fields.map((f) => f.field).join(', ')})`;
        case 'set_overrides': return `Set who can see and use ${o.target === 'channel' ? '#' : ''}${o.name} (${o.add.length + (o.applied_change ? o.change.length : 0)} role setting${o.add.length + (o.applied_change ? o.change.length : 0) === 1 ? '' : 's'})`;
        case 'set_safety': return `Set protection to ${o.level.applied}${o.rules_text ? ' and the server rules' : ''}`;
        case 'set_moderation': return `Set up moderation (${o.sections.join(', ').replace(/_/g, ' ')})`;
        case 'publish_rules': return `Turn on ${o.rule_ids.length} message filter${o.rule_ids.length === 1 ? '' : 's'}. This device signs them.`;
        case 'create_automation': return `Add the automation ${o.name}`;
        case 'create_role_menu': return `Add the role picker ${o.name}`;
        case 'set_welcome': return 'Set up the welcome';
        case 'set_onboarding': return `Ask ${o.questions} question${o.questions === 1 ? '' : 's'} when people join`;
        case 'set_logs': return 'Set up the moderator log';
        case 'set_sticky_roles': return 'Give returning members their roles back';
        case 'set_activity': return o.enabled ? 'Count activity' : 'Activity counting stays off';
        case 'post_info_card': return `Post an info card in ${o.channel.replace(/^c:/, '#')}`;
        case 'conflict': return o.message;
        case 'blocked': return o.reason;
    }
}
