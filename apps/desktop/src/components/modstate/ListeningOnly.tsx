/**
 * In a voice or Calls channel while timed out: "Listening only until 4:40 PM" (SPEC 9.3 "Voice"). The server already removed the microphone, camera
 * and screen-share rights from the call token (the real gate); this explains it. Wait tone, never red, the time is always text, and the figure
 * ticks silently (`role="timer"`, `aria-live="off"`). `useListeningOnlyUntil` is the one place the call UI asks "am I timed out here?".
 */
import { Headphones } from 'lucide-react';
import { useCountdown } from '../../hooks/useCountdown';
import { useListeningOnlyUntil } from '../../hooks/useListeningOnlyUntil';
import * as copy from '../../utils/modState/copy';
import { formatWhen } from '../../utils/modState/formatUntil';
import { ModStateLeft } from './ModState';
import { t } from '../../i18n';

export function ListeningOnlyPill({ until, onDone }: { until: number; onDone?: () => void }) {
    const c = useCountdown(until, onDone);
    if (c.done) return null;
    return (
        <div className="ms ms-pill" role="status" data-testid="listening-only-pill">
            <Headphones size={14} aria-hidden="true" />
            <span>{copy.LISTENING_ONLY} <span className="ms-when">{formatWhen(until, c.now)}</span></span>
            <span className="ms-pill__left"><ModStateLeft leftMs={c.leftMs} className="" /> {' '}{t('left')}</span>
        </div>
    );
}

/** The pill for the call in a server, rendered only while I am timed out there. */
export function CallRestrictionPill({ serverId }: { serverId: string | null | undefined }) {
    const until = useListeningOnlyUntil(serverId);
    return until === null ? null : <ListeningOnlyPill until={until} />;
}
