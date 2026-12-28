// The ONE blueprint validator (plan 4.5): dependency-free, collects EVERY problem with its JSON path, never ignores an unknown key (only `x-` keys are
// ignored), runs identically in the API (`ctx.where: 'server'`) and in clients. It is authoritative for shape, names, caps, refs, permission names and the
// role-safety rule; the API adds what only it can know (do the ids exist, who may grant what, the deep safety / moderation setting ranges).

import { Permissions, type PermissionKey } from '../permissions';
import { channelNameError, roleNameError, serverNameError } from '../display-name';
import { isChannelIconName } from '../channel-icons';
import { DIVIDER_LABEL_STYLES, DIVIDER_STYLES, MAX_DIVIDERS_PER_SERVER, dividerLabelError, isLabelDividerStyle, normalizeDividerColor } from '../channel-layout';
import { isValidSlowmodeSeconds } from '../channel-settings';
import { infoCardProblem } from '../info-card';
import { AUTOMATION_LIMITS, isValidTimeZone, roleIsDangerousForAutomation } from '../automations';
import { actionsReachableBy, automationTriggers, flattenActions, isAutomationV2, v2PathToV1, validateAnyAutomation, type AnyAutomationDoc } from '../automations-v2';
import { validateOnboarding, validateRoleMenu } from '../server-automation-config';
import { RULES_LIMITS } from '../moderation/rules';
import { BLUEPRINT_SCHEMA } from './types';
import { BLUEPRINT_FEATURE_TAGS, missingFeatures, requiredFeatures } from './capabilities';
import { EVERYONE_REF, collectRefFields, fakeUuid, isRef, mapRefFields, refKind, type FieldKind, type RefKind } from './refs';

export interface BlueprintIssue { path: string; code: string; message: string }
export interface ValidateCtx {
    /** Where it runs: the API applies the same checks again (defence in depth). */
    where: 'client' | 'server';
    /** Feature tags live on this app / API. Omitted = every tag this validator knows is accepted. */
    liveFeatures?: readonly string[];
    /** The described form (an API export): `r:everyone` may appear in `roles`, objects may carry `id`. */
    described?: boolean;
    /** Allow inline list entries (a user's own export with "Include word lists"). Templates and the MCP never do. */
    allowListEntries?: boolean;
    /** The document was drafted by an AI assistant: the settings only a person's own file may carry are refused. */
    assistantDraft?: boolean;
}
export interface BlueprintValidation { ok: boolean; errors: BlueprintIssue[]; warnings: BlueprintIssue[] }

export const BLUEPRINT_LIMITS = {
    roles: 250, categories: 100, channels: 500, rules: 25, ruleDefs: RULES_LIMITS.maxRules, lists: RULES_LIMITS.maxLists, automations: AUTOMATION_LIMITS.automations,
    roleMenus: AUTOMATION_LIMITS.roleMenus, infoCards: 25, startingRoles: 10, title: 80, description: 500,
} as const;

const PERM_KEYS = new Set<string>(Object.keys(Permissions) as PermissionKey[]);
const ROOT_KEYS = ['schema', 'meta', 'server', 'structure', 'safety', 'moderation', 'rules', 'automations', 'role_menus', 'welcome', 'logs', 'sticky_roles', 'activity', 'info_cards'];
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const isInt = (v: unknown, lo: number, hi: number): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= lo && v <= hi;
const SEMVER = /^\d{1,4}\.\d{1,4}\.\d{1,4}$/;
const HEX = /^#[0-9a-fA-F]{6}$/;
const SHORT_ID = /^[A-Za-z0-9_.-]{1,128}$/;

export const permBits = (names: readonly string[]): bigint => names.reduce((a, n) => a | (PERM_KEYS.has(n) ? Permissions[n as PermissionKey] : 0n), 0n);

/** Moderation settings a setup FILE a person imports may carry and an AI assistant's draft may not (owner, 2026-12-26). */
const FILE_ONLY_MODERATION = ['landing', 'automod'] as const;

export function assistantDraftRefusals(doc: unknown): BlueprintIssue[] {
    const m = isObj(doc) ? doc.moderation : undefined;
    if (!isObj(m)) return [];
    return FILE_ONLY_MODERATION.filter((k) => m[k] !== undefined).map((k) => ({ path: `moderation.${k}`, code: 'UNKNOWN_FIELD', message: `${k} is not a moderation setting.` }));
}

export function validateBlueprint(doc: unknown, ctx: ValidateCtx): BlueprintValidation {
    const errors: BlueprintIssue[] = [];
    const warnings: BlueprintIssue[] = [];
    const bad = (path: string, code: string, message: string) => { errors.push({ path, code, message }); };
    const warn = (path: string, code: string, message: string) => { warnings.push({ path, code, message }); };
    const done = (): BlueprintValidation => ({ ok: errors.length === 0, errors, warnings });

    if (!isObj(doc)) { bad('', 'INVALID', 'A blueprint must be a JSON object.'); return done(); }
    const root = doc;
    for (const k of Object.keys(root)) if (!ROOT_KEYS.includes(k) && !k.startsWith('x-')) bad(k, 'UNKNOWN_FIELD', `Unknown field "${k}". This file may need a newer Cipherline.`);
    if (root.schema !== BLUEPRINT_SCHEMA) {
        if (typeof root.schema === 'string' && /^cipherline\.blueprint\/v\d+$/.test(root.schema)) bad('schema', 'NEEDS_NEWER_APP', 'This setup was made by a newer Cipherline. Update the app to use it.');
        else bad('schema', 'INVALID_SCHEMA', 'This is not a Cipherline setup file.');
        return done();
    }

    // ---------------------------------------------------------------- meta + feature tags
    const meta = root.meta;
    if (!isObj(meta)) bad('meta', 'META', 'meta is required.');
    else {
        for (const k of Object.keys(meta)) if (!['title', 'description', 'template', 'exported_from', 'features'].includes(k) && !k.startsWith('x-')) bad(`meta.${k}`, 'UNKNOWN_FIELD', `Unknown field "${k}".`);
        if (typeof meta.title !== 'string' || !meta.title.trim() || meta.title.length > BLUEPRINT_LIMITS.title) bad('meta.title', 'TITLE', `title must be 1 to ${BLUEPRINT_LIMITS.title} characters.`);
        if (meta.description !== undefined && (typeof meta.description !== 'string' || meta.description.length > BLUEPRINT_LIMITS.description)) bad('meta.description', 'DESCRIPTION', `description must be at most ${BLUEPRINT_LIMITS.description} characters.`);
        if (meta.template !== undefined) {
            const t = meta.template;
            if (!isObj(t) || typeof t.id !== 'string' || !/^[a-z0-9][a-z0-9-]{0,39}$/.test(t.id) || typeof t.version !== 'string' || !SEMVER.test(t.version)) bad('meta.template', 'TEMPLATE', 'template must be { id, version } with a semver version.');
        }
        if (meta.exported_from !== undefined && (!isObj(meta.exported_from) || typeof meta.exported_from.app_version !== 'string' || typeof meta.exported_from.at !== 'string')) bad('meta.exported_from', 'EXPORTED_FROM', 'exported_from must be { app_version, at }.');
        if (!Array.isArray(meta.features) || !meta.features.every((t) => typeof t === 'string')) bad('meta.features', 'FEATURES', 'features must be a list of feature tags.');
    }
    const needed = requiredFeatures(root as { meta?: { features?: unknown } });
    for (const t of needed) {
        if (!(BLUEPRINT_FEATURE_TAGS as readonly string[]).includes(t)) bad('meta.features', 'UNKNOWN_FEATURE', `This setup needs a newer Cipherline (it uses "${t}").`);
    }
    if (ctx.liveFeatures) {
        const miss = missingFeatures(needed.filter((t) => (BLUEPRINT_FEATURE_TAGS as readonly string[]).includes(t)), ctx.liveFeatures);
        if (miss.length) bad('meta.features', 'FEATURE_NOT_LIVE', `Not available here yet: ${miss.join(', ')}.`);
    }

    // ---------------------------------------------------------------- collect declared refs first, so every section can check them
    const roleSet = new Map<string, bigint>();
    const catKind = new Map<string, 'text' | 'huddle'>();
    const chKind = new Map<string, string>();
    const all = new Set<string>();
    roleSet.set(EVERYONE_REF, 0n);
    all.add(EVERYONE_REF);
    const structure = isObj(root.structure) ? root.structure : null;
    const declare = (ref: unknown, want: RefKind, path: string): string | null => {
        if (!isRef(ref) || refKind(ref) !== want) { bad(`${path}.ref`, 'REF', `ref must look like "${want === 'role' ? 'r' : want === 'category' ? 'k' : want === 'channel' ? 'c' : want === 'automation' ? 'a' : want === 'menu' ? 'm' : want === 'card' ? 'i' : 'd'}:name".`); return null; }
        if (all.has(ref) && !(ctx.described && ref === EVERYONE_REF)) { bad(`${path}.ref`, 'DUPLICATE_REF', `"${ref}" is used twice.`); return null; }
        all.add(ref);
        return ref;
    };
    const arr = (v: unknown, path: string, max: number, what: string): unknown[] => {
        if (v === undefined) return [];
        if (!Array.isArray(v)) { bad(path, 'TYPE', `${what} must be a list.`); return []; }
        if (v.length > max) bad(path, 'CAP', `At most ${max} ${what}.`);
        return v.slice(0, max);
    };

    const roles = arr(structure?.roles, 'structure.roles', BLUEPRINT_LIMITS.roles + (ctx.described ? 1 : 0), 'roles');
    const positions = new Set<number>();
    roles.forEach((r, i) => {
        const p = `structure.roles[${i}]`;
        if (!isObj(r)) return bad(p, 'ROLE', 'A role must be an object.');
        const isEv = ctx.described && r.ref === EVERYONE_REF;
        const ref = isEv ? EVERYONE_REF : declare(r.ref, 'role', p);
        if (ref === EVERYONE_REF && !isEv) bad(`${p}.ref`, 'EVERYONE', '@everyone is described by everyone_permissions, not listed as a role.');
        const known = ['ref', 'name', 'color', 'hoisted', 'mentionable', 'permissions', 'position', 'icon_emoji', 'secondary_color', 'id'];
        for (const k of Object.keys(r)) if (!known.includes(k) && !k.startsWith('x-')) bad(`${p}.${k}`, 'UNKNOWN_FIELD', `Unknown field "${k}".`);
        if (r.id !== undefined && !ctx.described) bad(`${p}.id`, 'ID_NOT_PORTABLE', 'A portable setup never carries ids.');
        if (!isEv) { const e = roleNameError(r.name); if (e) bad(`${p}.name`, 'NAME', e); }
        if (r.color !== null && r.color !== undefined && (typeof r.color !== 'string' || !HEX.test(r.color))) bad(`${p}.color`, 'COLOR', 'color must be #rrggbb or null.');
        if (typeof r.hoisted !== 'boolean') bad(`${p}.hoisted`, 'HOISTED', 'hoisted must be true or false.');
        if (typeof r.mentionable !== 'boolean') bad(`${p}.mentionable`, 'MENTIONABLE', 'mentionable must be true or false.');
        if (r.icon_emoji !== undefined && r.icon_emoji !== null && (typeof r.icon_emoji !== 'string' || r.icon_emoji.length > 64)) bad(`${p}.icon_emoji`, 'ICON', 'icon_emoji must be a short emoji.');
        if (r.secondary_color !== undefined && r.secondary_color !== null && (typeof r.secondary_color !== 'string' || !/^#[0-9a-fA-F]{6}$/.test(r.secondary_color) || !r.color)) bad(`${p}.secondary_color`, 'COLOR', 'secondary_color is #rrggbb and needs a color.');
        if (!isEv) {
            if (!isInt(r.position, 1, 1_000_000)) bad(`${p}.position`, 'POSITION', 'position must be a whole number from 1 up.');
            else if (positions.has(r.position)) bad(`${p}.position`, 'DUPLICATE_POSITION', 'Two roles share the same position.'); else positions.add(r.position);
        }
        let bits = 0n;
        if (!Array.isArray(r.permissions)) bad(`${p}.permissions`, 'PERMISSIONS', 'permissions must be a list of permission names.');
        else {
            for (const n of r.permissions) if (typeof n !== 'string' || !PERM_KEYS.has(n)) bad(`${p}.permissions`, 'UNKNOWN_PERMISSION', `Unknown permission "${String(n)}".`);
            bits = permBits(r.permissions.filter((n): n is string => typeof n === 'string'));
            if (isEv && (bits & Permissions.ADMINISTRATOR) !== 0n) bad(`${p}.permissions`, 'EVERYONE_ADMIN', '@everyone can never have ADMINISTRATOR.');
            else if ((bits & Permissions.ADMINISTRATOR) !== 0n) warn(`${p}.permissions`, 'ROLE_HAS_ADMINISTRATOR', `"${String(r.name)}" has full Administrator power. Only someone who is an Administrator themselves can apply this.`);
        }
        if (ref && !isEv) roleSet.set(ref, bits);
    });

    const everyone = structure?.everyone_permissions;
    if (everyone !== undefined) {
        if (!Array.isArray(everyone)) bad('structure.everyone_permissions', 'PERMISSIONS', 'everyone_permissions must be a list of permission names.');
        else {
            for (const n of everyone) if (typeof n !== 'string' || !PERM_KEYS.has(n)) bad('structure.everyone_permissions', 'UNKNOWN_PERMISSION', `Unknown permission "${String(n)}".`);
            if (everyone.includes('ADMINISTRATOR')) bad('structure.everyone_permissions', 'EVERYONE_ADMIN', '@everyone can never have ADMINISTRATOR.');
            roleSet.set(EVERYONE_REF, permBits(everyone.filter((n): n is string => typeof n === 'string')));
        }
    }

    // A described server carries its rows' real positions, and the top level uses the whole range (channel-layout.ts TOP_BAND_BASE).
    const maxPosition = ctx.described ? 2_147_483_647 : 1_000_000;
    const cats = arr(structure?.categories, 'structure.categories', BLUEPRINT_LIMITS.categories, 'categories');
    const catParents: Array<[string, unknown, string]> = [];
    cats.forEach((c, i) => {
        const p = `structure.categories[${i}]`;
        if (!isObj(c)) return bad(p, 'CATEGORY', 'A category must be an object.');
        const ref = declare(c.ref, 'category', p);
        for (const k of Object.keys(c)) if (!['ref', 'name', 'kind', 'position', 'overrides', 'parent', 'id', 'icon_name', 'header_style', 'header_color'].includes(k) && !k.startsWith('x-')) bad(`${p}.${k}`, 'UNKNOWN_FIELD', `Unknown field "${k}".`);
        if (c.id !== undefined && !ctx.described) bad(`${p}.id`, 'ID_NOT_PORTABLE', 'A portable setup never carries ids.');
        const e = channelNameError(c.name); if (e) bad(`${p}.name`, 'NAME', e);
        if (c.kind !== 'text' && c.kind !== 'huddle') bad(`${p}.kind`, 'KIND', 'kind must be "text" or "huddle".');
        if (!isInt(c.position, 0, maxPosition)) bad(`${p}.position`, 'POSITION', 'position must be a whole number.');
        if (ref && (c.kind === 'text' || c.kind === 'huddle')) catKind.set(ref, c.kind);
        if (c.icon_name !== undefined && c.icon_name !== null && !isChannelIconName(c.icon_name)) bad(`${p}.icon_name`, 'ICON', 'Unknown channel icon.');
        const styled = c.header_style !== undefined && c.header_style !== null;
        if (styled && !(DIVIDER_LABEL_STYLES as readonly unknown[]).includes(c.header_style)) bad(`${p}.header_style`, 'HEADER_STYLE', `header_style must be one of: ${DIVIDER_LABEL_STYLES.join(', ')}.`);
        if (styled && c.parent !== undefined && c.parent !== null) bad(`${p}.header_style`, 'HEADER_STYLE', 'Only a top-level category can be drawn as a divider.');
        if (c.header_color !== undefined && c.header_color !== null && (!styled || normalizeDividerColor(c.header_color) === null)) bad(`${p}.header_color`, 'HEADER_COLOR', 'header_color is #rrggbb and needs a header_style.');
        if (c.parent !== undefined && c.parent !== null) catParents.push([p, c.parent, ref ?? '']);
        checkOverrides(c.overrides, `${p}.overrides`);
    });
    for (const [p, parent, self] of catParents) {
        if (!isRef(parent) || refKind(parent) !== 'category' || !catKind.has(parent)) bad(`${p}.parent`, 'UNRESOLVED_REF', `parent "${String(parent)}" is not a category in this setup.`);
        else if (parent === self) bad(`${p}.parent`, 'CYCLE', 'A category cannot be its own parent.');
        else if (catParents.some(([, , s]) => s === parent)) bad(`${p}.parent`, 'DEPTH', 'A sub-category cannot hold sub-categories: only one level.');
    }

    function checkOverrides(v: unknown, path: string): void {
        if (v === undefined) return bad(path, 'OVERRIDES', 'overrides must be a list (use [] for none).');
        if (!Array.isArray(v)) return bad(path, 'OVERRIDES', 'overrides must be a list.');
        const seen = new Set<string>();
        v.forEach((o, i) => {
            const p = `${path}[${i}]`;
            if (!isObj(o)) return bad(p, 'OVERRIDE', 'An override must be an object.');
            for (const k of Object.keys(o)) if (!['subject', 'allow', 'deny'].includes(k)) bad(`${p}.${k}`, 'UNKNOWN_FIELD', `Unknown field "${k}".`);
            if (!isRef(o.subject) || refKind(o.subject) !== 'role' || !roleSet.has(o.subject)) bad(`${p}.subject`, 'UNRESOLVED_REF', `subject "${String(o.subject)}" is not a role in this setup.`);
            else if (seen.has(o.subject)) bad(`${p}.subject`, 'DUPLICATE_OVERRIDE', 'A role can have only one override per object.'); else seen.add(o.subject);
            const names = (x: unknown, f: string): string[] => {
                if (!Array.isArray(x)) { bad(`${p}.${f}`, 'PERMISSIONS', `${f} must be a list of permission names.`); return []; }
                for (const n of x) if (typeof n !== 'string' || !PERM_KEYS.has(n)) bad(`${p}.${f}`, 'UNKNOWN_PERMISSION', `Unknown permission "${String(n)}".`);
                return x.filter((n): n is string => typeof n === 'string');
            };
            const allow = names(o.allow, 'allow'), deny = names(o.deny, 'deny');
            if (allow.includes('ADMINISTRATOR') || deny.includes('ADMINISTRATOR')) bad(`${p}`, 'OVERRIDE_ADMIN', 'ADMINISTRATOR cannot appear in an override.');
            const both = allow.filter((n) => deny.includes(n));
            if (both.length) bad(p, 'ALLOW_AND_DENY', `${both.join(', ')} is both allowed and denied.`);
        });
    }

    const channels = arr(structure?.channels, 'structure.channels', BLUEPRINT_LIMITS.channels, 'channels');
    channels.forEach((c, i) => {
        const p = `structure.channels[${i}]`;
        if (!isObj(c)) return bad(p, 'CHANNEL', 'A channel must be an object.');
        const ref = declare(c.ref, 'channel', p);
        for (const k of Object.keys(c)) if (!['ref', 'name', 'kind', 'category', 'position', 'topic', 'icon_name', 'slowmode_seconds', 'age_restricted', 'member_limit', 'overrides', 'id'].includes(k) && !k.startsWith('x-')) bad(`${p}.${k}`, 'UNKNOWN_FIELD', `Unknown field "${k}".`);
        if (c.id !== undefined && !ctx.described) bad(`${p}.id`, 'ID_NOT_PORTABLE', 'A portable setup never carries ids.');
        const e = channelNameError(c.name); if (e) bad(`${p}.name`, 'NAME', e);
        if (c.kind !== 'text' && c.kind !== 'huddle') bad(`${p}.kind`, 'KIND', 'kind must be "text" or "huddle".');
        if (!isInt(c.position, 0, maxPosition)) bad(`${p}.position`, 'POSITION', 'position must be a whole number.');
        if (c.category !== null && c.category !== undefined) {
            if (!isRef(c.category) || refKind(c.category) !== 'category' || !catKind.has(c.category)) bad(`${p}.category`, 'UNRESOLVED_REF', `category "${String(c.category)}" is not in this setup.`);
        }
        if (c.topic !== undefined && c.topic !== null && (typeof c.topic !== 'string' || c.topic.length > 500)) bad(`${p}.topic`, 'TOPIC', 'topic must be at most 500 characters.');
        if (c.icon_name !== undefined && c.icon_name !== null && !isChannelIconName(c.icon_name)) bad(`${p}.icon_name`, 'ICON', 'Unknown channel icon.');
        if (c.slowmode_seconds !== undefined && (!isValidSlowmodeSeconds(c.slowmode_seconds) || (c.kind === 'huddle' && c.slowmode_seconds !== 0))) bad(`${p}.slowmode_seconds`, 'SLOWMODE', 'slowmode_seconds must be one of the slowmode steps (text channels only).');
        if (c.age_restricted !== undefined && typeof c.age_restricted !== 'boolean') bad(`${p}.age_restricted`, 'AGE', 'age_restricted must be true or false.');
        if (c.member_limit !== undefined && c.member_limit !== null && (!isInt(c.member_limit, 1, 99) || c.kind !== 'huddle')) bad(`${p}.member_limit`, 'MEMBER_LIMIT', 'member_limit is 1 to 99 and only for call channels.');
        if (ref && typeof c.kind === 'string') chKind.set(ref, c.kind);
        checkOverrides(c.overrides, `${p}.overrides`);
    });
    const rec = (v: unknown): v is Record<string, unknown> => isObj(v);
    const cats2 = cats.filter(rec), chans2 = channels.filter(rec);
    arr(structure?.dividers, 'structure.dividers', MAX_DIVIDERS_PER_SERVER, 'dividers').forEach((d, i) => {
        const p = `structure.dividers[${i}]`;
        if (!isObj(d)) return bad(p, 'DIVIDER', 'A divider must be an object.');
        declare(d.ref, 'divider', p);
        for (const k of Object.keys(d)) if (!['ref', 'category', 'style', 'label', 'color', 'list', 'before', 'id', 'position'].includes(k) && !k.startsWith('x-')) bad(`${p}.${k}`, 'UNKNOWN_FIELD', `Unknown field "${k}".`);
        if (d.id !== undefined && !ctx.described) bad(`${p}.id`, 'ID_NOT_PORTABLE', 'A portable setup never carries ids.');
        if (d.position !== undefined && !ctx.described) bad(`${p}.position`, 'UNKNOWN_FIELD', 'Place a divider with "before".');
        if (!(DIVIDER_STYLES as readonly unknown[]).includes(d.style)) return bad(`${p}.style`, 'DIVIDER_STYLE', `style must be one of: ${DIVIDER_STYLES.join(', ')}.`);
        const labelled = isLabelDividerStyle(d.style);
        const hasLabel = d.label !== undefined && d.label !== null;
        if (hasLabel && !labelled) bad(`${p}.label`, 'DIVIDER_LABEL', `A "${String(d.style)}" divider has no text.`);
        else if (labelled && !ctx.described) { const e = dividerLabelError(d.label); if (e) bad(`${p}.label`, 'DIVIDER_LABEL', e); }
        if (d.color !== undefined && d.color !== null && (!labelled || normalizeDividerColor(d.color) === null)) bad(`${p}.color`, 'DIVIDER_COLOR', 'color is #rrggbb, for dividers with text only.');
        const inCat = d.category !== null && d.category !== undefined;
        if (inCat && (!isRef(d.category) || refKind(d.category) !== 'category' || !catKind.has(d.category))) return bad(`${p}.category`, 'UNRESOLVED_REF', `category "${String(d.category)}" is not in this setup.`);
        if (d.list !== undefined && (inCat || (d.list !== 'text' && d.list !== 'calls'))) bad(`${p}.list`, 'DIVIDER_LIST', 'list is "text" or "calls", only for a divider outside every category.');
        if (d.before !== undefined && d.before !== null) {
            const container = inCat ? d.category : null;
            const ok = chans2.some((c) => c.ref === d.before && (c.category ?? null) === container) || cats2.some((c) => c.ref === d.before && (c.parent ?? null) === container);
            if (!ok) bad(`${p}.before`, 'DIVIDER_BEFORE', `before "${String(d.before)}" is not a channel or category in the same place as this divider.`);
        }
    });
    if (structure) for (const k of Object.keys(structure)) if (!['everyone_permissions', 'roles', 'categories', 'channels', 'dividers', 'layout'].includes(k) && !k.startsWith('x-')) bad(`structure.${k}`, 'UNKNOWN_FIELD', `Unknown field "${k}".`);
    if (root.structure !== undefined && !structure) bad('structure', 'TYPE', 'structure must be an object.');

    // ---------------------------------------------------------------- reference resolution helpers
    const refOk = (v: unknown, kind: RefKind, path: string, opts: { text?: boolean } = {}): v is string => {
        if (!isRef(v) || refKind(v) !== kind || (kind === 'role' ? !roleSet.has(v) : kind === 'channel' ? !chKind.has(v) : kind === 'category' ? !catKind.has(v) : false)) {
            bad(path, 'UNRESOLVED_REF', `"${String(v)}" is not a ${kind} in this setup.`);
            return false;
        }
        if (opts.text && chKind.get(v) !== 'text') { bad(path, 'CHANNEL_KIND', `"${v}" must be a text channel.`); return false; }
        return true;
    };
    const menuRefs = new Set<string>();
    const roleDanger = (ref: string): boolean => roleIsDangerousForAutomation(roleSet.get(ref) ?? 0n);
    const checkGrantable = (ref: string, path: string): void => {
        if (ref === EVERYONE_REF) bad(path, 'ROLE_IS_EVERYONE', '@everyone cannot be handed out.');
        else if (roleDanger(ref)) bad(path, 'ROLE_DANGEROUS', `"${ref}" carries a powerful permission. A menu, an automation, a welcome or onboarding step can never hand out a role like that.`);
    };
    /** The refs inside a server-run document must all resolve (the id-shaped server validators then run over a fake-uuid copy). */
    const resolveDoc = (docv: unknown, path: string): unknown => {
        for (const f of collectRefFields(docv, path)) {
            if (f.value === '') continue;
            if (f.kind === 'role') { if (!isRef(f.value) || refKind(f.value) !== 'role' || !roleSet.has(f.value)) bad(f.path, 'UNRESOLVED_REF', `"${f.value}" is not a role in this setup.`); }
            else if (f.kind === 'channel') { if (!isRef(f.value) || refKind(f.value) !== 'channel' || !chKind.has(f.value)) bad(f.path, 'UNRESOLVED_REF', `"${f.value}" is not a channel in this setup.`); }
            else if (!isRef(f.value) || refKind(f.value) !== 'menu') bad(f.path, 'UNRESOLVED_REF', `"${f.value}" is not a role menu ref.`);
        }
        return mapRefFields(docv, (s: string, _k: FieldKind) => (isRef(s) ? fakeUuid(s) : s));
    };

    // ---------------------------------------------------------------- server
    if (root.server !== undefined) {
        const s = root.server;
        if (!isObj(s)) bad('server', 'TYPE', 'server must be an object.');
        else {
            for (const k of Object.keys(s)) if (!['name', 'description', 'default_notification_level', 'system_channel'].includes(k) && !k.startsWith('x-')) bad(`server.${k}`, 'UNKNOWN_FIELD', `Unknown field "${k}".`);
            const e = serverNameError(s.name); if (e) bad('server.name', 'NAME', e);
            if (s.description !== undefined && s.description !== null && (typeof s.description !== 'string' || s.description.length > 200)) bad('server.description', 'DESCRIPTION', 'description must be at most 200 characters.');
            if (s.default_notification_level !== undefined && s.default_notification_level !== 'all' && s.default_notification_level !== 'mentions') bad('server.default_notification_level', 'NOTIFICATION', 'default_notification_level must be "all" or "mentions".');
            if (s.system_channel !== undefined && s.system_channel !== null) refOk(s.system_channel, 'channel', 'server.system_channel', { text: true });
        }
    }

    // ---------------------------------------------------------------- safety
    if (root.safety !== undefined) {
        const s = root.safety;
        if (!isObj(s)) bad('safety', 'TYPE', 'safety must be an object.');
        else {
            for (const k of Object.keys(s)) if (!['level', 'overrides', 'server_kind', 'rules', 'rules_gate'].includes(k) && !k.startsWith('x-')) bad(`safety.${k}`, 'UNKNOWN_FIELD', `Unknown field "${k}".`);
            if (!['off', 'relaxed', 'balanced', 'strict'].includes(s.level as string)) bad('safety.level', 'LEVEL', 'level must be off, relaxed, balanced or strict.');
            if (s.overrides !== undefined) {
                if (!isObj(s.overrides)) bad('safety.overrides', 'TYPE', 'overrides must be an object.');
                else for (const k of Object.keys(s.overrides)) if (!['join', 'raid', 'antinuke', 'invites', 'dm', 'lockdown'].includes(k)) bad(`safety.overrides.${k}`, 'UNKNOWN_FIELD', `${k} is not a protection setting.`);
            }
            if (s.server_kind !== undefined && !['friends', 'community', 'public'].includes(s.server_kind as string)) bad('safety.server_kind', 'SERVER_KIND', 'server_kind must be friends, community or public.');
            if (s.rules_gate !== undefined && typeof s.rules_gate !== 'boolean') bad('safety.rules_gate', 'RULES_GATE', 'rules_gate must be true or false.');
            if (s.rules !== undefined) {
                if (!Array.isArray(s.rules) || s.rules.length > BLUEPRINT_LIMITS.rules) bad('safety.rules', 'RULES', `rules must be a list of at most ${BLUEPRINT_LIMITS.rules}.`);
                else s.rules.forEach((r, i) => {
                    if (!isObj(r) || typeof r.title !== 'string' || !r.title.trim() || r.title.length > 120 || (r.detail !== undefined && (typeof r.detail !== 'string' || r.detail.length > 300))) bad(`safety.rules[${i}]`, 'RULE', 'A rule needs a title (up to 120 characters) and an optional detail (up to 300).');
                    else for (const k of Object.keys(r)) if (k !== 'title' && k !== 'detail') bad(`safety.rules[${i}].${k}`, 'UNKNOWN_FIELD', `Unknown field "${k}".`);
                });
            }
            if (s.rules_gate === true && (!Array.isArray(s.rules) || s.rules.length === 0)) warn('safety.rules_gate', 'GATE_WITHOUT_RULES', 'The rules gate is on but there are no rules to accept.');
        }
    }

    // ---------------------------------------------------------------- moderation (refs resolve; the API validates ranges with the Phase 2.5 validator)
    if (root.moderation !== undefined) {
        const m = root.moderation;
        if (!isObj(m)) bad('moderation', 'TYPE', 'moderation must be an object.');
        else {
            for (const k of Object.keys(m)) if (!['ladder', 'honeypot', 'protected_roles', 'mod_settings', 'join_checks', 'logs', 'spam', 'landing', 'automod'].includes(k) && !k.startsWith('x-')) bad(`moderation.${k}`, 'UNKNOWN_FIELD', `${k} is not a moderation setting.`);
            // `ai_changes` is not on that list: whether an assistant may change settings is never carried by a file. Values are the API's to check.
            for (const [section, known] of [['landing', ['channel_id']], ['automod', ['allow_kick_ban', 'bypass_action', 'bypass_timeout_s']]] as const) {
                const v = m[section];
                if (v === undefined) continue;
                if (!isObj(v)) bad(`moderation.${section}`, 'TYPE', `${section} must be an object.`);
                else for (const k of Object.keys(v)) if (!(known as readonly string[]).includes(k)) bad(`moderation.${section}.${k}`, 'UNKNOWN_FIELD', `${k} is not a moderation setting.`);
            }
            // A ref that is not a channel of this setup is reported by resolveDoc below; here only its kind.
            const landing = isObj(m.landing) ? m.landing.channel_id : undefined;
            if (typeof landing === 'string' && chKind.has(landing) && chKind.get(landing) !== 'text') bad('moderation.landing.channel_id', 'CHANNEL_KIND', `"${landing}" must be a text channel.`);
            resolveDoc(m, 'moderation');
            if (ctx.assistantDraft) errors.push(...assistantDraftRefusals(root));
        }
    }

    // ---------------------------------------------------------------- rules (device-run: declarations only, never list contents)
    if (root.rules !== undefined) {
        const r = root.rules;
        if (!isObj(r)) bad('rules', 'TYPE', 'rules must be an object.');
        else {
            for (const k of Object.keys(r)) if (k !== 'rules' && k !== 'lists' && !k.startsWith('x-')) bad(`rules.${k}`, 'UNKNOWN_FIELD', `Unknown field "${k}".`);
            const defs = arr(r.rules, 'rules.rules', BLUEPRINT_LIMITS.ruleDefs, 'rules');
            const ids = new Set<string>();
            defs.forEach((d, i) => {
                const p = `rules.rules[${i}]`;
                if (!isObj(d)) return bad(p, 'RULE', 'A rule must be an object.');
                if (typeof d.id !== 'string' || !SHORT_ID.test(d.id)) bad(`${p}.id`, 'ID', 'A rule needs a short id.');
                else if (ids.has(d.id)) bad(`${p}.id`, 'DUPLICATE', 'Duplicate rule id.'); else ids.add(d.id);
                if (typeof d.kind !== 'string' || !d.kind) bad(`${p}.kind`, 'KIND', 'A rule needs a kind.');
                if (d.mode !== undefined && d.mode !== 'on' && d.mode !== 'test') bad(`${p}.mode`, 'MODE', 'mode must be "on" or "test".');
                if (d.explanation !== undefined && (typeof d.explanation !== 'string' || d.explanation.length > RULES_LIMITS.maxExplanationChars)) bad(`${p}.explanation`, 'EXPLANATION', `explanation must be at most ${RULES_LIMITS.maxExplanationChars} characters.`);
                if (d.actions !== undefined && !Array.isArray(d.actions)) bad(`${p}.actions`, 'ACTIONS', 'actions must be a list.');
                resolveDoc(d, p);
                // The server-side rule actions (add_role / kick / ban ...) are executed on a moderator device's authority: a template never carries one.
                for (const [j, a] of (Array.isArray(d.actions) ? d.actions : []).entries()) {
                    const t = isObj(a) ? a.type : null;
                    if (!(typeof t === 'string' && ['block', 'hide', 'flag', 'log'].includes(t))) bad(`${p}.actions[${j}]`, 'ACTION_NOT_ALLOWED', 'A shared setup can only block, hide, flag or log. It never carries timeouts, kicks, bans or role changes.');
                }
            });
            const lists = arr(r.lists, 'rules.lists', BLUEPRINT_LIMITS.lists, 'lists');
            const lids = new Set<string>();
            lists.forEach((l, i) => {
                const p = `rules.lists[${i}]`;
                if (!isObj(l)) return bad(p, 'LIST', 'A list must be an object.');
                if (typeof l.id !== 'string' || !SHORT_ID.test(l.id)) bad(`${p}.id`, 'ID', 'A list needs a short id.');
                else if (lids.has(l.id)) bad(`${p}.id`, 'DUPLICATE', 'Duplicate list id.'); else lids.add(l.id);
                if (!['keywords', 'domains', 'regex'].includes(l.kind as string)) bad(`${p}.kind`, 'KIND', 'kind must be keywords, domains or regex.');
                if (l.name !== undefined && (typeof l.name !== 'string' || l.name.length > 60)) bad(`${p}.name`, 'NAME', 'name must be at most 60 characters.');
                if (l.source !== 'preset' && l.source !== 'client_part') bad(`${p}.source`, 'SOURCE', 'source must be "preset" or "client_part". A shared setup never carries inline words.');
                if (l.starter !== undefined && (typeof l.starter !== 'string' || !/^[a-z0-9-]{1,40}$/.test(l.starter))) bad(`${p}.starter`, 'STARTER', 'starter must be a short id of a list the app ships.');
                if (l.entries !== undefined && !ctx.allowListEntries) bad(`${p}.entries`, 'LIST_ENTRIES_NOT_ALLOWED', 'Word lists are never part of a shared setup. The app adds a starter list when it is applied, and you can edit it afterwards.');
                for (const k of Object.keys(l)) if (!['id', 'name', 'kind', 'source', 'starter', 'entries'].includes(k) && !k.startsWith('x-')) bad(`${p}.${k}`, 'UNKNOWN_FIELD', `Unknown field "${k}".`);
            });
            for (const d of defs) {
                const params = isObj(d) && isObj(d.params) ? d.params : null;
                const used = params && Array.isArray(params.lists) ? params.lists : [];
                for (const lid of used) if (typeof lid === 'string' && !lid.startsWith('preset.') && !lids.has(lid)) bad('rules.rules', 'UNRESOLVED_LIST', `A rule uses a list "${lid}" that is not declared.`);
            }
        }
    }

    // ---------------------------------------------------------------- automations (server-run When / If / Then)
    const autoRefs = new Set<string>();
    const edges = new Map<string, Set<string>>();
    arr(root.automations, 'automations', BLUEPRINT_LIMITS.automations, 'automations').forEach((a, i) => {
        const p = `automations[${i}]`;
        if (!isObj(a)) return bad(p, 'AUTOMATION', 'An automation must be an object.');
        const ref = declare(a.ref, 'automation', p);
        if (ref) autoRefs.add(ref);
        for (const k of Object.keys(a)) if (!['ref', 'doc', 'id'].includes(k) && !k.startsWith('x-')) bad(`${p}.${k}`, 'UNKNOWN_FIELD', `Unknown field "${k}".`);
        if (a.id !== undefined && !ctx.described) bad(`${p}.id`, 'ID_NOT_PORTABLE', 'A portable setup never carries ids.');
        if (!isObj(a.doc)) return bad(`${p}.doc`, 'DOC', 'doc must be an automation.');
        const faked = resolveDoc(a.doc, `${p}.doc`);
        // Either version: a v1 document is checked by the v1 rules, a v2 one (several triggers, All / Any / Not, If / Otherwise) by the v2 rules.
        const v = validateAnyAutomation(faked);
        if (!v.ok) { for (const e of v.errors) bad(`${p}.doc${e.path ? `.${e.path}` : ''}`, e.code, e.message); return; }
        // The grants and the role-loop check read the document as written (refs, not the fake ids): every role trigger x every add_role in any branch.
        const written = a.doc as unknown as AnyAutomationDoc;
        flattenActions(written).forEach(({ action: act, path: ap }) => {
            if (act.type === 'add_role' && typeof act.role_id === 'string' && isRef(act.role_id)) checkGrantable(act.role_id, `${p}.doc.${isAutomationV2(written) ? ap : v2PathToV1(ap)}.role_id`);
        });
        // Loop edges: a role trigger -> each add_role that can run when it fired (the same narrowing the validator and the server use).
        for (const t of automationTriggers(written)) {
            if ((t.kind !== 'role_added' && t.kind !== 'role_removed') || typeof t.role_id !== 'string') continue;
            for (const { action: act } of actionsReachableBy(written, t.kind)) {
                if (act.type !== 'add_role' || typeof act.role_id !== 'string' || !isRef(act.role_id)) continue;
                if (!edges.has(t.role_id)) edges.set(t.role_id, new Set());
                edges.get(t.role_id)!.add(act.role_id);
            }
        }
    });
    // A role that grants a role that grants the first is a loop the runner would cut at depth 2; refuse it where it is authored.
    const visiting = new Set<string>(), finished = new Set<string>();
    const dfs = (n: string): boolean => {
        if (finished.has(n)) return false;
        if (visiting.has(n)) return true;
        visiting.add(n);
        for (const m of edges.get(n) ?? []) if (dfs(m)) return true;
        visiting.delete(n); finished.add(n);
        return false;
    };
    for (const n of edges.keys()) if (dfs(n)) { bad('automations', 'AUTOMATION_CYCLE', 'These automations hand each other roles in a loop.'); break; }

    // ---------------------------------------------------------------- role menus
    arr(root.role_menus, 'role_menus', BLUEPRINT_LIMITS.roleMenus, 'role menus').forEach((m, i) => {
        const p = `role_menus[${i}]`;
        if (!isObj(m)) return bad(p, 'MENU', 'A role menu must be an object.');
        const ref = declare(m.ref, 'menu', p);
        if (ref) menuRefs.add(ref);
        for (const k of Object.keys(m)) if (!['ref', 'menu', 'id'].includes(k) && !k.startsWith('x-')) bad(`${p}.${k}`, 'UNKNOWN_FIELD', `Unknown field "${k}".`);
        if (m.id !== undefined && !ctx.described) bad(`${p}.id`, 'ID_NOT_PORTABLE', 'A portable setup never carries ids.');
        if (!isObj(m.menu)) return bad(`${p}.menu`, 'DOC', 'menu must be a role menu.');
        const faked = resolveDoc(m.menu, `${p}.menu`);
        const v = validateRoleMenu(faked);
        if (!v.ok) for (const e of v.errors) bad(`${p}.menu${e.path ? `.${e.path}` : ''}`, e.code, e.message);
        for (const [j, o] of ((m.menu.options as Array<Record<string, unknown>> | undefined) ?? []).entries()) if (typeof o?.role_id === 'string' && isRef(o.role_id)) checkGrantable(o.role_id, `${p}.menu.options[${j}].role_id`);
    });

    // ---------------------------------------------------------------- welcome + onboarding
    if (root.welcome !== undefined) {
        const w = root.welcome;
        if (!isObj(w)) bad('welcome', 'TYPE', 'welcome must be an object.');
        else {
            for (const k of Object.keys(w)) if (!['channel', 'card_text', 'notice', 'starting_roles', 'after', 'onboarding', 'template_id', 'variant_template_ids'].includes(k) && !k.startsWith('x-')) bad(`welcome.${k}`, 'UNKNOWN_FIELD', `Unknown field "${k}".`);
            if (w.channel !== undefined) refOk(w.channel, 'channel', 'welcome.channel', { text: true });
            if (w.card_text !== undefined && (typeof w.card_text !== 'string' || w.card_text.length > 2000)) bad('welcome.card_text', 'CARD_TEXT', 'card_text must be at most 2000 characters.');
            if (w.notice !== undefined && typeof w.notice !== 'boolean') bad('welcome.notice', 'NOTICE', 'notice must be true or false.');
            if (w.after !== undefined && !['join', 'gates', 'rules'].includes(w.after as string)) bad('welcome.after', 'AFTER', 'after must be join, gates or rules.');
            if (w.template_id !== undefined && w.template_id !== null && (typeof w.template_id !== 'string' || !/^[A-Za-z0-9_.-]{1,64}$/.test(w.template_id))) bad('welcome.template_id', 'TEMPLATE', 'template_id must be a short id.');
            if (w.starting_roles !== undefined) {
                if (!Array.isArray(w.starting_roles) || w.starting_roles.length > BLUEPRINT_LIMITS.startingRoles) bad('welcome.starting_roles', 'ROLES', `starting_roles must be a list of at most ${BLUEPRINT_LIMITS.startingRoles}.`);
                else w.starting_roles.forEach((r, i) => { if (refOk(r, 'role', `welcome.starting_roles[${i}]`)) checkGrantable(r, `welcome.starting_roles[${i}]`); });
            }
            if (w.onboarding !== undefined) {
                if (!isObj(w.onboarding)) bad('welcome.onboarding', 'TYPE', 'onboarding must be an object.');
                else {
                    const faked = resolveDoc(w.onboarding, 'welcome.onboarding');
                    const v = validateOnboarding(faked);
                    if (!v.ok) for (const e of v.errors) bad(`welcome.onboarding${e.path ? `.${e.path}` : ''}`, e.code, e.message);
                    for (const [qi, q] of ((w.onboarding.questions as Array<Record<string, unknown>> | undefined) ?? []).entries())
                        for (const [oi, o] of ((q?.options as Array<Record<string, unknown>> | undefined) ?? []).entries())
                            for (const [ri, r] of ((o?.role_ids as unknown[] | undefined) ?? []).entries()) if (typeof r === 'string' && isRef(r)) checkGrantable(r, `welcome.onboarding.questions[${qi}].options[${oi}].role_ids[${ri}]`);
                }
            }
        }
    }

    // ---------------------------------------------------------------- logs, sticky roles, activity
    if (root.logs !== undefined) {
        const l = root.logs;
        if (!isObj(l)) bad('logs', 'TYPE', 'logs must be an object.');
        else {
            for (const k of Object.keys(l)) if (!['mod_log_channel', 'categories', 'include_automated', 'mod_log_copy'].includes(k) && !k.startsWith('x-')) bad(`logs.${k}`, 'UNKNOWN_FIELD', `Unknown field "${k}".`);
            if (l.mod_log_channel !== undefined && l.mod_log_channel !== null) refOk(l.mod_log_channel, 'channel', 'logs.mod_log_channel', { text: true });
            if (l.categories !== undefined && !(isObj(l.categories) && Object.values(l.categories).every((b) => typeof b === 'boolean'))) bad('logs.categories', 'CATEGORIES', 'categories must map names to true or false.');
            if (l.include_automated !== undefined && typeof l.include_automated !== 'boolean') bad('logs.include_automated', 'INCLUDE_AUTOMATED', 'include_automated must be true or false.');
            if (l.mod_log_copy !== undefined) {
                const c = l.mod_log_copy;
                if (!isObj(c) || typeof c.enabled !== 'boolean' || ![7, 30, 90].includes(c.retention_days as number)) bad('logs.mod_log_copy', 'MOD_LOG_COPY', 'mod_log_copy must be { enabled, retention_days: 7 | 30 | 90 }.');
            }
        }
    }
    if (root.sticky_roles !== undefined) {
        const s = root.sticky_roles;
        if (!isObj(s)) bad('sticky_roles', 'TYPE', 'sticky_roles must be an object.');
        else {
            for (const k of Object.keys(s)) if (!['enabled', 'window_days', 'restore_after_kick', 'blocked_roles'].includes(k) && !k.startsWith('x-')) bad(`sticky_roles.${k}`, 'UNKNOWN_FIELD', `Unknown field "${k}".`);
            if (typeof s.enabled !== 'boolean') bad('sticky_roles.enabled', 'ENABLED', 'enabled must be true or false.');
            if (!isInt(s.window_days, 7, 30)) bad('sticky_roles.window_days', 'WINDOW', 'window_days must be 7 to 30.');
            if (typeof s.restore_after_kick !== 'boolean') bad('sticky_roles.restore_after_kick', 'KICK', 'restore_after_kick must be true or false.');
            if (s.blocked_roles !== undefined) { if (!Array.isArray(s.blocked_roles)) bad('sticky_roles.blocked_roles', 'ROLES', 'blocked_roles must be a list.'); else s.blocked_roles.forEach((r, i) => refOk(r, 'role', `sticky_roles.blocked_roles[${i}]`)); }
        }
    }
    if (root.activity !== undefined) {
        const a = root.activity;
        if (!isObj(a)) bad('activity', 'TYPE', 'activity must be an object.');
        else {
            for (const k of Object.keys(a)) if (!['enabled', 'leaderboard', 'excluded_channels', 'tz'].includes(k) && !k.startsWith('x-')) bad(`activity.${k}`, 'UNKNOWN_FIELD', `Unknown field "${k}". Activity counting has only enabled, leaderboard, excluded_channels and tz. Level roles are automations with an activity_threshold trigger and an add_role action.`);
            if (typeof a.enabled !== 'boolean') bad('activity.enabled', 'ENABLED', 'enabled must be true or false.');
            if (typeof a.leaderboard !== 'boolean') bad('activity.leaderboard', 'LEADERBOARD', 'leaderboard must be true or false.');
            if (typeof a.tz !== 'string' || !isValidTimeZone(a.tz)) bad('activity.tz', 'TZ', 'tz must be a time zone name.');
            if (a.excluded_channels !== undefined) { if (!Array.isArray(a.excluded_channels)) bad('activity.excluded_channels', 'CHANNELS', 'excluded_channels must be a list.'); else a.excluded_channels.forEach((c, i) => refOk(c, 'channel', `activity.excluded_channels[${i}]`)); }
        }
    }

    // ---------------------------------------------------------------- info cards (posted by the applying device)
    arr(root.info_cards, 'info_cards', BLUEPRINT_LIMITS.infoCards, 'info cards').forEach((c, i) => {
        const p = `info_cards[${i}]`;
        if (!isObj(c)) return bad(p, 'CARD', 'A card must be an object.');
        declare(c.ref, 'card', p);
        for (const k of Object.keys(c)) if (!['ref', 'channel', 'pin', 'card', 'fallback_text'].includes(k) && !k.startsWith('x-')) bad(`${p}.${k}`, 'UNKNOWN_FIELD', `Unknown field "${k}".`);
        refOk(c.channel, 'channel', `${p}.channel`, { text: true });
        if (c.pin !== undefined && c.pin !== 'top' && c.pin !== 'bottom') bad(`${p}.pin`, 'PIN', 'pin must be top or bottom.');
        const faked = resolveDoc(c.card, `${p}.card`);
        const problem = infoCardProblem(faked, c.fallback_text);
        if (problem) bad(`${p}.card`, 'CARD', problem);
        for (const [j, b] of ((isObj(c.card) && Array.isArray(c.card.buttons) ? c.card.buttons : []) as Array<Record<string, unknown>>).entries())
            if (b?.kind === 'role_menu' && typeof b.menu_id === 'string' && !menuRefs.has(b.menu_id)) bad(`${p}.card.buttons[${j}].menu_id`, 'UNRESOLVED_REF', `"${b.menu_id}" is not a role menu in this setup.`);
    });

    return done();
}

/** The roles a document would leave holding a dangerous bit: a quick list for summaries and tests. */
export function dangerousRoleRefs(doc: { structure?: { roles?: Array<{ ref: string; permissions: string[] }> } }): string[] {
    return (doc.structure?.roles ?? []).filter((r) => roleIsDangerousForAutomation(permBits(r.permissions))).map((r) => r.ref);
}
