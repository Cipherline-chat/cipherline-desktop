// Server Automations, format v2: several triggers, AND / OR / NOT condition groups, and If / Otherwise steps (owner, 2026-12-03:
// "make automations more powerful ... multiple triggers and actions, if and then statements or and and statements").
//
// Same boundary as v1 (automations.ts): metadata only, the server never reads content. v2 is a SUPERSET of v1. Every v1 document has
// exactly one v2 form (`toV2`), and a v2 document that uses nothing new has exactly one v1 form (`toV1IfSimple`). The API stores simple
// documents as v1, so clients that only know v1 keep reading and editing them. Purely additive: nothing in automations.ts changed meaning.
//
// Evaluation, in one place for the runner, the simulator and the builders:
//   1. The automation fires when ANY of its triggers matches the event.
//   2. `when` (optional) gates the whole automation. Groups evaluate left to right and stop early.
//   3. `steps` run top to bottom. An `if` step picks `then` or `else` when the event happens. A delayed action inside a branch is
//      queued then and runs later without re-checking the branch.
//   4. Every action has a stable GLOBAL index (`flattenActions`: depth first, `then` before `else`). Delayed jobs store that index
//      plus the document version, exactly as v1 jobs store the action's position. For a v1 document both numbers are the same.

import {
    AUTOMATION_CATEGORIES, AUTOMATION_LIMITS, AUTOMATION_SCHEMA, SERVER_TRIGGER_KINDS, checkAction, checkCondition, checkTrigger,
    isValidTimeZone, triggerHasMember, validateAutomation,
} from './automations';
import { isAppTriggerKind } from './app-automations';
import type {
    AutomationAction, AutomationCategory, AutomationCondition, AutomationDoc, AutomationIssue, AutomationIssueSink, AutomationTrigger,
    ServerTriggerKind,
} from './automations';

export const AUTOMATION_SCHEMA_V2 = 'cipherline.automation/v2' as const;

export const AUTOMATION_V2_LIMITS = {
    /** Triggers per automation ("when any of these happens"). At most one of them may be a schedule. */
    triggers: 5,
    /** Condition leaves in the whole automation: the `when` gate plus every If. */
    conditionLeaves: 10,
    /** Nesting of All / Any / Not groups inside one condition. */
    groupDepth: 3,
    /** An If inside an If's branch is depth 2; a third level is refused. */
    branchDepth: 2,
    ifs: 5,
    /** Actions in the whole automation, every branch counted. */
    actions: 10,
    /** Steps in one list (the top level, or one branch). */
    stepsPerList: 10,
} as const;

// ------------------------------------------------------------------ the document

export type ActivityMetric = 'messages' | 'voice_hours' | 'active_days';

/** Conditions v2 adds. The v1 conditions keep their meaning. */
export type AutomationConditionV2Only =
    /** Local time of the event is in [from, to). `from` after `to` wraps midnight ("22:00" to "06:00"). Times are "HH:MM", 24 hour. */
    | { type: 'time_between'; from: string; to: string; tz: string }
    /** Local day of the event is one of these (0 = Sunday ... 6 = Saturday). */
    | { type: 'day_of_week'; days: number[]; tz: string }
    /** The event's member has at least this much activity on this server (same counters as the activity trigger). */
    | { type: 'activity_at_least'; metric: ActivityMetric; at: number }
    /** Which of the automation's triggers fired this run. Every kind listed must be one of the automation's triggers. */
    | { type: 'trigger_is'; kinds: ServerTriggerKind[] };

export type AutomationConditionLeaf = AutomationCondition | AutomationConditionV2Only;

export type ConditionNode =
    | { all: ConditionNode[] }
    | { any: ConditionNode[] }
    | { not: ConditionNode }
    | AutomationConditionLeaf;

export interface AutomationIfStep {
    type: 'if';
    if: ConditionNode;
    then: AutomationStep[];
    /** "Otherwise". Leave it out for nothing. */
    else?: AutomationStep[];
}

export type AutomationStep = AutomationAction | AutomationIfStep;

export interface AutomationDocV2 {
    schema: typeof AUTOMATION_SCHEMA_V2;
    name: string;
    category: AutomationCategory;
    enabled: boolean;
    mode: 'on' | 'test';
    /** Fires when ANY of these happens. 1 to 5, no two alike, at most one schedule. */
    triggers: AutomationTrigger[];
    /** Optional gate over the whole automation. */
    when?: ConditionNode;
    steps: AutomationStep[];
    hide_from_panel?: boolean;
}

export type AnyAutomationDoc = AutomationDoc | AutomationDocV2;
export type AutomationValidationV2 = { ok: true; doc: AutomationDocV2 } | { ok: false; errors: AutomationIssue[] };

// ------------------------------------------------------------------ small helpers

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const isInt = (v: unknown, min: number, max: number): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= min && v <= max;
const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;
const V2_ONLY_LEAVES: ReadonlySet<string> = new Set(['time_between', 'day_of_week', 'activity_at_least', 'trigger_is']);
const V1_LEAF_KEYS: Record<string, readonly string[]> = {
    has_role: ['role_id'], lacks_role: ['role_id'], account_age_min_days: ['days'], member_age_min_days: ['days'], member_age_max_days: ['days'],
    channel_is: ['channel_ids'],
};

export const isAutomationV2 = (doc: unknown): doc is AutomationDocV2 => isObj(doc) && doc.schema === AUTOMATION_SCHEMA_V2;
export const isIfStep = (s: AutomationStep): s is AutomationIfStep => (s as { type?: unknown }).type === 'if';

/** Which kind of node this is. A group object has exactly one of all / any / not and nothing else. */
function nodeKind(n: unknown): 'all' | 'any' | 'not' | 'leaf' | 'bad' {
    if (!isObj(n)) return 'bad';
    const keys = Object.keys(n);
    if (keys.length === 1 && (keys[0] === 'all' || keys[0] === 'any' || keys[0] === 'not')) return keys[0];
    if (typeof n.type === 'string' && !('all' in n) && !('any' in n) && !('not' in n)) return 'leaf';
    return 'bad';
}

/** The triggers of either version. */
export const automationTriggers = (doc: AnyAutomationDoc): AutomationTrigger[] => (isAutomationV2(doc) ? doc.triggers : [doc.trigger]);

/** The value for the `trigger_kind` column: the trigger's kind, or 'multi' when there are several (the event matcher then checks each). */
export const storedTriggerKind = (doc: AnyAutomationDoc): string => {
    const t = automationTriggers(doc);
    return t.length === 1 ? t[0].kind : 'multi';
};

// ------------------------------------------------------------------ trigger narrowing (which triggers can be live at a point)

type KindSet = ReadonlySet<ServerTriggerKind>;
const inter = (a: KindSet, b: Iterable<ServerTriggerKind>): Set<ServerTriggerKind> => { const bs = new Set(b); return new Set([...a].filter((k) => bs.has(k))); };
const minus = (a: KindSet, b: Iterable<ServerTriggerKind>): Set<ServerTriggerKind> => { const bs = new Set(b); return new Set([...a].filter((k) => !bs.has(k))); };
const union = (sets: KindSet[]): Set<ServerTriggerKind> => new Set(sets.flatMap((s) => [...s]));

/**
 * Which triggers can still be the one that fired when `node` is true (t) and when it is false (f), given that one of `live` fired. Only
 * `trigger_is` narrows. Sound for left-to-right short-circuit evaluation, which is how `evaluateCondition` runs groups. Used so that
 * "When someone joins OR every morning: If the trigger is 'someone joins', give them a role" is valid: inside that branch there is a member.
 */
export function narrowTriggers(node: unknown, live: KindSet): { t: Set<ServerTriggerKind>; f: Set<ServerTriggerKind> } {
    const k = nodeKind(node);
    const n = node as Record<string, unknown>;
    if (k === 'leaf' && n.type === 'trigger_is' && Array.isArray(n.kinds)) {
        const kinds = n.kinds.filter((x): x is ServerTriggerKind => typeof x === 'string') as ServerTriggerKind[];
        return { t: inter(live, kinds), f: minus(live, kinds) };
    }
    if (k === 'not') { const r = narrowTriggers(n.not, live); return { t: r.f, f: r.t }; }
    if ((k === 'all' || k === 'any') && Array.isArray(n[k])) {
        const kids = n[k] as unknown[];
        if (k === 'all') {
            // True: every child true, each seen with what the earlier ones left. False: some child false.
            let t = new Set(live); const fs: KindSet[] = [];
            for (const c of kids) { const r = narrowTriggers(c, t); fs.push(r.f); t = r.t; }
            return { t, f: union(fs) };
        }
        let f = new Set(live); const ts: KindSet[] = [];
        for (const c of kids) { const r = narrowTriggers(c, f); ts.push(r.t); f = r.f; }
        return { t: union(ts), f };
    }
    return { t: new Set(live), f: new Set(live) };
}

const setHasMember = (s: KindSet) => [...s].every((k) => triggerHasMember(k));
const setVoiceOrCall = (s: KindSet) => [...s].every((k) => k === 'voice_joined' || k === 'call_started');
const setVoiceJoined = (s: KindSet) => [...s].every((k) => k === 'voice_joined');
const setAppOnly = (s: KindSet) => s.size > 0 && [...s].every((k) => isAppTriggerKind(k));

// ------------------------------------------------------------------ validation

interface Counters { leaves: number; ifs: number; actions: number }

function checkLeaf(c: Record<string, unknown>, p: string, live: KindSet, docKinds: KindSet, bad: AutomationIssueSink): void {
    const ctx = { hasMember: setHasMember(live), voiceOrCallOnly: setVoiceOrCall(live) };
    const only = (keys: readonly string[]) => { for (const key of Object.keys(c)) if (key !== 'type' && !keys.includes(key)) bad(`${p}.${key}`, 'UNKNOWN_FIELD', `Unknown field "${key}" on condition ${String(c.type)}.`); };
    if (typeof c.type === 'string' && V1_LEAF_KEYS[c.type]) only(V1_LEAF_KEYS[c.type]);
    if (checkCondition(c, p, ctx, bad, false)) return;
    switch (c.type) {
        case 'time_between':
            only(['from', 'to', 'tz']);
            if (typeof c.from !== 'string' || !HHMM.test(c.from)) bad(`${p}.from`, 'TIME', 'from must be a time like 09:30.');
            if (typeof c.to !== 'string' || !HHMM.test(c.to)) bad(`${p}.to`, 'TIME', 'to must be a time like 17:00.');
            if (c.from === c.to && typeof c.from === 'string') bad(p, 'TIME_EMPTY', 'The start and end times are the same, so this window is empty.');
            if (typeof c.tz !== 'string' || !isValidTimeZone(c.tz)) bad(`${p}.tz`, 'TZ', 'tz must be a time zone like America/Chicago.');
            return;
        case 'day_of_week':
            only(['days', 'tz']);
            if (!Array.isArray(c.days) || !c.days.length || c.days.length > 7 || !c.days.every((d) => isInt(d, 0, 6)) || new Set(c.days).size !== c.days.length) {
                bad(`${p}.days`, 'DAYS_OF_WEEK', 'days must list 1 to 7 different days, 0 (Sunday) to 6 (Saturday).');
            }
            if (typeof c.tz !== 'string' || !isValidTimeZone(c.tz)) bad(`${p}.tz`, 'TZ', 'tz must be a time zone like America/Chicago.');
            return;
        case 'activity_at_least':
            only(['metric', 'at']);
            if (!ctx.hasMember) bad(p, 'NO_MEMBER', 'This trigger has no single member, so a member condition cannot apply.');
            if (c.metric !== 'messages' && c.metric !== 'voice_hours' && c.metric !== 'active_days') bad(`${p}.metric`, 'METRIC', 'metric must be messages, voice_hours or active_days.');
            if (!isInt(c.at, 1, 1_000_000)) bad(`${p}.at`, 'AT', 'at must be 1 to 1,000,000.');
            return;
        case 'trigger_is': {
            only(['kinds']);
            const kinds = c.kinds;
            if (!Array.isArray(kinds) || !kinds.length || kinds.length > AUTOMATION_V2_LIMITS.triggers || new Set(kinds).size !== kinds.length) {
                bad(`${p}.kinds`, 'TRIGGER_IS', `kinds must list 1 to ${AUTOMATION_V2_LIMITS.triggers} different triggers.`);
                return;
            }
            kinds.forEach((k, i) => {
                if (!(SERVER_TRIGGER_KINDS as readonly unknown[]).includes(k)) bad(`${p}.kinds[${i}]`, 'TRIGGER_IS', `Unknown trigger "${String(k)}".`);
                else if (!docKinds.has(k as ServerTriggerKind)) bad(`${p}.kinds[${i}]`, 'TRIGGER_IS_NOT_A_TRIGGER', 'This automation has no such trigger.');
            });
            return;
        }
        default:
            bad(p, 'CONDITION', `Unknown condition "${String(c.type)}".`);
    }
}

function checkNode(node: unknown, p: string, live: KindSet, docKinds: KindSet, depth: number, n: Counters, bad: AutomationIssueSink): void {
    const k = nodeKind(node);
    if (k === 'bad') { bad(p, 'CONDITION', 'A condition is either a group (all, any or not) or a condition with a type.'); return; }
    if (k === 'leaf') { n.leaves++; checkLeaf(node as Record<string, unknown>, p, live, docKinds, bad); return; }
    if (depth >= AUTOMATION_V2_LIMITS.groupDepth) { bad(p, 'GROUP_DEPTH', `Groups can nest at most ${AUTOMATION_V2_LIMITS.groupDepth} deep.`); return; }
    const g = node as Record<string, unknown>;
    if (k === 'not') { checkNode(g.not, `${p}.not`, live, docKinds, depth + 1, n, bad); return; }
    const kids = g[k];
    if (!Array.isArray(kids) || kids.length < 1) { bad(`${p}.${k}`, 'GROUP_EMPTY', 'A group needs at least one condition.'); return; }
    // Each child is seen with what its earlier siblings left live (short-circuit order).
    let cur = new Set(live);
    kids.forEach((c, i) => {
        checkNode(c, `${p}.${k}[${i}]`, cur, docKinds, depth + 1, n, bad);
        const r = narrowTriggers(c, cur);
        cur = k === 'all' ? r.t : r.f;
    });
}

function roleTriggerRoles(triggers: unknown[], kind: 'role_added' | 'role_removed'): Set<string> {
    const out = new Set<string>();
    for (const t of triggers) if (isObj(t) && t.kind === kind && typeof t.role_id === 'string') out.add(t.role_id.toLowerCase());
    return out;
}

function checkSteps(
    steps: unknown, p: string, live: KindSet, docKinds: KindSet, triggers: unknown[], branchDepth: number, n: Counters, bad: AutomationIssueSink,
): void {
    if (!Array.isArray(steps) || steps.length < 1 || steps.length > AUTOMATION_V2_LIMITS.stepsPerList) {
        bad(p, 'STEPS', `${p} must be a list of 1 to ${AUTOMATION_V2_LIMITS.stepsPerList} steps.`);
        return;
    }
    const addedByTrigger = roleTriggerRoles(triggers, 'role_added');
    const removedByTrigger = roleTriggerRoles(triggers, 'role_removed');
    steps.forEach((s, i) => {
        const sp = `${p}[${i}]`;
        if (isObj(s) && s.type === 'if') {
            n.ifs++;
            for (const key of Object.keys(s)) if (!['type', 'if', 'then', 'else'].includes(key)) bad(`${sp}.${key}`, 'UNKNOWN_FIELD', `Unknown field "${key}" on an If step.`);
            if (branchDepth >= AUTOMATION_V2_LIMITS.branchDepth) { bad(sp, 'BRANCH_DEPTH', `An If can sit inside at most ${AUTOMATION_V2_LIMITS.branchDepth - 1} other If.`); return; }
            // An If whose own condition is not valid yet (e.g. no trigger ticked) already has that problem; the
            // "can never run" error is only for a real contradiction in a valid condition.
            let condBad = false;
            checkNode(s.if, `${sp}.if`, live, docKinds, 0, n, (...a: Parameters<AutomationIssueSink>) => { condBad = true; bad(...a); });
            const r = narrowTriggers(s.if, live);
            if (!r.t.size && !condBad) bad(`${sp}.then`, 'UNREACHABLE', 'This branch can never run: none of the triggers can reach it.');
            checkSteps(s.then, `${sp}.then`, r.t, docKinds, triggers, branchDepth + 1, n, bad);
            if (s.else !== undefined) {
                if (!r.f.size && !condBad) bad(`${sp}.else`, 'UNREACHABLE', 'This branch can never run: none of the triggers can reach it.');
                checkSteps(s.else, `${sp}.else`, r.f, docKinds, triggers, branchDepth + 1, n, bad);
            }
            return;
        }
        n.actions++;
        checkAction(s, sp, { hasMember: setHasMember(live), voiceJoinedOnly: setVoiceJoined(live), appOnly: setAppOnly(live) }, bad);
        // An action that gives (takes) the role a "role given" ("role taken") trigger watches would fire this automation again.
        if (isObj(s) && typeof s.role_id === 'string') {
            const role = s.role_id.toLowerCase();
            if ((s.type === 'add_role' && live.has('role_added') && addedByTrigger.has(role)) || (s.type === 'remove_role' && live.has('role_removed') && removedByTrigger.has(role))) {
                bad(sp, 'SELF_LOOP', 'This automation would trigger itself.');
            }
        }
    });
}

/** Every way through the steps (each If going one way), as the role changes made on that way. Bounded: at most 2^ifs ways. */
function rolePaths(steps: unknown): Array<{ added: Set<string>; removed: Set<string> }> {
    let paths = [{ added: new Set<string>(), removed: new Set<string>() }];
    if (!Array.isArray(steps)) return paths;
    const join = (a: typeof paths, b: typeof paths) => a.flatMap((x) => b.map((y) => ({ added: new Set([...x.added, ...y.added]), removed: new Set([...x.removed, ...y.removed]) })));
    for (const s of steps) {
        if (!isObj(s)) continue;
        if (s.type === 'if') {
            paths = [...join(paths, rolePaths(s.then)), ...join(paths, rolePaths(s.else))];
        } else if (typeof s.role_id === 'string' && (s.type === 'add_role' || s.type === 'remove_role')) {
            const role = s.role_id.toLowerCase();
            for (const x of paths) (s.type === 'add_role' ? x.added : x.removed).add(role);
        }
    }
    return paths;
}

const canonical = (v: unknown): string => {
    if (Array.isArray(v)) return `[${v.map(canonical).join(',')}]`;
    if (isObj(v)) return `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canonical(v[k])}`).join(',')}}`;
    return JSON.stringify(v);
};

/**
 * Validate a v2 document. Same promises as `validateAutomation`: unknown fields are refused, content triggers are refused, every
 * impossible combination gets a reason a person can read, and the server's data (does the role exist) is the API's job.
 */
export function validateAutomationV2(input: unknown): AutomationValidationV2 {
    const errors: AutomationIssue[] = [];
    const bad: AutomationIssueSink = (path, code, message) => { errors.push({ path, code, message }); };
    if (!isObj(input)) return { ok: false, errors: [{ path: '', code: 'INVALID', message: 'An automation must be an object.' }] };
    const allowed = new Set(['schema', 'name', 'category', 'enabled', 'mode', 'triggers', 'when', 'steps', 'hide_from_panel']);
    for (const k of Object.keys(input)) if (!allowed.has(k)) bad(k, 'UNKNOWN_FIELD', `Unknown field "${k}".`);
    if (input.schema !== AUTOMATION_SCHEMA_V2) bad('schema', 'SCHEMA', `schema must be "${AUTOMATION_SCHEMA_V2}".`);
    if (typeof input.name !== 'string' || !input.name.trim() || input.name.length > AUTOMATION_LIMITS.nameChars) bad('name', 'NAME', `name must be 1 to ${AUTOMATION_LIMITS.nameChars} characters.`);
    if (!(AUTOMATION_CATEGORIES as readonly string[]).includes(input.category as string)) bad('category', 'CATEGORY', 'Unknown category.');
    if (typeof input.enabled !== 'boolean') bad('enabled', 'ENABLED', 'enabled must be true or false.');
    if (input.mode !== 'on' && input.mode !== 'test') bad('mode', 'MODE', 'mode must be "on" or "test".');
    if (input.hide_from_panel !== undefined && typeof input.hide_from_panel !== 'boolean') bad('hide_from_panel', 'HIDE', 'hide_from_panel must be true or false.');

    // ---- triggers
    const triggers = Array.isArray(input.triggers) ? input.triggers : [];
    const kinds: ServerTriggerKind[] = [];
    if (!Array.isArray(input.triggers) || input.triggers.length < 1 || input.triggers.length > AUTOMATION_V2_LIMITS.triggers) {
        bad('triggers', 'TRIGGERS', `triggers must be a list of 1 to ${AUTOMATION_V2_LIMITS.triggers}.`);
    } else {
        const seen = new Set<string>();
        triggers.forEach((t, i) => {
            const k = checkTrigger(t, `triggers[${i}]`, bad);
            if (k) kinds.push(k);
            const key = canonical(t);
            if (seen.has(key)) bad(`triggers[${i}]`, 'DUPLICATE_TRIGGER', 'This trigger is listed twice.');
            seen.add(key);
        });
        if (kinds.filter((k) => k === 'schedule').length > 1) bad('triggers', 'ONE_SCHEDULE', 'An automation can have at most one schedule. Put the times in one schedule, or make two automations.');
    }
    // A trigger that failed its own check is left out here, so the checks below do not pile more errors onto it.
    const docKinds: KindSet = new Set(kinds);
    const n: Counters = { leaves: 0, ifs: 0, actions: 0 };

    // ---- the gate
    let live: KindSet = docKinds;
    if (input.when !== undefined) {
        checkNode(input.when, 'when', docKinds, docKinds, 0, n, bad);
        live = narrowTriggers(input.when, docKinds).t;
        if (docKinds.size && !live.size) bad('when', 'UNREACHABLE', 'These conditions can never all hold for any of the triggers.');
    }

    // ---- steps
    checkSteps(input.steps, 'steps', live, docKinds, triggers, 0, n, bad);
    if (n.leaves > AUTOMATION_V2_LIMITS.conditionLeaves) bad('when', 'CONDITIONS', `An automation can check at most ${AUTOMATION_V2_LIMITS.conditionLeaves} conditions in all.`);
    if (n.ifs > AUTOMATION_V2_LIMITS.ifs) bad('steps', 'IFS', `An automation can have at most ${AUTOMATION_V2_LIMITS.ifs} If steps.`);
    if (n.actions > AUTOMATION_V2_LIMITS.actions) bad('steps', 'ACTIONS', `An automation can have at most ${AUTOMATION_V2_LIMITS.actions} actions in all.`);
    if (Array.isArray(input.steps) && n.actions === 0 && !errors.some((e) => e.path.startsWith('steps'))) bad('steps', 'ACTIONS', 'An automation needs at least one action.');
    // A role given and taken away on the same way through: nonsense (a toggle across If / Otherwise is fine).
    if (n.ifs <= AUTOMATION_V2_LIMITS.ifs && rolePaths(input.steps).some((x) => [...x.added].some((r) => x.removed.has(r)))) {
        bad('steps', 'ADD_AND_REMOVE_SAME_ROLE', 'The same role is both given and taken away in one run.');
    }

    // ---- category sanity: the gallery tab must fit what the automation does
    if (docKinds.has('schedule') && input.category !== undefined && !['schedule', 'notify', 'protect', 'roles', 'welcome'].includes(input.category as string)) bad('category', 'CATEGORY_MISMATCH', 'A schedule belongs under Schedule, Notify, Roles, Welcome or Protect.');
    if (docKinds.has('activity_threshold') && input.category !== undefined && input.category !== 'activity' && input.category !== 'roles') bad('category', 'CATEGORY_MISMATCH', 'An activity rule belongs under Activity & levels or Roles.');

    return errors.length ? { ok: false, errors } : { ok: true, doc: input as unknown as AutomationDocV2 };
}

// ------------------------------------------------------------------ v1 <-> v2

/** The v2 form of a v1 document. Conditions become one All group (omitted when there are none); actions become the steps. */
export function toV2(v1: AutomationDoc): AutomationDocV2 {
    const out: AutomationDocV2 = {
        schema: AUTOMATION_SCHEMA_V2, name: v1.name, category: v1.category, enabled: v1.enabled, mode: v1.mode,
        triggers: [v1.trigger], steps: [...v1.actions],
    };
    if (v1.conditions.length) out.when = { all: [...v1.conditions] };
    if (v1.hide_from_panel !== undefined) out.hide_from_panel = v1.hide_from_panel;
    return out;
}

const isV1Leaf = (n: ConditionNode): n is AutomationCondition => nodeKind(n) === 'leaf' && !V2_ONLY_LEAVES.has((n as { type: string }).type);

/**
 * The v1 form of a v2 document that uses nothing v1 lacks: one trigger, no If, a gate that is absent, one v1 condition, or one All of
 * v1 conditions, and the v1 caps (5 conditions, 5 actions). Otherwise null. The API stores the v1 form when there is one, so clients that
 * only know v1 keep reading and editing it.
 */
export function toV1IfSimple(doc: AutomationDocV2): AutomationDoc | null {
    if (doc.triggers.length !== 1) return null;
    if (doc.steps.some(isIfStep)) return null;
    let conditions: AutomationCondition[] = [];
    if (doc.when !== undefined) {
        const w = doc.when as Record<string, unknown>;
        if (nodeKind(w) === 'all' && Array.isArray(w.all) && (w.all as ConditionNode[]).every(isV1Leaf)) conditions = w.all as AutomationCondition[];
        else if (isV1Leaf(doc.when)) conditions = [doc.when];
        else return null;
    }
    if (conditions.length > AUTOMATION_LIMITS.conditions || doc.steps.length > AUTOMATION_LIMITS.actions) return null;
    const out: AutomationDoc = {
        schema: AUTOMATION_SCHEMA, name: doc.name, category: doc.category, enabled: doc.enabled, mode: doc.mode,
        trigger: doc.triggers[0], conditions: [...conditions], actions: [...(doc.steps as AutomationAction[])],
    };
    if (doc.hide_from_panel !== undefined) out.hide_from_panel = doc.hide_from_panel;
    return out;
}

/** Either version as v2 (the one shape the runner, the simulator and the builders work on). */
export const asV2 = (doc: AnyAutomationDoc): AutomationDocV2 => (isAutomationV2(doc) ? doc : toV2(doc));

/** What the API stores for a valid document: the v1 form when there is one, else the v2 document. */
export const storedForm = (doc: AutomationDocV2): AnyAutomationDoc => toV1IfSimple(doc) ?? doc;

/**
 * Validate a document of either version. A v1 document is checked by the v1 rules (unchanged) and returned in its v2 form, so callers
 * have one shape. A missing or unknown schema is checked as v1, which reports the schema problem the way it always has.
 */
export function validateAnyAutomation(input: unknown): AutomationValidationV2 {
    if (isAutomationV2(input)) return validateAutomationV2(input);
    const r = validateAutomation(input);
    return r.ok ? { ok: true, doc: toV2(r.doc) } : r;
}

/**
 * Best-effort v1-shaped fields for a v2 document, for API RESPONSES only (never stored): an older client listing automations finds the
 * `trigger` / `conditions` / `actions` it expects and does not crash. They do not describe a branching automation exactly: the first
 * trigger, the gate's conditions when the gate is one All of v1 conditions (else none), and the first actions in order. An older
 * client that saves this back gets 409 AUTOMATION_NEWER_FORMAT from the API.
 */
export function legacyView(doc: AutomationDocV2): Pick<AutomationDoc, 'trigger' | 'conditions' | 'actions'> {
    let conditions: AutomationCondition[] = [];
    const w = doc.when as Record<string, unknown> | undefined;
    if (w && nodeKind(w) === 'all' && Array.isArray(w.all) && (w.all as ConditionNode[]).every(isV1Leaf)) conditions = (w.all as AutomationCondition[]).slice(0, AUTOMATION_LIMITS.conditions);
    else if (doc.when && isV1Leaf(doc.when)) conditions = [doc.when];
    return { trigger: doc.triggers[0], conditions, actions: flattenActions(doc).slice(0, AUTOMATION_LIMITS.actions).map((x) => x.action) };
}

/** How the API returns a v2 document: the document plus `legacyView`'s fields, so a v1-only client finds what it expects. */
export const withLegacyView = (doc: AutomationDocV2): AutomationDocV2 & Pick<AutomationDoc, 'trigger' | 'conditions' | 'actions'> => ({ ...doc, ...legacyView(doc) });

/** A document as the API returned it, back to exactly what was stored: a v2 document loses the v1 fields `withLegacyView` added. */
export function fromApiDoc(raw: unknown): AnyAutomationDoc {
    if (!isAutomationV2(raw)) return raw as AutomationDoc;
    const out: Record<string, unknown> = { ...(raw as unknown as Record<string, unknown>) };
    delete out.trigger; delete out.conditions; delete out.actions;
    return out as unknown as AutomationDocV2;
}

/**
 * A v2 issue path in v1 terms, for answering a request that sent a v1 document (an older builder highlights fields by v1 path):
 * `triggers[0]` -> `trigger`, `when.all[i]` (or a bare `when`) -> `conditions[i]` (`conditions`), `steps[i]` -> `actions[i]`.
 * Only meaningful for a document that came in as v1 (one trigger, a plain All, no If), which is the only time it is used.
 */
export function v2PathToV1(path: string): string {
    return path
        .replace(/^triggers\[0\]/, 'trigger')
        .replace(/^when\.all\[(\d+)\]/, 'conditions[$1]')
        .replace(/^when(?=$|\.)/, 'conditions')
        .replace(/^steps(?=$|\[)/, 'actions');
}

// ------------------------------------------------------------------ walking a document

export interface FlatAction { index: number; path: string; action: AutomationAction }

/**
 * Every action with its stable global index: depth first, `then` before `else`. A delayed job stores `index` (plus the document version);
 * for a v1 document (or its `toV2` form) the index is the action's position in `actions`, so jobs queued before v2 still resolve.
 */
export function flattenActions(doc: AnyAutomationDoc): FlatAction[] {
    const out: FlatAction[] = [];
    const walk = (steps: AutomationStep[], p: string) => steps.forEach((s, i) => {
        const sp = `${p}[${i}]`;
        if (isIfStep(s)) { walk(s.then, `${sp}.then`); if (s.else) walk(s.else, `${sp}.else`); } else out.push({ index: out.length, path: sp, action: s });
    });
    walk(asV2(doc).steps, 'steps');
    return out;
}

/**
 * The actions that can run when THIS kind of trigger fired: the gate and each If are narrowed by "which trigger fired" exactly as validation
 * narrows them. Loop checks use it, so "when role A is given OR someone joins: if it was the join, give role A" is not a loop, matching what
 * `validateAutomationV2` accepts. Never under-approximates: only `trigger_is` prunes a branch.
 */
export function actionsReachableBy(doc: AnyAutomationDoc, kind: ServerTriggerKind): FlatAction[] {
    const d = asV2(doc);
    const byPath = new Map(flattenActions(d).map((x) => [x.path, x]));
    const out: FlatAction[] = [];
    const walk = (steps: AutomationStep[], p: string, live: KindSet): void => steps.forEach((s, i) => {
        const sp = `${p}[${i}]`;
        if (!isIfStep(s)) { const x = byPath.get(sp); if (x) out.push(x); return; }
        const r = narrowTriggers(s.if, live);
        if (r.t.size) walk(s.then, `${sp}.then`, r.t);
        if (s.else && r.f.size) walk(s.else, `${sp}.else`, r.f);
    });
    const start: KindSet = new Set([kind]);
    const live = d.when !== undefined ? narrowTriggers(d.when, start).t : start;
    if (live.size) walk(d.steps, 'steps', live);
    return out;
}

export interface FlatLeaf { path: string; leaf: AutomationConditionLeaf }

/** Every condition leaf: the gate's, then each If's in step order. For data checks (does the role still exist) and the run log. */
export function conditionLeaves(doc: AnyAutomationDoc): FlatLeaf[] {
    const out: FlatLeaf[] = [];
    const node = (n: ConditionNode, p: string): void => {
        const k = nodeKind(n);
        if (k === 'leaf') out.push({ path: p, leaf: n as AutomationConditionLeaf });
        else if (k === 'not') node((n as { not: ConditionNode }).not, `${p}.not`);
        else if (k === 'all' || k === 'any') ((n as Record<string, ConditionNode[]>)[k]).forEach((c, i) => node(c, `${p}.${k}[${i}]`));
    };
    const steps = (list: AutomationStep[], p: string) => list.forEach((s, i) => {
        if (!isIfStep(s)) return;
        node(s.if, `${p}[${i}].if`); steps(s.then, `${p}[${i}].then`); if (s.else) steps(s.else, `${p}[${i}].else`);
    });
    const d = asV2(doc);
    if (d.when) node(d.when, 'when');
    steps(d.steps, 'steps');
    return out;
}

// ------------------------------------------------------------------ evaluation

const tzFormatters = new Map<string, Intl.DateTimeFormat>();
const WEEKDAY: Record<string, number> = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };

/** Local minute of the day (0..1439) and day of the week (0 = Sunday) of `at` in `tz`. */
export function localClock(tz: string, at: Date): { minute: number; dow: number } {
    let f = tzFormatters.get(tz);
    if (!f) {
        f = new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', hour: '2-digit', minute: '2-digit', weekday: 'short' });
        tzFormatters.set(tz, f);
    }
    const parts = Object.fromEntries(f.formatToParts(at).map((x) => [x.type, x.value]));
    return { minute: (Number(parts.hour) % 24) * 60 + Number(parts.minute), dow: WEEKDAY[parts.weekday] ?? 0 };
}

const hhmm = (s: string) => Number(s.slice(0, 2)) * 60 + Number(s.slice(3, 5));

/** `time_between` and `day_of_week`, which need only the clock. */
export function evalTimeCondition(leaf: Extract<AutomationConditionV2Only, { type: 'time_between' | 'day_of_week' }>, at: Date): boolean {
    const { minute, dow } = localClock(leaf.tz, at);
    if (leaf.type === 'day_of_week') return leaf.days.includes(dow);
    const from = hhmm(leaf.from), to = hhmm(leaf.to);
    return from < to ? minute >= from && minute < to : minute >= from || minute < to;
}

/** What the run is about: which trigger fired, and when. */
export interface RunContext { triggerKind: ServerTriggerKind; at: Date }

/**
 * Evaluates the leaves only the server can answer: the member's roles and ages, the channel, the member's activity. `trigger_is`,
 * `time_between` and `day_of_week` are answered here and never reach it. A member condition on an event without a member must be false.
 */
export type LeafEvaluator = (leaf: AutomationCondition | Extract<AutomationConditionV2Only, { type: 'activity_at_least' }>, path: string) => boolean | Promise<boolean>;

/** Evaluate a condition, groups left to right, stopping as soon as the answer is known. */
export async function evaluateCondition(node: ConditionNode, ctx: RunContext, evalLeaf: LeafEvaluator, path = 'when'): Promise<boolean> {
    const k = nodeKind(node);
    if (k === 'not') return !(await evaluateCondition((node as { not: ConditionNode }).not, ctx, evalLeaf, `${path}.not`));
    if (k === 'all' || k === 'any') {
        const kids = (node as Record<string, ConditionNode[]>)[k];
        for (let i = 0; i < kids.length; i++) {
            const v = await evaluateCondition(kids[i], ctx, evalLeaf, `${path}.${k}[${i}]`);
            if (k === 'all' && !v) return false;
            if (k === 'any' && v) return true;
        }
        return k === 'all';
    }
    if (k !== 'leaf') return false;
    const leaf = node as AutomationConditionLeaf;
    if (leaf.type === 'trigger_is') return leaf.kinds.includes(ctx.triggerKind);
    if (leaf.type === 'time_between' || leaf.type === 'day_of_week') return evalTimeCondition(leaf, ctx.at);
    return evalLeaf(leaf, path);
}

export interface BranchDecision { path: string; took: 'then' | 'else' | 'neither' }
export interface RunPlan {
    /** The `when` gate held (true when there is none). False: nothing runs and `actions` is empty. */
    gate: boolean;
    /** The actions to run (or queue, when delayed), in order, with their global index. */
    actions: FlatAction[];
    /** Each If that was reached and which way it went ("neither": false with no Otherwise). For the run log and Simulate. */
    branches: BranchDecision[];
}

/** Decide everything for one event: the gate, then each If in order. Nothing is executed here. */
export async function planRun(doc: AnyAutomationDoc, ctx: RunContext, evalLeaf: LeafEvaluator): Promise<RunPlan> {
    const d = asV2(doc);
    const plan: RunPlan = { gate: true, actions: [], branches: [] };
    if (d.when !== undefined && !(await evaluateCondition(d.when, ctx, evalLeaf, 'when'))) return { ...plan, gate: false };
    const index = new Map(flattenActions(d).map((x) => [x.path, x]));
    const walk = async (steps: AutomationStep[], p: string): Promise<void> => {
        for (let i = 0; i < steps.length; i++) {
            const s = steps[i], sp = `${p}[${i}]`;
            if (!isIfStep(s)) { plan.actions.push(index.get(sp)!); continue; }
            const yes = await evaluateCondition(s.if, ctx, evalLeaf, `${sp}.if`);
            plan.branches.push({ path: sp, took: yes ? 'then' : s.else ? 'else' : 'neither' });
            if (yes) await walk(s.then, `${sp}.then`);
            else if (s.else) await walk(s.else, `${sp}.else`);
        }
    };
    await walk(d.steps, 'steps');
    return plan;
}
