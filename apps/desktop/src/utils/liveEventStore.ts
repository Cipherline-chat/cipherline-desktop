/**
 * Live realtime state that used to be `useState` inside `useRealtime` (and so
 * inside Dashboard): "who is typing", read receipts, and the voice-join/leave
 * stream. Speed audit 2026-12-18, item #4.
 *
 * Why it moved: `useRealtime` runs in Dashboard, so every new typer, every
 * typing stop, every read receipt and every voice join/leave re-rendered the
 * whole Dashboard (~240 components) even when the event was about a channel
 * nobody was looking at. Here the state sits in a tiny external store and each
 * reader subscribes to ONLY its own key with `useSyncExternalStore`, so a
 * receipt for conversation A re-renders the one component that shows A.
 *
 * Same pattern as `presenceBus` (utils/presenceState.ts). Module-level
 * singleton; `resetLiveEvents()` is called when the realtime hook unmounts
 * (sign-out) so nothing leaks to the next account.
 */
import { useSyncExternalStore } from 'react';
import {
    TYPING_EXPIRY_MS,
    clearTypingForUser,
    pruneExpiredTyping,
    recordTypingStart,
    recordTypingStop,
    type TypingTimestamps,
} from './typingStore';

type Listener = () => void;

// ── Typing ──────────────────────────────────────────────────────────────────

const EMPTY_SET: ReadonlySet<string> = new Set<string>();
const EMPTY_RECEIPTS: Readonly<Record<string, number>> = Object.freeze({});

let typingState: TypingTimestamps = {};
/** conversation -> Set of typers. A Set instance is REUSED while its members
 *  are unchanged, so a per-conversation `useSyncExternalStore` snapshot only
 *  changes (and only re-renders) when that conversation's typers change. */
let typingView: Record<string, Set<string>> = {};
const typingListeners = new Set<Listener>();
let typingPruneTimer: ReturnType<typeof setInterval> | null = null;

function sameMembers(a: Set<string>, ids: string[]): boolean {
    if (a.size !== ids.length) return false;
    for (const id of ids) if (!a.has(id)) return false;
    return true;
}

function applyTyping(next: TypingTimestamps): void {
    if (next === typingState) return;
    typingState = next;
    const view: Record<string, Set<string>> = {};
    let changed = false;
    for (const [conv, users] of Object.entries(next)) {
        const ids = Object.keys(users);
        if (ids.length === 0) continue;
        const prev = typingView[conv];
        if (prev && sameMembers(prev, ids)) view[conv] = prev;
        else { view[conv] = new Set(ids); changed = true; }
    }
    if (!changed && Object.keys(view).length === Object.keys(typingView).length) {
        // Same conversations, same members (only timestamps moved): nothing to tell React.
        return;
    }
    typingView = view;
    syncPruneTimer();
    typingListeners.forEach(l => l());
}

/** The stale-"typing…" safety net (typingStore.ts): runs only while somebody is
 *  typing, entirely outside React, and only wakes subscribers when an entry
 *  actually expires. */
function syncPruneTimer(): void {
    const anyone = Object.keys(typingView).length > 0;
    if (anyone && typingPruneTimer === null) {
        typingPruneTimer = setInterval(() => {
            applyTyping(pruneExpiredTyping(typingState, Date.now()));
        }, Math.max(250, TYPING_EXPIRY_MS / 4));
    } else if (!anyone && typingPruneTimer !== null) {
        clearInterval(typingPruneTimer);
        typingPruneTimer = null;
    }
}

export const liveTyping = {
    start(conversationId: string, userId: string, now: number, refreshMinMs: number): void {
        applyTyping(recordTypingStart(typingState, conversationId, userId, now, refreshMinMs));
    },
    stop(conversationId: string, userId: string): void {
        applyTyping(recordTypingStop(typingState, conversationId, userId));
    },
    clearUser(userId: string): void {
        applyTyping(clearTypingForUser(typingState, userId));
    },
    clearUsers(userIds: string[]): void {
        let next = typingState;
        for (const uid of userIds) next = clearTypingForUser(next, uid);
        applyTyping(next);
    },
    clearAll(): void {
        applyTyping({});
    },
    snapshot(conversationId: string | null | undefined): ReadonlySet<string> {
        return (conversationId && typingView[conversationId]) || EMPTY_SET;
    },
    subscribe(l: Listener): () => void {
        typingListeners.add(l);
        return () => { typingListeners.delete(l); };
    },
};

/** Who is typing in `conversationId`; re-renders only when that set changes. */
export function useTypingUsers(conversationId: string | null | undefined): ReadonlySet<string> {
    return useSyncExternalStore(
        liveTyping.subscribe,
        () => liveTyping.snapshot(conversationId),
        () => EMPTY_SET,
    );
}

// ── Read receipts ───────────────────────────────────────────────────────────

let receipts: Record<string, Record<string, number>> = {};
const receiptListeners = new Set<Listener>();

export const liveReceipts = {
    set(conversationId: string, readerId: string, readAt: number): void {
        const cur = receipts[conversationId];
        if (cur && cur[readerId] === readAt) return;
        receipts = { ...receipts, [conversationId]: { ...(cur || {}), [readerId]: readAt } };
        receiptListeners.forEach(l => l());
    },
    snapshot(conversationId: string | null | undefined): Readonly<Record<string, number>> {
        return (conversationId && receipts[conversationId]) || EMPTY_RECEIPTS;
    },
    clearAll(): void {
        if (Object.keys(receipts).length === 0) return;
        receipts = {};
        receiptListeners.forEach(l => l());
    },
    subscribe(l: Listener): () => void {
        receiptListeners.add(l);
        return () => { receiptListeners.delete(l); };
    },
};

/** `{ userId: readAtMs }` for one conversation; re-renders only on a receipt for it. */
export function useReadReceipts(conversationId: string | null | undefined): Readonly<Record<string, number>> {
    return useSyncExternalStore(
        liveReceipts.subscribe,
        () => liveReceipts.snapshot(conversationId),
        () => EMPTY_RECEIPTS,
    );
}

// ── Voice join/leave stream ─────────────────────────────────────────────────

export interface VoiceStateEvent {
    channel_id: string;
    user_id: string;
    action: 'join' | 'leave';
    display_name?: string;
    avatar_url?: string;
}

const voiceListeners = new Set<(e: VoiceStateEvent) => void>();

/** A callback stream, not a state slot: every join/leave is delivered, in order
 *  (the old single slot kept only the last of two events landing in one React
 *  batch), and delivering one re-renders nothing by itself. */
export const voiceStateBus = {
    emit(e: VoiceStateEvent): void { voiceListeners.forEach(l => l(e)); },
    subscribe(l: (e: VoiceStateEvent) => void): () => void {
        voiceListeners.add(l);
        return () => { voiceListeners.delete(l); };
    },
};

/** Sign-out / hook teardown: forget everything. */
export function resetLiveEvents(): void {
    liveTyping.clearAll();
    liveReceipts.clearAll();
}
