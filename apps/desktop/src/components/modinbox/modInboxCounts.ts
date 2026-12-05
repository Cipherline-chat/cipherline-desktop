/**
 * Pure half of useModInboxCounts (no axios, so it is unit-testable in the node environment).
 */
export interface NeedsAttention {
    total?: number; pending_join_requests?: number; open_reports?: number; pending_appeals?: number; lockdown_active?: boolean;
    paused_automations?: unknown[]; runner_error_streaks?: unknown[]; schedules_running_low?: unknown[];
}

export interface ModInboxByKind {
    reports: number; joinRequests: number; safetyAlerts: number; appeals: number;
    lockdown: number; pausedAutomations: number; runnerErrors: number; lowSchedules: number;
}

export const ZERO_BY_KIND: ModInboxByKind = { reports: 0, joinRequests: 0, safetyAlerts: 0, appeals: 0, lockdown: 0, pausedAutomations: 0, runnerErrors: 0, lowSchedules: 0 };

const n = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? Math.trunc(v) : 0);
const len = (v: unknown): number => (Array.isArray(v) ? v.length : 0);

/** needs-attention body (+ session alert count) -> the hook's numbers. Pure: tested. */
export function countsFrom(body: NeedsAttention | null | undefined, sessionAlerts: number): { total: number; byKind: ModInboxByKind } {
    const b = body ?? {};
    const byKind: ModInboxByKind = {
        reports: n(b.open_reports), joinRequests: n(b.pending_join_requests), safetyAlerts: Math.max(0, sessionAlerts), appeals: n(b.pending_appeals),
        lockdown: b.lockdown_active ? 1 : 0, pausedAutomations: len(b.paused_automations), runnerErrors: len(b.runner_error_streaks), lowSchedules: len(b.schedules_running_low),
    };
    return { total: byKind.reports + byKind.joinRequests + byKind.safetyAlerts + byKind.appeals, byKind };
}

