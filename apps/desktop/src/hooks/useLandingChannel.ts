import { useCallback, useEffect, useRef, useState } from 'react';
import { LANDING_WINDOW_MS, fetchLandingChannelId, landingShouldNavigate, pickLanding, type LandingChannelLike } from '../utils/landingChannel';

/**
 * After a member joins a server, or finishes its join questions, open the channel the owner chose for new members (mark 10).
 * `openLanding(serverId)` asks the server which channel (null = none, nothing happens), then selects it once that server's channel list
 * contains it. It NEVER overrides a channel the member opened themselves after the join started: any channel change the app did not make
 * (`markAuto` flags the app's own default pick) cancels the landing for that join. Unset, hidden or missing = today's behaviour.
 */
export function useLandingChannel<T extends LandingChannelLike & { server_id: string }>(opts: {
    token: string | null;
    serverChannels: Readonly<Record<string, readonly T[] | undefined>>;
    activeChannelId: string | null;
    select: (channel: T) => void;
}): { openLanding: (serverId: string) => void; markAuto: (channelId: string) => void } {
    const { token, serverChannels, activeChannelId, select } = opts;
    const [want, setWant] = useState<{ serverId: string; channelId: string; at: number } | null>(null);
    const seq = useRef(0);
    const armed = useRef<{ manual: boolean } | null>(null);
    const auto = useRef<Set<string>>(new Set());
    const lastActive = useRef<string | null>(activeChannelId);

    // A channel change nobody asked the app for = the member picked it. Only matters while a landing is armed.
    useEffect(() => {
        const prev = lastActive.current;
        lastActive.current = activeChannelId;
        if (!armed.current || !activeChannelId || activeChannelId === prev) return;
        if (!auto.current.has(activeChannelId.toLowerCase())) armed.current.manual = true;
    }, [activeChannelId]);

    const markAuto = useCallback((channelId: string) => { auto.current.add(channelId.toLowerCase()); }, []);

    const openLanding = useCallback((serverId: string) => {
        if (!token) return;
        const mine = ++seq.current;
        armed.current = { manual: false };
        auto.current = new Set();
        void fetchLandingChannelId(serverId, token).then((channelId) => {
            if (mine !== seq.current) return; // a newer join/Done superseded this one
            setWant(channelId ? { serverId, channelId, at: Date.now() } : null);
        });
    }, [token]);

    useEffect(() => {
        if (!want) return;
        // eslint-disable-next-line react-hooks/set-state-in-effect -- an expired request is dropped once
        if (Date.now() - want.at > LANDING_WINDOW_MS) { setWant(null); return; }
        const list = serverChannels[want.serverId];
        if (!list || list.length === 0) return; // still loading
        const target = pickLanding(want.channelId, list);
        if (target && landingShouldNavigate(armed.current?.manual ?? false, target.channel_id, activeChannelId)) {
            markAuto(target.channel_id);
            select(target);
        }
        armed.current = null;
        setWant(null);
    }, [want, serverChannels, activeChannelId, select, markAuto]);

    return { openLanding, markAuto };
}
