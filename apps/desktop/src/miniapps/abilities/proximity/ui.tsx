/* eslint-disable react-refresh/only-export-components -- the call's hook and the two small things it draws */
/**
 * §39 in the call: registering the call, the "Proximity on · Earshot" line with Off, and the mark on somebody out of range.
 */
import React, { useEffect, useRef, useSyncExternalStore } from 'react';
import { AudioLines } from 'lucide-react';
import { ClButton } from '../../../components/cl';
import { t } from '../../../i18n';
import { isBotVoiceIdentity } from '../../../utils/botVoice/botVoiceKeys';
import { proximity, type CallInfo } from './controller';
import { isFar, mixVersion, onMixState } from './mix';
import './proximity.css';

export interface CallPerson { identity: string; isSpeaking?: boolean }

export interface ProximityCallProps {
    /** Null until the room is there. */
    key: string | null;
    oneToOne: boolean;
    localIdentity: string | undefined;
    participants: readonly CallPerson[];
    isAux: (identity: string) => boolean;
    /** As `CallInfo.serverId`. */
    serverId?: string | null;
}

export function callInfoOf(p: ProximityCallProps): CallInfo | null {
    if (!p.key) return null;
    return {
        key: p.key,
        oneToOne: p.oneToOne,
        serverId: p.serverId,
        people: p.participants.map((x) => x.identity)
            .filter((id) => id && id !== p.localIdentity && !p.isAux(id) && !isBotVoiceIdentity(id)).sort(),
    };
}

/** Mount once inside the call (SidebarConference). Leaving the call ends proximity. */
export function useProximityCall(p: ProximityCallProps): void {
    const latest = useRef(p);
    useEffect(() => { latest.current = p; });
    const info = callInfoOf(p);
    const sig = info ? `${info.key}|${info.oneToOne}|${info.serverId}|${info.people.join()}` : '';
    useEffect(() => {
        proximity.setCall(callInfoOf(latest.current), (id) => latest.current.participants.find((x) => x.identity === id)?.isSpeaking !== true);
    }, [sig]);
    useEffect(() => () => proximity.setCall(null), []);
}

/** In the call controls while an app has proximity on. */
export const ProximityNotice: React.FC = () => {
    useSyncExternalStore(proximity.subscribe, proximity.version);
    const h = proximity.holder();
    if (!h) return null;
    const waiting = proximity.waiting();
    const note = waiting === null ? t('Could not check who else turned it on. Trying again.')
        : waiting === 1 ? t('1 person in this call hasn’t pressed Turn on yet.')
            : waiting > 1 ? t('{count} people in this call haven’t pressed Turn on yet.', { count: waiting }) : null;
    return (<>
        <div className="mapp-prox" role="group" aria-label={t('Proximity')}>
            <AudioLines size={14} aria-hidden="true" className="mapp-prox-icon" />
            <span className="mapp-prox-text" role="status" title={t('{app} turns people down by distance, on this device only. It hears nothing.', { app: h.app })}>
                {t('Proximity on · {app}', { app: h.app })}
            </span>
            <ClButton size="sm" variant="ghost" onClick={() => proximity.release('member')}
                ariaLabel={t('Turn proximity off')}>{t('Off')}</ClButton>
        </div>
        {note && <p className="mapp-prox-note" role="status">{note}</p>}
    </>);
};

const subscribeFar = (l: () => void) => onMixState(l);

/** True while this person is out of range. */
export function useTooFar(identity: string): boolean {
    useSyncExternalStore(subscribeFar, mixVersion);
    return isFar(identity);
}

/** The words on somebody's card, so that nobody thinks the call is broken. */
export const TooFarMark: React.FC<{ compact?: boolean }> = ({ compact }) => (
    <span className={`mapp-toofar${compact ? ' mapp-toofar--compact' : ''}`} title={t('Too far away. Proximity has turned this person down for you.')}>
        {t('too far away')}
    </span>
);

/**
 * The same words on a person's row in a server channel's call list, which is the only list a voice call with no
 * camera has. The row is dimmed with it (proximity.css).
 */
export const TooFarRowMark: React.FC<{ identity: string }> = ({ identity }) => (
    useTooFar(identity) ? <span className="mapp-toofar-row"><TooFarMark compact /></span> : null
);
