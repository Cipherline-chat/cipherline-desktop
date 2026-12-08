/**
 * The "Recommended: turn on the slur filter" prompt (Server Settings -> Safety -> Needs attention, and the Safety nav badge).
 *
 * WHY IT EXISTS: a rule set is signed on a moderator's own device, so the server can never publish one for a server that has none. A
 * server at the Balanced or Strict protection level therefore has NO slur filter until someone with the Manage Server right opens
 * Rules & filters and presses Save. This prompt tells that person, once, with a one-click way there.
 *
 * PURE: the decision and the strings, no React, no network. The hook is `hooks/useSlurPrompt.ts`.
 */
import type { RuleDef } from '@cipherline/shared';
import { presetOfRule, suggestedPresetsForLevel } from './rulePresets';
import { t } from '../../i18n';

/** Where "turn it off for good" is remembered, per account and server. Classified in services/backupRegistry.ts (a per-device nuisance flag). */
export const slurPromptDismissKey = (userId: string, serverId: string): string => `cipherline_slur_prompt_dismissed_${userId}_${serverId}`;

/**
 * Does the server's level suggest the slur filter, while no published rule set carries it?
 *  - the level must suggest it (Balanced / Strict; never Relaxed, Off or unknown), and
 *  - there is no published rule set at all, OR the published one has no "Block slurs" rule.
 * A "Block slurs" rule in ANY state (hide, alert only, test only) counts as handled: the owner chose how it behaves, and a different
 * response is not a reason to nag. Only an absent rule is "off".
 */
export function slurFilterRecommended(level: string | null | undefined, doc: { rules?: ReadonlyArray<Pick<RuleDef, 'id'>> } | null | undefined): boolean {
    if (!suggestedPresetsForLevel(level).slurs) return false;
    if (!doc) return true;
    return !(doc.rules ?? []).some(r => typeof r?.id === 'string' && presetOfRule(r.id) === 'slurs');
}

export const SLUR_PROMPT = {
    id: 'slur-filter',
    get title() { return t('Recommended: turn on the slur filter'); },
    cause: 'Your protection level suggests it, but no rule turns it on yet. One click opens Rules & filters with it selected; you press Save.',
    fix: 'Turn on',
    dismiss: 'Not now',
} as const;
