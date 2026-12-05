import type { RuleEvalMessage } from '@cipherline/shared';

/** Unique people + roles (+ @everyone): the same count the engine's `mentions` rule uses. */
export function countMentions(m: RuleEvalMessage['mentions']): number {
    if (!m) return 0;
    return new Set(m.user_ids ?? []).size + new Set(m.role_ids ?? []).size + (m.everyone ? 1 : 0);
}
