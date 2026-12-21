/**
 * The pure model behind the "Review changes" window for an AI-proposed change set (docs/plans/mod-phase5c-mcp.md): reads the dry-run payload the
 * renderer produced (utils/mcpAssistant/batchOps.ts `batch.plan`, relayed by main) DEFENSIVELY (every field is checked, nothing is trusted to be
 * the right type) and decides when Apply may be enabled.
 *
 * Apply is enabled only when ALL of: the window has been visible for a second (a stray Enter cannot approve), the window is focused, every red
 * row is ticked, the plan can be applied, and nothing is busy. The click itself must also be a trusted user event (checked in the component).
 */
import type { Op, Plan } from '@cipherline/shared';
import { PART_COPY, reviewModel, reviewSummary, type ReviewModel } from '../../utils/blueprint/templateApplyModel';
import { buildChangeTree, readStructure, readTarget, withLiveLayout, type LiveLayout, type ChangeTree, type TreeDirectRow, type TreeStructure } from '../../utils/blueprint/changeTree';
import { BATCH_GROUPS, isBatchGroup, type BatchGroup } from '../../utils/mcpAssistant/batch';
import type { McpReview } from '../../utils/mcpAssistant/types';
import { ASSIST_GROUPS, isAssistGroup, type AssistGroup } from '../../utils/mcpAssistant/recommended';
import { t } from '../../i18n';

export const APPLY_DELAY_MS = 1000;

export interface ReviewFilterRow { text: string; kind: 'add' | 'change' | 'remove'; red: boolean }
/** One edit, delete or member action (utils/mcpAssistant/directOps.ts `DirectRow`): the CURRENT names, never the assistant's words. Red rows are also in `dangerous` (they need a tick). */
export interface ReviewDirectRow { key: string; kind: 'edit' | 'delete' | 'member'; text: string; lines: string[]; red: boolean; target?: TreeDirectRow['target'] }
export interface ReviewSummaryView { chips: string[]; protection: string; channels: string[]; roles: string[]; filters: string[]; steps: string[] }
export interface ChangeReviewView {
    id: string;
    fingerprint: string;
    client: string;
    code: string;
    serverName: string | null;
    newServerName: string | null;
    title: string;
    note: string | null;
    canApply: boolean;
    problems: string[];
    plan: ReviewModel | null;
    summary: ReviewSummaryView | null;
    filters: ReviewFilterRow[];
    words: { added: string[]; removed: string[]; totalAfter: number; mode: 'add' | 'replace' } | null;
    lockdown: { action: 'start' | 'end'; text: string } | null;
    /** Edits, deletes and member actions, in the order they will run (after the structure, before the device steps). Empty for a payload that has none. */
    direct: ReviewDirectRow[];
    dangerous: string[];
    warnings: string[];
    changes: number;
    /** The server's structure now, and the one the change set describes: the tree's context (display only, never what is applied). */
    current: TreeStructure | null;
    desired: TreeStructure | null;
    /** The raw dry-run plan, kept so a left-out group can be taken out of the diff that is shown. */
    rawPlan: Plan | null;
    /** The group each `dangerous` entry belongs to (same order), or null when the payload did not say (then it is always required). */
    dangerousGroups: Array<BatchGroup | null>;
    /** The things in this change set a person can leave out, in a fixed order. Empty when there is nothing to choose (one group, or a new server). */
    groups: ReviewGroup[];
    headline: string;
    summaryLine: string;
    replanned: boolean;
    expiresAt: number;
    /** Where the AI's own version is less protective than Cipherline recommends, per security group (recommended.ts). */
    belowRecommended: Partial<Record<AssistGroup, string[]>>;
    /** The groups that use Cipherline's recommended settings in THIS plan. */
    assist: AssistGroup[];
}

const rec = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : {});
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const strs = (v: unknown, max = 100): string[] => arr(v).filter((x): x is string => typeof x === 'string').slice(0, max);
const str = (v: unknown, max = 300): string | null => (typeof v === 'string' ? v.slice(0, max) : null);

export function viewOf(r: McpReview): ChangeReviewView {
    const p = rec(r.payload);
    const plan = p.plan && typeof p.plan === 'object' && Array.isArray((p.plan as Plan).ops) ? (p.plan as Plan) : null;
    const title = str(p.title, 160) ?? t('Changes proposed by an AI assistant');
    const model = plan ? reviewModel(plan, title) : null;
    const s = p.summary && typeof p.summary === 'object' && !Array.isArray(p.summary) ? rec(p.summary) : null;
    const summary: ReviewSummaryView | null = s ? {
        chips: strs(s.chips, 12),
        protection: str(rec(s.protection).label, 80) ?? '',
        channels: arr(s.groups).flatMap((g) => arr(rec(g).channels).map((c) => `${rec(c).kind === 'huddle' ? 'Call channel ' : '#'}${str(rec(c).name, 100) ?? ''}`)).slice(0, 80),
        roles: arr(s.roles).map((x) => str(rec(x).name, 100) ?? '').filter(Boolean).slice(0, 40),
        filters: arr(s.filters).map((x) => str(rec(x).label, 100) ?? '').filter(Boolean).slice(0, 20),
        steps: arr(s.steps).map((x) => str(rec(x).label, 160) ?? '').filter(Boolean).slice(0, 20),
    } : null;
    const filters: ReviewFilterRow[] = arr(p.filters).flatMap((f) => {
        const o = rec(f);
        const text = str(o.text, 300);
        const kind: ReviewFilterRow['kind'] | null = o.kind === 'add' || o.kind === 'change' || o.kind === 'remove' ? o.kind : null;
        return text && kind ? [{ text, kind, red: o.red === true }] : [];
    }).slice(0, 50);
    const direct: ReviewDirectRow[] = arr(p.direct).flatMap((x) => {
        const o = rec(x);
        const key = str(o.key, 120);
        const text = str(o.text, 400);
        const kind: ReviewDirectRow['kind'] | null = o.kind === 'edit' || o.kind === 'delete' || o.kind === 'member' ? o.kind : null;
        const target = readTarget(o.target);
        return key && text && kind ? [{ key, kind, text, lines: strs(o.lines, 12).map((l) => l.slice(0, 300)), red: o.red === true || kind !== 'edit', ...(target ? { target } : {}) }] : [];
    }).slice(0, 300);
    const w = p.words && typeof p.words === 'object' && !Array.isArray(p.words) ? rec(p.words) : null;
    const lk = p.lockdown && typeof p.lockdown === 'object' && !Array.isArray(p.lockdown) ? rec(p.lockdown) : null;
    const changes = typeof p.changes === 'number' && Number.isFinite(p.changes) ? Math.max(0, Math.floor(p.changes)) : (model ? model.adds.length + model.changes.length : 0);
    const serverName = str(p.server_name, 100);
    const newServerName = str(p.new_server_name, 100);
    const where = newServerName ? `a new server called ${newServerName}` : serverName ?? 'your server';
    return {
        id: r.change_set_id, fingerprint: r.fingerprint, client: r.client, code: r.code, serverName, newServerName, title, note: r.note,
        canApply: p.can_apply === true, problems: strs(p.problems, 40), plan: model, summary, filters,
        words: w ? { added: strs(w.added, 1000), removed: strs(w.removed, 1000), totalAfter: typeof w.total_after === 'number' ? w.total_after : 0, mode: w.mode === 'replace' ? 'replace' : 'add' } : null,
        lockdown: lk && (lk.action === 'start' || lk.action === 'end') ? { action: lk.action, text: str(lk.text, 80) ?? '' } : null, direct,
        dangerous: strs(p.dangerous, 30), warnings: strs(p.warnings, 20), changes, rawPlan: plan,
        current: readStructure(p.current_structure), desired: readStructure(p.desired_structure),
        dangerousGroups: dangerousGroupsOf(p),
        groups: groupsOf(p, plan, filters, lk, r.new_server, direct.length),
        headline: t('{changes, plural, one {{client} wants to make # change to {where}} other {{client} wants to make # changes to {where}}}', { client: r.client, where, changes }),
        summaryLine: model ? reviewSummary(model) : '',
        replanned: r.replanned, expiresAt: r.expires_at,
        belowRecommended: belowOf(p.below_recommended), assist: ASSIST_GROUPS.filter((g) => arr(p.assist).includes(g)),
    };
}

function belowOf(v: unknown): Partial<Record<AssistGroup, string[]>> {
    const out: Partial<Record<AssistGroup, string[]>> = {};
    for (const [k, x] of Object.entries(rec(v))) if (isAssistGroup(k)) { const l = strs(x, 12).map((s) => s.slice(0, 200)); if (l.length) out[k] = l; }
    return out;
}

// ── "Use Cipherline's recommended settings instead of the AI's" ─────────────────────────────────────────────────────

export const ASSIST_LABEL: Record<AssistGroup, () => string> = { safety: () => t('Protection'), moderation: () => t('Moderation'), filters: () => t('Message filters') };

/** The security groups this review can switch to Cipherline's recommended settings: the AI set them lower, and they are not left out. */
export function assistGroupsOf(v: Pick<ChangeReviewView, 'belowRecommended'>, left: ReadonlySet<ReviewGroupId>): AssistGroup[] {
    return ASSIST_GROUPS.filter((g) => (v.belowRecommended[g]?.length ?? 0) > 0 && !left.has(g));
}
/** The groups that would be applied with the AI's LOWER settings: recommended is possible but not chosen. */
export const lowerGroups = (v: Pick<ChangeReviewView, 'belowRecommended' | 'assist'>, left: ReadonlySet<ReviewGroupId>): AssistGroup[] =>
    assistGroupsOf(v, left).filter((g) => !v.assist.includes(g));

/** The channels and categories a review deletes (edits / deletes rows that are applied), for the "messages will be deleted" confirmation. */
export function deletedContainers(v: Pick<ChangeReviewView, 'direct'>, left: ReadonlySet<ReviewGroupId>): { channels: Array<{ id: string; name: string }>; categories: Array<{ id: string; name: string; channels: number }> } {
    const out = { channels: [] as Array<{ id: string; name: string }>, categories: [] as Array<{ id: string; name: string; channels: number }> };
    if (left.has('direct')) return out;
    for (const r of v.direct) {
        const tg = r.target;
        if (r.kind !== 'delete' || !tg?.id) continue;
        if (tg.kind === 'channel') out.channels.push({ id: tg.id, name: tg.name });
        else if (tg.kind === 'category') out.categories.push({ id: tg.id, name: tg.name, channels: tg.withContents?.channels ?? 0 });
    }
    return out;
}

export interface ApplyGate {
    visibleForMs: number; focused: boolean;
    /** How many of the REQUIRED red items are ticked (red items of a left-out group are not required, see `requiredReds`). */
    ticked: number; busy: boolean;
    /** How many red items must be ticked. Defaults to every red item of the review. */
    required?: number;
}

/** Why Apply is disabled right now (shown as the footer hint), or null when it may be pressed. */
export function applyBlockedReason(v: ChangeReviewView, g: ApplyGate): string | null {
    if (g.busy) return t('Working…');
    if (!v.canApply) return t('This can’t be applied as it is.');
    if (g.visibleForMs < APPLY_DELAY_MS) return t('Take a moment to read it.');
    if (!g.focused) return t('Click this window to continue.');
    const need = g.required ?? v.dangerous.length;
    if (g.ticked < need) return t('{count, plural, one {# change needs your OK: tick it, or tick “Approve all changes”.} other {# changes need your OK: tick them, or tick “Approve all changes”.}}', { count: need - g.ticked });
    return null;
}

/** An approval click only counts when the browser says a person made it (not a script), by mouse or by keyboard. */
export const isTrustedClick = (e: { isTrusted?: boolean }): boolean => e.isTrusted === true;

// ── "Leave this out": apply some groups of a change set, not all of them ─────────────────────────────────────────────

/**
 * A group is one of the six blueprint parts the apply API takes in `parts` (structure, safety, rules, moderation, welcome, automations), or one of the two
 * device-side steps that are not parts (the message filters and the lockdown). Leaving a group out means it is not sent: the apply request carries `parts`
 * without it, no filters patch and no lockdown (utils/mcpAssistant/batchOps.ts `batch.apply`). At least one group must stay.
 */
export type ReviewGroupId = BatchGroup;
export interface ReviewGroup { id: ReviewGroupId; label: string; hint: string; changes: number; red: number }

const DEVICE_COPY: Record<'filters' | 'lockdown', { label: string; hint: string }> = {
    filters: { get label() { return t('Message filters and blocked words'); }, get hint() { return t('Filters every member’s app checks, and any words the assistant added. This device signs them.'); } },
    lockdown: { get label() { return t('Lockdown'); }, get hint() { return t('Starts or ends a lockdown right after everything else.'); } },
};
const EXTRA_COPY: Record<'direct', { label: string; hint: string }> = {
    direct: { get label() { return t('Edits, deletes and member actions'); }, get hint() { return t('Renames and edits, anything deleted, and anything done to a member. Each delete and each member action needs your OK. Done after the channels and roles are added.'); } },
};
const copyOf = (id: ReviewGroupId): { label: string; hint: string } => (id === 'filters' || id === 'lockdown' ? DEVICE_COPY[id] : id === 'direct' ? EXTRA_COPY.direct : PART_COPY[id]);

/** Which group a planned change belongs to (null: it belongs to none, so it is always shown and cannot be left out). */
export function opGroup(o: Op): ReviewGroupId | null {
    switch (o.op) {
        case 'create_role': case 'update_role': case 'set_everyone_permissions': case 'create_category': case 'create_channel': case 'create_divider': case 'update_channel': case 'set_overrides': return 'structure';
        case 'set_safety': return 'safety';
        case 'set_moderation': case 'set_logs': return 'moderation';
        case 'publish_rules': return 'rules';
        case 'create_automation': case 'create_role_menu': case 'set_sticky_roles': case 'set_activity': return 'automations';
        case 'set_welcome': case 'set_onboarding': case 'post_info_card': return 'welcome';
        case 'conflict': return o.kind === 'welcome' ? 'welcome' : o.kind === 'moderation' ? 'moderation' : 'structure';
        case 'blocked': return null;
    }
}

/** A conflict or a blocked row is not a change (an assistant's batch keeps yours, and a blocked row stops the apply), so it never counts. */
const countsAsChange = (o: Op): boolean => o.op !== 'conflict' && o.op !== 'blocked';

function dangerousGroupsOf(p: Record<string, unknown>): Array<BatchGroup | null> {
    const n = strs(p.dangerous, 30).length;
    const raw = arr(p.dangerous_groups);
    return Array.from({ length: n }, (_, i) => (raw.length === n && isBatchGroup(raw[i]) ? raw[i] as BatchGroup : null));
}

function groupsOf(p: Record<string, unknown>, plan: Plan | null, filters: ReviewFilterRow[], lockdown: Record<string, unknown> | null, newServer: boolean, directCount = 0): ReviewGroup[] {
    if (newServer) return []; // a new server is created from a template as ONE thing
    const counts = new Map<ReviewGroupId, number>();
    for (const o of plan?.ops ?? []) { const g = opGroup(o); if (g && countsAsChange(o)) counts.set(g, (counts.get(g) ?? 0) + 1); }
    const words = p.words && typeof p.words === 'object' ? rec(p.words) : null;
    const wordCount = words ? arr(words.added).length + arr(words.removed).length : 0;
    if (filters.length > 0 || wordCount > 0) counts.set('filters', Math.max(filters.length, 1));
    if (lockdown && (lockdown.action === 'start' || lockdown.action === 'end')) counts.set('lockdown', 1);
    if (directCount > 0) counts.set('direct', directCount);
    const red = new Map<ReviewGroupId, number>();
    for (const g of dangerousGroupsOf(p)) if (g) red.set(g, (red.get(g) ?? 0) + 1);
    const groups = BATCH_GROUPS.filter((g) => (counts.get(g) ?? 0) > 0).map((id): ReviewGroup => ({ id, ...copyOf(id), changes: counts.get(id) ?? 0, red: red.get(id) ?? 0 }));
    return groups.length >= 2 ? groups : [];
}

/** Flip one group. Refuses to leave out the LAST remaining group (there must be something to apply) and ignores a group the review does not have. */
export function toggleLeftOut(left: ReadonlySet<ReviewGroupId>, id: ReviewGroupId, groups: readonly ReviewGroup[]): Set<ReviewGroupId> {
    const next = new Set(left);
    if (!groups.some((g) => g.id === id)) return next;
    if (next.has(id)) { next.delete(id); return next; }
    const remaining = groups.filter((g) => !next.has(g.id) && g.id !== id).length;
    if (remaining < 1) return next;
    next.add(id);
    return next;
}
/** Only groups this review actually has, so a stale choice (a re-plan removed a group) never leaks into the apply; never all of them. */
export const effectiveLeftOut = (left: ReadonlySet<ReviewGroupId>, groups: readonly ReviewGroup[]): Set<ReviewGroupId> => {
    const have = new Set(groups.map((g) => g.id));
    const out = new Set([...left].filter((g) => have.has(g)));
    return out.size >= groups.length ? new Set() : out;
};
/** The ids sent with the approval, in the fixed group order. Empty when nothing is left out. */
export const leaveOutIds = (left: ReadonlySet<ReviewGroupId>, groups: readonly ReviewGroup[]): ReviewGroupId[] => groups.filter((g) => left.has(g.id)).map((g) => g.id);

export interface ApplyCount { applied: number; total: number; changes: number; leftOut: number }
/** "Apply N of M groups", and how many changes are left after the groups that were left out. */
export function applyCount(v: Pick<ChangeReviewView, 'groups' | 'changes'>, left: ReadonlySet<ReviewGroupId>): ApplyCount {
    const out = v.groups.filter((g) => left.has(g.id));
    const dropped = out.reduce((n, g) => n + g.changes, 0);
    return { applied: v.groups.length - out.length, total: v.groups.length, changes: Math.max(0, v.changes - dropped), leftOut: out.length };
}
/** Indices (into `dangerous`) of the red items still required: those of a left-out group are not applied, so they need no tick. */
export function requiredReds(v: Pick<ChangeReviewView, 'dangerous' | 'dangerousGroups'>, left: ReadonlySet<ReviewGroupId>): number[] {
    return v.dangerous.map((_, i) => i).filter((i) => { const g = v.dangerousGroups[i]; return !g || !left.has(g); });
}
export const tickedRequired = (required: readonly number[], ticks: ReadonlySet<number>): number => required.filter((i) => ticks.has(i)).length;

/** The plan as it will be applied: a left-out group's changes are not shown, so the list on screen is exactly what happens. */
export function planModelFor(v: Pick<ChangeReviewView, 'rawPlan' | 'title'>, left: ReadonlySet<ReviewGroupId>): ReviewModel | null {
    if (!v.rawPlan) return null;
    if (left.size === 0) return reviewModel(v.rawPlan, v.title);
    return reviewModel({ ...v.rawPlan, ops: v.rawPlan.ops.filter((o) => { const g = opGroup(o); return !g || !left.has(g); }) }, v.title);
}

export function headlineFor(v: Pick<ChangeReviewView, 'client' | 'serverName' | 'newServerName' | 'groups' | 'changes'>, left: ReadonlySet<ReviewGroupId>): string {
    const where = v.newServerName ? `a new server called ${v.newServerName}` : v.serverName ?? 'your server';
    const n = applyCount(v, left).changes;
    return `${v.client} wants to make ${n} change${n === 1 ? '' : 's'} to ${where}`;
}

/** The Apply button's label: "Apply" for the whole set, "Apply 2 of 3 groups" when something is left out. */
export function applyLabel(v: Pick<ChangeReviewView, 'groups' | 'changes'>, left: ReadonlySet<ReviewGroupId>): string {
    const c = applyCount(v, left);
    return c.leftOut === 0 ? t('Apply') : t('Apply {applied} of {total} groups', { applied: c.applied, total: c.total });
}

/** Plain warnings about a choice. Groups can refer to each other (a welcome card posts in a channel the structure group adds); the apply checks it and applies nothing if it does not hold. */
export function leaveOutNotes(left: ReadonlySet<ReviewGroupId>, groups: readonly ReviewGroup[]): string[] {
    const notes: string[] = [];
    const kept = groups.filter((g) => !left.has(g.id)).map((g) => g.id);
    if (left.has('structure') && kept.includes('direct')) {
        notes.push(t('Some edits may point at channels or roles that “Channels and roles” would have added. Any that cannot be found are reported as not done.'));
    }
    if (left.has('structure') && kept.some((g) => g === 'welcome' || g === 'automations' || g === 'rules' || g === 'moderation')) {
        notes.push(t('The groups you keep may use channels or roles that “Channels and roles” would have added. If they do, Cipherline will say so and apply nothing.'));
    }
    return notes;
}

/**
 * The server tree for what will actually be applied: a left-out group's changes are not in it. `keptYours` are decisions answered "Keep yours".
 */
export function treeFor(v: Pick<ChangeReviewView, 'rawPlan' | 'title' | 'current' | 'desired' | 'direct' | 'filters' | 'words' | 'lockdown'>, left: ReadonlySet<ReviewGroupId>, keptYours?: ReadonlySet<string>, live?: LiveLayout | null): ChangeTree {
    const plan = v.rawPlan ? (left.size ? { ...v.rawPlan, ops: v.rawPlan.ops.filter((o) => { const g = opGroup(o); return !g || !left.has(g); }) } : v.rawPlan) : null;
    const model = plan ? reviewModel(plan, v.title) : null;
    return buildChangeTree({
        plan, current: withLiveLayout(v.current, live), desired: v.desired,
        direct: left.has('direct') ? [] : v.direct,
        extras: left.has('filters') ? { lockdown: left.has('lockdown') ? null : v.lockdown } : {
            filters: v.filters, words: v.words ? { added: v.words.added.length, removed: v.words.removed.length, mode: v.words.mode } : null, lockdown: left.has('lockdown') ? null : v.lockdown,
        },
        weaker: model?.red.map((r) => r.text) ?? [],
        keptYours,
    });
}
