/**
 * Automations v2 in the builder (owner, 2026-12-03: "multiple triggers and actions, if and then statements or and and statements"): the tree
 * edits, the limits and "which triggers can reach this point", over the shared v2 document (`AutomationDocV2`). Paths are the shared
 * validator's own (`triggers[1]`, `when.all[0].not`, `steps[2].then[0]`), so a problem the validator reports lands on the block that drew it.
 * Words live in automationBuilderModel.ts; this file has none but the limit reasons. Pure (no React, no I/O): automationTree.test.ts.
 */
import {
    AUTOMATION_V2_LIMITS, SERVER_TRIGGER_KINDS, asV2, conditionLeaves, flattenActions, isAppTriggerKind, isIfStep, narrowTriggers, triggerHasMember,
    type AnyAutomationDoc, type AutomationAction, type AutomationCategory, type AutomationConditionLeaf, type AutomationDocV2, type AutomationIfStep,
    type AutomationStep, type AutomationTrigger, type ConditionNode, type ServerTriggerKind,
} from '@cipherline/shared';
import * as i18n from '../../../i18n';

// ── Paths ───────────────────────────────────────────────────────────────────────────────────────────

export type Seg = string | number;
/** "steps[1].then[0]" -> ['steps', 1, 'then', 0]. */
export function parsePath(path: string): Seg[] {
    const out: Seg[] = [];
    for (const m of path.matchAll(/([^.[\]]+)|\[(\d+)\]/g)) out.push(m[2] !== undefined ? Number(m[2]) : m[1]);
    return out;
}
export const joinPath = (segs: readonly Seg[]): string => segs.reduce<string>((acc, s) => (typeof s === 'number' ? `${acc}[${s}]` : acc ? `${acc}.${s}` : s), '');

export function getAt(root: unknown, path: string): unknown {
    let cur: unknown = root;
    for (const s of parsePath(path)) {
        if (cur === null || typeof cur !== 'object') return undefined;
        cur = (cur as Record<string | number, unknown>)[s];
    }
    return cur;
}

/** A copy of `root` with `fn` applied at `path` (every container on the way is copied, nothing else). */
export function updateAt<T>(root: T, path: string, fn: (v: unknown) => unknown): T {
    const segs = parsePath(path);
    const go = (node: unknown, i: number): unknown => {
        if (i === segs.length) return fn(node);
        const s = segs[i];
        if (Array.isArray(node)) { const next = [...node]; next[s as number] = go(node[s as number], i + 1); return next; }
        const obj = (node && typeof node === 'object' ? node : {}) as Record<string, unknown>;
        return { ...obj, [s]: go(obj[s as string], i + 1) };
    };
    return go(root, 0) as T;
}
export const setAt = <T>(root: T, path: string, value: unknown): T => updateAt(root, path, () => value);

/** "steps[1].then[0]" -> { list: "steps[1].then", index: 0 }; null when the path does not end in an index. */
export function splitLast(path: string): { list: string; index: number } | null {
    const m = /^(.*)\[(\d+)\]$/.exec(path);
    return m ? { list: m[1], index: Number(m[2]) } : null;
}
/** Remove the element (or key) at `path`. */
export function removeAt<T>(root: T, path: string): T {
    const last = splitLast(path);
    if (last) return updateAt(root, last.list, v => (Array.isArray(v) ? v.filter((_, j) => j !== last.index) : v));
    const segs = parsePath(path);
    const key = segs.pop();
    return updateAt(root, joinPath(segs), v => { const o = { ...(v as Record<string, unknown>) }; delete o[key as string]; return o; });
}
export function insertAt<T>(root: T, listPath: string, index: number, value: unknown): T {
    return updateAt(root, listPath, v => { const a = Array.isArray(v) ? [...v] : []; a.splice(index, 0, value); return a; });
}

// ── Condition nodes ─────────────────────────────────────────────────────────────────────────────────

export type NodeKind = 'all' | 'any' | 'not' | 'leaf' | 'bad';
/** The same reading the shared validator uses: a group has exactly one of all / any / not; a leaf has a type. */
export function nodeKindOf(n: unknown): NodeKind {
    if (!n || typeof n !== 'object' || Array.isArray(n)) return 'bad';
    const o = n as Record<string, unknown>;
    const keys = Object.keys(o);
    if (keys.length === 1 && (keys[0] === 'all' || keys[0] === 'any' || keys[0] === 'not')) return keys[0];
    if (typeof o.type === 'string' && !('all' in o) && !('any' in o) && !('not' in o)) return 'leaf';
    return 'bad';
}
export const isGroupNode = (n: unknown): n is { all: ConditionNode[] } | { any: ConditionNode[] } => { const k = nodeKindOf(n); return (k === 'all' || k === 'any') && Array.isArray((n as Record<string, unknown>)[k]); };
export const isNegatedLeaf = (n: unknown): n is { not: AutomationConditionLeaf } => nodeKindOf(n) === 'not' && nodeKindOf((n as { not: unknown }).not) === 'leaf';
export const groupModeOf = (n: unknown): 'all' | 'any' => (nodeKindOf(n) === 'any' ? 'any' : 'all');
export const groupKids = (n: unknown): ConditionNode[] => { const k = nodeKindOf(n); return (k === 'all' || k === 'any') && Array.isArray((n as Record<string, unknown>)[k]) ? (n as Record<string, ConditionNode[]>)[k] : []; };
/** How many group levels a node uses (a leaf 0, `{all:[leaf]}` 1). The validator allows 3. */
export function groupHeight(n: unknown): number {
    const k = nodeKindOf(n);
    if (k === 'not') return 1 + groupHeight((n as { not: unknown }).not);
    if (k === 'all' || k === 'any') return 1 + Math.max(0, ...groupKids(n).map(groupHeight));
    return 0;
}

/** The builder always draws a condition as a group (All of these / Any of these). A single condition becomes a group of one, when that stays in the depth limit. */
export function asGroupNode(n: ConditionNode): ConditionNode {
    if (isGroupNode(n)) return n;
    return groupHeight(n) + 1 <= AUTOMATION_V2_LIMITS.groupDepth ? { all: [n] } : n;
}

/** Any stored document (v1 or v2) as the builder edits it: v2, a private copy, every condition a group. Open AND compare against this. */
export function builderDoc(doc: AnyAutomationDoc): AutomationDocV2 {
    const d = JSON.parse(JSON.stringify(asV2(doc))) as AutomationDocV2;
    if (d.when !== undefined) d.when = asGroupNode(d.when);
    const fix = (steps: AutomationStep[]): AutomationStep[] => steps.map(s => (isIfStep(s) ? { ...s, if: asGroupNode(s.if), then: fix(s.then), ...(s.else ? { else: fix(s.else) } : {}) } : s));
    d.steps = fix(Array.isArray(d.steps) ? d.steps : []);
    return d;
}

// ── Triggers ────────────────────────────────────────────────────────────────────────────────────────

export type Gate = { ok: true } | { ok: false; reason: string };
const OK: Gate = { ok: true };
const no = (reason: string): Gate => ({ ok: false, reason });

export const LIMIT_WORDS = {
    get triggers() { return i18n.t('Up to {triggers} triggers.', { triggers: AUTOMATION_V2_LIMITS.triggers }); },
    get conditions() { return i18n.t('Up to {conditionLeaves} conditions in one automation, counting the ones inside Ifs.', { conditionLeaves: AUTOMATION_V2_LIMITS.conditionLeaves }); },
    get actions() { return i18n.t('Up to {actions} actions in one automation, counting every path.', { actions: AUTOMATION_V2_LIMITS.actions }); },
    get list() { return i18n.t('Up to {stepsPerList} steps in one list.', { stepsPerList: AUTOMATION_V2_LIMITS.stepsPerList }); },
    get ifs() { return i18n.t('Up to {ifs} Ifs in one automation.', { ifs: AUTOMATION_V2_LIMITS.ifs }); },
    get branchDepth() { return i18n.t('An If can sit inside one other If, not deeper.'); },
    get ifNeedsCondition() { return i18n.t('An If needs a condition, and this automation already checks {conditionLeaves}.', { conditionLeaves: AUTOMATION_V2_LIMITS.conditionLeaves }); },
    get oneSchedule() { return i18n.t('Only one schedule per automation. Put the times in one schedule.'); },
    get already() { return i18n.t('Already in the list.'); },
} as const;

const isKind = (k: unknown): k is ServerTriggerKind => (SERVER_TRIGGER_KINDS as readonly unknown[]).includes(k);
/** The automation's trigger kinds, each once, in order. */
export const distinctKinds = (doc: AutomationDocV2): ServerTriggerKind[] => [...new Set(doc.triggers.map(t => t.kind).filter(isKind))];
/** Kinds that have nothing to set: a second one is always a duplicate. */
const PLAIN_KINDS: ReadonlySet<string> = new Set(['member_joined', 'member_verified', 'rules_accepted']);

export const canAddTrigger = (doc: AutomationDocV2): Gate => (doc.triggers.length >= AUTOMATION_V2_LIMITS.triggers ? no(LIMIT_WORDS.triggers) : OK);
/** Why a kind cannot be picked for trigger `index` (-1 = a new one), or null when it can. */
export function triggerKindBlocked(doc: AutomationDocV2, kind: string, index: number): string | null {
    const others = doc.triggers.filter((_, i) => i !== index);
    if (kind === 'schedule' && others.some(t => t.kind === 'schedule')) return LIMIT_WORDS.oneSchedule;
    if (PLAIN_KINDS.has(kind) && others.some(t => t.kind === kind)) return LIMIT_WORDS.already;
    return null;
}

const SCHEDULE_CATS: readonly string[] = ['schedule', 'notify', 'protect', 'roles', 'welcome'];
const ACTIVITY_CATS: readonly string[] = ['activity', 'roles'];
/** The gallery group a trigger belongs in by default (the same rule as the v1 builder's `categoryFor`). */
export const categoryForKind = (kind: string): AutomationCategory => (
    kind === 'schedule' ? 'schedule' : kind === 'activity_threshold' ? 'activity' : kind === 'role_added' || kind === 'role_removed' || kind === 'voice_joined' || kind === 'call_started' ? 'roles'
        : kind === 'warn_count_reached' ? 'protect' : kind === 'report_filed' ? 'notify' : 'welcome');
/**
 * Keep the group sensible after the triggers change: it follows the first trigger when it was following it, and it moves when the server would
 * refuse it (a schedule fits Schedule / Notify / Protect / Roles / Welcome, activity fits Activity / Roles; both together fit Roles).
 */
export function followCategory(before: AutomationDocV2, after: AutomationDocV2): AutomationDocV2 {
    const kinds = new Set(after.triggers.map(t => t.kind));
    const fits = (c: string) => (!kinds.has('schedule') || SCHEDULE_CATS.includes(c)) && (!kinds.has('activity_threshold') || ACTIVITY_CATS.includes(c));
    let c: AutomationCategory = after.category;
    const first = after.triggers[0]?.kind ?? 'member_joined';
    if (before.triggers[0] && c === categoryForKind(before.triggers[0].kind)) c = categoryForKind(first);
    if (!fits(c)) c = fits(categoryForKind(first)) ? categoryForKind(first) : fits('roles') ? 'roles' : c;
    return c === after.category ? after : { ...after, category: c };
}
export function addTrigger(doc: AutomationDocV2, t: AutomationTrigger): AutomationDocV2 {
    return followCategory(doc, { ...doc, triggers: [...doc.triggers, t] });
}
export function replaceTrigger(doc: AutomationDocV2, index: number, t: AutomationTrigger): AutomationDocV2 {
    return followCategory(doc, { ...doc, triggers: doc.triggers.map((x, i) => (i === index ? t : x)) });
}
/** The last trigger cannot be removed (an automation needs something that starts it). */
export function removeTrigger(doc: AutomationDocV2, index: number): AutomationDocV2 {
    if (doc.triggers.length <= 1) return doc;
    return followCategory(doc, { ...doc, triggers: doc.triggers.filter((_, i) => i !== index) });
}

// ── Counting and limits ─────────────────────────────────────────────────────────────────────────────

export interface Counts { triggers: number; leaves: number; ifs: number; actions: number }
export function countsOf(doc: AutomationDocV2): Counts {
    let ifs = 0;
    const walk = (list: AutomationStep[]) => list.forEach(s => { if (isIfStep(s)) { ifs++; walk(s.then ?? []); if (s.else) walk(s.else); } });
    walk(doc.steps);
    return { triggers: doc.triggers.length, leaves: conditionLeaves(doc).length, ifs, actions: flattenActions(doc).length };
}
/** How many Ifs a step list sits inside: "steps" 0, "steps[1].then" 1, "steps[1].then[0].else" 2. */
export const branchDepthOf = (listPath: string): number => (listPath.match(/\.(then|else)\b/g) ?? []).length;
const listOf = (doc: AutomationDocV2, listPath: string): unknown[] => { const v = getAt(doc, listPath); return Array.isArray(v) ? v : []; };

export const canAddCondition = (doc: AutomationDocV2): Gate => (countsOf(doc).leaves >= AUTOMATION_V2_LIMITS.conditionLeaves ? no(LIMIT_WORDS.conditions) : OK);
/** Sub-groups go one level down from the top of a condition ("when" or an If's "if"), so a negated condition inside one stays in the depth limit. */
export const groupAllowsSubgroup = (groupPath: string): boolean => groupPath === 'when' || /\.if$/.test(groupPath);
export function canAddAction(doc: AutomationDocV2, listPath: string): Gate {
    if (countsOf(doc).actions >= AUTOMATION_V2_LIMITS.actions) return no(LIMIT_WORDS.actions);
    if (listOf(doc, listPath).length >= AUTOMATION_V2_LIMITS.stepsPerList) return no(LIMIT_WORDS.list);
    return OK;
}
export function canAddIf(doc: AutomationDocV2, listPath: string): Gate {
    const c = countsOf(doc);
    if (branchDepthOf(listPath) >= AUTOMATION_V2_LIMITS.branchDepth) return no(LIMIT_WORDS.branchDepth);
    if (c.ifs >= AUTOMATION_V2_LIMITS.ifs) return no(LIMIT_WORDS.ifs);
    if (listOf(doc, listPath).length >= AUTOMATION_V2_LIMITS.stepsPerList) return no(LIMIT_WORDS.list);
    if (c.leaves >= AUTOMATION_V2_LIMITS.conditionLeaves) return no(LIMIT_WORDS.ifNeedsCondition);
    return OK;
}

// ── Which triggers can reach a point ────────────────────────────────────────────────────────────────

export type KindSet = ReadonlySet<ServerTriggerKind>;
/**
 * For every condition node, group "next slot", step and step list: which of the automation's triggers can still be the one that fired there.
 * Exactly the validator's reading (`narrowTriggers`, children of a group seen left to right), so a picker marks what the validator would refuse.
 */
export function liveMap(doc: AutomationDocV2): Map<string, KindSet> {
    const out = new Map<string, KindSet>();
    const docKinds: KindSet = new Set(distinctKinds(doc));
    const node = (n: unknown, p: string, live: KindSet): void => {
        out.set(p, live);
        const k = nodeKindOf(n);
        if (k === 'not') { node((n as { not: unknown }).not, `${p}.not`, live); return; }
        if (k !== 'all' && k !== 'any') return;
        let cur: KindSet = live;
        const kids = groupKids(n);
        kids.forEach((c, i) => {
            node(c, `${p}.${k}[${i}]`, cur);
            const r = narrowTriggers(c, cur);
            cur = k === 'all' ? r.t : r.f;
        });
        out.set(`${p}.${k}[${kids.length}]`, cur);
    };
    out.set('when', docKinds);
    if (doc.when !== undefined) node(doc.when, 'when', docKinds);
    const gateLive: KindSet = doc.when !== undefined ? narrowTriggers(doc.when, docKinds).t : docKinds;
    const steps = (list: unknown, p: string, live: KindSet): void => {
        out.set(p, live);
        if (!Array.isArray(list)) return;
        list.forEach((s: AutomationStep, i) => {
            const sp = `${p}[${i}]`;
            out.set(sp, live);
            if (!isIfStep(s)) return;
            node(s.if, `${sp}.if`, live);
            const r = narrowTriggers(s.if, live);
            steps(s.then, `${sp}.then`, r.t);
            if (s.else !== undefined) steps(s.else, `${sp}.else`, r.f);
            else out.set(`${sp}.else`, r.f);
        });
    };
    steps(doc.steps, 'steps', gateLive);
    return out;
}

/** What a set of live triggers allows: member steps need every one to carry a member, a channel condition needs voice or call, a voice-linked role needs "joins voice". */
export interface LiveInfo { live: KindSet; allMember: boolean; someMember: boolean; allVoiceCall: boolean; someVoiceCall: boolean; allVoiceJoined: boolean; someVoiceJoined: boolean; allApp: boolean; someApp: boolean }
export function liveInfo(live: KindSet): LiveInfo {
    const ks = [...live];
    const vc = (k: string) => k === 'voice_joined' || k === 'call_started';
    return {
        live, allMember: ks.length > 0 && ks.every(triggerHasMember), someMember: ks.some(triggerHasMember),
        allVoiceCall: ks.length > 0 && ks.every(vc), someVoiceCall: ks.some(vc),
        allVoiceJoined: ks.length > 0 && ks.every(k => k === 'voice_joined'), someVoiceJoined: ks.some(k => k === 'voice_joined'),
        allApp: ks.length > 0 && ks.every(isAppTriggerKind), someApp: ks.some(isAppTriggerKind),
    };
}

// ── Condition edits ─────────────────────────────────────────────────────────────────────────────────

/**
 * Add a condition at the end of the group at `groupPath`. The gate ("when") is created on first use. Returns the new condition's path.
 */
export function addCondition(doc: AutomationDocV2, groupPath: string, leaf: AutomationConditionLeaf): { doc: AutomationDocV2; path: string } {
    const g = getAt(doc, groupPath);
    if (groupPath === 'when' && g === undefined) return { doc: { ...doc, when: { all: [leaf] } }, path: 'when.all[0]' };
    const mode = groupModeOf(g);
    const n = groupKids(g).length;
    return { doc: updateAt(doc, `${groupPath}.${mode}`, v => [...(Array.isArray(v) ? v : []), leaf]), path: `${groupPath}.${mode}[${n}]` };
}
/** A sub-group at the end of a top-level group. It reads the other way round from its parent ("all of these, and any of those"). */
export function addGroup(doc: AutomationDocV2, groupPath: string): { doc: AutomationDocV2; path: string } {
    const g = getAt(doc, groupPath);
    const mode = groupModeOf(g);
    const sub = mode === 'all' ? { any: [] } : { all: [] };
    if (groupPath === 'when' && g === undefined) return { doc: { ...doc, when: { all: [sub] } }, path: 'when.all[0]' };
    const n = groupKids(g).length;
    return { doc: updateAt(doc, `${groupPath}.${mode}`, v => [...(Array.isArray(v) ? v : []), sub]), path: `${groupPath}.${mode}[${n}]` };
}
/**
 * Remove the condition (or sub-group) in slot `slotPath`. A sub-group left empty goes too; a gate left empty is removed (no gate = always);
 * an If's own group stays (an If needs a condition, and the check says so).
 */
export function removeCondition(doc: AutomationDocV2, slotPath: string): AutomationDocV2 {
    const last = splitLast(slotPath);
    if (!last) return doc;
    let next = removeAt(doc, slotPath);
    const groupPath = last.list.replace(/\.(all|any)$/, '');
    const g = getAt(next, groupPath);
    if (groupKids(g).length > 0) return next;
    if (groupPath === 'when') return removeAt(next, 'when');
    if (/\.(all|any)\[\d+\]$/.test(groupPath)) next = removeCondition(next, groupPath);
    return next;
}
export function setGroupMode(doc: AutomationDocV2, groupPath: string, mode: 'all' | 'any'): AutomationDocV2 {
    const g = getAt(doc, groupPath);
    if (!isGroupNode(g) || groupModeOf(g) === mode) return doc;
    return setAt(doc, groupPath, { [mode]: groupKids(g) });
}
/** "Doesn't" / "is not": wrap the condition in slot `slotPath` in a Not, or take the Not away. */
export function setNegated(doc: AutomationDocV2, slotPath: string, negated: boolean): AutomationDocV2 {
    const n = getAt(doc, slotPath);
    if (negated && nodeKindOf(n) === 'leaf') return setAt(doc, slotPath, { not: n });
    if (!negated && isNegatedLeaf(n)) return setAt(doc, slotPath, n.not);
    return doc;
}
/** The path of the condition itself in a slot (under its Not when negated). */
export const leafPathOf = (doc: AutomationDocV2, slotPath: string): string => (isNegatedLeaf(getAt(doc, slotPath)) ? `${slotPath}.not` : slotPath);

/** Put "which trigger fired is one of `kinds`" right before the condition in slot `slotPath` (in an All group it narrows what follows). */
export function checkTriggerFirst(doc: AutomationDocV2, slotPath: string, kinds: ServerTriggerKind[]): AutomationDocV2 {
    const last = splitLast(slotPath);
    if (!last || !/\.all$/.test(last.list)) return doc;
    return insertAt(doc, last.list, last.index, { type: 'trigger_is', kinds });
}

// ── Step edits ──────────────────────────────────────────────────────────────────────────────────────

export function addStep(doc: AutomationDocV2, listPath: string, step: AutomationStep): { doc: AutomationDocV2; path: string } {
    const n = listOf(doc, listPath).length;
    return { doc: updateAt(doc, listPath, v => [...(Array.isArray(v) ? v : []), step]), path: `${listPath}[${n}]` };
}
/**
 * A new If. With two or more different triggers it starts as "If it was <nothing picked yet>": the "Which trigger started it" condition with
 * no trigger ticked, so the person chooses (starting with one ticked read as a choice they never made). With one trigger the condition is
 * left for the person to pick. Its Then starts empty (the check asks for a step).
 */
export function newIfStep(doc: AutomationDocV2): AutomationIfStep {
    if (distinctKinds(doc).length >= 2) return { type: 'if', if: { all: [{ type: 'trigger_is', kinds: [] }] }, then: [] };
    return { type: 'if', if: { all: [] }, then: [] };
}
export function removeStep(doc: AutomationDocV2, stepPath: string): AutomationDocV2 { return removeAt(doc, stepPath); }
/** Move a step one place up (-1) or down (+1) in its own list. Returns its new path. */
export function moveStep(doc: AutomationDocV2, stepPath: string, dir: -1 | 1): { doc: AutomationDocV2; path: string } {
    const last = splitLast(stepPath);
    if (!last) return { doc, path: stepPath };
    const list = listOf(doc, last.list);
    const to = last.index + dir;
    if (to < 0 || to >= list.length) return { doc, path: stepPath };
    const next = [...list];
    [next[last.index], next[to]] = [next[to], next[last.index]];
    return { doc: setAt(doc, last.list, next), path: `${last.list}[${to}]` };
}
export const addOtherwise = (doc: AutomationDocV2, ifPath: string): AutomationDocV2 => updateAt(doc, ifPath, v => ({ ...(v as object), else: [] }));
export const removeOtherwise = (doc: AutomationDocV2, ifPath: string): AutomationDocV2 => removeAt(doc, `${ifPath}.else`);

/** Can the step at `stepPath` be put inside a new If (depth, If count and condition count all allow it)? */
export function canWrapInIf(doc: AutomationDocV2, stepPath: string): boolean {
    const last = splitLast(stepPath);
    if (!last) return false;
    const c = countsOf(doc);
    return branchDepthOf(last.list) < AUTOMATION_V2_LIMITS.branchDepth && c.ifs < AUTOMATION_V2_LIMITS.ifs && c.leaves < AUTOMATION_V2_LIMITS.conditionLeaves;
}
/** "Put it inside 'If it was …'": replace the step with an If on those triggers whose Then is that step. Returns the If's path. */
export function wrapInIf(doc: AutomationDocV2, stepPath: string, kinds: ServerTriggerKind[]): { doc: AutomationDocV2; path: string } {
    if (!canWrapInIf(doc, stepPath)) return { doc, path: stepPath };
    const step = getAt(doc, stepPath) as AutomationAction;
    const wrapped: AutomationIfStep = { type: 'if', if: { all: [{ type: 'trigger_is', kinds }] }, then: [step] };
    return { doc: setAt(doc, stepPath, wrapped), path: stepPath };
}

// ── Where a problem is shown ────────────────────────────────────────────────────────────────────────

/**
 * A problem path the API reported against the v1 form we sent (a simple automation goes out as v1), in the builder's v2 terms:
 * `trigger` -> `triggers[0]`, `conditions[i]` -> `when.all[i]`, `actions[i]` -> `steps[i]`. A v2 path is returned unchanged.
 */
export function v1PathToV2(path: string): string {
    return path
        .replace(/^trigger(?=$|\.)/, 'triggers[0]')
        .replace(/^conditions\[(\d+)\]/, 'when.all[$1]')
        .replace(/^conditions$/, 'when')
        .replace(/^actions(?=$|\[)/, 'steps');
}

/** Every place the builder draws problems: the name, the trigger list and each trigger, each condition group and condition, each step list and step. */
export function anchorsOf(doc: AutomationDocV2): string[] {
    const out = ['name', 'triggers', 'when', 'steps'];
    doc.triggers.forEach((_, i) => out.push(`triggers[${i}]`));
    const node = (n: unknown, p: string) => {
        out.push(p);
        const k = nodeKindOf(n);
        if (k === 'not') node((n as { not: unknown }).not, `${p}.not`);
        else if (k === 'all' || k === 'any') groupKids(n).forEach((c, i) => node(c, `${p}.${k}[${i}]`));
    };
    if (doc.when !== undefined) node(doc.when, 'when');
    const steps = (list: unknown, p: string) => {
        if (!Array.isArray(list)) return;
        out.push(p);
        list.forEach((s: AutomationStep, i) => {
            const sp = `${p}[${i}]`;
            out.push(sp);
            if (!isIfStep(s)) return;
            node(s.if, `${sp}.if`);
            steps(s.then, `${sp}.then`);
            if (s.else !== undefined) steps(s.else, `${sp}.else`);
        });
    };
    steps(doc.steps, 'steps');
    return [...new Set(out)];
}
/** Each problem goes to the deepest place that contains its path; anything else goes to "other" (shown once, at the bottom). */
export function placeProblems<P extends { path: string }>(problems: readonly P[], anchors: readonly string[]): Map<string, P[]> {
    const out = new Map<string, P[]>();
    const sorted = [...anchors].sort((a, b) => b.length - a.length);
    for (const p of problems) {
        const a = sorted.find(x => p.path === x || p.path.startsWith(`${x}.`) || p.path.startsWith(`${x}[`)) ?? 'other';
        out.set(a, [...(out.get(a) ?? []), p]);
    }
    return out;
}

/** If steps in reading order (depth first, Then before Otherwise): the builder numbers them "If 1", "If 2", ... */
export function ifPaths(doc: AutomationDocV2): string[] {
    const out: string[] = [];
    const walk = (list: AutomationStep[], p: string) => list.forEach((s, i) => {
        if (!isIfStep(s)) return;
        const sp = `${p}[${i}]`;
        out.push(sp);
        walk(s.then ?? [], `${sp}.then`);
        if (s.else) walk(s.else, `${sp}.else`);
    });
    walk(doc.steps, 'steps');
    return out;
}
