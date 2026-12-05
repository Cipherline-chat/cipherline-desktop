import { useEffect, useState } from 'react';
import { NOT_COVERED, fetchModCopyStatus, type ModCopyStatus } from '../utils/modLogCopy';

/**
 * Is the open server channel covered by the moderators' copy of removed messages? Drives the in-channel chip and, for a moderator, the
 * copy step after a delete. One small GET per channel (cached for 5 minutes in `fetchModCopyStatus`). `NOT_COVERED` until answered, and
 * whenever it cannot be answered, so a failure never claims a copy that is not being kept.
 */
export function useModCopyStatus(channelId: string | null, token: string | null, enabled = true): ModCopyStatus {
    const [state, setState] = useState<{ channelId: string; status: ModCopyStatus } | null>(null);
    useEffect(() => {
        if (!enabled || !channelId || !token) return;
        let live = true;
        void fetchModCopyStatus(channelId, token).then(status => { if (live) setState({ channelId, status }); });
        return () => { live = false; };
    }, [channelId, token, enabled]);
    return enabled && state && state.channelId === channelId ? state.status : NOT_COVERED;
}
