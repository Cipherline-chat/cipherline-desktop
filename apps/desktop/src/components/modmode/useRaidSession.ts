import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import axios from 'axios';
import { apiUrl } from '../../utils/apiPath';
import { MESSAGES_REDACTED_EVENT, type MessagesRedactedDetail } from '../../utils/modEvents';
import { subscribeRaidTap } from './raidTap';
import { RaidSessionStore } from './raidSession';
import { parseAgeBucket, type AgeBucket, type MemberFacts } from './raidSignals';

/** `GET servers/:sid/mod-mode/roster` (apps/api/src/servers/modmode). */
export interface RaidRosterRow {
    user_id: string;
    username: string;
    discriminator: number | null;
    avatar_url: string | null;
    nickname: string | null;
    joined_at: string;
    account_age: AgeBucket;
    left: boolean;
    banned: boolean;
    kicks_24h: number;
}
export interface RaidRoster {
    generated_at: string;
    member_count: number;
    age_counts: Record<AgeBucket, number>;
    owner_id: string;
    moderator_ids: string[];
    moderators_truncated: boolean;
    rows: RaidRosterRow[];
}

export type RosterPhase = 'loading' | 'ready' | 'error' | 'forbidden' | 'unsupported';

/** Refetch after a join / roster event: debounced, never closer than this (the route's bucket is 30 / 10 s; we use < 1 / 4 s). */
const ROSTER_DEBOUNCE_MS = 1_500;
const ROSTER_MIN_GAP_MS = 4_000;
/** Safety net while open (account-age buckets age, a missed event): one read every 2 minutes. */
const ROSTER_REFRESH_MS = 120_000;
const TICK_MS = 1_000;

export function parseRoster(raw: unknown): RaidRoster | null {
    const d = raw as Partial<RaidRoster> | null;
    if (!d || typeof d !== 'object' || !Array.isArray(d.rows)) return null;
    const ac = (d.age_counts ?? {}) as Partial<Record<AgeBucket, number>>;
    return {
        generated_at: String(d.generated_at ?? ''),
        member_count: Number(d.member_count) || 0,
        age_counts: { lt1h: Number(ac.lt1h) || 0, lt1d: Number(ac.lt1d) || 0, lt30d: Number(ac.lt30d) || 0, older: Number(ac.older) || 0 },
        owner_id: typeof d.owner_id === 'string' ? d.owner_id : '',
        moderator_ids: Array.isArray(d.moderator_ids) ? d.moderator_ids.filter((x): x is string => typeof x === 'string') : [],
        moderators_truncated: d.moderators_truncated === true,
        rows: d.rows.filter(r => r && typeof r.user_id === 'string').map(r => ({
            user_id: r.user_id,
            username: typeof r.username === 'string' ? r.username : 'unknown',
            discriminator: typeof r.discriminator === 'number' ? r.discriminator : null,
            avatar_url: typeof r.avatar_url === 'string' ? r.avatar_url : null,
            nickname: typeof r.nickname === 'string' ? r.nickname : null,
            joined_at: typeof r.joined_at === 'string' ? r.joined_at : '',
            account_age: parseAgeBucket(r.account_age),
            left: r.left === true,
            banned: r.banned === true,
            kicks_24h: Number(r.kicks_24h) || 0,
        })),
    };
}

/**
 * The live session behind the raid view. Subscribes to this device's own traffic for `serverId` (raidTap), keeps it in
 * memory, reads the roster, and ticks once a second so rates and the threat level move. Everything is dropped on unmount.
 */
export function useRaidSession(serverId: string, token: string | null) {
    // One store per server; the view is mounted per server (Dashboard keys it), so nothing carries over between servers.
    const store = useMemo(() => { void serverId; return new RaidSessionStore(); }, [serverId]);
    const [version, setVersion] = useState(0);
    const [now, setNow] = useState(() => Date.now());
    const [roster, setRoster] = useState<RaidRoster | null>(null);
    const [phase, setPhase] = useState<RosterPhase>('loading');
    const [sessionBanned, setSessionBanned] = useState<ReadonlySet<string>>(() => new Set());
    const [hiddenGroups, setHiddenGroups] = useState<ReadonlySet<string>>(() => new Set());
    const lastFetch = useRef(0);
    const pending = useRef<ReturnType<typeof setTimeout> | null>(null);
    const alive = useRef(true);

    const fetchRoster = useCallback(async () => {
        if (!token) return;
        lastFetch.current = Date.now();
        try {
            const r = await axios.get(apiUrl`/servers/${serverId}/mod-mode/roster`, { headers: { Authorization: `Bearer ${token}` }, params: { window_min: 60 } });
            const parsed = parseRoster(r.data);
            if (!alive.current) return;
            if (!parsed) { setPhase('error'); return; }
            setRoster(parsed);
            const t = Date.now();
            store.seedJoins(parsed.rows.filter(x => !x.left && x.joined_at).map(x => ({ userId: x.user_id, ts: Date.parse(x.joined_at) })), t);
            setVersion(store.version);
            setPhase('ready');
        } catch (e) {
            if (!alive.current) return;
            const s = (e as { response?: { status?: number } })?.response?.status;
            if (s === 403) setPhase('forbidden');
            else if (s === 404) setPhase(p => (p === 'ready' ? p : 'unsupported')); // an API that predates the route
            else setPhase(p => (p === 'ready' ? p : 'error'));
        }
    }, [serverId, token, store]);

    const scheduleRoster = useCallback(() => {
        if (pending.current) return;
        const gap = Math.max(ROSTER_DEBOUNCE_MS, ROSTER_MIN_GAP_MS - (Date.now() - lastFetch.current));
        pending.current = setTimeout(() => { pending.current = null; void fetchRoster(); }, gap);
    }, [fetchRoster]);

    useEffect(() => {
        alive.current = true;
        void fetchRoster();
        const off = subscribeRaidTap(serverId, (e) => {
            const changed = store.apply(e);
            if (changed === 'join' || changed === 'roster') scheduleRoster();
            if (changed) setVersion(store.version);
        });
        const onRedacted = (ev: Event) => {
            const d = (ev as CustomEvent<MessagesRedactedDetail>).detail;
            if (d?.server_id === serverId && store.redact(d.ids, Date.now())) setVersion(store.version);
        };
        window.addEventListener(MESSAGES_REDACTED_EVENT, onRedacted);
        const tick = setInterval(() => setNow(Date.now()), TICK_MS);
        const refresh = setInterval(() => void fetchRoster(), ROSTER_REFRESH_MS);
        return () => {
            alive.current = false;
            off();
            window.removeEventListener(MESSAGES_REDACTED_EVENT, onRedacted);
            clearInterval(tick);
            clearInterval(refresh);
            if (pending.current) { clearTimeout(pending.current); pending.current = null; }
            store.clear(); // memory only: the session's plaintext copies go with the view
        };
    }, [serverId, store, fetchRoster, scheduleRoster]);

    const facts = useMemo(() => {
        const m = new Map<string, MemberFacts>();
        for (const r of roster?.rows ?? []) {
            const t = Date.parse(r.joined_at);
            m.set(r.user_id, { age: r.account_age, joinedAt: Number.isFinite(t) ? t : undefined, left: r.left, banned: r.banned, kicks24h: r.kicks_24h });
        }
        return m;
    }, [roster]);

    const moderatorIds = useMemo(() => new Set(roster?.moderator_ids ?? []), [roster]);
    const bannedIds = useMemo(() => {
        const s = new Set(sessionBanned);
        for (const r of roster?.rows ?? []) if (r.banned) s.add(r.user_id);
        return s;
    }, [roster, sessionBanned]);

    const markBanned = useCallback((ids: readonly string[]) => setSessionBanned(prev => new Set([...prev, ...ids])), []);
    const unmarkBanned = useCallback((ids: readonly string[]) => setSessionBanned(prev => { const s = new Set(prev); ids.forEach(i => s.delete(i)); return s; }), []);
    const hideGroup = useCallback((key: string) => setHiddenGroups(prev => new Set([...prev, key])), []);

    return {
        store, version, now, roster, phase, facts, moderatorIds, bannedIds, hiddenGroups,
        // Snapshot arrays: a new identity per version so memoised derivations recompute exactly when data changed.
        // eslint-disable-next-line react-hooks/exhaustive-deps
        messages: useMemo(() => [...store.messages], [store, version]),
        // eslint-disable-next-line react-hooks/exhaustive-deps
        joins: useMemo(() => [...store.joins], [store, version]),
        markBanned, unmarkBanned, hideGroup, refreshRoster: fetchRoster,
        ageOf: useCallback((id: string) => facts.get(id)?.age, [facts]),
    };
}

export type RaidSession = ReturnType<typeof useRaidSession>;
