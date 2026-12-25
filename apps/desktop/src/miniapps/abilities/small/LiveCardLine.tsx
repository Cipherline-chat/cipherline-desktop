/** The changing line of a live card (contract §42). Nothing is read for a card that is not on screen. */
import React, { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { t } from '../../../i18n';
import { isAbilityOff, onAbilitiesOff } from '../off';
import { LIVE_EVERY_MS, liveText, liveValue, refreshLiveValue, subscribeLiveValue, type LiveValueRef } from './liveValue';

/** How old, in words, once it is older than the next read would explain. */
export function ageText(ms: number): string {
    const s = Math.round(ms / 1000);
    if (s < 15) return '';
    if (s < 90) return t('{n} s ago', { n: s });
    if (s < 5400) return t('{n} min ago', { n: Math.round(s / 60) });
    if (s < 172800) return t('{n} h ago', { n: Math.round(s / 3600) });
    return t('{n} days ago', { n: Math.round(s / 86400) });
}

const off = () => isAbilityOff('small') || isAbilityOff('helper');

export const LiveCardLine: React.FC<{ installId: string; live: { helper?: string; name: string } }> = ({ installId, live }) => {
    const { helper, name } = live;
    const ref = useRef<HTMLDivElement>(null);
    const [seen, setSeen] = useState(false);
    const [now, setNow] = useState(() => Date.now());
    const switchedOff = useSyncExternalStore(onAbilitiesOff, off, off);
    const subscribe = useCallback((l: () => void) => subscribeLiveValue({ installId, helper, name }, l), [installId, helper, name]);
    const value = useSyncExternalStore(subscribe, () => liveValue({ installId, helper, name }));

    useEffect(() => {
        const el = ref.current;
        if (!el || typeof IntersectionObserver === 'undefined') return;
        const io = new IntersectionObserver((list) => setSeen(list.some((x) => x.isIntersecting)));
        io.observe(el);
        return () => io.disconnect();
    }, [switchedOff]);

    useEffect(() => {
        if (!seen || switchedOff) return;
        const what: LiveValueRef = { installId, helper, name };
        const tick = () => {
            if (document.hidden) return;
            setNow(Date.now());
            void refreshLiveValue(what);
        };
        tick();
        // Looked at every second (the age), read at most every 5 (the store sees to it).
        const timer = window.setInterval(tick, Math.min(1000, LIVE_EVERY_MS));
        return () => window.clearInterval(timer);
    }, [seen, switchedOff, installId, helper, name]);

    if (switchedOff) return null;
    const text = value ? liveText(value.value) : '';
    const age = value && text ? ageText(now - value.at_ms) : '';
    return (
        <div className="mapp-card-live" ref={ref} data-testid="mapp-card-live">
            <span className="mapp-card-live-text">{text || t('No value yet')}</span>
            {age && <span className="mapp-card-live-age">{age}</span>}
        </div>
    );
};
