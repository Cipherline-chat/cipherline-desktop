/**
 * Instant attachment sends (pictures, videos, files, voice messages).
 *
 * A picked file goes into the feed the moment Send is pressed, drawn from the
 * bytes already on this device under a LOCAL placeholder attachment id
 * (utils/gifSend.ts `pendingGifContent`, the same scheme library GIFs use).
 * The encrypt + upload run behind it, inside the message's delivery job, so
 * the message keeps its place in the conversation's send lane: anything typed
 * after it is delivered after it. The placeholder never goes on the wire.
 *
 * This module holds the shared, ChatPane-independent pieces:
 *   - the per-message upload progress the row draws (a tiny external store,
 *     module level so it survives a ChatPane remount);
 *   - "does an upload still hold this conversation's lane?", so a long but
 *     moving upload (and the messages queued behind it) is not flagged with
 *     the red "!" after 10 s like a stuck send;
 *   - one-at-a-time uploads: the main process reports encrypt / upload
 *     progress on ONE channel with no file id, so two concurrent uploads
 *     would mix their bars.
 */
import { useSyncExternalStore } from 'react';
import { UNDELIVERED_AFTER_MS } from './undeliveredSend';

interface UploadEntry { pct: number; convKey: string }

const progress = new Map<string, UploadEntry>();
/** Last time an upload in this conversation made progress (ms). */
const lastActivity = new Map<string, number>();
const listeners = new Set<() => void>();
let version = 0;
let idleTimer: ReturnType<typeof setTimeout> | null = null;

const emit = () => {
    version += 1;
    for (const l of [...listeners]) l();
};

/** Re-render once the newest activity is UNDELIVERED_AFTER_MS old, so a stalled upload's rows get their "!" on time. */
const scheduleIdleCheck = (now: number) => {
    if (idleTimer) clearTimeout(idleTimer);
    idleTimer = setTimeout(() => { idleTimer = null; emit(); }, Math.max(0, UNDELIVERED_AFTER_MS - (Date.now() - now)) + 25);
};

/** 0 = encrypting / starting, 1-100 = progress. */
export function setUploadProgress(clientMsgId: string, convKey: string, pct: number): void {
    const p = Math.max(0, Math.min(100, Math.round(pct)));
    const prev = progress.get(clientMsgId);
    const now = Date.now();
    lastActivity.set(convKey, now);
    scheduleIdleCheck(now);
    if (prev && prev.pct === p) return;
    progress.set(clientMsgId, { pct: p, convKey });
    emit();
}

/** The upload ended (sent, failed or refused). */
export function clearUploadProgress(clientMsgId: string): void {
    const e = progress.get(clientMsgId);
    if (!e) return;
    progress.delete(clientMsgId);
    // The lane moves on now: messages queued behind get a fresh window.
    lastActivity.set(e.convKey, Date.now());
    emit();
}

export function uploadProgressOf(clientMsgId: string | undefined): number | null {
    if (!clientMsgId) return null;
    return progress.get(clientMsgId)?.pct ?? null;
}

/**
 * True while an upload in this conversation is running and moved within the
 * last UNDELIVERED_AFTER_MS, or finished that recently. A 'sending' row in that
 * conversation is then waiting on it, not stuck.
 */
export function uploadHoldsLane(convKey: string, now: number = Date.now()): boolean {
    const t = lastActivity.get(convKey);
    if (t === undefined) return false;
    if (now - t < UNDELIVERED_AFTER_MS) return true;
    lastActivity.delete(convKey);
    return false;
}

const subscribe = (l: () => void) => { listeners.add(l); return () => { listeners.delete(l); }; };
const snapshot = () => version;

/** Re-renders the caller whenever any upload's progress changes. */
export function useUploadProgressVersion(): number {
    return useSyncExternalStore(subscribe, snapshot, snapshot);
}

let uploadChain: Promise<unknown> = Promise.resolve();
/** Run uploads one at a time, in the order they were started. */
export function runUploadInTurn<T>(work: () => Promise<T>): Promise<T> {
    const run = uploadChain.then(work, work);
    uploadChain = run.catch(() => undefined);
    return run;
}

/** Test-only reset. */
export function __resetAttachmentSendForTests(): void {
    progress.clear();
    lastActivity.clear();
    listeners.clear();
    if (idleTimer) clearTimeout(idleTimer);
    idleTimer = null;
    uploadChain = Promise.resolve();
}
