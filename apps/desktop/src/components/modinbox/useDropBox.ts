import { useCallback, useEffect, useState } from 'react';
import { ensureDropBoxReady, type ReadyResult } from '../../utils/modAppeals/modInboxKeys';
import { realKeyIo } from '../../utils/modAppeals/realKeyIo';

/**
 * A moderator's device getting the appeals drop box ready (key present, public half published, published key checked against our own
 * derivation). Runs once per server per minute however many components ask (a shared in-flight / recent promise), and retries ONCE after a
 * short wait when the channel key is still syncing. Never throws; `state` says what is wrong in words the pane can show calmly.
 */
export type DropBoxState = 'idle' | 'working' | 'ready' | 'syncing' | 'offline' | 'mismatch' | 'not_allowed';

const RECENT_MS = 60_000;
const recent = new Map<string, { at: number; p: Promise<ReadyResult> }>();

export function readyFor(serverId: string, token: string, force: boolean): Promise<ReadyResult> {
    const hit = recent.get(serverId);
    if (!force && hit && Date.now() - hit.at < RECENT_MS) return hit.p;
    const p = ensureDropBoxReady(realKeyIo(serverId, token));
    recent.set(serverId, { at: Date.now(), p });
    // A failure must not be cached for a minute: the next ask tries again.
    void p.then((r) => { if (!r.ok && recent.get(serverId)?.p === p) recent.delete(serverId); });
    return p;
}

export function useDropBox(serverId: string, token: string | null, enabled: boolean): { state: DropBoxState; channelId: string | null; retry: () => void } {
    const [state, setState] = useState<DropBoxState>('idle');
    const [channelId, setChannelId] = useState<string | null>(null);
    const [tick, setTick] = useState(0);

    useEffect(() => {
        if (!enabled || !token) return;
        let alive = true;
        let timer: ReturnType<typeof setTimeout> | undefined;
        const run = async (force: boolean, again: boolean): Promise<void> => {
            if (alive) setState((s) => (s === 'ready' ? s : 'working'));
            const r = await readyFor(serverId, token, force);
            if (!alive) return;
            if (r.ok) { setChannelId(r.channelId); setState('ready'); return; }
            setState(r.reason === 'syncing' ? 'syncing' : r.reason);
            if (r.reason === 'syncing' && again) timer = setTimeout(() => { void run(true, false); }, 6_000);
        };
        void run(tick > 0, true);
        return () => { alive = false; if (timer) clearTimeout(timer); };
    }, [serverId, token, enabled, tick]);

    const retry = useCallback(() => setTick((n) => n + 1), []);
    return { state, channelId, retry };
}
