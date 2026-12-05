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
import { BLUEPRINT_SCHEMA, Permissions, requiredFeatures, permBits, type BlueprintPart, type BlueprintV1, type CategoryBp, type ChannelBp, type OverrideBp, type RoleBp } from '@cipherline/shared';
import { PRESET_COPY, cleanWords, type PresetAdvanced, type PresetId, type PresetState } from '../rules/rulePresets';
import { availableParts } from '../blueprint/templateApplyModel';

// The args were shape-checked by main's strict zod schemas; this file reads them by tool, so the loose type is deliberate.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export interface DraftItem { key: string; tool: string; args: Record<string, any> }

export interface RulesPatch {
    set: Array<{ preset: PresetId; mode: 'on' | 'test' | 'alert_only'; explanation?: string; exempt_roles?: string[] }>;
    off: PresetId[];
    list: { entries: string[]; name?: string; mode: 'add' | 'replace' } | null;
}
export type LockdownPlan = { action: 'start'; body: Record<string, unknown> } | { action: 'end' } | null;

/**
 * The units a person can leave out of one review ("Leave this out"): the six blueprint parts the apply API takes in `parts`
 * (docs/plans/mod-phase5a-api.md), plus the two device-side steps that are not blueprint parts (the message-filters patch and the lockdown).
 * Electron main keeps its own copy of this list to validate the IPC argument (`electron/mcp/mcp-changesets.ts` LEAVE_OUT_GROUPS);
 * mcpAssistantContract.test.ts pins the two together.
 */
export const BATCH_GROUPS = ['structure', 'safety', 'rules', 'moderation', 'welcome', 'automations', 'filters', 'lockdown'] as const;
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
        if (!t) { problems.push(`There is no template called "${String(nsItem.args.template_id)}".`); return out; }
        if (inp.items.length > 1) problems.push('A new server is created from a template on its own. Apply other changes to the server after it exists.');
        out.newServer = { template_id: String(nsItem.args.template_id), name: String(nsItem.args.name) };
        out.bundle = structuredClone(t);
        out.source = { kind: 'template', template_id: String(nsItem.args.template_id) };
        out.parts = availableParts(out.bundle);
        return out;
    }

    const cur = inp.current;
    let b: BlueprintV1 | null = null;
    const bundle = (): BlueprintV1 => (b ??= emptyBundle('Changes proposed by an AI assistant'));
    const structure = () => (bundle().structure ??= { roles: [], categories: [], channels: [] });

    // 1. A whole / partial blueprint or template goes in first; the targeted items then refine it.
    const bp = inp.items.find((i) => i.tool === 'apply_blueprint');
    if (bp) {
        const a = bp.args;
        if (typeof a.template_id === 'string') {
            const t = inp.template(a.template_id);
            if (!t) problems.push(`There is no template called "${a.template_id}".`);
            else { b = structuredClone(t); out.source = { kind: 'template', template_id: a.template_id }; }
        } else if (a.blueprint && typeof a.blueprint === 'object') b = structuredClone(a.blueprint) as BlueprintV1;
        if (a.merge === 'use_blueprint') { out.mergeSafety = 'use_template'; danger('Applying this can make your server less protected than it is now.', 'safety'); }
        if (Array.isArray(a.parts) && a.parts.length) out.parts = [...a.parts] as BlueprintPart[];
    }

    // 2. Targeted items.
    const roleRef = (idOrRef: string): string => {
        if (!isUuid(idOrRef)) return lc(idOrRef);
        const found = byRefOrId(cur?.structure?.roles ?? [], idOrRef);
        if (!found) { problems.push(`No role with id ${idOrRef} exists on this server.`); return lc(idOrRef); }
        return found.ref;
    };
    const entryFor = <K extends 'roles' | 'categories' | 'channels'>(kind: K, idOrRef: string, label: string): { entry: (K extends 'roles' ? RoleBp : K extends 'categories' ? CategoryBp : ChannelBp) | null; existing: boolean } => {
        type E = K extends 'roles' ? RoleBp : K extends 'categories' ? CategoryBp : ChannelBp;
        const list = structure()[kind] as unknown as E[];
        const inBundle = list.find((x) => lc(x.ref) === lc(idOrRef) || ((x as { id?: string }).id && lc((x as { id: string }).id) === lc(idOrRef)));
        if (inBundle) return { entry: inBundle, existing: true };
        const found = byRefOrId((cur?.structure?.[kind] ?? []) as unknown as Array<{ ref: string; id?: string }>, idOrRef);
        if (found) { const copy = structuredClone(found) as unknown as E; list.push(copy); return { entry: copy, existing: true }; }
        if (isUuid(idOrRef)) { problems.push(`No ${label} with id ${idOrRef} exists on this server.`); return { entry: null, existing: false }; }
        return { entry: null, existing: false };
    };
    const sameName = (a: string, b2: string) => a.trim().toLowerCase() === b2.trim().toLowerCase();

    for (const it of inp.items) {
        const a = it.args;
        switch (it.tool) {
            case 'upsert_category': {
                const { entry, existing } = entryFor('categories', a.category, 'category');
                if (existing && entry) {
                    if (!sameName(entry.name, a.name)) problems.push(`Renaming the category "${entry.name}" is not supported here (it is matched by name). Keep its name, or add a new category.`);
                    if (a.position !== undefined) entry.position = a.position;
                    if (a.private === true) entry.overrides = withOverride(entry.overrides, { subject: 'r:everyone', allow: [], deny: ['VIEW_CHANNEL'] });
                } else if (!isUuid(a.category)) {
                    structure().categories.push({ ref: lc(a.category), name: a.name, kind: a.kind ?? 'text', position: a.position ?? structure().categories.length, overrides: a.private ? [{ subject: 'r:everyone', allow: [], deny: ['VIEW_CHANNEL'] }] : [] });
                }
                break;
            }
            case 'upsert_channel': {
                const { entry, existing } = entryFor('channels', a.channel, 'channel');
                const cat = a.category === undefined ? undefined : a.category === null ? null : (isUuid(a.category) ? (byRefOrId(cur?.structure?.categories ?? [], a.category)?.ref ?? (problems.push(`No category with id ${a.category} exists on this server.`), null)) : lc(a.category));
                if (existing && entry) {
                    if (!sameName(entry.name, a.name)) problems.push(`Renaming #${entry.name} is not supported here (it is matched by name). Keep its name, or add a new channel.`);
                    if (cat !== undefined) entry.category = cat;
                    for (const k of ['topic', 'slowmode_seconds', 'age_restricted', 'member_limit', 'position'] as const) if (a[k] !== undefined) (entry as unknown as Record<string, unknown>)[k] = a[k];
                } else if (!isUuid(a.channel)) {
                    const c: ChannelBp = { ref: lc(a.channel), name: a.name, kind: a.kind ?? 'text', category: cat ?? null, position: a.position ?? structure().channels.length, overrides: [] };
                    for (const k of ['topic', 'slowmode_seconds', 'age_restricted', 'member_limit'] as const) if (a[k] !== undefined) (c as unknown as Record<string, unknown>)[k] = a[k];
                    structure().channels.push(c);
                }
                break;
            }
            case 'upsert_role': {
                const { entry, existing } = entryFor('roles', a.role, 'role');
                if (existing && entry) {
                    if (!sameName(entry.name, a.name)) problems.push(`Renaming the role "${entry.name}" is not supported here (it is matched by name). Keep its name, or add a new role.`);
                    for (const k of ['color', 'hoisted', 'mentionable', 'permissions', 'position'] as const) if (a[k] !== undefined) (entry as unknown as Record<string, unknown>)[k] = a[k];
                } else if (!isUuid(a.role)) {
                    structure().roles.push({ ref: lc(a.role), name: a.name, color: a.color ?? null, hoisted: a.hoisted ?? false, mentionable: a.mentionable ?? false, permissions: a.permissions ?? [], position: a.position ?? 1 });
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
            case 'upsert_content_rule': (out.rules ??= { set: [], off: [], list: null }).set.push({ preset: a.preset, mode: a.mode ?? 'on', explanation: a.explanation, exempt_roles: a.exempt_roles?.map((r: string) => (isUuid(r) ? r : (byRefOrId(cur?.structure?.roles ?? [], r)?.id ?? r))) }); break;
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
            default: problems.push(`Unknown change "${it.tool}".`);
        }
    }

    // A rule switched on and off in the same draft is the assistant contradicting itself: the last word wins but the user is told.
    if (out.rules) {
        const both = out.rules.set.filter((s) => out.rules!.off.includes(s.preset));
        if (both.length) problems.push(`The filter "${PRESET_COPY[both[0].preset]?.label ?? both[0].preset}" is both turned on and off in this change set.`);
    }

    if (b) {
        const bb: BlueprintV1 = b;
        bb.meta = { ...bb.meta, title: bb.meta?.title || 'Changes proposed by an AI assistant', features: requiredFeatures(bb as unknown as { meta?: { features?: unknown } }) };
        out.bundle = bb;
        if (!out.parts.length) out.parts = availableParts(bb);
        for (const r of bb.structure?.roles ?? []) { const d = dangerousPermissions(r.permissions ?? []); if (d.length && !bp) danger(`The role ${r.name} would be able to: ${d.map((x) => x.toLowerCase().replace(/_/g, ' ')).join(', ')}.`, 'structure'); }
    }
    return out;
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
        if (s.exempt_roles?.length) adv.exempt_roles = s.exempt_roles;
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
        const modeText = s.mode === 'test' ? ' (test mode: it only counts what it would catch)' : s.mode === 'alert_only' ? ' (alert only: nothing is blocked)' : '';
        const wasTest = before.advanced[s.preset]?.test_only;
        if (!was) rows.push({ text: `Turn on the filter: ${label}${modeText}`, kind: 'add' });
        else if (wasTest && s.mode === 'on') rows.push({ text: `Change the filter ${label} from test mode to ON (it will start blocking)`, kind: 'change', red: true });
        else rows.push({ text: `Update the filter: ${label}${modeText}`, kind: 'change' });
    }
    for (const p of patch.off) if (before.enabled[p]) rows.push({ text: `Turn OFF the filter: ${PRESET_COPY[p].label}`, kind: 'remove', red: true });
    let words: RulesDiff['words'] = null;
    if (patch.list) {
        const b = new Set(before.customWords.map((w) => w.toLowerCase()));
        const a = new Set(after.customWords.map((w) => w.toLowerCase()));
        const added = after.customWords.filter((w) => !b.has(w.toLowerCase()));
        const removed = before.customWords.filter((w) => !a.has(w.toLowerCase()));
        words = { added, removed, total_after: after.customWords.length, mode: patch.list.mode };
        rows.push({ text: `${patch.list.mode === 'replace' ? 'Replace' : 'Add to'} the custom blocked-words list: ${added.length} added${removed.length ? `, ${removed.length} removed` : ''} (the words are listed below; they stay encrypted)`, kind: 'change', red: removed.length > 0 });
    }
    return { rows, words, unavailable: bad };
}
