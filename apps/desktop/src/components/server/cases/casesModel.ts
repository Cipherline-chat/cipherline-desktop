/**
 * Cases tab logic: filters -> query params, status and action presentation, who may pardon / close, error codes, mass close
 * results and the live-refresh merge. Pure (no React, no I/O): unit-tested in casesModel.test.ts.
 * Contract: docs/plans/mod-phase25-api.md section 7. Cases are METADATA: the PUBLIC reason (the member sees it), who, what, when.
 */
import { Permissions, hasPermission } from '@cipherline/shared';
import { caseActor, durationLabel, type ModCase } from '../moderate/moderateModel';

export type { ModCase };
export { caseActor };

export interface CasesPage { pending_migration: boolean; cases: ModCase[]; next_before: number | null }
export interface CaseReportSummary { id: string; category: string; status: string; created_at: string }
export interface CaseDetailData extends ModCase { triggered_cases: ModCase[]; report: CaseReportSummary | null }

export const PAGE_SIZE = 50;

export type AutoFilter = 'any' | 'auto' | 'manual';
export interface CaseFilters { q: string; action: string; status: string; automatic: AutoFilter }
export const EMPTY_FILTERS: CaseFilters = { q: '', action: '', status: '', automatic: 'any' };
export const hasFilters = (f: CaseFilters): boolean => !!(f.q.trim() || f.action || f.status || f.automatic !== 'any');

export const ACTION_FILTER_OPTIONS = [
    { value: 'warn', label: 'Warn' }, { value: 'timeout', label: 'Time out' }, { value: 'untimeout', label: 'Timeout ended' }, { value: 'kick', label: 'Kick' },
    { value: 'ban', label: 'Ban' }, { value: 'softban', label: 'Softban' }, { value: 'unban', label: 'Unban' },
] as const;
export const STATUS_FILTER_OPTIONS = [
    { value: 'open', label: 'Active' }, { value: 'closed', label: 'Closed' }, { value: 'revoked', label: 'Revoked' },
] as const;

/** Filters -> `GET cases` params. Empty filters are OMITTED; `automatic` is sent as the strings `true` / `false`. */
export function filtersToParams(f: CaseFilters, page: { before?: number | null; limit?: number } = {}): Record<string, string | number> {
    const p: Record<string, string | number> = { limit: page.limit ?? PAGE_SIZE };
    const q = f.q.trim();
    if (q) p.q = q.slice(0, 100);
    if (f.action) p.action = f.action;
    if (f.status) p.status = f.status;
    if (f.automatic === 'auto') p.automatic = 'true';
    if (f.automatic === 'manual') p.automatic = 'false';
    if (page.before) p.before_number = page.before;
    return p;
}

// ── Presentation ─────────────────────────────────────────────────────────────

export type ActionTone = 'flash' | 'glow' | 'neutral';

/** Flash (danger) for the harsh ones, Glow (amber) for a timeout, neutral for the rest. */
export function actionTone(action: string): ActionTone {
    if (action === 'ban' || action === 'softban' || action === 'kick') return 'flash';
    if (action === 'timeout' || action === 'warn') return 'glow';
    return 'neutral';
}

const WORD: Record<string, string> = { warn: 'Warn', timeout: 'Timeout', untimeout: 'Timeout ended', kick: 'Kick', ban: 'Ban', softban: 'Softban', unban: 'Unban' };
export const actionWord = (action: string): string => WORD[action] ?? action.replace(/_/g, ' ');

/** "Timeout · 1 hour", "Ban · 7 days", "Warn". */
export function actionLabel(c: Pick<ModCase, 'action' | 'duration_s'>): string {
    const w = actionWord(c.action);
    return c.duration_s && c.duration_s > 0 && (c.action === 'timeout' || c.action === 'ban') ? `${w} · ${durationLabel(c.duration_s)}` : w;
}

export type ShownStatus = 'active' | 'closed' | 'revoked' | 'expired';
export const STATUS_WORD: Record<ShownStatus, string> = { active: 'Active', closed: 'Closed', revoked: 'Revoked', expired: 'Expired' };

/** `open` + an expiry that has passed is shown as Expired (the server's sweep closes it later; the lazy rules already ignore it). */
export function shownStatus(c: Pick<ModCase, 'status' | 'expires_at'>, now = Date.now()): ShownStatus {
    if (c.status === 'revoked') return 'revoked';
    if (c.status === 'closed') return 'closed';
    if (c.expires_at && Date.parse(c.expires_at) <= now) return 'expired';
    return 'active';
}

export const memberName = (c: Pick<ModCase, 'target_username'>): string => c.target_username ?? 'Unknown member';

/** The row's second line: the public reason, or the honest "no reason". */
export const reasonLine = (c: Pick<ModCase, 'reason'>): string => (c.reason && c.reason.trim() ? c.reason : 'No reason given');

/** "Caused by case #7" / "Automatic, at 3 warnings" / "Trap channel" -- how an automatic case came about. */
export function causeLine(c: Pick<ModCase, 'automatic' | 'actor_kind' | 'parent_case_number'> & { reason?: string | null }): string | null {
    // The step's reason reads "Automatic: 3 warnings"; older cases say "warn ladder step N" and just show "Automatic".
    if (c.actor_kind === 'ladder') { const n = /^Automatic: (\d+) warnings?$/.exec(c.reason ?? '')?.[1]; return `Automatic${n ? `, at ${n} warning${n === '1' ? '' : 's'}` : ''}${c.parent_case_number ? ` after case #${c.parent_case_number}` : ''}`; }
    if (c.actor_kind === 'honeypot') return 'Automatic, from the trap channel';
    return c.automatic ? 'Automatic' : null;
}

// ── Who may do what ──────────────────────────────────────────────────────────

const has = (perms: bigint, isOwner: boolean, bit: bigint) => isOwner || hasPermission(perms, Permissions.ADMINISTRATOR) || hasPermission(perms, bit);

/** Pardon = revoke an OPEN warn; needs MUTE_MEMBERS. Hidden otherwise (the server checks hierarchy and "not your own"). */
export const canPardon = (c: Pick<ModCase, 'action' | 'status'>, perms: bigint, isOwner: boolean): boolean => c.action === 'warn' && c.status === 'open' && has(perms, isOwner, Permissions.MUTE_MEMBERS);
/** Close = mark an open NON-warn case handled. It does not lift a timeout or ban. Any case viewer may. */
export const canClose = (c: Pick<ModCase, 'action' | 'status'>): boolean => c.action !== 'warn' && c.status === 'open';

// ── Errors and results ───────────────────────────────────────────────────────

interface ErrShape { response?: { status?: number; data?: { message?: unknown; code?: unknown } } }

export type CaseErrorKind = 'not_revokable' | 'use_revoke' | 'not_open' | 'not_found' | 'forbidden' | 'rate' | 'pending' | 'other';
export interface CaseError { kind: CaseErrorKind; message: string }

/** Branch on `code`, show a plain message. */
export function mapCaseError(e: unknown, fallback = 'That did not work. Check your connection and try again.'): CaseError {
    const r = (e as ErrShape)?.response;
    const code = typeof r?.data?.code === 'string' ? r.data.code : '';
    const raw = typeof r?.data?.message === 'string' ? r.data.message : '';
    if (code === 'CASE_NOT_REVOKABLE') return { kind: 'not_revokable', message: 'Only a warning can be pardoned. Lift a timeout or ban directly.' };
    if (code === 'USE_REVOKE') return { kind: 'use_revoke', message: 'A warning cannot be closed. Pardon it instead.' };
    if (code === 'CASE_NOT_OPEN') return { kind: 'not_open', message: 'Someone else already changed this case. It has been refreshed.' };
    if (code === 'MIGRATION_PENDING') return { kind: 'pending', message: "Cases aren't available on this server yet." };
    if (r?.status === 429) return { kind: 'rate', message: 'Slow down a little. Try again in a few seconds.' };
    if (r?.status === 404) return { kind: 'not_found', message: 'That case no longer exists.' };
    if (r?.status === 403) return { kind: 'forbidden', message: raw || 'You do not have permission to do that.' };
    return { kind: 'other', message: raw || fallback };
}

export type CloseStatus = 'closed' | 'use_revoke' | 'already_closed' | 'not_found';
export interface CloseResult { case_number: number; status: CloseStatus | string }

/** "Closed 3 cases." plus what could not be closed, in plain words. */
export function closeSummary(results: readonly CloseResult[], requested: number): { closed: number; message: string; clean: boolean } {
    const n = (s: string) => results.filter(r => r.status === s).length;
    const closed = n('closed');
    const bits: string[] = [];
    if (n('use_revoke')) bits.push(`${n('use_revoke')} warning${n('use_revoke') === 1 ? '' : 's'} to pardon instead`);
    if (n('already_closed')) bits.push(`${n('already_closed')} already closed`);
    if (n('not_found')) bits.push(`${n('not_found')} not found`);
    const head = `Closed ${closed} of ${requested} case${requested === 1 ? '' : 's'}.`;
    return { closed, message: bits.length ? `${head} Skipped: ${bits.join(', ')}.` : head, clean: bits.length === 0 };
}

// ── Lists ────────────────────────────────────────────────────────────────────

/** A live refresh brings a fresh first page: it replaces the same numbers, adds new ones on top and keeps older pages already loaded. */
export function mergeFirstPage(existing: readonly ModCase[], first: readonly ModCase[]): ModCase[] {
    if (first.length === 0) return [];
    const oldest = Math.min(...first.map(c => c.case_number));
    return [...first, ...existing.filter(c => c.case_number < oldest)];
}

/** Closable rows among the selection (the only ones the bulk close can act on), in list order. */
export const closableNumbers = (rows: readonly ModCase[], selected: ReadonlySet<number>): number[] => rows.filter(c => selected.has(c.case_number) && canClose(c)).map(c => c.case_number);

