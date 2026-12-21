/**
 * The half of a template apply only a DEVICE can do (docs/plans/mcp-and-templates.md 6.2: "signed parts follow, honestly two-phase"):
 *   1. sign and publish the rule set (a device key signs it, the lists go into the encrypted policy channel), through the existing rules-publish path;
 *   2. post the info cards (end-to-end encrypted channel messages) and pin them.
 * The server already holds the structure and settings by now. If a step fails (channel keys still syncing, network) nothing is half-written: the rule set
 * is one atomic PUT, and the steps that did not run are kept as `pending` (in the encrypted local store) so Settings can say "Finish setting up" and Retry.
 *
 * Pure orchestration over injected IO: the order and every failure mapping is unit-tested; the Dashboard / Settings dialogs only call `runClientSteps`.
 */
import type { RuleDef, RuleListDecl } from '@cipherline/shared';
import { presetOfRule, cleanWords, CUSTOM_LIST_ID, type PresetAdvanced, type PresetId, type PresetState } from '../rules/rulePresets';
import { STARTER_LISTS } from '../rules/presetLists';
import type { ClientSteps } from './blueprintApi';
import { t } from '../../i18n';

type RulesStep = NonNullable<ClientSteps['rules_to_publish']>;

export interface ExistingRules { state: PresetState; foreignRules: RuleDef[]; foreignLists: RuleListDecl[]; foreignListEntries?: Record<string, string[]> }
export interface MergedRules { state: PresetState; foreign: { rules: RuleDef[]; lists: RuleListDecl[]; listEntries?: Record<string, string[]> }; enabled: string[] }

const advancedOf = (r: RuleDef): PresetAdvanced => {
    const a: PresetAdvanced = {};
    if (r.scope && r.scope.channels !== 'all') a.scope = r.scope;
    if (r.exempt_roles?.length) a.exempt_roles = r.exempt_roles;
    if (r.explanation) a.explanation = r.explanation;
    if (r.mode === 'test') a.test_only = true;
    if ((r.actions?.length ?? 0) > 0 && !r.actions!.some(x => x.type === 'block' || x.type === 'hide')) a.alert_only = true;
    return a;
};

/**
 * Put a template's rules ON TOP of what the server already has. Never removes a rule and never changes one that is already switched on ("keep yours"):
 * a preset the server has stays exactly as configured; one it lacks is switched on with the template's settings. A custom list's STARTER words are
 * added to the server's own list (de-duplicated), never replacing it. Rules this screen does not manage (links from new members, auto-replies) are
 * carried as they are, once.
 */
export function mergeTemplateRules(existing: ExistingRules, step: RulesStep, starters: Readonly<Record<string, readonly string[]>> = STARTER_LISTS,
    /** What the server's protection level turns on (`suggestedPresetsForLevel`): a Balanced or Strict template server also gets "Block slurs",
     *  so it does not open on "Needs attention: turn on the slur filter" (server settings audit 2026-12-19, F24). Only ever ADDS a missing preset. */
    suggested: Readonly<Partial<Record<PresetId, boolean>>> = {}): MergedRules {
    const state: PresetState = { ...existing.state, enabled: { ...existing.state.enabled }, advanced: { ...existing.state.advanced }, customWords: [...existing.state.customWords] };
    const rules = [...existing.foreignRules];
    const enabled: string[] = [];
    for (const raw of step.rules as unknown as RuleDef[]) {
        const p = presetOfRule(raw.id);
        if (p) {
            if (state.enabled[p]) continue;
            state.enabled[p] = true;
            const adv = advancedOf(raw);
            if (Object.keys(adv).length) state.advanced[p] = adv;
            enabled.push(raw.id);
        } else if (!rules.some(r => r.id === raw.id)) {
            rules.push(raw);
            enabled.push(raw.id);
        }
    }
    for (const [p, on] of Object.entries(suggested) as Array<[PresetId, boolean | undefined]>) {
        if (!on || state.enabled[p]) continue;
        state.enabled[p] = true;
        enabled.push(`preset.${p}`);
    }
    for (const l of step.lists as Array<{ id: string; name?: string; starter?: string }>) {
        if (l.id !== CUSTOM_LIST_ID) continue;
        const words = l.starter ? starters[l.starter] : undefined;
        if (words && state.enabled.custom_words && enabled.includes('preset.custom_words')) {
            state.customWords = cleanWords([...state.customWords, ...words]);
            if (l.name && (!existing.state.customWords.length)) state.customListName = l.name.slice(0, 60);
        }
    }
    return { state, foreign: { rules, lists: [...existing.foreignLists], ...(existing.foreignListEntries ? { listEntries: existing.foreignListEntries } : {}) }, enabled };
}

// ------------------------------------------------------------------ the runner

/**
 * Why a card did not land, so the result panel says the TRUE reason. Every failure used to read "this server's keys are still syncing",
 * including the one that actually happened on every template with cards: the server refusing the post because this device's rules
 * runtime still declared the rule-set version from BEFORE the publish a second earlier (409 RULESET_STALE).
 *   keys   this device could not get the channel's sender key (or encrypt with it)
 *   rules  the server refused the post for a rule-set reason (stale version / engine level) even after catching up
 *   pin    the card IS posted; only pinning it failed (a retry pins, never posts a second copy)
 *   error  anything else (network, a refusal we do not map)
 */
export type CardFailure = 'keys' | 'rules' | 'pin' | 'error';
export class CardStepError extends Error {
    readonly reason: Exclude<CardFailure, 'pin'>;
    constructor(reason: Exclude<CardFailure, 'pin'>, message?: string) { super(message ?? reason); this.name = 'CardStepError'; this.reason = reason; }
}

export interface ClientStepsIo {
    publishRules(step: RulesStep): Promise<{ ok: true } | { ok: false; message: string }>;
    /**
     * Encrypt `{type:'card', card, fallback_text}` for the channel (minting its key first when needed) and post it. Rejects with a
     * `CardStepError` saying why when it cannot (any other rejection reads as 'error').
     */
    postCard(channelId: string, card: Record<string, unknown>, fallbackText: string): Promise<{ id: string }>;
    pinCard(channelId: string, messageId: string, position: 'top' | 'bottom'): Promise<void>;
}

export interface ClientStepsOutcome {
    rules: 'none' | 'done' | 'failed';
    rulesMessage?: string;
    cards: Array<{ ref: string; state: 'done' | 'failed'; reason?: CardFailure }>;
    /** What is left to do: stored for "Finish setting up" and Retry. null = nothing. */
    pending: ClientSteps | null;
}

export async function runClientSteps(steps: ClientSteps, io: ClientStepsIo): Promise<ClientStepsOutcome> {
    let rules: ClientStepsOutcome['rules'] = 'none';
    let rulesMessage: string | undefined;
    if (steps.rules_to_publish && steps.rules_to_publish.rule_ids.length) {
        try {
            const r = await io.publishRules(steps.rules_to_publish);
            rules = r.ok ? 'done' : 'failed';
            if (!r.ok) rulesMessage = r.message;
        } catch { rules = 'failed'; rulesMessage = 'Couldn’t save the filters yet. Try again in a moment.'; }
    }
    const cards: ClientStepsOutcome['cards'] = [];
    const left: ClientSteps['info_cards'] = [];
    for (const c of steps.info_cards) {
        // A card a previous run posted but could not pin carries its message id: pin that one, never post a second copy.
        let posted: string | null = c.message_id ?? null;
        try {
            if (!posted) posted = (await io.postCard(c.channel_id, c.card, c.fallback_text)).id;
            if (c.pin) await io.pinCard(c.channel_id, posted, c.pin);
            cards.push({ ref: c.ref, state: 'done' });
        } catch (e) {
            cards.push({ ref: c.ref, state: 'failed', reason: posted ? 'pin' : e instanceof CardStepError ? e.reason : 'error' });
            left.push(posted ? { ...c, message_id: posted } : c);
        }
    }
    const pending: ClientSteps | null = rules === 'failed' || left.length
        ? { rules_to_publish: rules === 'failed' ? steps.rules_to_publish : null, info_cards: left, welcome_text: null }
        : null;
    return { rules, rulesMessage, cards, pending };
}

// ------------------------------------------------------------------ pending steps (encrypted local store; written only after a user action)

export const PENDING_KEY_PREFIX = 'cl_template_pending_v1_';
interface Store { getItem(k: string): string | null; setItem(k: string, v: string): void; removeItem(k: string): void }

export function loadPending(store: Store, serverId: string): ClientSteps | null {
    try { const raw = store.getItem(`${PENDING_KEY_PREFIX}${serverId}`); return raw ? (JSON.parse(raw) as ClientSteps) : null; } catch { return null; }
}
export function savePending(store: Store, serverId: string, pending: ClientSteps | null): void {
    try {
        if (!pending || (!pending.rules_to_publish && pending.info_cards.length === 0)) store.removeItem(`${PENDING_KEY_PREFIX}${serverId}`);
        else store.setItem(`${PENDING_KEY_PREFIX}${serverId}`, JSON.stringify(pending));
    } catch { /* a locked store: the steps are simply not remembered */ }
}

/** One plain sentence for the result panel. */
export function describeOutcome(o: ClientStepsOutcome): { tone: 'ok' | 'warn'; lines: string[] } {
    const lines: string[] = [];
    if (o.rules === 'done') lines.push(t('Your message filters are signed on this device and published.'));
    if (o.rules === 'failed') lines.push(`${o.rulesMessage ?? 'The filters weren’t saved yet.'} They’ll stay on the “Finish setting up” list.`);
    const failed = o.cards.filter(c => c.state === 'failed');
    const done = o.cards.length - failed.length;
    const n = (k: number) => `${k} info card${k === 1 ? '' : 's'}`;
    if (done) lines.push(`${n(done)} posted.`);
    const count = (r: CardFailure) => failed.filter(c => (c.reason ?? 'error') === r).length;
    if (count('pin')) lines.push(`${n(count('pin'))} posted but not pinned yet.`);
    if (count('keys')) lines.push(`${n(count('keys'))} couldn’t be posted yet (this server’s keys are still syncing).`);
    if (count('rules')) lines.push(`${n(count('rules'))} couldn’t be posted yet (your new filters hadn’t reached this device).`);
    if (count('error')) lines.push(`${n(count('error'))} couldn’t be posted yet.`);
    if (failed.length) lines.push(t('You can finish from “Finish setting up” in Server Settings.'));
    return { tone: o.pending ? 'warn' : 'ok', lines };
}
