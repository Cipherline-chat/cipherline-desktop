/**
 * "Use Cipherline's recommended settings instead of the AI's" (owner, 2026-12-12) for the three security groups of an AI change set:
 * protection, moderation and message filters.
 *
 * Cipherline's recommended settings are a FLOOR, never a ceiling: anything the AI set that is at least as protective stays, and anything it set
 * LESS protective is replaced by what Cipherline recommends. So choosing them can never make a server less protected than the AI's version, and
 * keeping the AI's version is only ever a lowering where this file says so (`belowRecommended`). What "recommended" means, per group:
 *   - Protection: at least the Balanced level (the level the Protection screen marks "Recommended", utils/safety.ts), and never weaker than what
 *     the server has now (the plan's per-setting "keep the stronger" merge; the AI's "allow weaker" is ignored).
 *   - Moderation: the moderator log keeps recording moderation and safety events, automated ones included; the join checks keep a flagged account
 *     out (refused or held for a moderator, never only an alert); a member who gets past a filter with a modified app is at least timed out.
 *     These are the values Cipherline itself starts every server with (api servers/modcases/mod-config.types.ts `defaultModConfig`).
 *   - Message filters: no filter is switched off, a filter blocks instead of only testing or only alerting, and the blocked-words list is only added to.
 *
 * PURE: no network, no React. The same function runs in the dry run and in the apply (batchOps.ts), so what is reviewed is what is applied.
 */
import type { BlueprintV1 } from '@cipherline/shared';
import { PRESET_COPY, type PresetId } from '../rules/rulePresets';
import type { BatchBuild } from './batch';
import { t } from '../../i18n';

export const ASSIST_GROUPS = ['safety', 'moderation', 'filters'] as const;
export type AssistGroup = (typeof ASSIST_GROUPS)[number];
export const isAssistGroup = (g: unknown): g is AssistGroup => typeof g === 'string' && (ASSIST_GROUPS as readonly string[]).includes(g);

const LEVELS = ['off', 'relaxed', 'balanced', 'strict'] as const;
export const RECOMMENDED_LEVEL = 'balanced';
const rank = (l: unknown): number => { const i = (LEVELS as readonly unknown[]).indexOf(l); return i < 0 ? -1 : i; };
const levelName = (l: string): string => ({ off: t('Off'), relaxed: t('Relaxed'), balanced: t('Balanced'), strict: t('Strict') } as Record<string, string>)[l] ?? l;

/** Texts batch.ts adds for "the AI allows weaker protection": recommended settings take them away again. */
export const ALLOW_WEAKER_TEXTS = (): string[] => [t('Applying this can make your server less protected than it is now.'), 'Protection settings may be made weaker than they are now.'];

type Json = Record<string, unknown>;
const obj = (v: unknown): Json | null => (v && typeof v === 'object' && !Array.isArray(v) ? v as Json : null);

// ---- the knobs, one place: what is weaker and what the floor is

const JOIN_ON_HIT_WEAK = new Set(['alert']); // let in and only tell mods
const BYPASS_WEAK = new Set(['delete']); // deleted, nothing else happens
const LOG_KEEP_ON = ['moderation', 'safety'] as const;

/** Plain reasons the AI's version is less protective than Cipherline recommends, per group (only the groups that have any). */
export function belowRecommended(build: Pick<BatchBuild, 'bundle' | 'rules' | 'mergeSafety'>): Partial<Record<AssistGroup, string[]>> {
    const out: Partial<Record<AssistGroup, string[]>> = {};
    const add = (g: AssistGroup, s: string) => { (out[g] ??= []).push(s); };
    const b = build.bundle;
    const sf = obj(b?.safety);
    if (sf && rank(sf.level) >= 0 && rank(sf.level) < rank(RECOMMENDED_LEVEL)) add('safety', t('Protection level {level}. Cipherline recommends at least Balanced.', { level: levelName(String(sf.level)) }));
    if (build.mergeSafety === 'use_template') add('safety', t('Lets protection settings get weaker than they are now.'));
    const mod = obj(b?.moderation);
    const jc = obj(mod?.join_checks);
    if (jc && typeof jc.on_hit === 'string' && JOIN_ON_HIT_WEAK.has(jc.on_hit)) add('moderation', t('Join checks only alert moderators. A flagged account still gets in.'));
    const am = obj(mod?.automod);
    if (am && typeof am.bypass_action === 'string' && BYPASS_WEAK.has(am.bypass_action)) add('moderation', t('Someone who gets past a filter with a modified app is not timed out.'));
    const logs = obj(b?.logs);
    const cats = obj(logs?.categories);
    for (const c of LOG_KEEP_ON) if (cats && cats[c] === false) add('moderation', c === 'moderation' ? t('The moderator log stops recording moderation actions.') : t('The moderator log stops recording safety events.'));
    if (logs && logs.include_automated === false) add('moderation', t('The moderator log leaves out automatic actions.'));
    const r = build.rules;
    if (r) {
        for (const p of r.off) add('filters', t('Switches off “{filter}”.', { filter: label(p) }));
        for (const s of r.set) if (s.mode !== 'on') add('filters', s.mode === 'test' ? t('“{filter}” only tests, it doesn’t block.', { filter: label(s.preset) }) : t('“{filter}” only alerts moderators, it doesn’t block.', { filter: label(s.preset) }));
        if (r.list?.mode === 'replace') add('filters', t('Replaces your blocked-words list, so words you have could be removed.'));
    }
    return out;
}
const label = (p: PresetId): string => PRESET_COPY[p]?.label ?? p;

/**
 * The build with Cipherline's recommended settings in place of the AI's for the groups in `use`. A group not in `use` is untouched. Returns a
 * new build (the input is not changed). The red "less protected" rows these settings remove go too.
 */
export function withRecommended(build: BatchBuild, use: readonly AssistGroup[]): BatchBuild {
    if (!use.length) return build;
    const u = new Set(use);
    const out: BatchBuild = { ...build, dangerous: [...build.dangerous], dangerousGroups: [...build.dangerousGroups] };
    if (build.bundle) out.bundle = structuredClone(build.bundle) as BlueprintV1;
    const b = out.bundle as (BlueprintV1 & Json) | null;
    if (u.has('safety')) {
        const sf = obj(b?.safety);
        if (sf && rank(sf.level) >= 0 && rank(sf.level) < rank(RECOMMENDED_LEVEL)) sf.level = RECOMMENDED_LEVEL;
        if (out.mergeSafety === 'use_template') {
            out.mergeSafety = 'keep_stronger';
            const drop = new Set(ALLOW_WEAKER_TEXTS());
            const keep = out.dangerous.map((x, i) => !(out.dangerousGroups[i] === 'safety' && drop.has(x)));
            out.dangerous = out.dangerous.filter((_, i) => keep[i]);
            out.dangerousGroups = out.dangerousGroups.filter((_, i) => keep[i]);
        }
    }
    if (u.has('moderation') && b) {
        const mod = obj(b.moderation);
        const jc = obj(mod?.join_checks);
        if (jc && typeof jc.on_hit === 'string' && JOIN_ON_HIT_WEAK.has(jc.on_hit)) jc.on_hit = 'refuse';
        const am = obj(mod?.automod);
        if (am && typeof am.bypass_action === 'string' && BYPASS_WEAK.has(am.bypass_action)) am.bypass_action = 'delete_timeout';
        const logs = obj(b.logs);
        const cats = obj(logs?.categories);
        for (const c of LOG_KEEP_ON) if (cats && cats[c] === false) cats[c] = true;
        if (logs && logs.include_automated === false) logs.include_automated = true;
    }
    if (u.has('filters') && build.rules) {
        const offs = new Set(build.rules.off);
        out.rules = {
            set: build.rules.set.map((s) => ({ ...s, mode: 'on' as const })),
            off: [],
            list: build.rules.list ? { ...build.rules.list, mode: 'add' } : null,
        };
        // "would be switched OFF" rows (batch.ts) are not true any more
        const offText = new Set([...offs].map((p) => `The filter "${PRESET_COPY[p]?.label ?? p}" would be switched OFF.`));
        const keep = out.dangerous.map((x, i) => !(out.dangerousGroups[i] === 'filters' && offText.has(x)));
        out.dangerous = out.dangerous.filter((_, i) => keep[i]);
        out.dangerousGroups = out.dangerousGroups.filter((_, i) => keep[i]);
    }
    return out;
}

/** Recommended groups as accepted from a caller: known groups, no repeats, in a fixed order. Null when anything is malformed. */
export function assistOf(v: unknown): AssistGroup[] | null {
    if (v === undefined) return [];
    if (!Array.isArray(v) || v.length > ASSIST_GROUPS.length || !v.every(isAssistGroup)) return null;
    return ASSIST_GROUPS.filter((g) => v.includes(g));
}
