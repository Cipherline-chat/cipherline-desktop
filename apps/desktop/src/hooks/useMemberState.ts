/**
 * React bindings for the member's own moderation state (utils/modState/memberStateStore.ts). Thin on purpose: every decision is a pure
 * function elsewhere; these hooks only subscribe.
 */
import { useMemo, useSyncExternalStore } from 'react';
import { memberStateStore, type MemberState, type TimelineNotice, type RemovedInfo } from '../utils/modState/memberStateStore';
import type { MemberRestriction } from '../utils/modState/memberState';

export function useMemberState(): MemberState {
    return useSyncExternalStore(memberStateStore.subscribe, memberStateStore.get, memberStateStore.get);
}

/** My current pause in one server (null = none). Re-renders only when this server's value changes. */
export function useMyRestriction(serverId: string | null | undefined): MemberRestriction | null {
    return useSyncExternalStore(
        memberStateStore.subscribe,
        () => (serverId ? memberStateStore.get().restrictions[serverId] ?? null : null),
        () => null,
    );
}

/** The private in-channel notices for one server, oldest first. */
export function useTimelineNotices(serverId: string | null | undefined): TimelineNotice[] {
    const all = useSyncExternalStore(memberStateStore.subscribe, () => memberStateStore.get().timeline, () => EMPTY_TIMELINE);
    return useMemo(() => (serverId ? all.filter(n => n.serverId === serverId) : []), [all, serverId]);
}
const EMPTY_TIMELINE: readonly TimelineNotice[] = [];

export function useRemovedInfo(serverId: string | null | undefined): RemovedInfo | null {
    return useSyncExternalStore(
        memberStateStore.subscribe,
        () => (serverId ? memberStateStore.get().removed[serverId] ?? null : null),
        () => null,
    );
}
