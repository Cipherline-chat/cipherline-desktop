import { useMyRestriction } from './useMemberState';

/** The end of my timeout in this server (epoch ms), or null when I am not timed out (a hold, a quarantine and a lockdown do not silence a call). */
export function useListeningOnlyUntil(serverId: string | null | undefined): number | null {
    const r = useMyRestriction(serverId);
    // eslint-disable-next-line react-hooks/purity -- a clock read to drop a timeout that has just ended; the store clears it a moment later anyway
    return r && r.kind === 'timeout' && r.until !== null && r.until > Date.now() ? r.until : null;
}
