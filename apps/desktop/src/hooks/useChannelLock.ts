/**
 * Is this channel paused by a moderator (a per-channel lock)? Asked ONLY while sending here is already denied (`enabled`), so an
 * ordinary channel costs nothing: the permission bits arrive with the channel, and a lock shows up as SEND_MESSAGES missing. Refetched
 * whenever `enabled` flips (the permission bits changing is exactly the signal that a lock was put on or lifted).
 *
 * UX only: it lets the composer's place say "#general is paused until 4:30 PM" instead of a bare "no permission". The server decides.
 */
import { useEffect, useState } from 'react';
import { fetchChannelLock } from '../utils/modState/api';

export function useChannelLock(token: string | null, serverId: string | null, channelId: string | null, enabled: boolean): { until: number | null; note: string | null; by?: 'moderator' | 'automation'; lockdown?: true } | null {
    const [lock, setLock] = useState<{ key: string; value: { until: number | null; note: string | null; by?: 'moderator' | 'automation'; lockdown?: true } | null } | null>(null);
    const key = `${serverId}:${channelId}`;
    useEffect(() => {
        if (!enabled || !token || !serverId || !channelId) return undefined;
        let live = true;
        void fetchChannelLock(token, serverId, channelId).then(v => { if (live) setLock({ key, value: v }); });
        return () => { live = false; };
    }, [enabled, token, serverId, channelId, key]);
    // Never show another channel's answer for a moment after switching.
    return enabled && lock && lock.key === key ? lock.value : null;
}
