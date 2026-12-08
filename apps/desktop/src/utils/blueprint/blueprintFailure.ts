/**
 * A person-readable failure from the template / blueprint routes (docs/plans/mod-phase5a-api.md). Kept apart from blueprintApi.ts (which imports axios) so the
 * pure model code and the MCP executor can use it without a network library. `blueprintApi.ts` re-exports everything here.
 */
import type { PlanView } from './blueprintApi';
import { t } from '../../i18n';

export type BlueprintFailureCode =
    | 'BLUEPRINT_INVALID' | 'BLUEPRINT_BLOCKED' | 'BLUEPRINT_CONFLICT' | 'FEATURE_NOT_LIVE' | 'MIGRATION_PENDING' | 'RATE_LIMITED' | 'FORBIDDEN' | 'UNDO_EXPIRED' | 'ALREADY_UNDONE'
    | 'NETWORK' | 'UNKNOWN';
export interface BlueprintFailure {
    code: BlueprintFailureCode;
    message: string;
    errors?: Array<{ path: string; code: string; message: string }>;
    blocked?: Array<{ reason: string }>;
    /** BLUEPRINT_CONFLICT: the fresh plan to review. */
    fresh?: PlanView;
}

/** A person-readable failure from any axios error. */
export function describeFailure(e: unknown): BlueprintFailure {
    const res = (e as { response?: { status?: number; data?: Record<string, unknown> } } | null)?.response;
    if (!res) return { code: 'NETWORK', message: t('Couldn’t reach Cipherline. Check your connection and try again.') };
    const d = res.data ?? {};
    const code = typeof d.code === 'string' ? d.code : '';
    if (res.status === 429) return { code: 'RATE_LIMITED', message: t('That’s a lot of changes in a short time. Wait a minute and try again.') };
    if (res.status === 409 && code === 'BLUEPRINT_CONFLICT') return { code: 'BLUEPRINT_CONFLICT', message: t('The server changed while you were reviewing. Here is the updated list.'), fresh: d as unknown as PlanView };
    if (res.status === 409 && (code === 'UNDO_EXPIRED' || code === 'ALREADY_UNDONE')) return { code, message: String(d.message ?? 'That can no longer be undone.') } as BlueprintFailure;
    if (res.status === 403 && code === 'BLUEPRINT_BLOCKED') return { code: 'BLUEPRINT_BLOCKED', message: t('Some of this can’t be applied.'), blocked: (d.blocked as Array<{ reason: string }>) ?? [] };
    if (res.status === 403) return { code: 'FORBIDDEN', message: String(d.message ?? 'You don’t have permission to do that.') };
    if (res.status === 412 || code === 'FEATURE_NOT_LIVE') return { code: 'FEATURE_NOT_LIVE', message: t('Part of this setup isn’t available yet on this server’s version of Cipherline.') };
    if (res.status === 503 && code === 'MIGRATION_PENDING') return { code: 'MIGRATION_PENDING', message: t('Templates aren’t available yet. Nothing was changed.') };
    if (res.status === 400 && (code === 'BLUEPRINT_INVALID' || code === 'BLUEPRINT_TOO_LARGE' || code === 'BLUEPRINT_BLOCKED')) {
        return { code: code === 'BLUEPRINT_BLOCKED' ? 'BLUEPRINT_BLOCKED' : 'BLUEPRINT_INVALID', message: String(d.message ?? 'This setup has problems.'), errors: d.errors as BlueprintFailure['errors'], blocked: d.blocked as BlueprintFailure['blocked'] };
    }
    return { code: 'UNKNOWN', message: String(d.message ?? 'Something went wrong. Nothing was changed.') };
}

