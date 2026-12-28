/**
 * Author facts the rules engine needs for age conditions ("member_age"). The engine treats a MISSING fact as "condition holds",
 * so a caller that never supplies `member_joined_at` makes "Hold links from brand-new members" apply to EVERY member, owner
 * included. Every evaluate() caller (composer, receiver, hold check, automod verifier) builds its author through here.
 */
import type { RuleEvalAuthor } from '@cipherline/shared';

/** Unix seconds from a roster `joined_at` (ISO string), or undefined when absent / unparsable (the fact stays missing). */
export function joinedAtSecs(joinedAt: unknown): number | undefined {
    if (typeof joinedAt !== 'string') return undefined;
    const ms = Date.parse(joinedAt);
    return Number.isFinite(ms) ? Math.floor(ms / 1000) : undefined;
}

export function memberFacts(m: { joined_at?: unknown } | null | undefined): Pick<RuleEvalAuthor, 'member_joined_at'> {
    const s = joinedAtSecs(m?.joined_at);
    return s === undefined ? {} : { member_joined_at: s };
}

/**
 * The age facts of a bot or webhook post: never "brand new". A person with Manage Server added it on purpose, so "Hold links
 * from brand-new members" must not hide what it posts on its first day (tester B25).
 */
export const APP_AUTHOR_FACTS: Readonly<Pick<RuleEvalAuthor, 'member_joined_at' | 'account_created_at'>> = { member_joined_at: 1, account_created_at: 1 };
