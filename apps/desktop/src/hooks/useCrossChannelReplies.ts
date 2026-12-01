import { useCallback, useMemo, useRef, useState } from 'react';
import { classifyOriginalFetch, type CrossReplyStatus } from '../utils/crossChannelReply';

/**
 * Resolving the originals of cross-channel replies (utils/crossChannelReply.ts), and jumping to them.
 *
 * The original of a reply in #general may live in #announcements, whose messages this device may not have loaded.
 * `lookup` answers from the cached thread first; `request` fetches the one row by id from ITS channel (the existing
 * `GET /channels/:id/messages?ids=` read, permission-checked by the server like any history read) and folds it into
 * that channel's thread through the normal ingest — decrypt, retention, tombstones — so the quote then resolves from
 * the cache like any message. Requests for one channel in the same tick share one fetch; each original is asked for
 * once per session (a failure can be retried).
 *
 * Only ever called for a reply the server annotated with `reply_to_channel_id` for THIS reader: a reply whose original
 * the reader cannot see is never fetched (it carries no channel to fetch from).
 */
type ThreadRow = { id?: string; content?: { client_msg_id?: string } };

export interface CrossReplyDeps {
    /** Rows by id from one channel (throws the axios error on a refusal). */
    fetchRows: (channelId: string, ids: string[]) => Promise<Array<{ id: string; deleted?: boolean }>>;
    /** Fold fetched rows into that channel's cached thread (decrypt + the usual gates). Resolves the ids it KEPT: the
     *  thread itself is React state and has not re-rendered yet when this resolves, so it cannot be asked. */
    ingest: (channelId: string, rows: Array<{ id: string; deleted?: boolean }>) => Promise<ReadonlyArray<string>>;
    /** The cached thread of a channel (read at call time). */
    threadOf: (channelId: string) => ReadonlyArray<ThreadRow> | undefined;
    /** Open the channel and jump to the message (the row is already in its thread). */
    navigate: (channelId: string, messageId: string) => void;
    /** Is the channel in the reader's own channel list (they can see it)? */
    channelKnown: (channelId: string) => boolean;
}

export type CrossOpenResult = 'ok' | 'deleted' | 'forbidden' | 'error';

export interface CrossReplyApi {
    /** The original if cached, and the resolution status. */
    lookup: (channelId: string, messageId: string) => { status: CrossReplyStatus; target?: { id?: string; content?: unknown } };
    /** Fetch the original (idempotent; batched per channel per tick). */
    request: (channelId: string, messageId: string) => void;
    /** Open the source channel at the original, after checking it is still there for this reader. */
    open: (channelId: string, messageId: string) => Promise<CrossOpenResult>;
    /** Keys (channel:message) currently being opened, for the quote's loading state. */
    opening: ReadonlySet<string>;
}

const keyOf = (channelId: string, messageId: string) => `${channelId}:${messageId}`;

export function findInThread(thread: ReadonlyArray<ThreadRow> | undefined, messageId: string): ThreadRow | undefined {
    if (!thread) return undefined;
    return thread.find(m => m?.id === messageId) ?? thread.find(m => m?.content?.client_msg_id === messageId);
}

export function useCrossChannelReplies(deps: CrossReplyDeps): CrossReplyApi {
    // Assigned DURING render on purpose: `lookup` is called by the chat pane while it renders (a child of the caller),
    // before any effect of this hook could run, and must see this render's threads. An effect here served the previous
    // render's threads: a fetched original stayed on "Loading" (caught by harness/cross-reply-shots.mjs).
    const depsRef = useRef(deps);
    // eslint-disable-next-line react-hooks/refs -- see above
    depsRef.current = deps;
    const [statuses, setStatuses] = useState<Record<string, CrossReplyStatus>>({});
    const statusesRef = useRef(statuses);
    // eslint-disable-next-line react-hooks/refs -- request() dedupes against the latest statuses between renders
    statusesRef.current = statuses;
    const [opening, setOpening] = useState<ReadonlySet<string>>(() => new Set());
    const queued = useRef<Map<string, Set<string>>>(new Map());
    const inflight = useRef<Map<string, Promise<CrossReplyStatus>>>(new Map());

    const setStatus = useCallback((updates: Record<string, CrossReplyStatus>) => {
        setStatuses(prev => {
            let changed = false;
            for (const [k, v] of Object.entries(updates)) if (prev[k] !== v) { changed = true; break; }
            return changed ? { ...prev, ...updates } : prev;
        });
    }, []);

    /** One fetch for every queued original of one channel. Resolves each key's status. */
    const runBatch = useCallback((channelId: string, ids: string[]): Promise<Record<string, CrossReplyStatus>> => {
        const d = depsRef.current;
        const done = (async () => {
            const out: Record<string, CrossReplyStatus> = {};
            let rows: Array<{ id: string; deleted?: boolean }> = [];
            try {
                rows = await d.fetchRows(channelId, ids);
            } catch (error) {
                for (const id of ids) out[keyOf(channelId, id)] = classifyOriginalFetch({ error }, id);
                return out;
            }
            const live = rows.filter(r => ids.includes(r.id) && r.deleted !== true);
            let kept = new Set<string>();
            if (live.length) {
                try { kept = new Set(await d.ingest(channelId, live)); } catch { for (const id of ids) out[keyOf(channelId, id)] = 'error'; return out; }
            }
            for (const id of ids) {
                const st = classifyOriginalFetch({ rows }, id);
                // Fetched but not kept (retention dropped it at the door, a row the engine refused): nothing to show.
                out[keyOf(channelId, id)] = st === 'found' && !kept.has(id) ? 'deleted' : st;
            }
            return out;
        })();
        for (const id of ids) {
            inflight.current.set(keyOf(channelId, id), done.then(r => r[keyOf(channelId, id)] ?? 'error'));
        }
        void done.then(r => {
            for (const id of ids) inflight.current.delete(keyOf(channelId, id));
            setStatus(r);
        });
        return done;
    }, [setStatus]);

    const request = useCallback((channelId: string, messageId: string) => {
        const k = keyOf(channelId, messageId);
        const cur = statusesRef.current[k];
        if (cur && cur !== 'error' && cur !== 'idle') return;
        if (inflight.current.has(k)) return;
        if (findInThread(depsRef.current.threadOf(channelId), messageId)) return;
        let set = queued.current.get(channelId);
        if (!set) {
            set = new Set();
            queued.current.set(channelId, set);
            // Flush after this render's requests are all in: one fetch per channel.
            setTimeout(() => {
                const ids = [...(queued.current.get(channelId) ?? [])];
                queued.current.delete(channelId);
                if (ids.length) void runBatch(channelId, ids);
            }, 0);
        }
        set.add(messageId);
        statusesRef.current = { ...statusesRef.current, [k]: 'loading' };
        setStatus({ [k]: 'loading' });
    }, [runBatch, setStatus]);

    const lookup = useCallback((channelId: string, messageId: string) => {
        const target = findInThread(depsRef.current.threadOf(channelId), messageId) as { id?: string; content?: unknown } | undefined;
        if (target) return { status: 'found' as const, target };
        return { status: statuses[keyOf(channelId, messageId)] ?? 'idle' };
    }, [statuses]);

    const open = useCallback(async (channelId: string, messageId: string): Promise<CrossOpenResult> => {
        const d = depsRef.current;
        if (!d.channelKnown(channelId)) return 'forbidden';
        const k = keyOf(channelId, messageId);
        setOpening(prev => new Set(prev).add(k));
        try {
            let st: CrossReplyStatus;
            if (findInThread(d.threadOf(channelId), messageId)) st = 'found';
            else if (inflight.current.has(k)) st = await inflight.current.get(k)!;
            else st = (await runBatch(channelId, [messageId]))[k] ?? 'error';
            if (st !== 'found') return st === 'loading' || st === 'idle' ? 'error' : st;
            d.navigate(channelId, messageId);
            return 'ok';
        } finally {
            setOpening(prev => { const n = new Set(prev); n.delete(k); return n; });
        }
    }, [runBatch]);

    return useMemo(() => ({ lookup, request, open, opening }), [lookup, request, open, opening]);
}
