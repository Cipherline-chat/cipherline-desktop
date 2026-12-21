/**
 * `useParticipants` without share-audio helper connections (utils/shareAudioHelper.ts).
 * Every roster / tile / count in the call UI reads through this so a phone's second
 * (audio-only) connection is never shown or counted as a person.
 */
import { useMemo } from 'react';
import { useParticipants } from '@livekit/components-react';
import { isShareAudioHelperIdentity, withoutShareAudioHelpers } from '../utils/shareAudioHelper';

export function useCallParticipants(options?: Parameters<typeof useParticipants>[0]) {
    const all = useParticipants(options);
    return useMemo(() => withoutShareAudioHelpers(all), [all]);
}

/**
 * The roster a MEMBER LIST draws: share-audio helpers dropped, voice bots kept, so a bot is a card like anyone else
 * (with the BOT tag). Counts, ring state and "alone" logic must keep using `useCallParticipants` / realRemoteCount.
 */
export function useCallRoster(options?: Parameters<typeof useParticipants>[0]) {
    const all = useParticipants(options);
    return useMemo(() => all.filter(p => !isShareAudioHelperIdentity(p.identity)), [all]);
}
