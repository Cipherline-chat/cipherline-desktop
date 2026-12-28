/**
 * The pure model of an AI-proposed change set (docs/plans/mod-phase5c-mcp.md): turns the draft ITEMS that main collected (one per write tool call,
 * already shape-checked by main's strict zod schemas) into
 *   - a blueprint (only the sections the items touch; "absent = don't touch") that the 5a plan / apply endpoints understand,
 *   - a rules patch (which built-in filters to turn on / off, and the custom word list), applied by the device the way the Rules screen does,
 *   - an optional lockdown start / end,
 *   - and the PROBLEMS and DANGEROUS rows the review must show.
 *
 * No network, no React, no electron: the same function builds the dry run (`batch.plan`) and the apply (`batch.apply`), so the user approves exactly
 * what is applied. The blueprint validator (shared) and the API validate the result again; this file only assembles and flags.
 */
import { BLUEPRINT_SCHEMA, Permissions, isRef, mapRefFields, requiredFeatures, permBits, type BlueprintPart, type BlueprintV1, type CategoryBp, type ChannelBp, type OverrideBp, type RoleBp, assistantDraftRefusals } from '@cipherline/shared';
import { PRESET_COPY, cleanWords, type PresetAdvanced, type PresetId, type PresetState } from '../rules/rulePresets';
import { availableParts } from '../blueprint/templateApplyModel';
import * as i18n from '../../i18n';

// The args were shape-checked by main's strict zod schemas; this file reads them by tool, so the loose type is deliberate.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export interface DraftItem { key: string; tool: string; args: Record<string, any> }

export interface RulesPatch {
    set: Array<{ preset: PresetId; mode: 'on' | 'test' | 'alert_only'; explanation?: string; exempt_roles?: string[]; scope?: { channels: 'all' | 'include' | 'exclude'; channel_ids?: string[] } }>;
    off: PresetId[];
    list: { entries: string[]; name?: string; mode: 'add' | 'replace' } | null;
}
export type LockdownPlan = { action: 'start'; body: Record<string, unknown> } | { action: 'end' } | null;

/** The "direct ops" (docs/plans/cloud-mcp.md section 6): edits, renames, deletes, member actions. Built and run by directOps.ts; the blueprint builder only skips them. */
export const DIRECT_TOOLS = [
    'update_server', 'edit_channel', 'edit_category', 'edit_role', 'set_everyone_permissions', 'delete_channel', 'delete_category', 'delete_role',
    'edit_automation', 'delete_automation', 'edit_role_menu', 'delete_role_menu', 'set_sticky_roles', 'set_activity', 'member_action',
] as const;
export type DirectTool = (typeof DIRECT_TOOLS)[number];
export const isDirectTool = (t: string): t is DirectTool => (DIRECT_TOOLS as readonly string[]).includes(t);

/**
 * The units a person can leave out of one review ("Leave this out"): the six blueprint parts the apply API takes in `parts`
 * (docs/plans/mod-phase5a-api.md), plus the two device-side steps that are not blueprint parts (the message-filters patch and the lockdown).
 */
export const BATCH_GROUPS = ['structure', 'safety', 'rules', 'moderation', 'welcome', 'automations', 'direct', 'filters', 'lockdown'] as const;
export type BatchGroup = (typeof BATCH_GROUPS)[number];
export const isBatchGroup = (g: unknown): g is BatchGroup => typeof g === 'string' && (BATCH_GROUPS as readonly string[]).includes(g);

export interface BatchBuild {
    /** Existing-server drafts: the partial blueprint (null when the items touch no server-side section). New-server drafts: the template's blueprint. */
    bundle: BlueprintV1 | null;
    parts: BlueprintPart[];
    mergeSafety: 'keep_stronger' | 'use_template';
    rules: RulesPatch | null;
    lockdown: LockdownPlan;
    source: { kind: 'template'; template_id: string } | { kind: 'file' };
    newServer: { template_id: string; name: string } | null;
    problems: string[];
    /** Plain-language reasons the user must tick before Apply (red rows). */
    dangerous: string[];
    /** The group each `dangerous` entry belongs to (same length and order), so leaving a group out also drops its red ticks. */
    dangerousGroups: BatchGroup[];
}

const DANGEROUS_PERMS = ['ADMINISTRATOR', 'KICK_MEMBERS', 'BAN_MEMBERS', 'MUTE_MEMBERS', 'MANAGE_SERVER', 'MANAGE_ROLES', 'MANAGE_CHANNELS', 'MENTION_EVERYONE', 'VIEW_AUDIT_LOG'] as const;
export const dangerousPermissions = (names: readonly string[]): string[] => {
    const bits = permBits(names);
    return DANGEROUS_PERMS.filter((p) => (bits & Permissions[p]) !== 0n);
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const isUuid = (s: unknown): s is string => typeof s === 'string' && UUID.test(s);
const lc = (s: string) => s.toLowerCase();

/** A deterministic ref from a display name, for objects the assistant creates by id-less name only (never used for matching: the diff matches by name). */
export const slugRef = (prefix: string, name: string): string => `${prefix}:${name.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'item'}`;

export interface BuildInput {
    items: readonly DraftItem[];
    /** The server's CURRENT state in described form (GET servers/:id/blueprint); null for a new server. */
    current: BlueprintV1 | null;
    template: (id: string) => BlueprintV1 | null;
}

function emptyBundle(title: string): BlueprintV1 {
    return { schema: BLUEPRINT_SCHEMA, meta: { title, features: [] } };
}

const byRefOrId = <T extends { ref: string; id?: string }>(list: readonly T[], key: string): T | undefined => list.find((x) => lc(x.ref) === lc(key) || (x.id && lc(x.id) === lc(key)));

/** Which blueprint part each targeted draft tool writes into (a tool not listed writes into none: filters, lockdown, direct ops). */
const TOOL_PART: Record<string, BlueprintPart> = {
    upsert_category: 'structure', upsert_divider: 'structure', upsert_channel: 'structure', upsert_role: 'structure', set_overrides: 'structure',
    set_safety: 'safety', set_moderation_settings: 'moderation', set_welcome: 'welcome', upsert_info_card: 'welcome',
    upsert_automation: 'automations', upsert_role_menu: 'automations',
};

export function buildBatch(inp: BuildInput): BatchBuild {
    const problems: string[] = [];
    const dangerous: string[] = [];
    const dangerousGroups: BatchGroup[] = [];
    const danger = (text: string, group: BatchGroup): void => { dangerous.push(text); dangerousGroups.push(group); };
    const out: BatchBuild = { bundle: null, parts: [], mergeSafety: 'keep_stronger', rules: null, lockdown: null, source: { kind: 'file' }, newServer: null, problems, dangerous, dangerousGroups };

    // ---- a new server: exactly the template, named
    const nsItem = inp.items.find((i) => i.tool === 'create_server_from_template');
    if (nsItem) {
        const t = inp.template(String(nsItem.args.template_id));
        if (!t) { problems.push(i18n.t('There is no template called "{string}".', { string: String(nsItem.args.template_id) })); return out; }
        if (inp.items.length > 1) problems.push(i18n.t('A new server is created from a template on its own. Apply other changes to the server after it exists.'));
        out.newServer = { template_id: String(nsItem.args.template_id), name: String(nsItem.args.name) };
        out.bundle = structuredClone(t);
        for (const c of out.bundle.info_cards ?? []) delete c.pin; // cards an assistant posts are not pinned (owner 2026-12-12)
        out.source = { kind: 'template', template_id: String(nsItem.args.template_id) };
        out.parts = availableParts(out.bundle);
        return out;
    }

    const cur = inp.current;
    let b: BlueprintV1 | null = null;
    const bundle = (): BlueprintV1 => (b ??= emptyBundle(i18n.t('Changes proposed by an AI assistant')));
    const structure = () => (bundle().structure ??= { roles: [], categories: [], channels: [] });

    // 1. A whole / partial blueprint or template goes in first; the targeted items then refine it.
    const bp = inp.items.find((i) => i.tool === 'apply_blueprint');
    if (bp) {
        const a = bp.args;
        if (typeof a.template_id === 'string') {
            const t = inp.template(a.template_id);
            if (!t) problems.push(i18n.t('There is no template called "{template_id}".', { template_id: a.template_id }));
            else { b = structuredClone(t); out.source = { kind: 'template', template_id: a.template_id }; }
        } else if (a.blueprint && typeof a.blueprint === 'object') b = structuredClone(a.blueprint) as BlueprintV1;
        if (a.merge === 'use_blueprint') { out.mergeSafety = 'use_template'; danger(i18n.t('Applying this can make your server less protected than it is now.'), 'safety'); }
        if (Array.isArray(a.parts) && a.parts.length) out.parts = [...a.parts] as BlueprintPart[];
    }

    // 2. Targeted items. (A targeted item is an explicit ask: its blueprint part is never cut by the `parts` list of a blueprint item in the same change set.)
    const touched = new Set<BlueprintPart>();
    const roleRef = (idOrRef: string): string => {
        if (!isUuid(idOrRef)) return lc(idOrRef);
        const found = byRefOrId(cur?.structure?.roles ?? [], idOrRef);
        if (!found) { problems.push(i18n.t('No role with id {idOrRef} exists on this server.', { idOrRef })); return lc(idOrRef); }
        return found.ref;
    };
    const entryFor = <K extends 'roles' | 'categories' | 'channels'>(kind: K, idOrRef: string, label: string): { entry: (K extends 'roles' ? RoleBp : K extends 'categories' ? CategoryBp : ChannelBp) | null; existing: boolean } => {
        type E = K extends 'roles' ? RoleBp : K extends 'categories' ? CategoryBp : ChannelBp;
        const list = structure()[kind] as unknown as E[];
        const inBundle = list.find((x) => lc(x.ref) === lc(idOrRef) || ((x as { id?: string }).id && lc((x as { id: string }).id) === lc(idOrRef)));
        if (inBundle) return { entry: inBundle, existing: true };
        const found = byRefOrId((cur?.structure?.[kind] ?? []) as unknown as Array<{ ref: string; id?: string }>, idOrRef);
        if (found) { const copy = withoutId(found) as unknown as E; list.push(copy); return { entry: copy, existing: true }; }
        if (isUuid(idOrRef)) { problems.push(i18n.t('No {label} with id {idOrRef} exists on this server.', { label, idOrRef })); return { entry: null, existing: false }; }
        return { entry: null, existing: false };
    };
    const sameName = (a: string, b2: string) => a.trim().toLowerCase() === b2.trim().toLowerCase();

    // New roles drafted without a position: they go below every placed role, first drafted highest.
    const unplaced = new Set<string>();
    for (const it of inp.items) {
        const a = it.args;
        const needs = TOOL_PART[it.tool]; if (needs) touched.add(needs);
        switch (it.tool) {
            case 'upsert_category': {
                const { entry, existing } = entryFor('categories', a.category, 'category');
                const parent = typeof a.parent !== 'string' ? undefined : isUuid(a.parent) ? (byRefOrId(cur?.structure?.categories ?? [], a.parent)?.ref ?? (problems.push(`No category with id ${a.parent} exists on this server.`), undefined)) : lc(a.parent);
                if (existing && entry) {
                    if (!sameName(entry.name, a.name)) problems.push(`Renaming the category "${entry.name}" is not supported here (it is matched by name). Keep its name, or add a new category.`);
                    if (a.position !== undefined) entry.position = a.position;
                    if (parent && !byRefOrId(cur?.structure?.categories ?? [], a.category)) entry.parent = parent;
                    for (const k of ['icon_name', 'header_style', 'header_color'] as const) if (a[k] !== undefined && !byRefOrId(cur?.structure?.categories ?? [], a.category)) (entry as unknown as Record<string, unknown>)[k] = a[k];
                    if (a.private === true) entry.overrides = withOverride(entry.overrides, { subject: 'r:everyone', allow: [], deny: ['VIEW_CHANNEL'] });
                } else if (!isUuid(a.category)) {
                    structure().categories.push({ ref: lc(a.category), name: a.name, kind: a.kind ?? 'text', position: a.position ?? structure().categories.length, overrides: a.private ? [{ subject: 'r:everyone', allow: [], deny: ['VIEW_CHANNEL'] }] : [], ...(a.icon_name ? { icon_name: a.icon_name } : {}), ...(a.header_style ? { header_style: a.header_style } : {}), ...(a.header_color ? { header_color: a.header_color } : {}), ...(parent ? { parent } : {}) });
                }
                break;
            }
            case 'upsert_divider': {
                const target = (v: unknown, lists: Array<Array<{ ref: string; id?: string }>>): string | null => {
                    if (typeof v !== 'string') return null;
                    if (!isUuid(v)) return lc(v);
                    const found = lists.map((l) => byRefOrId(l, v)).find(Boolean);
                    if (!found) problems.push(i18n.t('No channel or category with id {v} exists on this server.', { v }));
                    return found?.ref ?? null;
                };
                const cats = cur?.structure?.categories ?? [];
                const before = target(a.before, [cur?.structure?.channels ?? [], cats]);
                const l = (structure().dividers ??= []);
                const e = { ref: lc(a.divider), category: target(a.category, [cats]), style: a.style as string, ...(a.label ? { label: a.label as string } : {}), ...(a.color ? { color: a.color as string } : {}), ...(a.list ? { list: a.list as 'text' | 'calls' } : {}), ...(before ? { before } : {}) };
                const i = l.findIndex((x) => lc(x.ref) === e.ref);
                if (i >= 0) l[i] = e; else l.push(e);
                break;
            }
            case 'upsert_channel': {
                const { entry, existing } = entryFor('channels', a.channel, 'channel');
                const cat = a.category === undefined ? undefined : a.category === null ? null : (isUuid(a.category) ? (byRefOrId(cur?.structure?.categories ?? [], a.category)?.ref ?? (problems.push(`No category with id ${a.category} exists on this server.`), null)) : lc(a.category));
                if (existing && entry) {
                    if (!sameName(entry.name, a.name)) problems.push(`Renaming #${entry.name} is not supported here (it is matched by name). Keep its name, or add a new channel.`);
                    if (cat !== undefined) entry.category = cat;
                    if (a.icon_name && !byRefOrId(cur?.structure?.channels ?? [], a.channel)) (entry as unknown as Record<string, unknown>).icon_name = a.icon_name;
                    for (const k of ['topic', 'slowmode_seconds', 'age_restricted', 'member_limit', 'position'] as const) if (a[k] !== undefined) (entry as unknown as Record<string, unknown>)[k] = a[k];
                } else if (!isUuid(a.channel)) {
                    const c: ChannelBp = { ref: lc(a.channel), name: a.name, kind: a.kind ?? 'text', category: cat ?? null, position: a.position ?? structure().channels.length, overrides: [] };
                    for (const k of ['topic', 'slowmode_seconds', 'age_restricted', 'member_limit', 'icon_name'] as const) if (a[k] !== undefined) (c as unknown as Record<string, unknown>)[k] = a[k];
                    structure().channels.push(c);
                }
                break;
            }
            case 'upsert_role': {
                const { entry, existing } = entryFor('roles', a.role, 'role');
                if (existing && entry) {
                    if (!sameName(entry.name, a.name)) problems.push(`Renaming the role "${entry.name}" is not supported here (it is matched by name). Keep its name, or add a new role.`);
                    for (const k of ['color', 'hoisted', 'mentionable', 'permissions', 'position', 'icon_emoji', 'secondary_color'] as const) if (a[k] !== undefined) (entry as unknown as Record<string, unknown>)[k] = a[k];
                } else if (!isUuid(a.role)) {
                    if (a.position === undefined) unplaced.add(lc(a.role));
                    structure().roles.push({ ref: lc(a.role), name: a.name, color: a.color ?? null, hoisted: a.hoisted ?? false, mentionable: a.mentionable ?? false, permissions: a.permissions ?? [], position: a.position ?? 1, ...(a.icon_emoji ? { icon_emoji: a.icon_emoji } : {}), ...(a.secondary_color ? { secondary_color: a.secondary_color } : {}) });
                }
                const d = dangerousPermissions(a.permissions ?? []);
                if (d.length) danger(`The role ${a.name} would be able to: ${d.map((x) => x.toLowerCase().replace(/_/g, ' ')).join(', ')}.`, 'structure');
                break;
            }
            case 'set_overrides': {
                const subj = a.role === 'r:everyone' ? 'r:everyone' : roleRef(a.role);
                let target = entryFor('channels', a.target, 'channel');
                if (!target.entry) target = entryFor('categories', a.target, 'category') as unknown as typeof target;
                if (!target.entry) { problems.push(`${a.target} is not a channel or category on this server or in this change set.`); break; }
                target.entry.overrides = withOverride(target.entry.overrides, { subject: subj, allow: a.allow ?? [], deny: a.deny ?? [] });
                const d = dangerousPermissions(a.allow ?? []);
                if (d.length) danger(`An override would let ${subj === 'r:everyone' ? 'everyone' : subj} ${d.map((x) => x.toLowerCase().replace(/_/g, ' ')).join(', ')}.`, 'structure');
                break;
            }
            case 'set_safety': {
                const s = { ...(bundle().safety ?? { level: cur?.safety?.level ?? 'balanced' }) } as NonNullable<BlueprintV1['safety']>;
                if (a.level !== undefined) s.level = a.level;
                if (a.overrides !== undefined) s.overrides = { ...(s.overrides ?? {}), ...a.overrides };
                if (a.server_kind !== undefined) s.server_kind = a.server_kind;
                if (a.rules !== undefined) s.rules = a.rules;
                if (a.rules_gate !== undefined) s.rules_gate = a.rules_gate;
                bundle().safety = s;
                if (a.allow_weaker === true) { out.mergeSafety = 'use_template'; danger('Protection settings may be made weaker than they are now.', 'safety'); }
                break;
            }
            case 'set_moderation_settings':
                if (a.moderation !== undefined) bundle().moderation = a.moderation;
                if (a.logs !== undefined) bundle().logs = a.logs;
                break;
            case 'set_welcome': bundle().welcome = a.welcome; break;
            case 'upsert_automation': { const l = (bundle().automations ??= []); const i = l.findIndex((x) => lc(x.ref) === lc(a.ref)); const e = { ref: lc(a.ref), doc: a.doc }; if (i >= 0) l[i] = e; else l.push(e); break; }
            case 'upsert_role_menu': { const l = (bundle().role_menus ??= []); const i = l.findIndex((x) => lc(x.ref) === lc(a.ref)); const e = { ref: lc(a.ref), menu: a.menu }; if (i >= 0) l[i] = e; else l.push(e); break; }
            case 'upsert_info_card': {
                const l = (bundle().info_cards ??= []);
                const ch = isUuid(a.channel) ? (byRefOrId(cur?.structure?.channels ?? [], a.channel)?.ref ?? (problems.push(`No channel with id ${a.channel} exists on this server.`), a.channel)) : lc(a.channel);
                const i = l.findIndex((x) => lc(x.ref) === lc(a.ref));
                const e = { ref: lc(a.ref), channel: ch, ...(a.pin ? { pin: a.pin } : {}), card: a.card, ...(a.fallback_text ? { fallback_text: a.fallback_text } : {}) } as NonNullable<BlueprintV1['info_cards']>[number];
                if (i >= 0) l[i] = e; else l.push(e);
                break;
            }
            case 'upsert_content_rule': (out.rules ??= { set: [], off: [], list: null }).set.push({ preset: a.preset, mode: a.mode ?? 'on', explanation: a.explanation, exempt_roles: a.exempt_roles?.map((r: string) => (isUuid(r) ? r : (byRefOrId(cur?.structure?.roles ?? [], r)?.id ?? r))), ...(a.scope ? { scope: { channels: a.scope.channels, channel_ids: (a.scope.channel_ids ?? []).map((c: string) => (isUuid(c) ? c : (byRefOrId(cur?.structure?.channels ?? [], c)?.id ?? c))) } } : {}) }); break;
            case 'remove_content_rule': (out.rules ??= { set: [], off: [], list: null }).off.push(a.preset); danger(`The filter "${PRESET_COPY[a.preset as PresetId]?.label ?? a.preset}" would be switched OFF.`, 'filters'); break;
            case 'set_custom_list': (out.rules ??= { set: [], off: [], list: null }).list = { entries: a.entries, name: a.name, mode: a.mode ?? 'add' }; break;
            case 'start_lockdown': {
                // An assistant never starts an open-ended lockdown: no duration given means one hour (the user can end it any time).
                const body: Record<string, unknown> = { duration_minutes: a.duration_minutes ?? 60 };
                if (a.join_mode !== undefined) body.join_mode = a.join_mode;
                if (a.quarantine_recent !== undefined) body.quarantine_recent = a.quarantine_recent;
                if (a.slowmode_seconds !== undefined) body.slowmode_seconds = a.slowmode_seconds;
                out.lockdown = { action: 'start', body };
                danger('A LOCKDOWN would start: invites pause, joins are held or paused, and new members may become read-only.', 'lockdown');
                break;
            }
            case 'end_lockdown': out.lockdown = { action: 'end' }; break;
            case 'apply_blueprint': break;
            default: if (!isDirectTool(it.tool)) problems.push(i18n.t('Unknown change "{tool}".', { tool: it.tool }));
        }
    }

    if (unplaced.size) {
        const roles = structure().roles.filter((r) => r.ref !== 'r:everyone');
        const rest = roles.filter((r) => !unplaced.has(r.ref)).sort((x, y) => x.position - y.position);
        [...roles.filter((r) => unplaced.has(r.ref)).reverse(), ...rest].forEach((r, i) => { r.position = i + 1; });
    }

    // A rule switched on and off in the same draft is the assistant contradicting itself: the last word wins but the user is told.
    if (out.rules) {
        const both = out.rules.set.filter((s) => out.rules!.off.includes(s.preset));
        if (both.length) problems.push(i18n.t('The filter "{count}" is both turned on and off in this change set.', { count: PRESET_COPY[both[0].preset]?.label ?? both[0].preset }));
    }

    // Owner 2026-12-12: cards an assistant posts are just posted. A template's own pins are dropped here; a pin the assistant sets itself on a card is kept.
    if (b && out.source.kind === 'template') for (const c of b.info_cards ?? []) delete c.pin;
    if (b && cur) closeRefs(b, cur);
    if (b) {
        const bb: BlueprintV1 = b;
        // The welcome channel and automod's bypass action are a person's choice: a setup file may carry them, a draft may not.
        const refused = assistantDraftRefusals(bb);
        if (refused.length) problems.push(...refused.map((r) => `${r.path}: ${r.message}`));
        bb.meta = { ...bb.meta, title: bb.meta?.title || i18n.t('Changes proposed by an AI assistant'), features: requiredFeatures(bb as unknown as { meta?: { features?: unknown } }) };
        out.bundle = bb;
        if (!out.parts.length) out.parts = availableParts(bb);
        else for (const p of availableParts(bb)) if (touched.has(p) && !out.parts.includes(p)) out.parts.push(p);
        for (const r of bb.structure?.roles ?? []) { const d = dangerousPermissions(r.permissions ?? []); if (d.length && !bp) danger(i18n.t('The role {rName} would be able to: {map}.', { rName: r.name, map: d.map((x) => x.toLowerCase().replace(/_/g, ' ')).join(', ') }), 'structure'); }
    }
    return out;
}

/** A copy of an EXISTING object from the described export without its server id: a portable setup never carries ids (the diff matches by name, so nothing changes). */
function withoutId<T>(x: T): T { const c = structuredClone(x) as T & { id?: string }; delete c.id; return c; }

/**
 * Make the partial bundle stand on its own: every role / channel it names must be declared in it, and an existing object may be named by its id or by its ref.
 *  (a) a uuid of an existing object becomes that object's ref; (b) a ref that is not declared in `structure` but exists in `current` gets the current entry copied in
 *  (id stripped; an unchanged copy makes no plan op because the diff matches by name and nothing differs). `r:everyone` is implicit and never copied. A ref that exists nowhere
 *  stays, and the validator reports it.
 */
function closeRefs(b: BlueprintV1, cur: BlueprintV1): void {
    const curRoles = cur.structure?.roles ?? [], curCats = cur.structure?.categories ?? [], curChans = cur.structure?.channels ?? [];
    const toRef = (kind: 'role' | 'channel' | 'category', v: string): string => {
        if (!isUuid(v)) return v;
        const list = kind === 'role' ? curRoles : kind === 'channel' ? curChans : curCats;
        return list.find((x) => x.id && lc(x.id) === lc(v))?.ref ?? v;
    };
    const declared = (list: ReadonlyArray<{ ref: string }> | undefined, ref: string) => !!list?.some((x) => lc(x.ref) === lc(ref));
    const need = (kind: 'role' | 'channel' | 'category', v: string): string => {
        const ref = toRef(kind, v);
        if (!isRef(ref) || lc(ref) === 'r:everyone') return ref;
        const st = () => (b.structure ??= { roles: [], categories: [], channels: [] });
        if (kind === 'role' && !declared(b.structure?.roles, ref)) { const f = curRoles.find((x) => lc(x.ref) === lc(ref)); if (f) st().roles.push(withoutId(f)); }
        if (kind === 'category' && !declared(b.structure?.categories, ref)) { const f = curCats.find((x) => lc(x.ref) === lc(ref)); if (f) st().categories.push(withoutId(f)); }
        if (kind === 'channel' && !declared(b.structure?.channels, ref)) { const f = curChans.find((x) => lc(x.ref) === lc(ref)); if (f) st().channels.push(withoutId(f)); }
        return ref;
    };
    const field = (kind: 'role' | 'channel') => (v: string) => need(kind, v);
    const fieldKind = (s: string, k: 'role' | 'channel' | 'menu'): string => (k === 'menu' ? s : need(k, s));

    // sections that name roles / channels
    if (b.server?.system_channel) b.server.system_channel = need('channel', b.server.system_channel);
    for (const a of b.automations ?? []) a.doc = mapRefFields(a.doc, fieldKind);
    for (const m of b.role_menus ?? []) m.menu = mapRefFields(m.menu, fieldKind);
    if (b.welcome) {
        if (b.welcome.channel) b.welcome.channel = need('channel', b.welcome.channel);
        if (b.welcome.starting_roles) b.welcome.starting_roles = b.welcome.starting_roles.map(field('role'));
        if (b.welcome.onboarding) b.welcome.onboarding = mapRefFields(b.welcome.onboarding, fieldKind);
    }
    for (const c of b.info_cards ?? []) { c.channel = need('channel', c.channel); c.card = mapRefFields(c.card, fieldKind); }
    if (b.logs?.mod_log_channel) b.logs.mod_log_channel = need('channel', b.logs.mod_log_channel);
    if (b.sticky_roles?.blocked_roles) b.sticky_roles.blocked_roles = b.sticky_roles.blocked_roles.map(field('role'));
    if (b.activity?.excluded_channels) b.activity.excluded_channels = b.activity.excluded_channels.map(field('channel'));
    if (b.moderation) b.moderation = mapRefFields(b.moderation, fieldKind);

    // what the declared objects themselves name (a channel's category, a category's parent, an override's role), until nothing new is pulled in
    for (let guard = 0; guard < 20; guard++) {
        const before = (b.structure?.roles.length ?? 0) + (b.structure?.categories.length ?? 0) + (b.structure?.channels.length ?? 0);
        for (const c of b.structure?.channels ?? []) { if (c.category) c.category = need('category', c.category); for (const o of c.overrides ?? []) o.subject = need('role', o.subject); }
        for (const c of b.structure?.categories ?? []) { if (c.parent) c.parent = need('category', c.parent); for (const o of c.overrides ?? []) o.subject = need('role', o.subject); }
        for (const d of b.structure?.dividers ?? []) { if (d.category) d.category = need('category', d.category); if (d.before) d.before = need(d.before.startsWith('k:') ? 'category' : 'channel', d.before); }
        if ((b.structure?.roles.length ?? 0) + (b.structure?.categories.length ?? 0) + (b.structure?.channels.length ?? 0) === before) break;
    }
}

/** Replace the override for the same subject, or add it. */
function withOverride(list: readonly OverrideBp[], o: OverrideBp): OverrideBp[] {
    const rest = list.filter((x) => lc(x.subject) !== lc(o.subject));
    return [...rest, { subject: lc(o.subject), allow: [...new Set(o.allow)], deny: [...new Set(o.deny)] }];
}

// ------------------------------------------------------------------ the rules patch (device side)

export function applyRulesPatch(state: PresetState, patch: RulesPatch): PresetState {
    const next: PresetState = { ...state, enabled: { ...state.enabled }, advanced: { ...state.advanced }, customWords: [...state.customWords] };
    for (const s of patch.set) {
        next.enabled[s.preset] = true;
        const adv: PresetAdvanced = { ...(state.advanced[s.preset] ?? {}) };
        adv.test_only = s.mode === 'test' ? true : undefined;
        adv.alert_only = s.mode === 'alert_only' ? true : undefined;
        if (s.explanation !== undefined) adv.explanation = s.explanation;
        // an explicit empty list CLEARS the exemptions (undefined is dropped below); absent leaves them as they are
        if (s.exempt_roles !== undefined) adv.exempt_roles = s.exempt_roles.length ? s.exempt_roles : undefined;
        if (s.scope) adv.scope = s.scope.channels === 'all' ? undefined : { channels: s.scope.channels, channel_ids: s.scope.channel_ids ?? [] };
        for (const k of Object.keys(adv) as Array<keyof PresetAdvanced>) if (adv[k] === undefined) delete adv[k];
        if (Object.keys(adv).length) next.advanced[s.preset] = adv; else delete next.advanced[s.preset];
    }
    for (const p of patch.off) next.enabled[p] = false;
    if (patch.list) {
        next.enabled.custom_words = true;
        next.customWords = patch.list.mode === 'replace' ? cleanWords(patch.list.entries) : cleanWords([...state.customWords, ...patch.list.entries]);
        if (patch.list.name) next.customListName = patch.list.name.slice(0, 60);
    }
    return next;
}

export interface RulesDiffRow { text: string; kind: 'add' | 'change' | 'remove'; red?: boolean }
export interface RulesDiff { rows: RulesDiffRow[]; words: { added: string[]; removed: string[]; total_after: number; mode: 'add' | 'replace' } | null; unavailable: string[] }

/** What the rules patch changes, in words, for the review. Word-list entries are returned here for the HUMAN's review only. */
export function diffRules(before: PresetState, after: PresetState, patch: RulesPatch, unavailable: (p: PresetId, s: PresetState) => string | null): RulesDiff {
    const rows: RulesDiffRow[] = [];
    const bad: string[] = [];
    for (const s of patch.set) {
        const label = PRESET_COPY[s.preset].label;
        const why = unavailable(s.preset, after);
        if (why) { bad.push(`${label}: ${why}`); continue; }
        const was = before.enabled[s.preset];
        const modeText = s.mode === 'test' ? ' ' + i18n.t('(test mode: it only counts what it would catch)') : s.mode === 'alert_only' ? ' ' + i18n.t('(alert only: nothing is blocked)') : '';
        const wasTest = before.advanced[s.preset]?.test_only;
        if (!was) rows.push({ text: i18n.t('Turn on the filter: {label}{modeText}', { label, modeText }), kind: 'add' });
        else if (wasTest && s.mode === 'on') rows.push({ text: i18n.t('Change the filter {label} from test mode to ON (it will start blocking)', { label }), kind: 'change', red: true });
        else rows.push({ text: i18n.t('Update the filter: {label}{modeText}', { label, modeText }), kind: 'change' });
    }
    for (const p of patch.off) if (before.enabled[p]) rows.push({ text: i18n.t('Turn OFF the filter: {label}', { label: PRESET_COPY[p].label }), kind: 'remove', red: true });
    let words: RulesDiff['words'] = null;
    if (patch.list) {
        const b = new Set(before.customWords.map((w) => w.toLowerCase()));
        const a = new Set(after.customWords.map((w) => w.toLowerCase()));
        const added = after.customWords.filter((w) => !b.has(w.toLowerCase()));
        const removed = before.customWords.filter((w) => !a.has(w.toLowerCase()));
        words = { added, removed, total_after: after.customWords.length, mode: patch.list.mode };
        rows.push({ text: (patch.list.mode === 'replace' ? (removed.length ? i18n.t('Replace the custom blocked-words list: {count} added, {count2} removed (the words are listed below; they stay encrypted)', { count: added.length, count2: removed.length }) : i18n.t('Replace the custom blocked-words list: {count} added (the words are listed below; they stay encrypted)', { count: added.length })) : (removed.length ? i18n.t('Add to the custom blocked-words list: {count} added, {count2} removed (the words are listed below; they stay encrypted)', { count: added.length, count2: removed.length }) : i18n.t('Add to the custom blocked-words list: {count} added (the words are listed below; they stay encrypted)', { count: added.length }))), kind: 'change', red: removed.length > 0 });
    }
    return { rows, words, unavailable: bad };
}
