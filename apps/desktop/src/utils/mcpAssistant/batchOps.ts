/**
 * The renderer half of the Phase 5c ops (docs/plans/mod-phase5c-mcp.md): templates, blueprint validation / dry run, and the change set's dry run
 * (`batch.plan`) and apply (`batch.apply`). Main is the gatekeeper: it checks the server is granted, that the user has not blocked AI changes there,
 * that the user's own permission allows each area, and it sends `batch.apply` ONLY after the user clicked Apply on the review with the exact
 * fingerprint. This file is the hands: it uses the user's own session through the same routes the UI uses.
 *
 * Everything is injected (`McpBatchDeps`) so it is unit-tested without a window, axios, WASM or keys.
 */
import {
    BLUEPRINT_FEATURES_DESKTOP, BLUEPRINT_FEATURE_TAGS, SECTION_FEATURE, TEMPLATES, describeOp, requiredFeatures, summarizeBlueprint, templateAvailability, templateById, validateBlueprint,
    type BlueprintV1, type Plan, type Resolution,
} from '@cipherline/shared';
import type { ApplyResult, BlueprintApi, CreateResult, PlanView } from '../blueprint/blueprintApi';
import { describeFailure } from '../blueprint/blueprintFailure';
import type { ClientSteps } from '../blueprint/blueprintApi';
import type { ClientStepsOutcome } from '../blueprint/clientSteps';
import { presetUnavailableReason, type PresetId, type PresetState } from '../rules/rulePresets';
import { availableParts, reviewModel } from '../blueprint/templateApplyModel';
import { compactStructure } from '../blueprint/changeTree';
import { applyRulesPatch, buildBatch, dangerousPermissions, diffRules, isBatchGroup, type BatchGroup, type DraftItem, type LockdownPlan, type RulesDiff, type RulesPatch } from './batch';
import { failure, isUuid, rec } from './execShared';
import { assistOf, belowRecommended, withRecommended, type AssistGroup } from './recommended';
import { bundleRefs, directItems, flattenRefMap, loadDirectState, prepareDirect, runDirect, type DirectFailure, type DirectIo, type DirectRow, type DirectState } from './directOps';
import type { McpExecEnvelope } from './types';
import * as i18n from '../../i18n';

export const BATCH_OPS = ['templates.list', 'templates.get', 'blueprint.validate', 'blueprint.plan', 'batch.plan', 'batch.apply'] as const;
export type BatchOp = (typeof BATCH_OPS)[number];
export const isBatchOp = (op: string): op is BatchOp => (BATCH_OPS as readonly string[]).includes(op);

export interface RulesState { state: PresetState; fingerprint: string }

export interface McpBatchDeps {
    /** A blueprint API bound to the signed-in session that sends `X-Cipherline-Via: mcp` (audit attribution); null when signed out. */
    blueprint(): BlueprintApi | null;
    rules: {
        /** The server's current filters as the Rules screen reads them; null when the engine / keys are not available. */
        read(serverId: string): Promise<RulesState | null>;
        publish(serverId: string, patch: RulesPatch): Promise<{ ok: true } | { ok: false; message: string }>;
    };
    /** Sign + publish the template rules and post the info cards of an apply (the device half, same code as "Apply a template"). */
    clientSteps(serverId: string, steps: ClientSteps): Promise<ClientStepsOutcome>;
    /** After a server is created from a template: open it, mint keys, run the device half (same code as "Create from a template"). */
    afterCreated(result: CreateResult): Promise<ClientStepsOutcome | null>;
    /** POST / DELETE servers/:id/lockdown with the user's session and the via header. Throws `{ status, code? }`. */
    lockdown(serverId: string, plan: Exclude<LockdownPlan, null>): Promise<void>;
    /** Edits, deletes and member actions (docs/plans/cloud-mcp.md section 6): reads, and writes that carry `X-Cipherline-Via: mcp`. Absent: those items cannot be planned or applied. */
    direct?: DirectIo;
}

const ok = (data: unknown): McpExecEnvelope => ({ ok: true, data });
const MAX_PROBLEMS = 40;
const MAX_RED = 30;
const NEEDS_OK = 'Needs your OK: ';

function liveDesktop(caps: { live: string[] } | null): string[] {
    return caps ? caps.live.filter((t) => (BLUEPRINT_FEATURES_DESKTOP as readonly string[]).includes(t)) : [];
}
const countsOf = (bp: BlueprintV1) => ({ channels: bp.structure?.channels.length ?? 0, roles: bp.structure?.roles.length ?? 0, categories: bp.structure?.categories.length ?? 0 });

async function templatesList(d: McpBatchDeps): Promise<McpExecEnvelope> {
    const api = d.blueprint();
    if (!api) return { ok: false, status: 401 };
    const caps = await api.capabilities(); // null = could not read: FAIL CLOSED, nothing is offered as available
    const live = liveDesktop(caps);
    return ok({
        capabilities_available: !!caps, live, not_live: caps?.not_live ?? [],
        templates: TEMPLATES.map((t) => {
            const av = caps ? templateAvailability(t, live) : { available: false, missing: requiredFeatures(t.blueprint as unknown as { meta?: { features?: unknown } }) };
            return {
                id: t.id, version: t.version, title: t.title, tagline: t.tagline, description: t.description, level: t.blueprint.safety?.level ?? null,
                counts: countsOf(t.blueprint), features: requiredFeatures(t.blueprint as unknown as { meta?: { features?: unknown } }), available: av.available, missing: av.missing,
            };
        }),
    });
}

async function templatesGet(d: McpBatchDeps, id: unknown): Promise<McpExecEnvelope> {
    const t = typeof id === 'string' ? templateById(id) : undefined;
    if (!t) return { ok: false, status: 404 };
    const api = d.blueprint();
    const caps = api ? await api.capabilities() : null;
    const av = caps ? templateAvailability(t, liveDesktop(caps)) : { available: false, missing: [] as string[] };
    return ok({ id: t.id, version: t.version, title: t.title, available: av.available, missing: av.missing, blueprint: t.blueprint });
}

function validate(doc: unknown, live: readonly string[] | undefined) {
    return validateBlueprint(doc, { where: 'client', assistantDraft: true, ...(live ? { liveFeatures: live } : {}) });
}

/** Plain-language lines for a plan (server-derived names inside: main wraps them as untrusted). */
function planLines(plan: Plan): string[] {
    return plan.ops.filter((o) => o.op !== 'blocked').map((o) => describeOp(o)).slice(0, 200);
}

async function blueprintPlan(d: McpBatchDeps, a: Record<string, unknown>): Promise<McpExecEnvelope> {
    const api = d.blueprint();
    if (!api) return { ok: false, status: 401 };
    const bundle: BlueprintV1 | null = typeof a.template_id === 'string' ? (templateById(a.template_id)?.blueprint ?? null) : (a.blueprint as BlueprintV1 | undefined) ?? null;
    if (!bundle) return { ok: false, status: 404 };
    const caps = await api.capabilities();
    const live = liveDesktop(caps);
    const v = caps ? validate(bundle, live) : { ok: false, errors: [{ path: '', code: 'CAPABILITIES', message: i18n.t('Cipherline could not read what this server supports right now.') }], warnings: [] };
    if (!v.ok) return ok({ new_server: a.new_server === true, can_apply: false, counts: {}, lines: [], blocked: v.errors.slice(0, 20).map((e) => `${e.path || 'blueprint'}: ${e.message}`), warnings: [], left_alone: 0 });
    if (a.new_server === true || !isUuid(a.server_id)) {
        const s = summarizeBlueprint(bundle);
        return ok({
            new_server: true, can_apply: true, counts: { channels: s.counts.channels, roles: s.counts.roles, categories: s.counts.categories }, warnings: v.warnings.map((w) => w.message),
            lines: [s.protection.label, ...s.groups.flatMap((g) => g.channels.map((c) => `${c.kind === 'huddle' ? 'Call channel' : '#'}${c.name}`)), ...s.roles.map((r) => `Role ${r.name}`), ...s.filters.map((f) => `Filter: ${f.label}`), ...s.steps.map((x) => x.label)].slice(0, 200),
            blocked: [], left_alone: 0,
        });
    }
    try {
        const view = await api.plan(String(a.server_id), {
            bundle, ...(Array.isArray(a.parts) ? { parts: a.parts as never } : {}),
            merge: { safety: a.merge === 'use_blueprint' ? 'use_template' : 'keep_stronger', objects: 'use_template' }, source: { kind: 'file' },
        });
        return ok({
            new_server: false, can_apply: view.can_apply, counts: view.plan.counts, lines: planLines(view.plan),
            blocked: view.blocked.map((b) => b.reason).slice(0, 50), warnings: view.warnings, left_alone: view.plan.left_alone.length,
        });
    } catch (e) {
        const f = describeFailure(e);
        if (f.code === 'BLUEPRINT_INVALID' || f.code === 'BLUEPRINT_BLOCKED') return ok({ new_server: false, can_apply: false, counts: {}, lines: [], blocked: [...(f.errors ?? []).map((x) => `${x.path}: ${x.message}`), ...(f.blocked ?? []).map((x) => x.reason)].slice(0, 50), warnings: [], left_alone: 0 });
        return failure(e);
    }
}

// ------------------------------------------------------------------ the change set

interface BatchArgs { change_set_id: string; server_id: string | null; new_server: boolean; items: DraftItem[]; seq?: number; plan_fingerprint?: string | null; idempotency_key?: string; leave_out: BatchGroup[]; choices: Record<string, Resolution>; /** The security groups the person wants Cipherline's recommended settings for (recommended.ts). */ assist: AssistGroup[] }

/** The person's answers to "Keep yours / Use the assistant's" (plan ref -> resolution). Anything malformed refuses the whole call. */
export const MAX_CHOICES = 100;
function choicesOf(v: unknown): Record<string, Resolution> | null {
    if (v === undefined) return {};
    if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
    const out: Record<string, Resolution> = {};
    const entries = Object.entries(v as Record<string, unknown>);
    if (entries.length > MAX_CHOICES) return null;
    for (const [k, r] of entries) {
        if (k.length < 1 || k.length > 200 || (r !== 'keep_mine' && r !== 'use_template')) return null;
        out[k] = r;
    }
    return out;
}

const parseArgs = (a: Record<string, unknown>): BatchArgs | null => {
    if (typeof a.change_set_id !== 'string' || !Array.isArray(a.items) || a.items.length === 0 || a.items.length > 300) return null;
    const serverOk = a.server_id === null || isUuid(a.server_id);
    if (!serverOk) return null;
    if (a.new_server !== true && !isUuid(a.server_id)) return null;
    const items = a.items.filter((i): i is DraftItem => !!i && typeof (i as DraftItem).key === 'string' && typeof (i as DraftItem).tool === 'string' && !!(i as DraftItem).args && typeof (i as DraftItem).args === 'object');
    if (items.length !== a.items.length) return null;
    // "Leave this out": the groups the person left out of THIS review. Anything that is not a known group refuses the whole call (never ignored).
    if (a.leave_out !== undefined && (!Array.isArray(a.leave_out) || a.leave_out.length > 8 || !a.leave_out.every(isBatchGroup))) return null;
    const leave_out = [...new Set((a.leave_out ?? []) as BatchGroup[])];
    const choices = choicesOf(a.choices);
    if (!choices) return null;
    const assist = assistOf(a.assist);
    if (!assist) return null;
    return {
        leave_out, choices, assist,
        change_set_id: a.change_set_id, server_id: (a.server_id as string | null), new_server: a.new_server === true, items, seq: typeof a.seq === 'number' ? a.seq : 1,
        plan_fingerprint: typeof a.plan_fingerprint === 'string' ? a.plan_fingerprint : null, idempotency_key: typeof a.idempotency_key === 'string' ? a.idempotency_key : undefined,
    };
};

/**
 * `<api fingerprint | 'none'>.<rules fingerprint | 'none'>` plus, when the change set has edits / deletes / member actions, `.d<16 hex>` (the direct ops'
 * fingerprint, directOps.ts): a stale part on any side re-plans. A fingerprint without the `.d` part is exactly the old two-part form.
 */
const DIRECT_FP = /\.d([0-9a-f]{16})$/;
const composite = (apiFp: string | null, rulesFp: string | null, directFp: string | null = null) => `${apiFp ?? 'none'}.${rulesFp ?? 'none'}${directFp ? `.d${directFp}` : ''}`;
const splitComposite = (c: string | null): { api: string | null; rules: string | null; direct: string | null } => {
    if (!c) return { api: null, rules: null, direct: null };
    const m = DIRECT_FP.exec(c);
    const rest = m ? c.slice(0, m.index) : c;
    const i = rest.lastIndexOf('.');
    const api = rest.slice(0, i), rules = rest.slice(i + 1);
    return { api: api === 'none' ? null : api, rules: rules === 'none' ? null : rules, direct: m ? m[1] : null };
};

interface Built {
    build: ReturnType<typeof buildBatch>; current: BlueprintV1 | null; /** Plain names of the sections taken out because this server cannot run them yet. */ droppedFeatures: string[];
    /** Where the AI's OWN version is less protective than Cipherline recommends (whatever the person chose), per group. */
    below: Partial<Record<AssistGroup, string[]>>;
}

/** Which blueprint part a top-level section is applied under (a part with none of its sections left has nothing to apply). */
const SECTION_PART: Record<string, BatchGroup> = { automations: 'automations', role_menus: 'automations', sticky_roles: 'automations', activity: 'automations', welcome: 'welcome', info_cards: 'welcome' };
const SECTION_NAME: Record<string, string> = { automations: 'automations', role_menus: 'role menus', sticky_roles: 'sticky roles', activity: 'activity counting', welcome: 'the welcome message', info_cards: 'info cards', logs: 'logs' };

/**
 * A plan that uses a feature this server cannot run yet (for example automations and the welcome message while the API's job runner is off) used to
 * be refused whole: "Not available here yet", Apply greyed out, nothing the person could tick. Instead the unavailable sections are taken out BEFORE
 * planning (the same cut in plan and apply, so the fingerprint matches) and the review says plainly what was left out. Nothing is hidden: the
 * rest is exactly what the person reviews. Fails closed: with no capabilities nothing is cut and the plan reports its own problem.
 */
export function withoutUnavailableSections(build: ReturnType<typeof buildBatch>, caps: { live: string[] } | null): { build: ReturnType<typeof buildBatch>; dropped: string[] } {
    if (!build.bundle || !caps) return { build, dropped: [] };
    const live = liveDesktop(caps);
    const known = BLUEPRINT_FEATURE_TAGS as readonly string[];
    const bundle = { ...build.bundle } as Record<string, unknown> & { meta?: { features?: unknown } };
    const dropped: string[] = [];
    for (const [section, tag] of Object.entries(SECTION_FEATURE)) {
        if (!known.includes(tag) || live.includes(tag) || !(section in SECTION_PART) || bundle[section] === undefined) continue;
        delete bundle[section];
        dropped.push(SECTION_NAME[section] ?? section);
    }
    const declared = Array.isArray(bundle.meta?.features) ? (bundle.meta!.features as unknown[]) : [];
    // A declared tag the server cannot run goes too (an unknown tag stays: that is a real "needs a newer Cipherline" error).
    const keep = declared.filter((t) => typeof t !== 'string' || !known.includes(t) || live.includes(t));
    if (!dropped.length && keep.length === declared.length) return { build, dropped: [] };
    if (bundle.meta) bundle.meta = { ...bundle.meta, features: keep } as never;
    const parts = build.parts.filter((p) => !(p === 'welcome' || p === 'automations') || Object.entries(SECTION_PART).some(([sec, part]) => part === p && bundle[sec] !== undefined));
    // A red row that belonged to a part that is gone must not stay as something to tick.
    const gone = new Set<string>(build.parts.filter((p) => !parts.includes(p)));
    const keepRow = build.dangerousGroups.map((g) => !gone.has(g));
    return {
        build: { ...build, bundle: bundle as unknown as BlueprintV1, parts, dangerous: build.dangerous.filter((_, i) => keepRow[i]), dangerousGroups: build.dangerousGroups.filter((_, i) => keepRow[i]) },
        dropped,
    };
}

async function buildFor(api: BlueprintApi, a: BatchArgs): Promise<Built> {
    const current = a.new_server ? null : await api.exportDescribed(String(a.server_id));
    const raw = buildBatch({ items: a.items, current, template: (id) => templateById(id)?.blueprint ?? null });
    // A new server is a template as it is: Cipherline's own templates are not second-guessed.
    if (a.new_server) return { build: raw, current, droppedFeatures: [], below: {} };
    if (!raw.bundle) return { build: withRecommended(raw, a.assist), current, droppedFeatures: [], below: belowRecommended(raw) };
    const cut = withoutUnavailableSections(raw, await api.capabilities());
    return { build: withRecommended(cut.build, a.assist), current, droppedFeatures: cut.dropped, below: belowRecommended(cut.build) };
}

/** The red rows with their group, first occurrence wins, at most 30 (the same cap as before). `dangerous_groups` is parallel to `dangerous`. */
function dedupeDangerous(texts: readonly string[], groups: readonly BatchGroup[]): { dangerous: string[]; dangerous_groups: BatchGroup[] } {
    const seen = new Set<string>();
    const dangerous: string[] = [];
    const dangerous_groups: BatchGroup[] = [];
    texts.forEach((t, i) => { if (seen.has(t) || dangerous.length >= MAX_RED) return; seen.add(t); dangerous.push(t); dangerous_groups.push(groups[i] ?? 'structure'); });
    return { dangerous, dangerous_groups };
}

async function batchPlan(d: McpBatchDeps, raw: Record<string, unknown>): Promise<McpExecEnvelope> {
    const a = parseArgs(raw);
    if (!a) return { ok: false, status: 400 };
    const api = d.blueprint();
    if (!api) return { ok: false, status: 401 };
    const { build, current, droppedFeatures, below } = await buildFor(api, a);
    const problems = [...build.problems];
    const dangerous = [...build.dangerous];
    const dangerousGroups: BatchGroup[] = [...build.dangerousGroups];
    const danger = (text: string, group: BatchGroup): void => { dangerous.push(text); dangerousGroups.push(group); };
    const caps = await api.capabilities();
    const live = liveDesktop(caps);
    if (!caps && (build.bundle || build.newServer)) problems.push(i18n.t('Cipherline could not read what this server supports right now, so nothing can be planned. Try again in a moment.'));

    let plan: Plan | null = null;
    let view: PlanView | null = null;
    let blocked: string[] = [];
    let warnings: string[] = [];
    let summary: ReturnType<typeof summarizeBlueprint> | null = null;
    let title = i18n.t('Changes proposed by an AI assistant');
    if (build.bundle && caps) {
        const v = validate(build.bundle, live);
        for (const e of v.errors.slice(0, 20)) problems.push(`${e.path || 'blueprint'}: ${e.message}`);
        warnings = v.warnings.map((w) => w.message).slice(0, 20);
        if (droppedFeatures.length) warnings.unshift(i18n.t('Left out because this server cannot run them yet: {list}. Everything else is applied. Ask the assistant to add them again once they are available.', { list: droppedFeatures.join(', ') }));
        title = build.bundle.meta?.title ?? title;
        if (v.ok && problems.length === 0) {
            if (a.new_server) {
                summary = summarizeBlueprint(build.bundle);
                title = `Create "${build.newServer?.name ?? ''}" from ${build.bundle.meta?.title ?? 'a template'}`;
            } else {
                try {
                    view = await api.plan(String(a.server_id), { bundle: build.bundle, parts: build.parts, merge: { safety: build.mergeSafety, objects: 'use_template' }, source: build.source, ...(Object.keys(a.choices).length ? { choices: a.choices } : {}) });
                    plan = view.plan;
                    blocked = view.blocked.map((b) => b.reason);
                    warnings = [...warnings, ...view.warnings];
                    if (!view.can_apply) for (const b of blocked) problems.push(b);
                    for (const r of reviewModel(view.plan, title).red) danger(`${r.text}${r.detail ? `: ${r.detail}` : ''}`, 'safety');
                    for (const o of view.plan.ops) if (o.op === 'update_role') for (const f of o.fields) if (f.field === 'permissions') {
                        const before = new Set(f.from as string[]);
                        const added = dangerousPermissions((f.to as string[]).filter((x) => !before.has(x)));
                        if (added.length) danger(i18n.t('The role {oName} would gain: {map}.', { oName: o.name, map: added.map((x) => x.toLowerCase().replace(/_/g, ' ')).join(', ') }), 'structure');
                    }
                } catch (e) {
                    const f = describeFailure(e);
                    if (f.code === 'BLUEPRINT_INVALID' || f.code === 'BLUEPRINT_BLOCKED' || f.code === 'FEATURE_NOT_LIVE' || f.code === 'MIGRATION_PENDING' || f.code === 'FORBIDDEN') {
                        problems.push(...(f.errors ?? []).map((x) => `${x.path}: ${x.message}`), ...(f.blocked ?? []).map((x) => x.reason));
                        if (!f.errors?.length && !f.blocked?.length) problems.push(f.message);
                    } else return failure(e);
                }
            }
        }
    }

    // The device half: the filters patch and the lockdown.
    let rulesDiff: RulesDiff | null = null;
    let rulesFp: string | null = null;
    if (build.rules && a.server_id) {
        const rs = await d.rules.read(a.server_id);
        if (!rs) problems.push(i18n.t('The message filters cannot be read on this device yet (the filter engine is still loading, or this device does not have the server’s encryption keys or word list yet), so filters cannot be changed from here. Try again once Cipherline has finished loading, or use a device that already has this server’s keys.'));
        else {
            rulesFp = rs.fingerprint;
            rulesDiff = diffRules(rs.state, applyRulesPatch(rs.state, build.rules), build.rules, presetUnavailableReason as (p: PresetId, s: PresetState) => string | null);
            problems.push(...rulesDiff.unavailable);
            for (const r of rulesDiff.rows) if (r.red) danger(r.text, 'filters');
        }
    }

    // Edits, deletes and member actions: resolved against the server's CURRENT state, shown with the real names, each delete / member action a red row.
    let directRows: DirectRow[] = [];
    let directFp: string | null = null;
    if (directItems(a.items).length > 0) {
        if (a.new_server) problems.push(i18n.t('A new server is created from a template on its own. Apply edits, deletes and member actions after it exists.'));
        else if (!d.direct) problems.push(i18n.t('This version of Cipherline cannot apply edits, deletes or member actions from an assistant.'));
        else {
            const st = await loadDirectState(d.direct, String(a.server_id), a.items, current);
            const prep = prepareDirect(a.items, { mode: 'plan', serverId: String(a.server_id), state: st, pendingRefs: bundleRefs(build.bundle) });
            problems.push(...prep.problems);
            directRows = prep.rows;
            directFp = prep.fingerprint;
            for (const r of prep.rows) if (r.red) {
                const why = r.lines.find((l) => l.startsWith(NEEDS_OK));
                danger(why ? `${r.text}: ${why.slice(NEEDS_OK.length)}` : r.text, 'direct');
            }
        }
    }
    // A red row beyond the cap would be applied without ever being ticked: refuse instead of dropping it.
    if (new Set(dangerous).size > MAX_RED) problems.push(i18n.t('This change set has more than {max} items that need your OK. Ask the assistant to split it into smaller change sets.', { max: MAX_RED }));

    const planChanges = plan ? plan.ops.filter((o) => o.op !== 'blocked' && o.op !== 'conflict').length : 0;
    const changes = planChanges + (summary ? 1 : 0) + (rulesDiff?.rows.length ?? 0) + (build.lockdown ? 1 : 0) + directRows.length;
    if (!problems.length && changes === 0) problems.push(droppedFeatures.length
        ? i18n.t('Nothing can be applied: {list} cannot run on this server yet, so they were left out, and nothing else in this change set is a change.', { list: droppedFeatures.join(', ') })
        : i18n.t('Everything in this change set is already how the server is set up, so there is nothing to apply.'));

    const serverName = current?.server?.name ?? null;
    return ok({
        can_apply: problems.length === 0 && (view ? view.can_apply : true), problems: problems.slice(0, MAX_PROBLEMS), plan_fingerprint: composite(view?.fingerprint ?? null, rulesFp, directFp),
        title, server_name: serverName, new_server_name: build.newServer?.name ?? null, plan, warnings: warnings.slice(0, 20), blocked: blocked.slice(0, 50), summary,
        filters: rulesDiff?.rows ?? [], words: rulesDiff?.words ?? null, direct: directRows,
        // The tree's context (display only): the server's channels / roles now, and where the change set puts new ones.
        current_structure: compactStructure(current), desired_structure: compactStructure(build.bundle),
        lockdown: build.lockdown ? { action: build.lockdown.action, text: build.lockdown.action === 'start' ? i18n.t('Start a lockdown') : i18n.t('End the lockdown') } : null,
        ...dedupeDangerous(dangerous, dangerousGroups), changes,
        // "Use Cipherline's recommended settings": what the AI set lower, per group, and which groups use the recommended settings in THIS plan.
        below_recommended: below, assist: a.assist,
    });
}

async function batchApply(d: McpBatchDeps, raw: Record<string, unknown>): Promise<McpExecEnvelope> {
    const a = parseArgs(raw);
    if (!a || !a.idempotency_key) return { ok: false, status: 400 };
    const api = d.blueprint();
    if (!api) return { ok: false, status: 401 };
    const { build, current, droppedFeatures } = await buildFor(api, a);
    if (build.problems.length) return { ok: false, status: 400, code: 'BLUEPRINT_INVALID' };
    const fp = splitComposite(a.plan_fingerprint ?? null);
    const left = new Set<BatchGroup>(a.leave_out);
    if (a.new_server && left.size > 0) return { ok: false, status: 400, code: 'NOTHING_TO_APPLY' }; // a new server is one thing: there is nothing to leave out
    // "Leave this out" (docs/plans/mod-phase5c-mcp.md): the blueprint apply API takes `parts`, so a left-out part is simply not sent; the device-side filters
    // patch and the lockdown are separate steps and are dropped the same way. At least one group must remain, or there is nothing to apply.
    const parts = build.parts.filter((p) => !left.has(p));
    const useBundle = !!build.bundle && parts.length > 0;
    const rulesPatch = left.has('filters') ? null : build.rules;
    const lockdownPlan = left.has('lockdown') ? null : build.lockdown;
    const wantsDirect = directItems(a.items).length > 0;
    const runDirectOps = wantsDirect && !left.has('direct');
    if (a.new_server && wantsDirect) return { ok: false, status: 400, code: 'BLUEPRINT_INVALID' };
    if (!a.new_server && !useBundle && !rulesPatch && !lockdownPlan && !runDirectOps) return { ok: false, status: 400, code: 'NOTHING_TO_APPLY' };
    if (runDirectOps && !d.direct) return { ok: false, status: 503 };

    // ---- a new server from a template
    if (a.new_server) {
        if (!build.newServer || !build.bundle) return { ok: false, status: 400 };
        let created: CreateResult;
        try {
            created = await api.create({ bundle: build.bundle, name: build.newServer.name, source: { kind: 'template', template_id: build.newServer.template_id } }, a.idempotency_key);
        } catch (e) { return failure(e); }
        let out: ClientStepsOutcome | null = null;
        try { out = await d.afterCreated(created); } catch { out = null; }
        return ok(outcomeOf(created, out, { rules: 'none', lockdown: 'none' }, created.server_id));
    }

    const serverId = String(a.server_id);
    // The filters were planned against a specific state: if it moved, say so BEFORE changing anything (the API checks the structure the same way).
    if (rulesPatch) {
        const rs = await d.rules.read(serverId);
        if (!rs) return { ok: false, status: 503 };
        if (fp.rules !== null && rs.fingerprint !== fp.rules) return { ok: false, status: 409, code: 'BLUEPRINT_CONFLICT' };
    }

    // Edits, deletes and member actions were planned against a specific state too: if it moved, say so BEFORE changing anything.
    const directIo = d.direct;
    if (runDirectOps && directIo) {
        const st = await loadDirectState(directIo, serverId, a.items, current);
        const pre = prepareDirect(a.items, { mode: 'plan', serverId, state: st, pendingRefs: bundleRefs(build.bundle) });
        if (pre.problems.length) return { ok: false, status: 400, code: 'BLUEPRINT_INVALID' };
        if (fp.direct === null || pre.fingerprint !== fp.direct) return { ok: false, status: 409, code: 'BLUEPRINT_CONFLICT' };
    }

    let applied: ApplyResult | null = null;
    let device: ClientStepsOutcome | null = null;
    const warnings: string[] = [];
    if (build.bundle && useBundle) {
        try {
            applied = await api.apply(serverId, {
                bundle: build.bundle, parts, merge: { safety: build.mergeSafety, objects: 'use_template' }, source: build.source,
                ...(Object.keys(a.choices).length ? { choices: a.choices } : {}),
                ...(fp.api ? { base_fingerprint: fp.api } : {}),
            }, a.idempotency_key);
        } catch (e) { return failure(e); }
        if (applied.replayed) warnings.push(i18n.t('This was already applied earlier, so the filters and cards were not posted a second time.'));
    }

    // AFTER the blueprint apply (new objects now have ids, `ref_map`) and BEFORE the device steps. One op failing does not stop the others.
    const direct: { done: string[]; failed: DirectFailure[] } = { done: [], failed: [] };
    if (runDirectOps && directIo) {
        if (applied?.replayed) warnings.push(i18n.t('This was already applied earlier, so the edits, deletes and member actions were not run a second time.'));
        else {
            let st: DirectState;
            try { st = await loadDirectState(directIo, serverId, a.items, applied ? await api.exportDescribed(serverId) : current); } catch { st = await loadDirectState(directIo, serverId, a.items, current); }
            const prep = prepareDirect(a.items, { mode: 'apply', serverId, state: st, refMap: flattenRefMap(applied?.ref_map) });
            const ran = await runDirect(directIo, prep.ops);
            direct.done = ran.done;
            direct.failed = [...prep.failures, ...ran.failed];
            if (direct.failed.length) warnings.push(i18n.t('{failed} of {total} edits, deletes or member actions did not go through. What did go through is listed as done.', { failed: direct.failed.length, total: directItems(a.items).length }));
        }
    }
    // Nothing the assistant asked for may vanish quietly: every requested section that was NOT sent, and every requested object that is not on the server
    // afterwards, comes back to the assistant as a `failed` entry (and a warning on the review), so it never reads "done" for work that was not done.
    if (build.bundle && !a.new_server) {
        const skipped = await skippedByApply(api, serverId, build.bundle, parts, left, droppedFeatures, current, !!applied && !applied.replayed);
        direct.failed.push(...skipped.failed);
        warnings.push(...skipped.warnings);
    }
    if (applied && !applied.replayed) { try { device = await d.clientSteps(serverId, applied.client_steps); } catch { device = null; } }

    let rulesStep: 'none' | 'done' | 'failed' = device ? (device.rules === 'none' ? 'none' : device.rules) : 'none';
    if (rulesPatch) {
        try {
            const r = await d.rules.publish(serverId, rulesPatch);
            rulesStep = r.ok ? 'done' : 'failed';
            if (!r.ok) warnings.push(i18n.t('The message filters could not be saved yet: {message}', { message: r.message }));
        } catch { rulesStep = 'failed'; warnings.push(i18n.t('The message filters could not be saved yet.')); }
    }
    let lockdown: 'none' | 'started' | 'ended' | 'failed' = 'none';
    if (lockdownPlan) {
        try { await d.lockdown(serverId, lockdownPlan); lockdown = lockdownPlan.action === 'start' ? 'started' : 'ended'; } catch (e) {
            const code = rec(e).code;
            lockdown = (lockdownPlan.action === 'start' && code === 'LOCKDOWN_ALREADY_ACTIVE') ? 'started' : 'failed';
            if (lockdown === 'failed') warnings.push((lockdownPlan.action === 'start' ? i18n.t('The lockdown could not be started.') : i18n.t('The lockdown could not be ended.')));
        }
    }
    return ok(outcomeOf(applied, device, { rules: rulesStep, lockdown, rulesChanged: rulesStep === 'done' && rulesPatch ? rulesPatch.set.length + rulesPatch.off.length + (rulesPatch.list ? 1 : 0) : 0 }, serverId, warnings, direct));
}

/**
 * What was asked for but did not happen on an existing server. Three ways it used to vanish without a word: a section this server cannot run yet is taken
 * out before planning; a section whose part is not in `parts` is never sent; and a part that was sent but created nothing. The first two are known without
 * asking the server; the third is checked by exporting the server again and looking for each automation by name and for the welcome channel.
 * "Leave this out" is the person's own choice, so it is not reported.
 */
async function skippedByApply(api: BlueprintApi, serverId: string, bundle: BlueprintV1, sent: readonly string[], left: ReadonlySet<BatchGroup>, dropped: readonly string[], before: BlueprintV1 | null, verify: boolean): Promise<{ failed: DirectFailure[]; warnings: string[] }> {
    const failed: DirectFailure[] = [];
    const warnings: string[] = [];
    const miss = (key: string, code: string, message: string) => { failed.push({ key, code, message }); warnings.push(message); };
    for (const name of dropped) miss(`section:${name}`, 'FEATURE_NOT_AVAILABLE', i18n.t('Not applied: {name} cannot run on this server yet, so they were left out.', { name }));
    for (const part of availableParts(bundle)) {
        if (sent.includes(part) || left.has(part as BatchGroup)) continue;
        miss(`part:${part}`, 'PART_NOT_APPLIED', i18n.t('Not applied: the “{part}” part of this change set was not sent to the server. Ask the assistant to send it again without a parts list.', { part }));
    }
    if (!verify) return { failed, warnings };
    let after: BlueprintV1 | null = null;
    try { after = await api.exportDescribed(serverId); } catch { warnings.push(i18n.t('Cipherline could not read the server back to check that everything was added.')); }
    if (!after) return { failed, warnings };
    const nameOf = (doc: unknown): string => String(rec(doc).name ?? '').trim().toLowerCase();
    if (sent.includes('automations')) {
        const have = new Set((after.automations ?? []).map((x) => nameOf(x.doc)));
        for (const x of bundle.automations ?? []) if (!have.has(nameOf(x.doc))) miss(`automation:${x.ref}`, 'NOT_APPLIED', i18n.t('Not added: the automation {name} is not on the server after the apply.', { name: `“${String(rec(x.doc).name ?? x.ref)}”` }));
    }
    if (sent.includes('welcome') && bundle.welcome) {
        const w = after.welcome, wanted = bundle.welcome;
        const had = before?.welcome;
        const asked = wanted.channel !== undefined || (wanted.starting_roles ?? []).length > 0 || wanted.after !== undefined;
        if (asked && !w?.channel && !(w?.starting_roles ?? []).length && !had?.channel) miss('welcome', 'NOT_APPLIED', i18n.t('Not set: the welcome is not on the server after the apply.'));
    }
    return { failed, warnings };
}

function outcomeOf(res: Pick<ApplyResult, 'title' | 'counts' | 'ref_map' | 'warnings'> | null, device: ClientStepsOutcome | null, extra: { rules: 'none' | 'done' | 'failed'; lockdown: 'none' | 'started' | 'ended' | 'failed'; rulesChanged?: number }, serverId: string, more: string[] = [], direct: { done: string[]; failed: DirectFailure[] } = { done: [], failed: [] }) {
    return {
        title: res?.title ?? null, counts: res?.counts ?? {}, ref_map: res?.ref_map ?? {}, warnings: [...(res?.warnings ?? []), ...more, ...(device?.pending ? ['Some filters or cards are still to be finished on this device (Server settings, Overview, Finish setting up).'] : [])],
        steps: { rules: extra.rules, rules_changed: extra.rulesChanged ?? 0, cards_done: device?.cards.filter((c) => c.state === 'done').length ?? 0, cards_failed: device?.cards.filter((c) => c.state === 'failed').length ?? 0, lockdown: extra.lockdown },
        server_id: serverId,
        // Edits, deletes and member actions (docs/plans/cloud-mcp.md section 5): the keys that went through, and per-op failures. Partial results are reported as they are.
        done: direct.done, failed: direct.failed,
    };
}

export async function runBatchOp(d: McpBatchDeps, op: BatchOp, args: Record<string, unknown>): Promise<McpExecEnvelope> {
    try {
        switch (op) {
            case 'templates.list': return await templatesList(d);
            case 'templates.get': return await templatesGet(d, args.template_id);
            case 'blueprint.validate': {
                // Local only (no network): the shared validator, with every feature this app understands accepted.
                const v = validate(args.blueprint, undefined);
                return ok({ ok: v.ok, errors: v.errors.slice(0, 100), warnings: v.warnings.slice(0, 50) });
            }
            case 'blueprint.plan': return await blueprintPlan(d, args);
            case 'batch.plan': return await batchPlan(d, args);
            case 'batch.apply': return await batchApply(d, args);
        }
    } catch (e) { return failure(e); }
}
