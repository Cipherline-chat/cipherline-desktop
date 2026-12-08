/**
 * The device half of carrying Discord's moderation over (after the server exists): sign and publish the filters, then set what the server
 * itself runs. PURE orchestration over injected I/O (the real wiring is moderationIo.ts), so the order and every failure message is unit-tested.
 *
 *   1. bind the plan's `r:N` / `c:N` placeholders to the new server's ids;
 *   2. dry-run the filters in the rules engine and drop any it cannot use (a pattern the engine refuses, ...), saying which;
 *   3. publish the rule set (this device signs it; the word lists are encrypted into the policy channel): ONE atomic PUT;
 *   4. set the safety settings and the mod log channel (server-run, one PUT /servers/:sid/safety).
 * Each step reports on its own: a failed publish never stops the safety settings, and the report says exactly what is still to do by hand.
 */
import type { RuleDef, RuleListDecl, RuleSetMedia } from '@cipherline/shared';
import type { NotMappedItem } from './types';
import { bindModerationPlan, type ModerationPlan } from './moderationPlan';
import { t } from '../../i18n';

export interface PreflightIssue { rule_id: string; reason: string }

export interface ModerationApplyDeps {
    /** Compile the rules in the engine (nothing is stored) and return the ones it cannot use. */
    preflight(rules: RuleDef[], lists: RuleListDecl[], entries: Record<string, string[]>): Promise<PreflightIssue[]>;
    publishRules(set: { rules: RuleDef[]; lists: RuleListDecl[]; listEntries: Record<string, string[]>; media?: RuleSetMedia }): Promise<{ ok: true } | { ok: false; message: string }>;
    putSafety(body: { settings?: Record<string, unknown>; mod?: { logs?: { mod_log_channel_id: string }; mod_settings?: { default_timeout_s: number } } }): Promise<{ ok: true } | { ok: false; message: string }>;
}

export interface ModerationApplyResult {
    /** 'none': nothing to publish. */
    rules: 'none' | 'done' | 'failed';
    safety: 'none' | 'done' | 'failed';
    /** Filters that were signed and published. */
    filtersPublished: number;
    /** Extra "what did not come over" lines found while applying (add to the plan's own). */
    notMapped: NotMappedItem[];
    /** Plain lines for the run report. */
    notes: string[];
}

/**
 * What the engine said about a rule set it just compiled. A rule it cannot run at all is `unsupported`; a rule it understands but whose parameters
 * do not compile (a pattern with look-around, a word with a `*` inside) is a warning "rule 'ID' is invalid: ..." and is silently skipped when
 * evaluating, so the importer must catch it BEFORE signing. The engine's own sentence is not repeated (it quotes the pattern).
 */
export function preflightIssues(info: { unsupported?: Array<{ rule_id: string; reason: string }>; warnings?: string[] }): PreflightIssue[] {
    const out: PreflightIssue[] = (info.unsupported ?? []).map(u => ({ rule_id: u.rule_id, reason: u.reason }));
    for (const w of info.warnings ?? []) {
        const m = /^rule '([^']+)' is (invalid|unsupported)/.exec(w);
        if (m && !out.some(o => o.rule_id === m[1])) out.push({ rule_id: m[1], reason: t('a word or pattern it uses is not valid here') });
    }
    return out;
}

const plural = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString('en-US')} ${n === 1 ? one : many}`;

/** Every list id a rule reads. */
function listsOf(r: RuleDef): string[] {
    const p = (r.params ?? {}) as { lists?: unknown; allow_lists?: unknown };
    return [...(Array.isArray(p.lists) ? p.lists : []), ...(Array.isArray(p.allow_lists) ? p.allow_lists : [])].filter((x): x is string => typeof x === 'string');
}

export async function applyModeration(a: {
    serverId: string;
    plan: ModerationPlan;
    refs: { roleRefs?: Record<string, string>; channelRefs?: Record<string, string> };
    deps: ModerationApplyDeps;
}): Promise<ModerationApplyResult> {
    const { plan, deps } = a;
    const bound = bindModerationPlan(plan, a.refs);
    const out: ModerationApplyResult = { rules: 'none', safety: 'none', filtersPublished: 0, notMapped: [...bound.notes], notes: [] };

    // ── 1. the filters ───────────────────────────────────────────────────
    let rules = bound.rules;
    if (rules.length > 0 || bound.media) {
        if (rules.length > 0) {
            try {
                const bad = await deps.preflight(rules, bound.lists, bound.listEntries);
                if (bad.length > 0) {
                    const byId = new Map(rules.map(r => [r.id, r]));
                    for (const b of bad) out.notMapped.push({ item: `Filter “${byId.get(b.rule_id)?.name ?? b.rule_id}”`, reason: t('Cipherline’s filter engine cannot use it ({reason}), so it was not copied', { reason: b.reason }) });
                    const drop = new Set(bad.map(b => b.rule_id));
                    rules = rules.filter(r => !drop.has(r.id));
                }
            } catch { /* the dry run is a courtesy: the publish below is what counts */ }
        }
        const used = new Set(rules.flatMap(listsOf));
        const lists = bound.lists.filter(l => used.has(l.id));
        const listEntries: Record<string, string[]> = {};
        for (const l of lists) listEntries[l.id] = bound.listEntries[l.id] ?? [];
        if (rules.length > 0 || bound.media) {
            let res: Awaited<ReturnType<ModerationApplyDeps['publishRules']>>;
            try { res = await deps.publishRules({ rules, lists, listEntries, ...(bound.media ? { media: bound.media } : {}) }); }
            catch { res = { ok: false, message: t('Couldn’t save the filters.') }; }
            if (res.ok) {
                out.rules = 'done';
                out.filtersPublished = rules.length;
                if (rules.length > 0) out.notes.push(`${plural(rules.length, 'message filter')} signed on this device and published. They run on each member’s device, and your word lists are encrypted: not even Cipherline’s servers can read them. Review them under Server settings, Rules.`);
                if (bound.media) out.notes.push(t('Explicit images are blurred for every member (they can tap Show).'));
                for (const c of plan.carriedFilters) out.notes.push(c);
            } else {
                out.rules = 'failed';
                out.notes.push((rules.length > 0 ? t('The {count} from Discord could not be saved: {message} Add them under Server settings, Rules.', { count: plural(rules.length, 'message filter'), message: res.message }) : t('The image blur setting from Discord could not be saved: {message} Add it under Server settings, Rules.', { message: res.message })));
            }
        }
    }

    // ── 2. what the server itself runs ───────────────────────────────────
    const body: Parameters<ModerationApplyDeps['putSafety']>[0] = {};
    if (plan.safetySettings) body.settings = plan.safetySettings;
    if (bound.modLogChannelId || bound.defaultTimeoutSecs) {
        body.mod = {
            ...(bound.modLogChannelId ? { logs: { mod_log_channel_id: bound.modLogChannelId } } : {}),
            ...(bound.defaultTimeoutSecs ? { mod_settings: { default_timeout_s: bound.defaultTimeoutSecs } } : {}),
        };
    }
    if (body.settings || body.mod) {
        let res: Awaited<ReturnType<ModerationApplyDeps['putSafety']>>;
        try { res = await deps.putSafety(body); } catch { res = { ok: false, message: t('Couldn’t reach Cipherline.') }; }
        out.safety = res.ok ? 'done' : 'failed';
        if (!res.ok) out.notes.push(t('Safety settings from Discord could not be saved: {message} Check Server settings, Safety and Moderation.', { message: res.message }));
    }

    for (const c of plan.carried) out.notes.push(c);
    return out;
}
